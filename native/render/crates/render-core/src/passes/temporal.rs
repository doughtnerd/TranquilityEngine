//! The temporal anti-aliasing (CM4, task D10′): what each pixel shows is the mean of what its frames saw, each of them
//! moved by another part of a pixel (`View.jitter`, `render_plan::views`). After everything that lights, covers or fogs the
//! picture and before the tone map, as Unreal has it: what comes after it (the bloom, the depth of field) has no flicker
//! to spread. The method, and whose it is, is in `shaders/temporal/resolve.wgsl`.
//!
//! **Which views.** Those whose picture is moved, which the host asks for (`view_request_flags::JITTER`: a camera of the
//! canvas that sees in perspective, on a tier whose anti-aliasing is temporal). A target set with one is resolved whole: a
//! view of it that is not moved is copied. The tone map then reads [`RESOLVED`] of the set in place of its scene colour
//! ([`TemporalState::output`]). A set is resolved once the pipelines are ready; until then its picture is the frame's own.
//!
//! **A picture drawn smaller** (`View.dr_scale`, 0821 row 48) is made the surface's size here: the picture's pixels fall
//! between those shown, in other places each frame, and each pixel shown counts what fell near it. What is kept has the
//! size shown, as Unreal's has on its High setting (`r.TSR.History.ScreenPercentage` 100).
//!
//! **What is kept** is the picture itself, in the light's own units whatever the exposure, and beside it the depth and how
//! many frames are in the mean. A view goes on from the frame before's unless it is new, its rectangle is another, or its
//! camera jumped (`screen_pass::Kept`); a lens that zooms does not begin again, for where a point was is known.
//!
//! **The key** (`keys::Pass::Temporal`'s range): `local = generation << 1 | which`.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_abi::{Capacities, Status, View};
use render_device::{
    buffer_usage, shader_stage, AddressMode, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingResource,
    BindingType, ComputeCommand, ComputePassDesc, ComputePipelineDesc, Device, DeviceResult, EncoderId, FilterMode,
    SamplerBinding, SamplerDesc, SamplerId, ShaderId, TextureFormat, TextureSampleType, TextureViewDimension,
};
use render_shader::temporal::{COPY, GROUP, RESOLVE, SOURCE, VIEW_BYTES};

use super::kinds::screen_pass::{
    bind_block, bind_texture, block, block_entry, blocks_bytes, move_picture, seen_before, view_of, Kept, Lens,
    BLOCK_WORDS,
};
use super::kinds::Run;
use super::rect::view_pixels;
use super::scene::{bytes_of, fill, room, OwnTargets, ViewDraws, MAX_OWN, UNIFORM_STRIDE};
use super::{compute_pass, timing_tag, CoreFrame};
use crate::gpu::{BindEntry, Label};
use crate::graph::{names, BufferDecl, GraphState, PassId, PassKind, PassWork, Size, TextureDecl};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The graph's names of the resolved picture, of what is kept beside it, and of the views' blocks.
pub(super) const RESOLVED: &str = "temporal.resolved";
const KEPT: &str = "temporal.kept";
const VIEWS: &str = "temporal.views";
const UPLOAD_PASS: &str = "temporalViews";
/// The device pass's label.
const LABEL: &str = "temporal/resolve/scene";
/// Of each: the picture's, as the scene colour's, and two halves.
const PICTURE: TextureFormat = TextureFormat::Rgba16Float;
const BESIDE: TextureFormat = TextureFormat::R32Uint;
/// The textures of a target set: both, and the frame before's.
pub(super) const SET_TEXTURES: usize = 4;
const WORDS: usize = VIEW_BYTES / 4;
/// The word of a block that says the frame before's is the view's (`jitter.w`).
const GOES_ON: usize = 7;
/// And the one of the frame's turn in what is left to chance (`turn.x`).
const TURN: usize = 28;
/// The golden ratio's part past 1, in 2^32nds: its multiples fill a turn evenly.
const GOLDEN: u32 = 0x9E37_79B9;
/// What of the far plane a depth is of nothing from: a target of halves rounds it.
const NOTHING: f32 = 0.999;
/// The kernels, by a key's last bit.
const ENTRIES: [&str; 2] = [RESOLVE, COPY];
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - 1);

/// A view in a target set that is resolved.
#[derive(Clone, Copy, Debug)]
struct Seen {
    /// Its rectangle is that it is shown in.
    now: Kept,
    /// Whether its picture is moved, and whether the frame before's is its own.
    moves: bool,
    goes_on: bool,
}

