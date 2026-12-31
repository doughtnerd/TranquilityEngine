//! Planar reflections (CM4, task D13c; ADR 0785): what a mirror shows, drawn by the frame's own passes from the mirrored
//! camera, and put on the surfaces that lie in the mirror's plane.
//!
//! # A frame of it
//!
//! **The host** (`src/engine/render/core/frame/planarRows.ts`) decides which mirrors are drawn: for each a view of kind
//! `VIEW_KIND_TEXTURE`, whose camera is the viewing one mirrored in the plane with its near plane on it, and its geometry
//! pass, whose `target_slot` is the row of the probe that leads (coplanar mirrors share a picture), whose `target_layer`
//! is the picture it is drawn into, of [`PICTURES_MOST`], in the place of whatever that one held, and whose
//! `source_layer` says for how many frames after this one the picture may be read. A surface never reads an older one.
//!
//! **The frame's passes** draw such a view as they draw a camera's, in a target set of its own size
//! ([`super::scene::own_sets`]): the lit World with its shadows, lights and probes, no tone map. Then, in the graph
//! ([`declare`]), after the mirrors' colour passes and before every other:
//!
//! 1. `planarFilter` copies each light into its [`Picture`], a texture kept across frames, and makes the blurred levels a
//!    rough surface reads.
//! 2. `planar`, one a target set some camera draws in: a triangle a picture and a view, in the pixels the picture's
//!    receivers cover. It writes the light a pixel mirrors and its weight into the layer `LightLayer::Planar` of
//!    `screen_light`, which the colour pass lays over the probes and the environment
//!    (`lighting/screen.wgsl`, `planar_reflection`).
//!
//! Every other target set has that layer cleared ([`setup`]): **a mirror's picture holds no planar reflections**, its own
//! or another's, and neither does a probe's face.
//!
//! **So the colour pass binds nothing for it**: `screen_light` is a texture its group has anyway. What this leaves out is
//! a surface that is blended over what is behind it, whose pixels the resolve has never seen: it keeps its probes and
//! the environment, as Unreal's translucency does outside its forward-shaded mode.
//!
//! # What a picture is of
//!
//! A probe's row (and its generation) and a camera (`ViewParams.owner`): two cameras never read each other's. A picture
//! kept from an earlier frame is read through the view it was drawn with, moved with the render origin. It goes when
//! nothing refers to its probe any more, when its camera is not in the frame, once it is too old to be read, and with
//! its device.
//!
//! The planar rows' columns that the generated table does not say, `layouts.md` ("Probes") does.

mod kernels;
mod record;

use alloc::vec::Vec;

use render_abi::tables::{pass_kind, probe_flags, probe_kind, Pass as PassRow};
use render_abi::{Capacities, Probe, Status, View, ViewParams};
use render_device::{
    texture_usage, Device, DeviceError, DeviceResult, PassCommand, RenderPassDesc, TextureFormat, TextureRegion,
    TextureRegionCopy,
};

use super::kinds::screen_pass::{block, draw_view, geometry_views, size_of, view_of, Lens, BLOCK_WORDS, VIEW_COMMANDS};
use super::kinds::{decals, Run};
use super::lighting::{light_pass, LightLayer};
use super::scene::{OwnTargets, ViewDraws, MAX_OWN, MIRROR_KIND, UNIFORM_STRIDE};
use super::{render_pass, CoreFrame};
use crate::gpu::{GpuContext, Label, PooledTexture, TextureSpec};
use crate::graph::{names, Access, GraphState, PassId, PassKind, PassWork, Subresource};
use crate::results::Results;
use crate::FrameContext;
use kernels::Kernels;
use record::{joined, levels, moved, scale, Mirror, Reader, Shown, RECEIVER_WORDS};

/// The pictures kept at most: Ultra's four for two cameras. Each is a texture of the GPU context's pool. Which mirrors
/// have one when there are more is the host's to decide and to say (`planarRows.ts`: the most seen).
pub(super) const PICTURES_MOST: usize = 8;
/// The graph passes a frame has of the mirrors at most: the filter, and a clear and a resolve a target set.
pub(super) const PASSES: usize = 1 + 2 * (1 + MAX_OWN);
/// A picture's format: the colour pass's, whose texels are copied.
const FORMAT: TextureFormat = TextureFormat::Rgba16Float;
/// The triangles a frame draws at most (a picture is one camera's, and a camera is one view), and the mirrors all its
/// views read together.
const DRAWS_MOST: usize = PICTURES_MOST;
const RECEIVERS_MOST: usize = 256;

