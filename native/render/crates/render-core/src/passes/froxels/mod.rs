//! Volumetric fog (CM4, task D12a; Wronski 2014, Hillaire 2015, Unreal's `VolumetricFog.cpp`): each view's froxels,
//! from what the fog is made of and every light that reaches it to the light scattered to the camera and what is let
//! through, up to any depth: `graph::names::FROXELS`, which a lit surface reads through the lighting's group
//! (`shaders/lighting/volumes.wgsl`). The kernels are `shaders/fog/`'s.
//!
//! **A frame**, for each target set a lit view draws in:
//!
//! | Pass | What it writes |
//! |---|---|
//! | `fog` (one a frame) | the views' blocks ([`look`]) and what the grids are filled with ([`media`]) |
//! | `fogScatter` | a froxel's medium and the light it scatters: media and light in one kernel, group 3 the lighting's |
//! | `fogRemember` | that blended into the frame before's (`Fog.temporal`; without it there is no such pass) |
//! | `fogWalk` | the walk from the camera through every column: [`names::FROXELS`] |
//!
//! **The views of one picture share its volumes**, side by side ([`grid::fit`]), for they are lit through one group.
//!
//! **What the frame before knew** is a volume of a target set. A view does without it when the volume is not there (the
//! first frame, a resize, another device) or is of another picture or another grid ([`look::Before`]: a cut, a lens, a
//! rectangle, a tier, the fog's distance).
//!
//! **The place in the frame.** The passes are the colour pass's ([`plan`] and [`declare`] stand about
//! `lighting::setup`): they run after the lights' records and the shadow maps they read, and before the first surface
//! that is lit. Until the pipelines are ready a view has no froxels, and its row says so.
//!
//! **The key** (`keys::Pass::VolumetricFog`'s range): `local = generation << 2 | which`.

pub(in crate::passes) mod grid;
mod look;
mod media;
mod particles;

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::fog_flags;
use render_abi::{Capacities, Status, View};
use render_device::{
    buffer_usage, shader_stage, AddressMode, BindGroupId, BindGroupLayoutDesc, BindGroupLayoutEntry,
    BindGroupLayoutId, BindingResource, BindingType, ComputeCommand, ComputePassDesc, ComputePipelineDesc, Device,
    DeviceError, DeviceResult, EncoderId, FilterMode, SamplerBinding, SamplerDesc, SamplerId, ShaderId, TextureFormat,
    TextureSampleType, TextureViewDimension,
};
use render_shader::fog::{compose, Module};

pub use particles::Particle;

use super::kinds::screen_pass::{bind_block, bind_texture, block_entry, view_of, Kept, Lens};
use super::kinds::Run;
use super::lighting::{self, LightingState};
use super::many_lights::{self, Air, ManyLights};
use super::scene::{bytes_of, fill, room, OwnTargets, ViewDraws, MAX_OWN, UNIFORM_STRIDE};
use super::virtual_shadows;
use super::{compute_pass, timing_tag, CoreFrame};
use crate::gpu::{BindEntry, Label, PooledBuffer};
use crate::graph::{names, Access, BufferDecl, GraphState, PassId, PassKind, PassWork, Subresource, TextureDecl};
use crate::lights::fog_values;
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, Pipelines, NO_SLOT};
use crate::FrameContext;

use grid::Grid;
use look::{Before, Look, MANY_ACROSS, REMEMBERS, VIEW_WORDS};
use media::Media;
use particles::Seen;

/// The graph's names of what the passes make: the views' blocks, what the grids are filled with, the light a froxel
/// scatters now, and over the frames.
const VIEWS: &str = "fog.views";
const MEDIA: &str = "fog.media";
const SCATTERED: &str = "fog.scattered";
const REMEMBERED: &str = "fog.remembered";

/// The textures a target set's fog is made with (each [`REMEMBERED`] is two).
pub(super) const SET_TEXTURES: usize = 4;