/// The pass's state across frames.
#[derive(Debug)]
pub(super) struct TemporalState {
    /// The epoch of the device the layout and the sampler are of, 0 before the first, and how many were made (the key).
    epoch: u32,
    generation: u32,
    layout: Option<BindGroupLayoutId>,
    sampler: SamplerId,
    /// The pipelines' slots, by [`ENTRIES`].
    slots: [u32; 2],
    upload: PassId,
    /// Each target set's pass this frame.
    sets: [PassId; 1 + MAX_OWN],
    views: Vec<Seen>,
    /// The moved views of the frame before.
    before: Vec<Kept>,
    blocks: Vec<u32>,
    commands: Vec<ComputeCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for TemporalState {
    fn default() -> Self {
        TemporalState {
            epoch: 0,
            generation: 0,
            layout: None,
            sampler: SamplerId::NULL,
            slots: [NO_SLOT; 2],
            upload: PassId::NONE,
            sets: [PassId::NONE; 1 + MAX_OWN],
            views: Vec::new(),
            before: Vec::new(),
            blocks: Vec::new(),
            commands: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

/// Whether any view of the frame is moved.
fn is_asked(frame: &FrameContext) -> bool {
    let views = frame.scene.views();
    // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
    let jitters = unsafe { views.column(View::jitter) };
    jitters.iter().take(usize::from(frame.settings.view_count)).any(|&jitter| jitter != [0.0; 2])
}

/// The graph passes [`setup`] declares at most in a frame with `sets` own target sets.
pub(super) fn passes_wanted(frame: &FrameContext, sets: usize) -> usize {
    if is_asked(frame) {
        2 + sets
    } else {
        0
    }
}

/// Grows the lists to `capacities`. The only place the module allocates.
pub(super) fn reserve(state: &mut TemporalState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1) as usize;
    let first = state.offsets.len();
    if !(room(&mut state.views, views)
        && room(&mut state.before, views)
        && room(&mut state.blocks, views * BLOCK_WORDS)
        // a view's pipeline, its group and its dispatch
        && room(&mut state.commands, 3 * views)
        && fill(&mut state.offsets, views, 0))
    {
        return Status::MemoryRefused;
    }
    for (at, offset) in state.offsets.iter_mut().enumerate().skip(first) {
        *offset = at as u32 * UNIFORM_STRIDE;
    }
    Status::Ok
}

/// Settles which target sets are resolved (`views`, in the scene pass's order, drawing where `targets` says) and declares
/// their passes, after everything that draws into their scene colour. Allocates nothing.
pub(super) fn setup(
    state: &mut TemporalState,
    views: &[ViewDraws],
    targets: &OwnTargets,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.before.clear();
    state.before.extend(state.views.iter().filter(|seen| seen.moves).map(|seen| seen.now));
    state.views.clear();
    state.blocks.clear();
    state.upload = PassId::NONE;
    state.sets = [PassId::NONE; 1 + MAX_OWN];
    state.slots = [NO_SLOT; 2];
    if graph.surface_size().contains(&0) || !is_asked(frame) {
        return;
    }
    let table = frame.scene.views();
    // SAFETY: as in [`is_asked`].
    let (ids, rects, jitters, exposures, shifts) = unsafe {
        (
            table.column(View::view_id),
            table.column(View::rect),
            table.column(View::jitter),
            table.column(View::exposure),
            table.column(View::origin_shift),
        )
    };
    let mut moved = [false; 1 + MAX_OWN];
    for view in views {
        let set = targets.of(view.view);
        let laid = [names::GBUFFER_VIEW_DEPTH, names::GBUFFER_VELOCITY, names::SCENE_COLOUR];
        moved[set] |= jitters[view.view as usize] != [0.0; 2]
            && laid.iter().all(|name| graph.created_in(name, view_of(set)));
    }
    let of_moved = |view: &&ViewDraws| moved[targets.of(view.view)];
    let copies = views.iter().filter(of_moved).any(|view| jitters[view.view as usize] == [0.0; 2]);
    for (which, slot) in state.slots.iter_mut().enumerate().take(1 + usize::from(copies)) {
        let current = state.layout.is_some() && state.epoch == frame.device_epoch;
        let key = keys::key(Pass::Temporal, state.generation << 1 | which as u32).filter(|_| current);
        *slot = key.map_or(NO_SLOT, |key| pipelines.request_on(key, NO_SLOT, state.epoch));
    }
    let ready = |slot| pipelines.state(slot) == Some(KeyState::Ready);
    let ready = ready(state.slots[0]) && (!copies || ready(state.slots[1]));
    for view in views.iter().filter(of_moved).take(state.views.capacity()) {
        let (set, row) = (targets.of(view.view), view.view as usize);
        let whole = |[width, height]: [u32; 2]| [0, 0, width, height];
        let (rect, shown) = match set {
            0 => (view.rect, view_pixels(rects[row], graph.surface_size()).unwrap_or([0; 4])),
            own => (whole(targets.size(own)), whole(targets.shown(own))),
        };
        let lens = Lens::of(frame, row);
        let now = Kept { id: ids[row], set, rect: shown, eye: lens.eye(), projection: lens.projection };
        let goes_on = state.before.iter().any(|before| {
            before.goes_on(&Kept { projection: before.projection, ..now }, shifts[row])
        });
        let exposure = Some(exposures[row]).filter(|e| e.is_finite() && *e > 0.0).unwrap_or(1.0);
        block(&mut state.blocks, &words(&lens, [rect, shown], &seen_before(frame, row), shifts[row], jitters[row], exposure));
        state.views.push(Seen { now, moves: jitters[row] != [0.0; 2], goes_on });
    }
    if state.views.is_empty() || !ready {
        return;
    }
    let mut upload = graph.add_pass(UPLOAD_PASS);
    let blocks = BufferDecl::new(blocks_bytes(state.views.len())).usage(buffer_usage::UNIFORM);
    upload.kind(PassKind::Taa).create_buffer(VIEWS, blocks).upload(VIEWS);
    state.upload = upload.id();
    for set in (0..=MAX_OWN).filter(|&set| moved[set]) {
        let size = match set {
            0 => Size::Surface,
            own => {
                let [width, height] = targets.shown(own);
                Size::Fixed { width, height }
            }
        };
        let mut pass = graph.add_pass(Pass::Temporal.name());
        pass.view(view_of(set)).kind(PassKind::Taa).work(PassWork::Compute);
        pass.create(RESOLVED, TextureDecl::new(PICTURE, size).history());
        pass.create(KEPT, TextureDecl::new(BESIDE, size).history());
        pass.uniform(VIEWS).sample(names::SCENE_COLOUR).sample(names::GBUFFER_VIEW_DEPTH).sample(names::GBUFFER_VELOCITY);
        pass.sample(RESOLVED).sample(KEPT).storage_write(RESOLVED).storage_write(KEPT);
        state.sets[set] = pass.id();
    }
}

/// A view's block (`View` of `shaders/temporal/resolve.wgsl`), but for whether the frame before's is its own and the turn.
/// `rects`: where its picture was drawn, and where it is shown; `previous`: [`seen_before`]'s; `jitter`: what this frame's picture is moved by.
fn words(
    lens: &Lens,
    [rect, shown]: [[u32; 4]; 2],
    previous: &[f32; 16],
    shift: [f32; 4],
    jitter: [f32; 2],
    exposure: f32,
) -> [u32; WORDS] {
    let (to_previous, _) = lens.to_previous(previous, shift);
    let depth_before = [3, 7, 11, 15].map(|at| to_previous[at]);
    // what is endlessly far, between two pictures that are moved by nothing
    let mut still = *lens;
    move_picture(&mut still.projection, jitter.map(|by| -by));
    let mut away = to_previous;
    move_picture(&mut away, jitter.map(|by| -by));
    let [across, down, left, top] = still.place(shown);
    let clip = |x: f32, y: f32, z: f32| [0, 1, 3].map(|row| away[row] * x + away[4 + row] * y + away[8 + row] * z);
    let sides = [rect[2], rect[3]].map(|side| side as f32);
    let mut out = [0; WORDS];
    let parts: [&[f32]; 12] = [
        &rect.map(|pixels| pixels as f32),
        &[0.5 * jitter[0] * sides[0], -0.5 * jitter[1] * sides[1], exposure, 0.0],
        &lens.place(rect),
        &depth_before,
        &clip(across, 0.0, 0.0),
        &[0.0],
        &clip(0.0, down, 0.0),
        &[0.0],
        &clip(left, top, 1.0),
        &[lens.far * NOTHING],
        &[0.0; 4],
        &shown.map(|pixels| pixels as f32),
    ];
    for (out, value) in out.iter_mut().zip(parts.into_iter().flatten()) {
        *out = value.to_bits();
    }
    out
}

/// Runs the passes of `run` that are this module's.
pub(super) fn execute<D: Device>(state: &mut TemporalState, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
    let sets = state.sets;
    // (the layout is made in the first frame that has views to resolve, though no pass of it runs before there are
    // pipelines: a graph leaves out what nothing reads)
    if state.views.is_empty() {
        return Status::Ok;
    }
    match resolve(state, sets, run, frame) {
        Ok(()) => Status::Ok,
        Err(_) => Status::Device,
    }
}

fn resolve<D: Device>(
    state: &mut TemporalState,
    sets: [PassId; 1 + MAX_OWN],
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> DeviceResult<()> {
    if state.layout.is_none() || state.epoch != frame.device.epoch() {
        attach(state, frame.device)?;
    }
    if run.has(state.upload) {
        // (24 bits of it: what a float holds, so that it stays under 1)
        let turn = (frame.frame.settings.frame.wrapping_mul(GOLDEN) >> 8) as f32 / (1 << 24) as f32;
        for (at, seen) in state.views.iter().enumerate() {
            let view = view_of(seen.now.set);
            let there = seen.goes_on && [RESOLVED, KEPT].iter().all(|name| frame.graph.history_valid_in(name, view));
            state.blocks[at * BLOCK_WORDS + GOES_ON] = f32::from(u8::from(there)).to_bits();
            state.blocks[at * BLOCK_WORDS + TURN] = turn.to_bits();
        }
        let blocks = frame.graph.targets(state.upload).and_then(|targets| targets.buffer(VIEWS));
        if let Some(blocks) = blocks {
            frame.device.buffer_write(blocks.id, 0, bytes_of(&state.blocks))?;
        }
    }
    if !sets.iter().any(|&pass| run.has(pass)) {
        return Ok(());
    }
    let encoder = frame.device.encoder_begin(LABEL)?;
    let mut done = Ok(());
    for (set, pass) in sets.into_iter().enumerate().filter(|&(_, pass)| run.has(pass)) {
        done = done.and_then(|()| resolve_set(state, frame, encoder, set, pass));
    }
    // submitted whatever happened: an encoder begun is ended
    let sent = frame.device.submit(encoder);
    done.and(sent)
}

/// Makes the layout and the sampler on `device`, a new generation.
fn attach<D: Device>(state: &mut TemporalState, device: &mut D) -> DeviceResult<()> {
    state.layout = None;
    let entry = |binding, ty| BindGroupLayoutEntry { binding, visibility: shader_stage::COMPUTE, ty };
    let sampled = |binding, sample| {
        entry(binding, BindingType::Texture { sample, dimension: TextureViewDimension::D2, multisampled: false })
    };
    let stored =
        |binding, format| entry(binding, BindingType::StorageTexture { format, dimension: TextureViewDimension::D2 });
    let texels = TextureSampleType::Float { filterable: false };
    let layout = device.bind_group_layout_create(&BindGroupLayoutDesc {
        label: "temporal/layout/scene",
        entries: &[
            block_entry(shader_stage::COMPUTE, WORDS),
            entry(1, BindingType::Sampler(SamplerBinding::Filtering)),
            sampled(2, TextureSampleType::Float { filterable: true }),
            sampled(3, texels),
            sampled(4, texels),
            sampled(5, TextureSampleType::Float { filterable: true }),
            sampled(6, TextureSampleType::Uint),
            stored(7, PICTURE),
            stored(8, BESIDE),
        ],
    })?;
    state.sampler = device.sampler_create(&SamplerDesc {
        label: "temporal/linear",
        address: [AddressMode::ClampToEdge; 3],
        mag: FilterMode::Linear,
        min: FilterMode::Linear,
        mip: FilterMode::Nearest,
        compare: None,
        lod_min: 0.0,
        lod_max: 0.0,
        anisotropy: 1,
    })?;
    state.layout = Some(layout);
    state.epoch = device.epoch();
    state.generation = if state.generation + 1 >= GENERATIONS { 1 } else { state.generation + 1 };
    Ok(())
}

/// Resolves set `set`'s views, each from the frame before's.
fn resolve_set<D: Device>(
    state: &mut TemporalState,
    frame: &mut CoreFrame<'_, D>,
    encoder: EncoderId,
    set: usize,
    pass: PassId,
) -> DeviceResult<()> {
    let (Some(layout), Some(targets)) = (state.layout, frame.graph.targets(pass)) else {
        return Ok(());
    };
    let read = [names::SCENE_COLOUR, names::GBUFFER_VIEW_DEPTH, names::GBUFFER_VELOCITY, RESOLVED, KEPT];
    let [Some(seen), Some(depth), Some(velocity), Some(before), Some(before_kept)] = read.map(|name| targets.read(name))
    else {
        return Ok(());
    };
    let (Some(blocks), Some(resolved), Some(kept)) =
        (targets.buffer(VIEWS), targets.bound(RESOLVED), targets.bound(KEPT))
    else {
        return Ok(());
    };
    let sampler =
        BindEntry { binding: 1, resource: BindingResource::Sampler(state.sampler), generation: state.epoch };
    let entries = [
        bind_block(blocks, WORDS),
        sampler,
        bind_texture(2, seen),
        bind_texture(3, depth),
        bind_texture(4, velocity),
        bind_texture(5, before),
        bind_texture(6, before_kept),
        bind_texture(7, resolved),
        bind_texture(8, kept),
    ];
    let group = frame.gpu.bind_group(frame.device, Label::new(Pass::Temporal.name(), "group", "scene"), layout, &entries)?;
    let pipelines = state.slots.map(|slot| match slot {
        NO_SLOT => None,
        slot => Some(frame.pipelines.resolve_compute(slot)).filter(|pipeline| !pipeline.is_null()),
    });
    state.commands.clear();
    for (at, view) in state.views.iter().enumerate().filter(|(_, view)| view.now.set == set) {
        let Some(pipeline) = pipelines[usize::from(!view.moves)] else {
            continue;
        };
        let [_, _, width, height] = view.now.rect;
        state.commands.extend([
            ComputeCommand::SetPipeline(pipeline),
            ComputeCommand::SetBindGroup { index: 0, group, offset_first: at as u32, offset_count: 1 },
            ComputeCommand::Dispatch { x: width.div_ceil(GROUP), y: height.div_ceil(GROUP), z: 1 },
        ]);
    }
    let timestamp = Some(timing_tag(frame.frame.settings.frame, pass_name::TEMPORAL));
    let desc = ComputePassDesc { label: LABEL, timestamp };
    compute_pass(frame.device, &mut frame.drawn, encoder, &desc, &state.commands, &state.offsets)
}

impl TemporalState {
    /// The graph's name of set `set`'s picture once its light is whole: what the tone map reads. After [`setup`].
    pub(super) fn output(&self, set: usize) -> &'static str {
        if self.sets[set] == PassId::NONE {
            names::SCENE_COLOUR
        } else {
            RESOLVED
        }
    }

    /// Whether a key is of the layout held now.
    fn is_current(&self, key: u32) -> bool {
        self.generation != 0 && keys::local(key) >> 1 == self.generation
    }

    pub(super) fn module_text(&self, key: u32, text: &mut String) -> bool {
        if self.is_current(key) {
            text.push_str(SOURCE);
        }
        self.is_current(key)
    }

    pub(super) fn label(&self, key: u32) -> Label<'_> {
        let view = if keys::local(key) & 1 == 0 { "resolve" } else { "copy" };
        Label::new(Pass::Temporal.name(), "pipeline", view)
    }

    pub(super) fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let layout = self.layout.filter(|_| self.is_current(key))?;
        let entry = ENTRIES[(keys::local(key) & 1) as usize];
        Some(make(&ComputePipelineDesc { label: "ignored", shader, entry, layouts: &[layout] }))
    }
}

#[cfg(test)]
mod tests {
    use super::super::kinds::screen_pass::times;
    use super::*;