const ON: u16 = probe_flags::LIVE | probe_flags::ENABLED;

/// What a mirror showed a camera when it was last drawn.
#[derive(Clone, Copy, Debug)]
struct Picture {
    /// The leading probe's row and its generation.
    row: u32,
    generation: u16,
    /// The camera it was drawn for (`ViewParams.owner`).
    camera: u32,
    texture: PooledTexture,
    size: [u32; 2],
    levels: u32,
    /// This frame's world to the clip space it was drawn in.
    into: [f32; 16],
    /// Its pixels a metre spans, a metre from its eye.
    scale: f32,
    /// Frames since it was drawn, and the most it may be read at.
    age: u32,
    keep: u32,
    /// The target set the frame draws it in anew.
    drawn: Option<usize>,
    /// Whether the levels under the first are of what it shows: not while their pipeline was being compiled.
    blurred: bool,
}

/// A triangle of a resolve.
#[derive(Clone, Copy, Debug)]
struct Draw {
    set: usize,
    picture: usize,
    /// The pixels of the set's targets it covers.
    rect: [u32; 4],
}

/// The mirrors across frames.
#[derive(Debug, Default)]
pub struct PlanarState {
    epoch: u32,
    kernels: Kernels,
    pictures: [Option<Picture>; PICTURES_MOST],
    /// The frame's triangles, their views' blocks, and the views' receivers.
    draws: Vec<Draw>,
    blocks: Vec<u32>,
    receivers: Vec<u32>,
    commands: Vec<PassCommand>,
    filter: PassId,
    /// Each target set's clear, and its resolve.
    clears: [PassId; 1 + MAX_OWN],
    sets: [PassId; 1 + MAX_OWN],
}

/// Grows the lists to what they hold at most: the only place the module allocates.
pub(super) fn reserve(state: &mut PlanarState, _capacities: &Capacities) -> Status {
    fn grow<T>(list: &mut Vec<T>, room: usize) -> bool {
        list.try_reserve(room.saturating_sub(list.len())).is_ok()
    }
    let grown = grow(&mut state.draws, DRAWS_MOST)
        && grow(&mut state.blocks, DRAWS_MOST * BLOCK_WORDS)
        && grow(&mut state.receivers, RECEIVERS_MOST * RECEIVER_WORDS)
        && grow(&mut state.commands, DRAWS_MOST * VIEW_COMMANDS + 1);
    if grown { Status::Ok } else { Status::MemoryRefused }
}

impl PlanarState {
    /// Whether `pass` is the mirrors'.
    pub(super) fn has(&self, pass: PassId) -> bool {
        pass != PassId::NONE && (self.filter == pass || self.clears.contains(&pass) || self.sets.contains(&pass))
    }

    /// Lets go of the pictures `gone` holds for.
    fn release(&mut self, gpu: &mut GpuContext, gone: impl Fn(&Picture) -> bool) {
        for slot in &mut self.pictures {
            if let Some(picture) = slot.take_if(|picture| gone(picture)) {
                gpu.texture_release(picture.texture);
            }
        }
    }
}

/// The planar probes' columns.
struct Rows<'a> {
    flags: &'a [u16],
    generation: &'a [u16],
    kind: &'a [u8],
    position: &'a [[f32; 4]],
    extent: &'a [[f32; 4]],
    rotation: &'a [[f32; 4]],
    depth: &'a [f32],
    intensity: &'a [f32],
    leader: &'a [u16],
    count: usize,
}

/// Gives `read` the planar probes' columns; `none` of a frame with no probe.
fn with_rows<R>(frame: &FrameContext, none: R, read: impl FnOnce(&Rows<'_>) -> R) -> R {
    let table = frame.scene.probes();
    let count = frame.scene.rows(Probe::DESC.id) as usize;
    if count == 0 {
        return none;
    }
    // SAFETY: inside `execute_frame`, after the plan that published the tables and before the next `frame_begin`: nothing
    // writes them meanwhile.
    let rows = unsafe {
        Rows {
            flags: table.column(Probe::flags),
            generation: table.column(Probe::gen),
            kind: table.column(Probe::kind),
            position: table.column(Probe::position),
            extent: table.column(Probe::extent),
            rotation: table.column(Probe::rotation),
            depth: table.column(Probe::blend_distance),
            intensity: table.column(Probe::intensity),
            leader: table.column(Probe::capture_slot),
            count,
        }
    };
    read(&rows)
}

impl Rows<'_> {
    /// The mirrors in the frame, each with the row that leads it.
    fn mirrors(&self) -> impl Iterator<Item = (usize, u32)> + '_ {
        (1..self.count)
            .filter(|&row| {
                self.flags[row] & ON == ON && self.kind[row] == probe_kind::PLANAR && self.leader[row] != 0
            })
            .map(|row| (row, u32::from(self.leader[row]) - 1))
    }

    fn mirror(&self, row: usize) -> Mirror {
        let [x, y, z, max_roughness] = self.position[row];
        let [width, height, _, rough] = self.extent[row];
        Mirror {
            centre: [x, y, z],
            rotation: self.rotation[row],
            half: [width, height],
            depth: self.depth[row],
            intensity: self.intensity[row],
            max_roughness,
            rough: rough != 0.0,
        }
    }
}