/// Which pipeline a key names; the graph passes and the device passes' labels stand in the same order.
const SCATTER: usize = 0;
const REMEMBER: usize = 1;
const WALK: usize = 2;
const PIPELINES: usize = 3;
const WHICH_BITS: u32 = 2;
const GENERATIONS: u32 = 1 << (keys::LOCAL_BITS - WHICH_BITS);
const UPLOAD_PASS: &str = "fog";
const PASS_NAMES: [&str; PIPELINES] = ["fogScatter", "fogRemember", "fogWalk"];
const ENTRIES: [&str; PIPELINES] = ["scatter", "remember", "walk"];
const LABELS: [&str; PIPELINES] = [
    "volumetricFog/compute/scatter",
    "volumetricFog/compute/remember",
    "volumetricFog/compute/walk",
];
/// The froxels a kernel's workgroup covers each way.
const GROUPS: [[u32; 3]; PIPELINES] = [[4, 4, 4], [4, 4, 4], [8, 8, u32::MAX]];
/// The name the passes' GPU time is under (`PassTime.pass_name`).
const PASS_NAME: u32 = render_abi::tables::pass_name::VOLUMETRIC_FOG;

/// [`SCATTER`]'s binding of the many lights' volume, after the virtual shadow maps' pools and page table.
const MANY_VOLUME: u32 = 4;

/// The bytes from a view's block to the next, and how many of the shared offsets' strides that is.
const BLOCK_STRIDE: usize = (VIEW_WORDS * 4).next_multiple_of(UNIFORM_STRIDE as usize);
const BLOCK_OFFSETS: u32 = (BLOCK_STRIDE / UNIFORM_STRIDE as usize) as u32;

/// Whether the frame's World has volumetric fog, and the tier draws it.
pub(super) fn asked(frame: &FrameContext) -> bool {
    frame.settings.fog_flags & fog_flags::VOLUMETRIC != 0
}

/// The graph passes [`plan`] and [`declare`] add at most in a frame with `sets` own target sets.
pub(super) fn passes_wanted(frame: &FrameContext, sets: usize) -> usize {
    if asked(frame) {
        1 + PIPELINES * (1 + sets)
    } else {
        0
    }
}

/// A lit view of the frame.
#[derive(Clone, Copy, Debug)]
struct Planned {
    /// Its row in the view table.
    view: u32,
    set: usize,
    grid: Grid,
    words: [u32; VIEW_WORDS],
    goes_on: bool,
}

/// What the kernels are bound by.
#[derive(Clone, Copy, Debug)]
struct Layouts {
    /// Group 0: a view's block. Group 2: the volume that is written.
    view: BindGroupLayoutId,
    written: BindGroupLayoutId,
    /// Group 1 of each kernel: `media` and the many lights' volume; the frame's scattering, the frame before's and their sampler; a volume.
    read: [BindGroupLayoutId; PIPELINES],
}

/// Volumetric fog's state across frames.
#[derive(Debug)]
pub(super) struct FroxelsState {
    /// The epoch of the device the layouts are of, 0 before the first, and how many were made (the key's generation).
    epoch: u32,
    generation: u32,
    layouts: Option<Layouts>,
    sampler: SamplerId,
    slots: [u32; PIPELINES],
    upload: PassId,
    /// Each target set's passes this frame, by pipeline, and the size of its volumes.
    sets: [[PassId; PIPELINES]; 1 + MAX_OWN],
    volumes: [[u32; 3]; 1 + MAX_OWN],
    /// The lit views, in the scene pass's order.
    planned: Vec<Planned>,
    /// `lighting.froxels` of each planned view; none in a frame that draws no froxels.
    rows: Vec<[f32; 4]>,
    before: Vec<Before>,
    now: Vec<Before>,
    media: Media,
    blocks: Vec<u32>,
    dispatches: Vec<ComputeCommand>,
    /// `i × UNIFORM_STRIDE` at index `i`.
    offsets: Vec<u32>,
}