    const RECT: [u32; 4] = [100, 20, 640, 360];

    fn lens(turn: f32, eye: [f32; 3], jitter: [f32; 2]) -> Lens {
        let (s, c) = (libm::sinf(turn), libm::cosf(turn));
        let view = [
            c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0,
            -(c * eye[0] - s * eye[2]), -eye[1], -(s * eye[0] + c * eye[2]), 1.0,
        ];
        let mut projection =
            [1.0, 0.0, 0.0, 0.0, 0.0, 16.0 / 9.0, 0.0, 0.0, 0.0, 0.0, 1.0001, 1.0, 0.0, 0.0, -0.1, 0.0];
        move_picture(&mut projection, jitter);
        Lens { view, projection, near: 0.1, far: 1000.0 }
    }

    /// The frame before's world to clip space as [`seen_before`] gives it, for a picture moved by `jitter` now.
    fn previous(before: &Lens, jitter: [f32; 2]) -> [f32; 16] {
        let mut clip = times(&before.projection, &before.view);
        move_picture(&mut clip, jitter);
        clip
    }

    fn floats(words: [u32; WORDS]) -> [f32; WORDS] {
        words.map(f32::from_bits)
    }

    /// Where the block says the frame before saw what is endlessly far at `pixel`, as the shader works it out.
    fn away(w: &[f32; WORDS], pixel: [f32; 2]) -> [f32; 2] {
        let [x, y, z] = [0, 1, 2].map(|k| w[16 + k] * pixel[0] + w[20 + k] * pixel[1] + w[24 + k]);
        [w[0] + (0.5 + 0.5 * x / z) * w[2], w[1] + (0.5 - 0.5 * y / z) * w[3]]
    }