/// Whether the frame has a mirror some camera is given a picture of.
pub(super) fn asked(frame: &FrameContext) -> bool {
    with_rows(frame, false, |rows| rows.mirrors().next().is_some())
}

/// A mirror the frame draws, and the picture it is to be.
#[derive(Clone, Copy, Debug, Default)]
struct Drawn {
    row: u32,
    picture: usize,
    camera: u32,
    set: usize,
    view: usize,
    keep: u32,
}

/// The mirrors the frame draws in sets of their own, in its order.
fn views(frame: &FrameContext, scene: &[ViewDraws], targets: &OwnTargets, mut drawn: impl FnMut(Drawn)) {
    let rows = [PassRow::DESC.id, View::DESC.id, ViewParams::DESC.id].map(|table| frame.scene.rows(table) as usize);
    let (passes, view_params) = (frame.scene.passes(), frame.scene.view_params());
    if rows.contains(&0) {
        return;
    }
    // SAFETY: as in `with_rows`.
    let (kinds, of, leaders, pictures, keeps, owners) = unsafe {
        (
            passes.column(PassRow::kind),
            passes.column(PassRow::view),
            passes.column(PassRow::target_slot),
            passes.column(PassRow::target_layer),
            passes.column(PassRow::source_layer),
            view_params.column(ViewParams::owner),
        )
    };
    for pass in 0..usize::from(frame.settings.pass_count).min(kinds.len()) {
        let view = usize::from(of[pass]);
        let set = targets.of(view as u32);
        let planned = scene.iter().any(|draws| draws.view as usize == view && draws.geometry);
        if kinds[pass] == pass_kind::GEOMETRY && targets.is_mirror(set) && planned && view < owners.len() {
            let (row, keep) = (u32::from(leaders[pass]), u32::from(keeps[pass]));
            drawn(Drawn { row, picture: usize::from(pictures[pass]), camera: owners[view], set, view, keep });
        }
    }
}

/// Whether a camera of the frame is `camera`.
fn sees(frame: &FrameContext, camera: u32) -> bool {
    let rows = frame.scene.rows(View::DESC.id).min(frame.scene.rows(ViewParams::DESC.id)) as usize;
    if rows == 0 {
        return false;
    }
    let (views, view_params) = (frame.scene.views(), frame.scene.view_params());
    // SAFETY: as in `with_rows`.
    let (kinds, owners) = unsafe { (views.column(View::kind), view_params.column(ViewParams::owner)) };
    (0..usize::from(frame.settings.view_count).min(rows))
        .any(|view| kinds[view] != MIRROR_KIND && owners[view] == camera)
}

/// How far the render origin moved since the frame before.
fn shift(frame: &FrameContext) -> [f32; 4] {
    if frame.scene.rows(View::DESC.id) == 0 || frame.settings.view_count == 0 {
        return [0.0; 4];
    }
    // SAFETY: as in `with_rows`.
    unsafe { frame.scene.views().column(View::origin_shift)[0] }
}