impl Default for FroxelsState {
    fn default() -> Self {
        FroxelsState {
            epoch: 0,
            generation: 0,
            layouts: None,
            sampler: SamplerId::NULL,
            slots: [NO_SLOT; PIPELINES],
            upload: PassId::NONE,
            sets: [[PassId::NONE; PIPELINES]; 1 + MAX_OWN],
            volumes: [[0; 3]; 1 + MAX_OWN],
            planned: Vec::new(),
            rows: Vec::new(),
            before: Vec::new(),
            now: Vec::new(),
            media: Media::default(),
            blocks: Vec::new(),
            dispatches: Vec::new(),
            offsets: Vec::new(),
        }
    }
}

/// Grows the lists to `capacities`. The only place the module allocates, but for particles it had no room for yet.
pub(super) fn reserve(state: &mut FroxelsState, capacities: &Capacities) -> Status {
    let views = capacities.views.max(1) as usize;
    let offsets = views * BLOCK_OFFSETS.max(lighting::ROW_OFFSETS) as usize;
    let first = state.offsets.len();
    if !(room(&mut state.planned, views)
        && room(&mut state.rows, views)
        && room(&mut state.before, views)
        && room(&mut state.now, views)
        && state.media.reserve(capacities)
        && room(&mut state.blocks, views * BLOCK_STRIDE / 4)
        // a pipeline and what is written, then for a view its groups and its dispatch
        && room(&mut state.dispatches, 2 + 4 * views)
        && fill(&mut state.offsets, offsets, 0))
    {
        return Status::MemoryRefused;
    }
    for (at, offset) in state.offsets.iter_mut().enumerate().skip(first) {
        *offset = at as u32 * UNIFORM_STRIDE;
    }
    Status::Ok
}

/// Works out the fog of the frame's lit views (`views`, in the scene pass's order, drawing where `targets` says) and
/// declares the pass that sends it; [`rows`] then says where each view's froxels are. `particles`: the World's fog
/// particles. Allocates nothing.
pub(super) fn plan(
    state: &mut FroxelsState,
    views: &[ViewDraws],
    targets: &OwnTargets,
    particles: &[Particle],
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.upload = PassId::NONE;
    state.sets = [[PassId::NONE; PIPELINES]; 1 + MAX_OWN];
    state.planned.clear();
    state.rows.clear();
    core::mem::swap(&mut state.before, &mut state.now);
    state.now.clear();
    if !asked(frame) || views.is_empty() || graph.surface_size().contains(&0) {
        return;
    }
    let settings = &frame.settings;
    let fog = fog_values(settings);
    let rect = |view: &ViewDraws| match targets.of(view.view) {
        0 => view.rect,
        own => {
            let [width, height] = targets.size(own);
            [0, 0, width, height]
        }
    };
    state.media.begin(frame);
    let table = frame.scene.views();
    // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
    let (ids, previous, shifts) = unsafe {
        (
            table.column(View::view_id),
            table.column(View::prev_view_projection),
            table.column(View::origin_shift),
        )
    };
    let quality = grid::quality(settings.fog_grid);
    let mut fits = [grid::Fit::default(); 1 + MAX_OWN];
    for (set, fit) in fits.iter_mut().enumerate().take(1 + targets.count()) {
        let of_set = views.iter().filter(|view| targets.of(view.view) == set);
        *fit = grid::fit(of_set.map(rect).map(|[_, _, width, height]| [width, height]), quality);
        state.volumes[set] = fit.volume;
    }
    let mut columns = [0; 1 + MAX_OWN];
    for view in views.iter().take(state.planned.capacity()) {
        let (set, row, rect) = (targets.of(view.view), view.view as usize, rect(view));
        // A probe's face has none, and its analytic fog begins at its eye: a face is one frame, seen from nowhere before,
        // so it would keep the noise of a single place a froxel in every reflection.
        if targets.is_face(set) {
            state.rows.push([0.0; 4]);
            continue;
        }
        let lens = Lens::of(frame, row);
        let grid = Grid::of([rect[2], rect[3]], fits[set], columns[set]);
        columns[set] += grid.size[0];
        let now = Before {
            seen: Kept { id: ids[row], set, rect, eye: lens.eye(), projection: lens.projection },
            grid,
            slicing: grid::slicing(grid.size[2], lens.near, lens.far, fog.volumetric[0]),
        };
        let shift = shifts[row];
        let [start, scale, end] = now.slicing;
        let seen = Seen {
            lens: &lens,
            range: [start, end],
            across: [rect[2], rect[3]].map(|side| side as f32 / grid.pixels as f32),
        };
        let look = Look {
            settings,
            fog: &fog,
            lens: &lens,
            now: &now,
            previous: &previous[row],
            shift,
            media: state.media.view(frame, view.view, particles, seen),
        };
        state.planned.push(Planned {
            view: view.view,
            set,
            grid,
            words: look.words(),
            goes_on: state.before.iter().any(|before| before.goes_on(&now, shift)),
        });
        state.now.push(now);
        state.rows.push([start, scale, end, (grid.first * 256 + grid.pixels) as f32]);
    }
    if state.planned.is_empty() {
        state.rows.clear();
        return;
    }
    // Persistent, so the pass is a root of the graph: it runs, and makes the layouts, before there is a reader.
    let blocks = (state.planned.len() * BLOCK_STRIDE).next_power_of_two() as u64;
    let media = (state.media.words().len() * 4).next_power_of_two() as u64;
    let mut upload = graph.add_pass(UPLOAD_PASS);
    upload.kind(PassKind::Volumetric);
    upload.create_buffer(VIEWS, BufferDecl::new(blocks).usage(buffer_usage::UNIFORM).persistent()).upload(VIEWS);
    upload.create_buffer(MEDIA, BufferDecl::new(media).usage(buffer_usage::STORAGE).persistent()).upload(MEDIA);
    state.upload = upload.id();
    if !ready(state, frame, pipelines) {
        // no fog of this frame's for the next to go on from, nor for a surface to read
        state.now.clear();
        state.rows.clear();
    }
}