    #[test]
    fn what_is_far_before_a_still_camera_is_where_it_was_however_the_picture_is_moved() {
        let jitter = [0.0011, -0.0023];
        let now = lens(0.3, [5.0, 2.0, -7.0], jitter);
        let w = floats(words(&now, [RECT; 2], &previous(&lens(0.3, [5.0, 2.0, -7.0], [0.0; 2]), jitter), [0.0; 4], jitter, 1.0));
        for pixel in [[100.5, 20.5], [420.0, 200.0], [739.5, 379.5]] {
            let was = away(&w, pixel);
            assert!((0..2).all(|k| (was[k] - pixel[k]).abs() < 2e-3), "{pixel:?}: {was:?}");
        }
        // the move in pixels, y down; the far plane, short of itself
        assert!((w[4] - 0.352).abs() < 1e-5 && (w[5] - 0.414).abs() < 1e-5, "{:?}", &w[4..6]);
        assert_eq!((w[6], w[7], w[27]), (1.0, 0.0, 999.0));
    }

    #[test]
    fn what_is_far_is_where_it_was_among_the_pixels_shown_too() {
        let jitter = [0.0011, -0.0023];
        let now = lens(0.3, [5.0, 2.0, -7.0], jitter);
        let shown = [150, 30, 960, 540];
        let clip = previous(&lens(0.3, [5.0, 2.0, -7.0], [0.0; 2]), jitter);
        let w = floats(words(&now, [RECT, shown], &clip, [0.0; 4], jitter, 1.0));
        assert_eq!((&w[..4], &w[32..]), (&RECT.map(|v| v as f32)[..], &shown.map(|v| v as f32)[..]));
        for pixel in [[150.5, 30.5], [630.0, 300.0], [1109.5, 569.5]] {
            let [x, y, z] = [0, 1, 2].map(|k| w[16 + k] * pixel[0] + w[20 + k] * pixel[1] + w[24 + k]);
            let was = [w[32] + (0.5 + 0.5 * x / z) * w[34], w[33] + (0.5 - 0.5 * y / z) * w[35]];
            assert!((0..2).all(|k| (was[k] - pixel[k]).abs() < 3e-3), "{pixel:?}: {was:?}");
        }
        // the move is in the pixels drawn
        assert!((w[4] - 0.352).abs() < 1e-5, "{}", w[4]);
    }