/// Reads what the frame draws and what each camera reads of it, and declares the clear of every target set that reads
/// nothing or whose `screen_light` nothing has made yet, before the lighting is set up. `scene`: the frame's planned views.
pub(super) fn setup<D: Device>(
    state: &mut PlanarState,
    scene: &[ViewDraws],
    targets: &OwnTargets,
    graph: &mut GraphState,
    frame: &mut FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) {
    if state.epoch != device.epoch() {
        // (the pool forgot its textures with their device)
        state.epoch = device.epoch();
        state.pictures = [None; PICTURES_MOST];
    }
    state.filter = PassId::NONE;
    state.clears = [PassId::NONE; 1 + MAX_OWN];
    state.sets = [PassId::NONE; 1 + MAX_OWN];
    state.draws.clear();
    state.blocks.clear();
    state.receivers.clear();
    if !asked(frame) {
        state.release(gpu, |_| true);
        return;
    }
    let taken = with_rows(frame, Ok(()), |rows| take(state, rows, scene, targets, frame, gpu, device));
    match taken {
        Ok(()) => {}
        Err((row, error)) => say(&mut frame.results, gpu, row, "a mirror has no picture", error),
    }
    let sets = match state.kernels.ready(gpu, device) {
        Ok(true) => {
            let depth_error = Kernels::depth_error(device);
            with_rows(frame, 0, |rows| read(state, rows, targets, graph, frame, depth_error))
        }
        // (a draw waits for its pipeline, as every other: the surfaces show their probes meanwhile)
        Ok(false) => 0,
        Err(error) => {
            say(&mut frame.results, gpu, 0, "the mirrors show nothing", error);
            0
        }
    };
    let mut geometry = 0u32;
    geometry_views(frame, graph, targets, |seen| geometry |= 1 << seen.set);
    for set in (0..=targets.count()).filter(|set| geometry & 1 << set != 0) {
        // (the lights' rows name the layer where its texture is there: the resolve comes too late to make it)
        if sets & 1 << set != 0 && graph.created_in(names::SCREEN_LIGHT, view_of(set)) {
            continue;
        }
        let size = size_of(targets, set);
        // among the last of the terms' makers, not at the mirrors' own place, which is before the occlusion and the
        // contact shadows: one of them may have made the texture, and nothing writes it before its maker
        let kind = PassKind::ContactShadows;
        state.clears[set] = light_pass(graph, frame, "planar", kind, LightLayer::Planar, set, size).id();
    }
}

/// Says that `what` is so for what the device refused, once.
fn say(results: &mut Results, gpu: &mut GpuContext, row: u32, what: &str, error: DeviceError) {
    match gpu.take_refused() {
        _ if error == DeviceError::Lost => {}
        Some(refused) => results.push_refused("planar/mirror", row, format_args!("{what}: {refused}")),
        None => results.push_refused("planar/mirror", row, format_args!("{what}: the device said {error:?}")),
    }
}

/// Lets go of the pictures nothing reads any more, and makes room for those the frame draws. The last refusal, with the
/// row it is of.
fn take<D: Device>(
    state: &mut PlanarState,
    rows: &Rows<'_>,
    scene: &[ViewDraws],
    targets: &OwnTargets,
    frame: &FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) -> Result<(), (u32, DeviceError)> {
    let shift = shift(frame);
    for picture in state.pictures.iter_mut().flatten() {
        (picture.age, picture.drawn) = (picture.age.saturating_add(1), None);
        if shift[..3] != [0.0; 3] {
            picture.into = moved(&picture.into, shift);
        }
    }
    let again = |picture: &Picture| {
        let mut found = false;
        views(frame, scene, targets, |drawn| found |= (drawn.row, drawn.camera) == (picture.row, picture.camera));
        found
    };
    state.release(gpu, |picture| {
        let row = picture.row as usize;
        let held = row < rows.count
            && rows.generation[row] == picture.generation
            && rows.mirrors().any(|(_, leader)| leader == picture.row)
            && sees(frame, picture.camera);
        !held || (picture.age > picture.keep && !again(picture))
    });
    let mut refused = Ok(());
    views(frame, scene, targets, |drawn| {
        if let Err(error) = place(state, rows, drawn, targets.size(drawn.set), frame, gpu, device) {
            refused = Err((drawn.row, error));
        }
    });
    refused
}