/// Where each lit view's froxels are, by its place in the plan: `lighting.froxels` (`shaders/lighting/volumes.wgsl`).
/// None in a frame without, and one that ends at 0 for a view without.
pub(super) fn rows(state: &FroxelsState) -> &[[f32; 4]] {
    &state.rows
}

/// The fog of each view whose froxels the frame makes, for the many lights to light it.
pub(super) fn air(state: &FroxelsState) -> impl Iterator<Item = Air> + '_ {
    // (none in a frame that makes none; a face has a row here and is not planned)
    let made = !state.rows.is_empty();
    state.planned.iter().zip(&state.now).filter(move |_| made).map(|(planned, now)| Air {
        view: planned.view,
        grid: planned.grid.size,
        range: [now.slicing[0], now.slicing[2]],
    })
}

/// Whether the frames of the World's fog are blended.
fn blended(frame: &FrameContext) -> bool {
    frame.settings.fog_flags & fog_flags::TEMPORAL != 0
}

/// Asks for the frame's pipelines; whether all of them are ready.
fn ready(state: &mut FroxelsState, frame: &FrameContext, pipelines: &mut Pipelines) -> bool {
    state.slots = [NO_SLOT; PIPELINES];
    if state.layouts.is_none() || state.epoch != frame.device_epoch {
        return false;
    }
    let mut all = true;
    for (which, slot) in state.slots.iter_mut().enumerate() {
        if which == REMEMBER && !blended(frame) {
            continue;
        }
        if let Some(key) = keys::key(Pass::VolumetricFog, state.generation << WHICH_BITS | which as u32) {
            *slot = pipelines.request_on(key, NO_SLOT, state.epoch);
        }
        all &= pipelines.state(*slot) == Some(KeyState::Ready);
    }
    all
}