    #[test]
    fn what_is_far_goes_with_a_turn_and_stays_through_a_walk() {
        let jitter = [-0.0007, 0.001];
        let now = lens(0.0, [0.0; 3], jitter);
        // a turn of 0.01 to the left since (its z goes to x): the middle was seen a hundredth of half the width away
        let turned = floats(words(&now, [RECT; 2], &previous(&lens(0.01, [0.0; 3], [0.0; 2]), jitter), [0.0; 4], jitter, 1.0));
        let was = away(&turned, [420.0, 200.0]);
        assert!(((was[0] - 420.0).abs() - 3.2).abs() < 0.01 && (was[1] - 200.0).abs() < 1e-3, "{was:?}");
        let walked = floats(words(&now, [RECT; 2], &previous(&lens(0.0, [3.0, 0.0, -2.0], [0.0; 2]), jitter), [0.0; 4], jitter, 1.0));
        let was = away(&walked, [300.0, 90.0]);
        assert!((was[0] - 300.0).abs() < 2e-3 && (was[1] - 90.0).abs() < 2e-3, "{was:?}");
        // and a point ten metres ahead of an eye that was two metres behind was twelve deep
        let deep = walked[12] * 0.5 + walked[13] * -0.25 + walked[14] * 10.0 + walked[15];
        assert!((deep - 12.0).abs() < 1e-4, "{deep}");
    }
}