/// Gives what the frame draws of a mirror its picture, in the texture that is there where that is of its size.
fn place<D: Device>(
    state: &mut PlanarState,
    rows: &Rows<'_>,
    drawn: Drawn,
    size: [u32; 2],
    frame: &FrameContext,
    gpu: &mut GpuContext,
    device: &mut D,
) -> DeviceResult<()> {
    let row = drawn.row as usize;
    let mut readers = rows.mirrors().filter(|&(_, leader)| leader == drawn.row).peekable();
    if row >= rows.count || drawn.picture >= PICTURES_MOST || readers.peek().is_none() {
        return Ok(());
    }
    let levels = if readers.any(|(reader, _)| rows.mirror(reader).rough) { levels(size) } else { 1 };
    let kept = match state.pictures[drawn.picture].take() {
        Some(picture) if (picture.size, picture.levels) == (size, levels) => Some(picture.texture),
        Some(picture) => {
            gpu.texture_release(picture.texture);
            None
        }
        None => None,
    };
    let texture = match kept {
        Some(texture) => texture,
        None => gpu.texture(
            device,
            Label::new("planar", "mirror", "picture"),
            &TextureSpec {
                width: size[0],
                height: size[1],
                mip_levels: levels,
                format: FORMAT,
                usage: texture_usage::TEXTURE_BINDING | texture_usage::STORAGE_BINDING | texture_usage::COPY_DST,
                ..TextureSpec::default()
            },
        )?,
    };
    // SAFETY: as in `with_rows`.
    let (into, projection) = unsafe {
        let views = frame.scene.views();
        (views.column(View::view_projection)[drawn.view], views.column(View::projection)[drawn.view])
    };
    // (never two of one mirror for one camera)
    state.release(gpu, |picture| (picture.row, picture.camera) == (drawn.row, drawn.camera));
    state.pictures[drawn.picture] = Some(Picture {
        row: drawn.row,
        generation: rows.generation[row],
        camera: drawn.camera,
        texture,
        size,
        levels,
        into,
        scale: scale(size[1], &projection),
        age: 0,
        keep: drawn.keep,
        drawn: Some(drawn.set),
        blurred: false,
    });
    Ok(())
}

/// Works out what the cameras read of the pictures; the target sets they read them in, a bit each.
fn read(
    state: &mut PlanarState,
    rows: &Rows<'_>,
    targets: &OwnTargets,
    graph: &GraphState,
    frame: &FrameContext,
    depth_error: f32,
) -> u32 {
    let PlanarState { pictures, draws, blocks, receivers, .. } = state;
    let mut sets = 0;
    let (views, view_params) = (frame.scene.views(), frame.scene.view_params());
    geometry_views(frame, graph, targets, |seen| {
        let laid = [names::GBUFFER_NORMAL, names::GBUFFER_REFLECTIVITY];
        if targets.is_face(seen.set) || !laid.iter().all(|name| graph.created_in(name, view_of(seen.set))) {
            return;
        }
        // SAFETY: as in `with_rows`.
        let (clip, owner) = unsafe {
            (
                &views.column(View::view_projection)[seen.view],
                view_params.column(ViewParams::owner)[seen.view],
            )
        };
        let first = receivers.len() / RECEIVER_WORDS;
        let mut covered = [None; PICTURES_MOST];
        for (row, leader) in rows.mirrors() {
            let of = |slot: &Option<Picture>| {
                slot.as_ref().is_some_and(|picture| (picture.row, picture.camera) == (leader, owner))
            };
            let Some(at) = pictures.iter().position(of) else {
                continue;
            };
            let mirror = rows.mirror(row);
            let Some(pixels) = mirror.covers(clip, seen.rect) else {
                continue;
            };
            if receivers.len() == RECEIVERS_MOST * RECEIVER_WORDS {
                break;
            }
            receivers.extend_from_slice(&mirror.words(at as u32));
            covered[at] = joined(covered[at], pixels);
        }
        let count = receivers.len() / RECEIVER_WORDS - first;
        let lens = Lens::of(frame, seen.view);
        let reader = Reader { lens: &lens, rect: seen.rect, depth_error };
        for (at, (picture, covered)) in pictures.iter().zip(covered).enumerate() {
            let (Some(picture), Some(rect)) = (picture, covered) else {
                continue;
            };
            if draws.len() == DRAWS_MOST {
                break;
            }
            let shown =
                Shown { into: picture.into, picture: at as u32, scale: picture.scale, levels: picture.levels };
            block(blocks, &reader.words(&shown, first as u32, count as u32));
            draws.push(Draw { set: seen.set, picture: at, rect });
            sets |= 1 << seen.set;
        }
    });
    sets
}