/// Declares the passes of the frame's fog, after the lights' and the shadow maps' and before the first pass that reads
/// [`names::FROXELS`]. `many`: the many lights, whose volumes of the frame are declared.
pub(super) fn declare(state: &mut FroxelsState, many: &ManyLights, graph: &mut GraphState, frame: &FrameContext) {
    if state.rows.is_empty() {
        return;
    }
    for set in 0..=MAX_OWN {
        if !state.planned.iter().any(|planned| planned.set == set) {
            continue;
        }
        let view = view_of(set);
        let [columns, rows, slices] = state.volumes[set];
        let volume = TextureDecl::fixed(TextureFormat::Rgba16Float, columns, rows).volume(slices);
        // what lights a surface lights the fog; asked before the fog itself is made, which the fog does not read
        let made = lighting::made(graph, view, lighting::Pages::Apart);
        let paged = graph.created(virtual_shadows::RECEIVERS);
        let mut scatter = graph.add_pass(PASS_NAMES[SCATTER]);
        scatter.view(view).kind(PassKind::Volumetric).work(PassWork::Compute);
        scatter.create(SCATTERED, volume);
        scatter.uniform(VIEWS).storage_read(MEDIA);
        lighting::declare(&mut scatter, made);
        if paged {
            for pool in virtual_shadows::POOLS {
                scatter.sample_at(pool, lighting::LAYERS);
            }
            scatter.storage_read(virtual_shadows::PAGE_TABLE);
        }
        for planned in state.planned.iter().filter(|planned| planned.set == set) {
            if let Some(view) = many_lights::volume_planned(many, planned.view) {
                scatter.access_view(many_lights::VOLUME, view, Access::Sampled, Subresource::WHOLE);
            }
        }
        scatter.storage_write(SCATTERED);
        state.sets[set][SCATTER] = scatter.id();

        let mut walked = SCATTERED;
        if blended(frame) {
            let mut remember = graph.add_pass(PASS_NAMES[REMEMBER]);
            remember.view(view).kind(PassKind::Volumetric).work(PassWork::Compute);
            remember.create(REMEMBERED, volume.history());
            remember.uniform(VIEWS).sample(SCATTERED).sample(REMEMBERED).storage_write(REMEMBERED);
            state.sets[set][REMEMBER] = remember.id();
            walked = REMEMBERED;
        }

        let mut walk = graph.add_pass(PASS_NAMES[WALK]);
        walk.view(view).kind(PassKind::Volumetric).work(PassWork::Compute);
        walk.create(names::FROXELS, volume);
        walk.uniform(VIEWS).sample(walked).storage_write(names::FROXELS);
        state.sets[set][WALK] = walk.id();
    }
}

/// Performs the passes of `run` that are the fog's, after `lighting::execute`: the lists it reads are written.
pub(super) fn execute<D: Device>(
    state: &mut FroxelsState,
    (lights, many): (&mut LightingState, &ManyLights),
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    let sets = state.sets;
    if !run.has(state.upload) && !sets.iter().flatten().any(|&pass| run.has(pass)) {
        return Status::Ok;
    }
    // group 3 is the lighting's
    if lighting::attach(lights, frame) != Status::Ok || draw(state, (lights, many), run, frame).is_err() {
        return Status::Device;
    }
    Status::Ok
}