/// Declares the filter and the resolves: after the mirrors' colour passes, whose light the filter takes, and before
/// every other ([`super::colour::setup`]).
pub(super) fn declare(state: &mut PlanarState, targets: &OwnTargets, graph: &mut GraphState, frame: &FrameContext) {
    if state.pictures.iter().flatten().any(|picture| !picture.blurred) {
        // (a pass that writes nothing the graph knows always runs, and what it reads before it)
        let mut pass = graph.add_pass("planarFilter");
        pass.kind(PassKind::Render).work(PassWork::Compute);
        for set in state.pictures.iter().flatten().filter_map(|picture| picture.drawn) {
            pass.access_view(names::SCENE_COLOUR, OwnTargets::view(set), Access::Sampled, Subresource::WHOLE);
        }
        state.filter = pass.id();
    }
    for set in 0..=targets.count() {
        if state.draws.iter().any(|draw| draw.set == set) {
            let view = view_of(set);
            let laid = [names::GBUFFER_NORMAL, names::GBUFFER_REFLECTIVITY].map(|name| decals::patched(graph, name, view));
            let size = size_of(targets, set);
            let mut pass = light_pass(graph, frame, "planar", PassKind::Render, LightLayer::Planar, set, size);
            pass.sample(names::GBUFFER_VIEW_DEPTH).sample(laid[0]).sample(laid[1]);
            state.sets[set] = pass.id();
        }
    }
}

/// Performs the passes of `run`.
pub(super) fn execute<D: Device>(state: &mut PlanarState, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
    let Ok(encoder) = frame.device.encoder_begin("planar/mirror/frame") else {
        return Status::Device;
    };
    let mut done = Ok(());
    if run.has(state.filter) {
        done = filter(state, frame, encoder);
    }
    for set in 0..state.sets.len() {
        for pass in [state.clears[set], state.sets[set]] {
            if done.is_ok() && run.has(pass) {
                done = resolve(state, pass, set, frame, encoder);
            }
        }
    }
    // submitted whatever happened: an encoder begun is ended
    let sent = frame.device.submit(encoder);
    if done.and(sent).is_ok() { Status::Ok } else { Status::Device }
}

/// Takes what the mirrors' colour passes drew into their pictures, with the levels under it.
fn filter<D: Device>(
    state: &mut PlanarState,
    frame: &mut CoreFrame<'_, D>,
    encoder: render_device::EncoderId,
) -> DeviceResult<()> {
    let ready = state.kernels.ready(frame.gpu, frame.device).unwrap_or(false);
    let Some(targets) = frame.graph.targets(state.filter) else {
        return Ok(());
    };
    // the reads are declared in the pictures' order
    let mut lights = targets.reads.iter();
    for picture in state.pictures.iter_mut().flatten().filter(|picture| !picture.blurred) {
        if let Some(light) = picture.drawn.and_then(|_| lights.next()) {
            let whole = |texture: &PooledTexture| TextureRegion { texture: texture.texture, mip: 0, origin: [0; 3] };
            // (a copy, not a pass: a picture drawn once is not lost to a pipeline still being compiled)
            let copy = TextureRegionCopy {
                source: whole(&light.texture),
                destination: whole(&picture.texture),
                size: [picture.size[0], picture.size[1], 1],
            };
            frame.device.texture_copy_region(encoder, &copy)?;
        }
        if ready {
            state.kernels.blur(frame.gpu, frame.device, encoder, &picture.texture, picture.size, picture.levels)?;
            picture.blurred = true;
        }
    }
    Ok(())
}

/// Performs `pass` of target set `set`: its triangles, or, of a clear, none.
fn resolve<D: Device>(
    state: &mut PlanarState,
    pass: PassId,
    set: usize,
    frame: &mut CoreFrame<'_, D>,
    encoder: render_device::EncoderId,
) -> DeviceResult<()> {
    let Some(targets) = frame.graph.targets(pass) else {
        return Ok(());
    };
    state.commands.clear();
    if let [depth, normals, reflectivity] = targets.reads {
        if !state.blocks.is_empty() {
            // (once a frame, for every set)
            state.kernels.write(frame.device, &state.blocks, &state.receivers)?;
            state.blocks.clear();
        }
        state.commands.push(PassCommand::SetPipeline(state.kernels.resolve()));
        for (at, draw) in state.draws.iter().enumerate().filter(|(_, draw)| draw.set == set) {
            let Some(picture) = &state.pictures[draw.picture] else {
                continue;
            };
            let surface = [depth.texture, normals.texture, reflectivity.texture];
            let group = state.kernels.group(frame.gpu, frame.device, surface, picture.texture)?;
            draw_view(&mut state.commands, group, at, draw.rect);
        }
    }
    let offsets: [u32; DRAWS_MOST] = core::array::from_fn(|at| at as u32 * UNIFORM_STRIDE);
    let desc = RenderPassDesc { label: "planar/mirror/resolve", color: targets.colour, depth: None, timestamp: None };
    render_pass(frame.device, &mut frame.drawn, encoder, &desc, &state.commands, &offsets)
}