fn draw<D: Device>(
    state: &mut FroxelsState,
    (lights, many): (&mut LightingState, &ManyLights),
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> DeviceResult<()> {
    if run.has(state.upload) {
        if state.layouts.is_none() || state.epoch != frame.device.epoch() {
            attach(state, frame.device)?;
        }
        write(state, frame)?;
    }
    let sets = state.sets;
    if !sets.iter().flatten().any(|&pass| run.has(pass)) {
        return Ok(());
    }
    let encoder = frame.device.encoder_begin(LABELS[SCATTER])?;
    let mut drawn = Ok(());
    for (set, passes) in sets.iter().enumerate() {
        for (which, &pass) in passes.iter().enumerate() {
            if run.has(pass) {
                drawn = drawn.and_then(|()| dispatch(state, (lights, many), frame, encoder, (set, which)));
            }
        }
    }
    // submitted whatever happened: an encoder begun is ended
    let sent = frame.device.submit(encoder);
    drawn.and(sent)
}

/// Makes the layouts and the sampler on `device`, a new generation.
fn attach<D: Device>(state: &mut FroxelsState, device: &mut D) -> DeviceResult<()> {
    state.layouts = None;
    let entry = |binding, ty| BindGroupLayoutEntry { binding, visibility: shader_stage::COMPUTE, ty };
    let filtered = |binding, dimension| {
        let sample = TextureSampleType::Float { filterable: true };
        entry(binding, BindingType::Texture { sample, dimension, multisampled: false })
    };
    let pool = |binding| {
        let (sample, dimension) = (TextureSampleType::Depth, TextureViewDimension::D2Array);
        entry(binding, BindingType::Texture { sample, dimension, multisampled: false })
    };
    let volume = |binding| filtered(binding, TextureViewDimension::D3);
    let mut make = |label: &str, entries: &[BindGroupLayoutEntry]| {
        device.bind_group_layout_create(&BindGroupLayoutDesc { label, entries })
    };
    let layouts = Layouts {
        view: make("volumetricFog/layout/view", &[block_entry(shader_stage::COMPUTE, VIEW_WORDS)])?,
        written: make(
            "volumetricFog/layout/written",
            &[entry(
                0,
                BindingType::StorageTexture {
                    format: TextureFormat::Rgba16Float,
                    dimension: TextureViewDimension::D3,
                },
            )],
        )?,
        read: [
            make(
                "volumetricFog/layout/media",
                &[
                    entry(0, BindingType::StorageBuffer { read_only: true, dynamic_offset: false, min_size: 0 }),
                    pool(1),
                    pool(2),
                    entry(3, BindingType::StorageBuffer { read_only: true, dynamic_offset: false, min_size: 0 }),
                    filtered(MANY_VOLUME, TextureViewDimension::D2),
                ],
            )?,
            make(
                "volumetricFog/layout/remember",
                &[volume(0), volume(1), entry(2, BindingType::Sampler(SamplerBinding::Filtering))],
            )?,
            make("volumetricFog/layout/walk", &[volume(0)])?,
        ],
    };
    state.sampler = device.sampler_create(&SamplerDesc {
        label: "volumetricFog/linear",
        address: [AddressMode::ClampToEdge; 3],
        mag: FilterMode::Linear,
        min: FilterMode::Linear,
        mip: FilterMode::Nearest,
        compare: None,
        lod_min: 0.0,
        lod_max: 0.0,
        anisotropy: 1,
    })?;
    state.layouts = Some(layouts);
    state.epoch = device.epoch();
    state.generation = if state.generation + 1 >= GENERATIONS { 1 } else { state.generation + 1 };
    Ok(())
}

/// Writes the views' blocks, each with whether the frame before is its own, and what the grids are filled with.
fn write<D: Device>(state: &mut FroxelsState, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
    let targets = frame.graph.targets(state.upload);
    let [Some(views), Some(media)] = [VIEWS, MEDIA].map(|name| targets.as_ref()?.buffer(name)) else {
        return Ok(());
    };
    state.blocks.clear();
    for planned in &mut state.planned {
        let there = frame.graph.history_valid_in(REMEMBERED, view_of(planned.set));
        planned.words[REMEMBERS] = f32::from(u8::from(planned.goes_on && there)).to_bits();
        let end = state.blocks.len() + BLOCK_STRIDE / 4;
        state.blocks.extend_from_slice(&planned.words);
        state.blocks.resize(end, 0);
    }
    frame.device.buffer_write(views.id, 0, bytes_of(&state.blocks))?;
    frame.device.buffer_write(media.id, 0, bytes_of(state.media.words()))
}

/// Pass `which` of set `set`: a dispatch for each of its views.
fn dispatch<D: Device>(
    state: &mut FroxelsState,
    (lights, many): (&mut LightingState, &ManyLights),
    frame: &mut CoreFrame<'_, D>,
    encoder: EncoderId,
    (set, which): (usize, usize),
) -> DeviceResult<()> {
    let pass = state.sets[set][which];
    let Some(layouts) = state.layouts else {
        return Ok(());
    };
    // (the lighting's group borrows the frame: it is made first)
    let (lighting, no_volume) = if which == SCATTER {
        let group = lighting::group(lights, frame, pass).ok_or(DeviceError::BadDescriptor)?;
        // (a 2D texture that is always there: a view without a volume samples none)
        (Some(group), lights.table(frame.device.epoch()))
    } else {
        (None, None)
    };
    let Some(targets) = frame.graph.targets(pass) else {
        return Ok(());
    };
    let written = [names::FROXELS, REMEMBERED, SCATTERED].into_iter().find_map(|name| targets.bound(name));
    let (Some(views), Some(written)) = (targets.buffer(VIEWS), written) else {
        return Ok(());
    };
    let nothing = BindEntry { binding: 0, resource: BindingResource::Sampler(state.sampler), generation: state.epoch };
    let mut read = [nothing; 5];
    let count = match which {
        SCATTER => {
            let (Some(media), Some((far, zeros))) = (targets.buffer(MEDIA), lighting::stand_ins(lights)) else {
                return Ok(());
            };
            let Some(no_volume) = no_volume else {
                return Ok(());
            };
            // the virtual shadow maps' pools and page table, beside the maps of the lights that have their own
            for (at, pool) in virtual_shadows::POOLS.into_iter().enumerate() {
                read[1 + at] = bind_texture(1 + at as u32, targets.read(pool).unwrap_or(far));
            }
            let table = targets.buffer(virtual_shadows::PAGE_TABLE).unwrap_or(zeros);
            let records = |binding, buffer: PooledBuffer| BindEntry {
                binding,
                resource: BindingResource::Buffer { buffer: buffer.id, offset: 0, size: 0 },
                generation: buffer.generation,
            };
            (read[0], read[3]) = (records(0, media), records(3, table));
            read[4] = bind_texture(MANY_VOLUME, no_volume);
            5
        }
        REMEMBER => {
            let [Some(now), Some(before)] = [SCATTERED, REMEMBERED].map(|name| targets.read(name)) else {
                return Ok(());
            };
            read[..3].copy_from_slice(&[bind_texture(0, now), bind_texture(1, before), BindEntry { binding: 2, ..nothing }]);
            3
        }
        _ => {
            let Some(fog) = [REMEMBERED, SCATTERED].into_iter().find_map(|name| targets.read(name)) else {
                return Ok(());
            };
            read[0] = bind_texture(0, fog);
            1
        }
    };
    let mut group = |view, layout, entries: &[BindEntry]| -> DeviceResult<BindGroupId> {
        frame.gpu.bind_group(frame.device, Label::new(Pass::VolumetricFog.name(), "group", view), layout, entries)
    };
    let of_view = group("view", layouts.view, &[bind_block(views, VIEW_WORDS)])?;
    let of_kernel = group(ENTRIES[which], layouts.read[which], &read[..count])?;
    let output = group("written", layouts.written, &[bind_texture(0, written)])?;
    // the many lights' volume of each view that has one now, and the word that says so
    let mut lit = [None; many_lights::VIEWS];
    if which == SCATTER {
        let volumes = state.planned.iter().enumerate().filter(|(_, planned)| planned.set == set).filter_map(|(at, planned)| {
            let (view, froxels) = many_lights::volume_of(many, planned.view)?;
            let read = targets.reads.iter().find(|read| read.name == many_lights::VOLUME && read.view == view)?;
            // (below 0: its froxels cover two of the fog's columns and rows)
            let across = froxels.across as f32;
            Some((at, if froxels.covers == 1 { across } else { -across }, read.texture))
        });
        for (out, (at, across, texture)) in lit.iter_mut().zip(volumes) {
            read[4] = bind_texture(MANY_VOLUME, texture);
            *out = Some((at, group("lit", layouts.read[which], &read[..count])?, across));
        }
    }
    let pipeline = frame.pipelines.resolve_compute(state.slots[which]);
    if pipeline.is_null() {
        return Ok(());
    }
    for (at, _, across) in lit.iter().flatten() {
        let word = (at * BLOCK_STRIDE + MANY_ACROSS * 4) as u64;
        frame.device.buffer_write(views.id, word, &across.to_le_bytes())?;
    }
    let commands = &mut state.dispatches;
    commands.clear();
    commands.push(ComputeCommand::SetPipeline(pipeline));
    let whole = |index, group| ComputeCommand::SetBindGroup { index, group, offset_first: 0, offset_count: 0 };
    commands.push(whole(2, output));
    let mut bound = None;
    for (at, planned) in state.planned.iter().enumerate().filter(|(_, planned)| planned.set == set) {
        commands.push(ComputeCommand::SetBindGroup {
            index: 0,
            group: of_view,
            offset_first: at as u32 * BLOCK_OFFSETS,
            offset_count: 1,
        });
        let read = lit.iter().flatten().find(|lit| lit.0 == at).map_or(of_kernel, |lit| lit.1);
        if bound.replace(read) != Some(read) {
            commands.push(whole(1, read));
        }
        if let Some(group) = lighting {
            commands.push(ComputeCommand::SetBindGroup {
                index: 3,
                group,
                offset_first: lighting::offset_index(at),
                offset_count: 1,
            });
        }
        let [x, y, z] = core::array::from_fn(|axis| planned.grid.size[axis].div_ceil(GROUPS[which][axis]));
        commands.push(ComputeCommand::Dispatch { x, y, z });
    }
    let timestamp = Some(timing_tag(frame.frame.settings.frame, PASS_NAME));
    let desc = ComputePassDesc { label: LABELS[which], timestamp };
    compute_pass(frame.device, &mut frame.drawn, encoder, &desc, &state.dispatches, &state.offsets)
}

impl FroxelsState {
    /// A key's which, when it is of the layouts held now.
    fn which(&self, key: u32) -> Option<usize> {
        let local = keys::local(key);
        let which = (local & ((1 << WHICH_BITS) - 1)) as usize;
        (self.generation != 0 && local >> WHICH_BITS == self.generation && which < PIPELINES).then_some(which)
    }

    pub(super) fn module_key(&self, key: u32) -> u64 {
        // the last two are entry points of one module
        u64::from(keys::local(key) & ((1 << WHICH_BITS) - 1) != SCATTER as u32)
    }

    pub(super) fn module_text(&self, key: u32, text: &mut String) -> bool {
        let Some(which) = self.which(key) else {
            return false;
        };
        let module = if which == SCATTER { Module::Scatter } else { Module::Walk };
        match compose(module) {
            Ok(composed) => {
                text.push_str(composed.text());
                true
            }
            Err(_) => false,
        }
    }

    pub(super) fn label(&self, key: u32) -> Label<'_> {
        Label::new(Pass::VolumetricFog.name(), "pipeline", self.which(key).map_or("none", |which| ENTRIES[which]))
    }

    /// A key's kernel, `lighting` the layout of group 3.
    pub(super) fn describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        lighting: BindGroupLayoutId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        let (which, layouts) = (self.which(key)?, self.layouts?);
        let groups = [layouts.view, layouts.read[which], layouts.written, lighting];
        let count = if which == SCATTER { 4 } else { 3 };
        Some(make(&ComputePipelineDesc {
            label: "ignored",
            shader,
            entry: ENTRIES[which],
            layouts: &groups[..count],
        }))
    }
}
