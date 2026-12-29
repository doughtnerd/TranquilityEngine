//! The core frame's geometry pass (task C7b; design row C7b of `docs/design/0827-render-core/core-frame.md` §5): every
//! camera view's G-buffer ([`crate::graph::names`]' `depth` and `gbuffer.*`) from the core's lists, drawn with the PBR
//! surface template's geometry outputs (`native/render/shaders/geometry.wgsl`, [`render_shader::geometry`]). The first
//! caller of the pipeline manager and of the GPU context in the core frame.
//!
//! **One plan, two passes** (task F5, `passes/scene.rs`). The frame's draws, the view, material and instance records,
//! their buffers, the layouts of groups 0 to 2 and the material rows' groups are the shared module's: planned once a
//! frame before any pass's `setup`, uploaded and bound once by whichever scene pass executes first. This pass keeps
//! its own pipeline slots (one a draw), its render pass and its pipelines.
//!
//! **A frame.** [`setup`] declares the pass when some view of the frame has a geometry pass row (kind 7,
//! `PASS_KIND_GEOMETRY`) and `geometry_targets`: it makes the depth buffer and the five colour targets f1 always writes
//! (view depth, normal, velocity, reflectivity, albedo, at the template's fixed locations 0 to 4) at the surface's size,
//! each cleared once a frame, and asks the manager for each planned draw's pipeline key ([`Pipelines::request`]) before
//! the manager is serviced. [`execute`] has the shared records prepared (`scene::prepare`), follows the material
//! bindings with its slots (`scene::follow_bindings`), and records one render pass with every view in its own
//! rectangle (`View.rect` in canvas pixels, a viewport and a scissor, rounded by `passes/rect.rs` as the tone map and
//! present round), more than one only when the commands outgrow their room (the later ones load).
//!
//! **What is drawn, the cull, a cutout's base colour:** the shared module's notes. A view whose `geometry_targets` is
//! 0 is not drawn here.
//!
//! **Which pipeline.** The key's low ten bits are the template's variant ([`GeometryVariant`]): the mesh's vertex layout
//! (`NORMAL`, `UV`), the material's surface (`CUTOUT`) and `DOUBLE_SIDED` (`TWO_SIDED`), its maps, and
//! `NORMAL_MAP_GREEN_DOWN` and `VERTEX_COLOR` (with a mesh whose layout has colours) from its surface flags. A bit says
//! the mesh's vertices carry a colour (`scene::KEY_COLOUR_BYTES`), so the vertex buffer's stride is the layout's for all
//! eight layouts (`scene::vertex_layout`). Two bits say the handedness: a mirroring matrix turns a triangle's winding,
//! so a range whose visible instances all mirror is drawn with the front face turned round, and a range with both
//! kinds twice, each draw leaving the other kind out in the vertex stage (`vertex_plain`, `vertex_mirrored`), as the
//! cascades' pass does. The bits from `scene::GENERATION_SHIFT` are the generation of the shared layouts, made the
//! first frame a scene pass draws on a device, so a key is asked for from the frame after, described with the layouts
//! it names (as `passes/tonemap.rs`).
//!
//! **A material's textures** (C15's texture half, `gpu/textures.rs`): a map's variant bit follows whether its texture
//! is bound; the plan uses what the row's last binding answered, and `execute` takes the variant of what is bound now,
//! asked for with the planned pipeline as its fallback. For an opaque surface that is never a skipped draw and never a
//! wrong picture: the fallback textures are what "no texture" reads (a factor times white, the geometric normal).
//!
//! **Not ready is not an error.** A draw whose pipeline is not ready is skipped and counted by the manager
//! ([`Pipelines::resolve`]: `Diagnostics.pipeline_skipped_draws`) and drawn the frame it is; nothing waits. A pass the
//! graph culled (`targets` answers `None`) records nothing and counts nothing.
//!
//! **Velocity.** The view record carries this frame's and the previous frame's view-projection (`View.view_projection`,
//! `prev_view_projection`, each with its frame's jitter) and the jitters (`jitter`, `prev_jitter`, zero until
//! anti-aliasing in CM6); an instance record carries `world` and `prev_world` (the streams' `inst_world`, `inst_prev`).
//! A view whose `prev_view_projection` the host left zero is drawn as a still camera (its own `view_projection`).
//!
//! **A camera over another** (tasks V1, V1b; `scene::own_sets`): a view whose rectangle overlaps an earlier view's is
//! drawn by a pass of its own in the graph's view `k` (its own set), into instances of the same names at its texture's
//! size, over the whole of them. Each set's first device pass is timed under `PASS_NAME_GEOMETRY`; the host sums them.
//!
//! **The late pass** (task D8b″, the clusters' two-phase occlusion): a record flagged `kinds::raster::LATE` is left
//! out of its set's pass above and drawn by a second pass of the set, [`LATE_PASS`], which loads the same targets,
//! clears nothing, and runs after the graph pass named `kinds::LATE_AFTER` (the pass that fills what the late records
//! read, from the depth the first pass laid: the depth pyramid's cull). It is declared only for a set a view of which
//! has a late record, so a frame with none has the passes it had. The colour pass draws late records with the rest.
//!
//! **The view depth's format** (task C-f): `gbuffer.view_depth` is `R32Float`, which the passes after sample with a
//! filtering sampler; on a device without `float32-filterable` (`Caps::float32_filterable`) it is `R16Float`, chosen
//! once a device and declared from the frame after, with the pipelines keyed by it (`KEY_HALF_VIEW_DEPTH`). The
//! precision lost: [`view_depth_format`].
//!
//! **Memory.** [`reserve`] (from `frame_begin`) sizes the pass's scratch from the capacities; `setup` and `execute`
//! allocate nothing on the core's heap. Composing a module is the pipeline manager's, once a key.

use alloc::string::String;
use alloc::vec::Vec;

use render_abi::tables::pass_name;
use render_abi::{Capacities, Status};
use render_device::{
    BindGroupId, BindGroupLayoutId, ColorAttachment, ColorLoad, ColorTarget, CompareFunction,
    DepthAttachment, DepthLoad, DepthState, Device, PassCommand,
    RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, Topology, VertexAttribute,
    VertexBufferLayout, VertexFormat, VertexStep,
};
use render_shader::geometry::{bind, entry, GeometryVariant};

use super::kinds::Run;
use super::kinds::{arrays, data, End, Kinds};
use super::scene::{
    self, draws_of, feature, own_targets, raster, room, vertex_layout, OwnTargets, SceneState,
    ViewDraws, KEY_COLOUR_BYTES, MAX_OWN, VARIANT_BITS,
};
use super::shader_key::{self, Of};
use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::{names, GraphState, PassId, PassKind, Size, TextureDecl};
use crate::pipeline::keys::{self, KeyTable};
use crate::pipeline::{PipelineSource, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The colour targets, by location (the template's `GeometryOut`, `render_shader::geometry::TARGETS`).
const COLOUR_TARGETS: [&str; 5] = [
    names::GBUFFER_VIEW_DEPTH,
    names::GBUFFER_NORMAL,
    names::GBUFFER_VELOCITY,
    names::GBUFFER_REFLECTIVITY,
    names::GBUFFER_ALBEDO,
];
/// What the colour targets but the view depth are cleared to: zero, as Babylon's geometry renderer clears its textures.
const CLEAR_COLOUR: [f64; 4] = [0.0; 4];

/// What `gbuffer.view_depth` is cleared to: the far plane of the views the pass draws (`View.far`, "far plane
/// distance", metres: the hot view column `render_plan` writes from the view request's `far`, which
/// `frame/viewRows.ts` takes from the camera; the view's matrices carry it only implicitly), as Babylon's geometry
/// renderer clears its depth texture to the camera's `maxZ` (the engine's patch for ADR 0075: a screen-space effect must
/// not read the background as nearest; `cameraRig.ts` sets `maxZ` to the camera's far). The targets are shared by the
/// canvas's views and cleared once a frame (the ruling on where a view draws), so with views of different far planes
/// the clear is the largest: a view with a nearer far plane then reads a background farther than its own far, which is
/// still background. A far that is not a positive number is passed over; with none, the clear is 0 (the clear before).
fn view_depth_clear<'a>(views: impl Iterator<Item = &'a ViewDraws>) -> [f64; 4] {
    let far = views
        .filter(|drawn| drawn.geometry)
        .map(|drawn| drawn.far)
        .filter(|far| far.is_finite() && *far > 0.0)
        .fold(0.0f32, f32::max);
    [f64::from(far), 0.0, 0.0, 0.0]
}
/// What the depth buffer is cleared to: the far plane (depth 0 to 1, tested less-or-equal).
const CLEAR_DEPTH: f32 = 1.0;

/// The render pass, as the device labels it (`<pass>/<feature>/<view>`).
const PASS_LABEL: &str = "gbuffer/draw/scene";

/// A key's bit (task C-f): the view depth target is `R16Float`, not `R32Float` ([`view_depth_format`]). The pass's
/// own bit beyond the three both scene passes share (`scene::PASS_KEY_BITS`).
const KEY_HALF_VIEW_DEPTH: u32 = 1 << (VARIANT_BITS + 3);

/// The view depth target's format on a device of `caps` (task C-f): `R32Float` (`graph::names`' format) where the device
/// filters 32-bit floats (`Caps::float32_filterable`), else `R16Float`, because the passes after sample it with a
/// filtering sampler (Babylon's `viewDepthType`, ADR 0759). **What is lost:** a half float holds 11 significant bits,
/// so a view depth of `d` metres is kept to about `d / 2048` (5 cm at 100 m, 0.5 m at 1 km) and a depth past 65,504 m
/// is infinity; the far plane the target is cleared to is rounded the same way. The depth buffer (`depth`,
/// `Depth32Float`), which the colour pass tests against, keeps its precision: only what reads the view depth sees it.
fn view_depth_format(caps: render_device::Caps) -> TextureFormat {
    if caps.float32_filterable {
        names::format(names::GBUFFER_VIEW_DEPTH).unwrap_or(TextureFormat::R32Float)
    } else {
        TextureFormat::R16Float
    }
}

/// The full keys the pass's table has room for before it grows (a frame that asks for a new pipeline).
const KEYS_ROOM: usize = 256;

/// The commands one device pass takes; a frame with more is drawn in several, the later ones loading.
const COMMANDS: usize = 4096;
/// The most commands one draw of a mesh adds (`scene::RECORD_COMMANDS`).
const DRAW_COMMANDS: usize = scene::RECORD_COMMANDS;
/// The commands a view, or a device pass, starts with (the instances' group, the viewport, the scissor, the view's
/// group).
const VIEW_COMMANDS: usize = 4;

/// The pass's state across frames.
#[derive(Debug)]
pub struct GbufferState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
    /// The shared layouts' generation and layouts as of this frame's `setup`: what the keys asked for name, and what
    /// [`PipelineSource::describe`] describes them with.
    generation: u32,
    layouts: [BindGroupLayoutId; 3],
    /// Group 2's layout for each key kind, of the same generation (`kinds::data`): a kind with data of its own has
    /// its layout in place of the third above.
    kind_groups: data::Groups,
    /// Group 1's layout for each key kind, likewise (`kinds::arrays`): a kind whose draws bind an array has its
    /// layout in place of the second above.
    array_groups: arrays::Groups,
    /// The epoch of the device those layouts are of: what the keys are asked on ([`Pipelines::request_on`]).
    epoch: u32,
    /// Each planned draw's pipeline slot ([`NO_SLOT`] before the layouts are on the device), by the shared plan's
    /// index.
    slots: Vec<u32>,
    /// The last key asked for and its slot: a run of draws with one key asks the manager once.
    asked: (u32, u32),
    /// The full keys asked for so far (`pipeline::keys`: a key's number names one of these).
    keys: KeyTable,
    /// The device pass's commands.
    commands: Vec<PassCommand>,
    /// This frame's rule (`scene::own_targets`) and the pass of each own set ([`PassId::NONE`] for a set it does not
    /// draw), by set − 1.
    targets: OwnTargets,
    own: [PassId; MAX_OWN],
    /// The late passes (task D8b″), by set (0: the shared targets'): [`PassId::NONE`] for a set none of whose views
    /// has a late record this frame.
    late: [PassId; 1 + MAX_OWN],
    /// The view depth's format (task C-f, [`view_depth_format`]): chosen once a device, from its caps, the first frame
    /// the pass executes on it (`chosen_for`, its epoch; 0 before any), and declared from the frame after. Until then
    /// `R32Float`: the targets are made and cleared, and no key is asked before the shared layouts are on the device,
    /// so no pipeline of another format is drawn with.
    view_depth: TextureFormat,
    chosen_for: u32,
    /// This frame's declaration of it, as the keys' [`KEY_HALF_VIEW_DEPTH`] bit: 0 or the bit.
    half: u32,
}

impl Default for GbufferState {
    fn default() -> Self {
        GbufferState {
            pass: PassId::NONE,
            generation: 0,
            layouts: [BindGroupLayoutId::NULL; 3],
            kind_groups: data::Groups::default(),
            array_groups: arrays::Groups::default(),
            epoch: 0,
            slots: Vec::new(),
            asked: (u32::MAX, NO_SLOT),
            keys: KeyTable::default(),
            commands: Vec::new(),
            targets: OwnTargets::default(),
            own: [PassId::NONE; MAX_OWN],
            late: [PassId::NONE; 1 + MAX_OWN],
            view_depth: TextureFormat::R32Float,
            chosen_for: 0,
            half: 0,
        }
    }
}

/// The pass's key of `generation` and `local` (the variant, the handedness bits and the pass's own) for a draw of
/// `of` (`shader_key`): its number in `table`.
fn key(table: &mut KeyTable, generation: u32, local: u32, of: Of) -> Option<u32> {
    table.key(
        keys::Pass::Gbuffer.id(),
        &shader_key::scene(generation, local, of),
    )
}

/// A key's generation, bits beyond the variant (the scene passes' shared three and [`KEY_HALF_VIEW_DEPTH`]), variant,
/// and what its draw is of; `None` for a number the table did not give.
fn parts(table: &KeyTable, key: u32) -> Option<(u32, u32, GeometryVariant, Of)> {
    Some(shader_key::scene_parts(table.full(key)?))
}

/// Grows the pass's scratch to `capacities`. The only place the pass allocates.
pub fn reserve(state: &mut GbufferState, capacities: &Capacities) -> Status {
    if room(&mut state.slots, draws_of(capacities))
        && room(&mut state.commands, COMMANDS)
        && state.keys.reserve(KEYS_ROOM)
    {
        Status::Ok
    } else {
        Status::MemoryRefused
    }
}

/// The slot of the key of `local` in the manager, asked for once a run of draws with the same key; with `fallback`
/// (another local value) the key of that one is asked for too and named its fallback, which draws in its place until
/// it is ready.
fn slot_of(
    state: &mut GbufferState,
    pipelines: &mut Pipelines,
    local: u32,
    fallback: Option<u32>,
    of: Of,
) -> u32 {
    if state.generation == 0 {
        return NO_SLOT;
    }
    let Some(key) = key(&mut state.keys, state.generation, local, of) else {
        return NO_SLOT;
    };
    if state.asked.0 != key || state.asked.1 == NO_SLOT {
        let fallback = match fallback {
            Some(other) if other != local => key_slot(
                &mut state.keys,
                state.generation,
                state.epoch,
                pipelines,
                other,
                of,
                NO_SLOT,
            ),
            _ => NO_SLOT,
        };
        state.asked = (key, pipelines.request_on(key, fallback, state.epoch));
    }
    state.asked.1
}

/// The slot of the key of `generation` and `local`, asked for with `fallback` on the device of `epoch` (the
/// layouts'); [`NO_SLOT`] for no key.
fn key_slot(
    table: &mut KeyTable,
    generation: u32,
    epoch: u32,
    pipelines: &mut Pipelines,
    local: u32,
    of: Of,
    fallback: u32,
) -> u32 {
    key(table, generation, local, of)
        .map_or(NO_SLOT, |key| pipelines.request_on(key, fallback, epoch))
}

/// Declares what the pass writes this frame (`depth` and the five colour targets, made at the surface's size and
/// cleared once) when a view of the shared plan wants geometry targets, and asks `pipelines` for the keys of the
/// plan's draws ([`Pipelines::request`]) before the manager is serviced, so a key first asked for here is asked of the
/// device this frame. Allocates nothing. A frame with no such view declares nothing.
pub fn setup(
    state: &mut GbufferState,
    scene: &SceneState,
    graph: &mut GraphState,
    frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    state.own = [PassId::NONE; MAX_OWN];
    state.late = [PassId::NONE; 1 + MAX_OWN];
    state.slots.clear();
    state.asked = (u32::MAX, NO_SLOT);
    state.generation = scene.generation();
    state.layouts = scene.layouts();
    state.kind_groups = scene.kind_groups();
    state.array_groups = scene.array_groups();
    state.epoch = scene.epoch();
    let views = scene.view_draws();
    if !views.iter().any(|view| view.geometry) {
        state.targets = OwnTargets::default();
        return;
    }
    // the view depth's format, as the device it was chosen for has it: the targets and every key say the same
    let view_depth = state.view_depth;
    state.half = if view_depth == TextureFormat::R16Float {
        KEY_HALF_VIEW_DEPTH
    } else {
        0
    };
    let half = state.half;
    // the key last asked for beside a draw that fades or may (once a run of draws with the same one)
    let mut beside = (u32::MAX, Of::default());
    for draw in scene.draws() {
        if state.slots.len() == state.slots.capacity() {
            break;
        }
        let fallback = scene::fallback(draw).map(|local| local | half);
        let slot = slot_of(
            state,
            pipelines,
            scene::planned(draw) | half,
            fallback,
            Of::record(draw),
        );
        state.slots.push(slot);
        // A fading draw's key without the fade, and a whole one's with it where its batch has a crossfade twin, asked
        // for beside it (`scene::beside`): made ahead, so the frame a fade ends or starts draws at once.
        if let Some(local) = scene::beside(draw) {
            let of = Of::record(draw);
            if beside != (local, of) && state.generation != 0 {
                beside = (local, of);
                key_slot(
                    &mut state.keys,
                    state.generation,
                    state.epoch,
                    pipelines,
                    local | half,
                    of,
                    NO_SLOT,
                );
            }
        }
    }
    // the rule (`scene::own_sets`): the views over an earlier view draw into targets of their own
    let targets = own_targets(frame, graph.surface_size());
    state.targets = targets;
    let shared = views
        .iter()
        .filter(|view| view.geometry && targets.of(view.view) == 0);
    if shared.clone().next().is_some() {
        state.pass = declare(
            graph,
            scene,
            0,
            Size::Surface,
            view_depth,
            view_depth_clear(shared),
        );
    }
    for k in 1..=targets.count() {
        let mut of_set = views
            .iter()
            .filter(|view| view.geometry && targets.of(view.view) == k);
        if of_set.clone().next().is_none() {
            continue;
        }
        let [width, height] = targets.size(k);
        state.own[k - 1] = declare(
            graph,
            scene,
            OwnTargets::view(k),
            Size::Fixed { width, height },
            view_depth,
            view_depth_clear(&mut of_set),
        );
    }
    // the late passes (task D8b″): one a set that draws and has a view with a late record, declared after every
    // first pass so the frame's first passes stay next to each other
    let draws = scene.draws();
    for set in 0..=targets.count() {
        let first = if set == 0 { state.pass } else { state.own[set - 1] };
        if first == PassId::NONE {
            continue;
        }
        let late = views
            .iter()
            .filter(|view| view.geometry && targets.of(view.view) == set)
            .any(|view| {
                draws
                    .get(view.first as usize..(view.first + view.count) as usize)
                    .is_some_and(|of_view| of_view.iter().any(is_late))
            });
        if late {
            let view = if set == 0 { 0 } else { OwnTargets::view(set) };
            state.late[set] = declare_late(graph, scene, view);
        }
    }
}

/// Whether a record is drawn in the late pass (`kinds::raster::LATE`).
fn is_late(record: &super::kinds::DrawRecord) -> bool {
    record.raster & super::kinds::raster::LATE != 0
}

/// The late pass's name in the graph.
pub(super) const LATE_PASS: &str = "gbufferLate";

/// Declares one late geometry pass (task D8b″) in the graph's view `view`: the targets its set's first pass made,
/// loaded and kept, the reads of the graph buffers the frame's records name, and its place: after the pass named
/// `kinds::LATE_AFTER`, which fills what the late records read from the depth the first pass laid.
fn declare_late(graph: &mut GraphState, scene: &SceneState, view: u16) -> PassId {
    let mut builder = graph.add_pass(LATE_PASS);
    if view != 0 {
        builder.view(view);
    }
    for name in COLOUR_TARGETS {
        builder.colour(name, ColorLoad::Load, true);
    }
    builder.depth(names::DEPTH, DepthLoad::Load, true);
    scene.declare_buffers(&mut builder);
    builder.kind(PassKind::Geometry);
    builder.after(super::kinds::LATE_AFTER);
    builder.id()
}

/// Declares one geometry pass in the graph's view `view` (0: the shared targets; `k`: own set `k`'s instances of the
/// same names, task V1b): `depth` and the five colour targets made at `size` and cleared once, the view depth in
/// `view_depth`'s format, cleared to `clear`; and the reads of the graph buffers the frame's records name (a kind's
/// own, `scene::SceneState::declare_buffers`).
fn declare(
    graph: &mut GraphState,
    scene: &SceneState,
    view: u16,
    size: Size,
    view_depth: TextureFormat,
    clear: [f64; 4],
) -> PassId {
    let mut builder = graph.add_pass(keys::Pass::Gbuffer.name());
    if view != 0 {
        builder.view(view);
    }
    let format = names::format(names::DEPTH).unwrap_or(TextureFormat::Depth32Float);
    builder.create(names::DEPTH, TextureDecl::new(format, size));
    for (at, name) in COLOUR_TARGETS.into_iter().enumerate() {
        // location 0 is the view depth (`COLOUR_TARGETS`)
        let format = if at == 0 {
            view_depth
        } else {
            names::format(name).unwrap_or(TextureFormat::Rgba16Float)
        };
        builder.create(name, TextureDecl::new(format, size));
    }
    for (at, name) in COLOUR_TARGETS.into_iter().enumerate() {
        let clear = if at == 0 { clear } else { CLEAR_COLOUR };
        builder.colour(name, ColorLoad::Clear(clear), true);
    }
    builder.depth(names::DEPTH, DepthLoad::Clear(CLEAR_DEPTH), true);
    scene.declare_buffers(&mut builder);
    builder.kind(PassKind::Geometry);
    builder.id()
}

/// The graph passes [`setup`] declares at most on a frame with `sets` own target sets: the shared targets' and one
/// each own set (what the shadow passes leave of the graph's room, `passes::passes_after`). A late pass is not
/// counted here: the kind whose late records make one counts it among its own (`kinds::raster::LATE`), so a frame
/// with no such kind keeps the room for its shadow maps.
pub(super) fn passes_wanted(sets: usize) -> usize {
    1 + sets
}

/// Draws every view's G-buffer: one render pass (more when the commands outgrow their room), cleared once, each view
/// in its rectangle, a range's visible instances one instanced draw a submesh. A draw whose pipeline is not ready is
/// skipped and counted. Allocates nothing on the core's heap. A pass the graph culled draws and counts nothing.
pub fn execute<D: Device>(
    state: &mut GbufferState,
    scene: &mut SceneState,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    // a key the table had no room for is a draw skipped: said once (`KeyTable`'s notes)
    state
        .keys
        .say_refused(keys::Pass::Gbuffer.id(), &mut frame.frame.results);
    // the view depth's format for the frames after, chosen once a device (task C-f)
    let epoch = frame.device.epoch();
    if state.chosen_for != epoch {
        state.chosen_for = epoch;
        state.view_depth = view_depth_format(frame.device.caps());
    }
    // the shared targets' pass first, then each own set's, then the late passes the same way: the passes the graph
    // kept
    let mut passes = [PassId::NONE; 2 * (1 + MAX_OWN)];
    passes[0] = state.pass;
    passes[1..=MAX_OWN].copy_from_slice(&state.own);
    passes[1 + MAX_OWN..].copy_from_slice(&state.late);
    // of them, the ones of this run (`passes::schedule`: the passes the graph's order puts here; the late passes
    // run after the pass they name, so they are a run of their own)
    for pass in &mut passes {
        if !run.has(*pass) {
            *pass = PassId::NONE;
        }
    }
    if passes
        .iter()
        .all(|&pass| frame.graph.targets(pass).is_none())
    {
        return Status::Ok;
    }
    if scene::prepare(scene, frame) != Status::Ok {
        return Status::Device;
    }
    let Some(groups) = scene.groups() else {
        return Status::Device;
    };
    let generation = state.generation;
    // the bindings are followed once a frame: a later run draws with the slots the first one left
    if run.first {
        let (pipelines, epoch, half) = (&mut *frame.pipelines, state.epoch, state.half);
        let GbufferState { slots, keys, .. } = &mut *state;
        scene::follow_bindings(scene, generation, slots, |draw, local, planned| {
            key_slot(
                keys,
                generation,
                epoch,
                pipelines,
                local | half,
                Of::record(draw),
                planned,
            )
        });
    }
    let timing = super::timing_tag(frame.frame.settings.frame, pass_name::GEOMETRY);
    let Ok(encoder) = frame.device.encoder_begin(PASS_LABEL) else {
        return Status::Device;
    };
    let mut result = Ok(());
    for (at, pass) in passes.into_iter().enumerate() {
        let (set, late) = (at % (1 + MAX_OWN), at > MAX_OWN);
        // each set's first device pass, and its late pass's, is timed under the pass's one name, which the host
        // sums (V1b)
        let mut timed = Some(timing);
        result = draw_set(state, scene, frame, encoder, groups, set, late, pass, &mut timed);
        if result.is_err() {
            break;
        }
    }
    let sent = frame.device.submit(encoder);
    if result.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// Records the views of set `set` (0: the shared targets, each view in its rectangle; `k`: own set `k`, its view over
/// the whole of its targets) into `pass`'s targets, in one device pass or more: the records that are not late, or
/// with `late` the late ones alone (`kinds::raster::LATE`; the pass loads what the first one drew). The set's first
/// device pass carries `timed` (taken).
#[allow(clippy::too_many_arguments)]
fn draw_set<D: Device>(
    state: &mut GbufferState,
    scene: &SceneState,
    frame: &mut CoreFrame<'_, D>,
    encoder: render_device::EncoderId,
    groups: [BindGroupId; 2],
    set: usize,
    late: bool,
    pass: PassId,
    timed: &mut Option<u32>,
) -> render_device::DeviceResult<()> {
    let Some(targets) = frame.graph.targets(pass) else {
        return Ok(());
    };
    let mut colour = [ColorAttachment {
        view: render_device::TextureViewId::NULL,
        load: ColorLoad::Load,
        store: true,
    }; COLOUR_TARGETS.len()];
    if targets.colour.len() != colour.len() {
        return Ok(());
    }
    colour.copy_from_slice(targets.colour);
    let Some(mut depth) = targets.depth else {
        return Ok(());
    };
    let own = state.targets;
    let place = |view: &ViewDraws| -> Option<[u32; 4]> {
        if !view.geometry || own.of(view.view) != set {
            None
        } else if set == 0 {
            Some(view.rect)
        } else {
            let [width, height] = own.size(set);
            Some([0, 0, width, height])
        }
    };
    let GbufferState {
        commands, slots, ..
    } = state;
    let offsets = scene.offsets();
    let draws = scene.draws();
    let mut result = Ok(());
    // Sends the commands recorded so far as one device pass; the next one loads what it drew.
    // the triangles the indirect draws recorded since the last device pass state
    let mut stated = 0u32;
    let mut flush = |device: &mut D,
                     drawn: &mut super::Drawn,
                     commands: &mut Vec<PassCommand>,
                     colour: &mut [ColorAttachment; COLOUR_TARGETS.len()],
                     depth: &mut DepthAttachment,
                     stated: &mut u32| {
        let sent = super::render_pass(
            device,
            drawn,
            encoder,
            &RenderPassDesc {
                label: PASS_LABEL,
                color: colour,
                depth: Some(*depth),
                timestamp: timed.take(),
            },
            commands,
            offsets,
        );
        if sent.is_ok() {
            drawn.indirect(*stated);
        }
        *stated = 0;
        commands.clear();
        for attachment in colour.iter_mut() {
            attachment.load = ColorLoad::Load;
        }
        depth.load = DepthLoad::Load;
        sent
    };
    commands.clear();
    let begin_view = |commands: &mut Vec<PassCommand>, view: &ViewDraws, rect: [u32; 4]| {
        let [x, y, width, height] = rect;
        commands.push(PassCommand::SetBindGroup {
            index: bind::GROUP_INSTANCES,
            group: groups[1],
            offset_first: 0,
            offset_count: 0,
        });
        commands.push(PassCommand::SetViewport {
            x: x as f32,
            y: y as f32,
            width: width as f32,
            height: height as f32,
            min_depth: 0.0,
            max_depth: 1.0,
        });
        commands.push(PassCommand::SetScissor {
            x,
            y,
            width,
            height,
        });
        commands.push(PassCommand::SetBindGroup {
            index: bind::GROUP_VIEW,
            group: groups[0],
            offset_first: view.view,
            offset_count: 1,
        });
    };
    'views: for view in scene.view_draws() {
        let Some(rect) = place(view) else {
            continue;
        };
        if commands.len() + VIEW_COMMANDS + DRAW_COMMANDS > commands.capacity() {
            result = flush(
                frame.device,
                &mut frame.drawn,
                commands,
                &mut colour,
                &mut depth,
                &mut stated,
            );
            if result.is_err() {
                break;
            }
        }
        begin_view(commands, view, rect);
        // what the device pass has set: a draw sets only what differs
        let mut bound = scene::Bound::new(groups[1]);
        for at in view.first as usize..(view.first + view.count) as usize {
            let draw = &draws[at];
            // the other phase's record: drawn by the set's other pass
            if is_late(draw) != late {
                continue;
            }
            // in the plan for its keys alone: nothing to draw, and nothing skipped to count
            if scene::warms(draw) {
                continue;
            }
            // resolved once a draw, so each draw skipped is counted
            let pipeline = frame
                .pipelines
                .resolve(slots.get(at).copied().unwrap_or(NO_SLOT));
            if pipeline.is_null() {
                continue;
            }
            let Some(ready) = scene::ready(scene, frame, pass, groups[1], at, draw) else {
                continue;
            };
            if commands.len() + ready.commands(&bound) > commands.capacity() {
                result = flush(
                    frame.device,
                    &mut frame.drawn,
                    commands,
                    &mut colour,
                    &mut depth,
                    &mut stated,
                );
                if result.is_err() {
                    break 'views;
                }
                begin_view(commands, view, rect);
                bound = scene::Bound::new(groups[1]);
            }
            stated = stated.saturating_add(scene::draw(commands, &mut bound, pipeline, draw, &ready));
        }
    }
    if result.is_ok() {
        // the last device pass, or the set's only one (which clears the targets with nothing drawn)
        result = flush(
            frame.device,
            &mut frame.drawn,
            commands,
            &mut colour,
            &mut depth,
            &mut stated,
        );
    }
    result
}

/// The pass's pipelines: the keys of [`keys::Pass::Gbuffer`]'s range that its table gave, whose generation the
/// shared layouts have, each the template's variant of its full key with the chunks of the key's kind. Any other key
/// answers "no such pipeline" (`module_text` false), which fails it in the manager. The kinds are the frame's
/// (`passes::CorePipelines` hands them in); [`PipelineSource`] for the state alone knows none, so it answers for the
/// mesh kinds' keys.
impl GbufferState {
    pub(super) fn module_key_with<K: Kinds>(&self, key: u32, kinds: &K) -> u64 {
        match self.keys.full(key) {
            // the variant, the kind's chunks and the key's shader (the composer's link, `shader_key`): the
            // handedness and the generation choose an entry point and a layout, not a module
            Some(full) => shader_key::scene_module(full, kinds),
            None => u64::from(keys::local(key)),
        }
    }

    pub(super) fn module_text_with<K: Kinds>(&self, key: u32, text: &mut String, kinds: &K) -> bool {
        let Some((generation, _, _, _)) = parts(&self.keys, key) else {
            return false;
        };
        if generation == 0 || generation > self.generation {
            return false;
        }
        // the geometry template composed for the whole key (`shader_key`, the composer's link)
        self.keys.full(key).is_some_and(|full| {
            shader_key::scene_text(&render_shader::frame::GEOMETRY, full, kinds, text)
        })
    }

    pub(super) fn label_of(&self, key: u32) -> Label<'_> {
        let extra = parts(&self.keys, key).map_or(0, |parts| parts.1);
        Label::new(keys::Pass::Gbuffer.name(), feature(extra), "scene")
    }

    pub(super) fn describe_with<K: Kinds, R>(
        &self,
        key: u32,
        shader: ShaderId,
        kinds: &K,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let Some((_, handed, variant, of)) = parts(&self.keys, key) else {
            return make(&keys::unmade(shader));
        };
        if self.layouts[0].is_null() {
            return make(&keys::unmade(shader));
        }
        // group 2 as the key's kind has it: the instances, then the kind's own data (`kinds::data`)
        let Some((instances, _)) = self.kind_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        // group 1 likewise: the material's, with the kind's own textures as arrays where it states them
        // (`kinds::arrays`)
        let Some(material) = self.array_groups.of(of.kind) else {
            return make(&keys::unmade(shader));
        };
        let layouts = [self.layouts[0], material, instances];
        let mut attributes = [VertexAttribute {
            location: 0,
            offset: 0,
            format: VertexFormat::Float32x3,
        }; 4];
        let (stride, count) =
            vertex_layout(variant, handed & KEY_COLOUR_BYTES != 0, &mut attributes);
        // the vertex buffers: slot 0, the mesh's streams the key names, the kind's own (`kinds::streams`)
        let stream = kinds.stream_layout(of.kind, of.streams);
        let first = VertexBufferLayout {
            stride,
            step: VertexStep::Vertex,
            attributes: &attributes[..count],
        };
        let (buffers, slots) = super::kinds::streams::layouts(of.streams, first, &stream);
        let buffers = &buffers[..slots];
        let mut targets = [ColorTarget {
            format: TextureFormat::Rgba8Unorm,
            blend: None,
            write_mask: 0xf,
        }; COLOUR_TARGETS.len()];
        for (target, name) in targets.iter_mut().zip(COLOUR_TARGETS) {
            target.format = names::format(name).unwrap_or(TextureFormat::Rgba16Float);
        }
        // the view depth's format, as the key says (task C-f)
        if handed & KEY_HALF_VIEW_DEPTH != 0 {
            targets[0].format = TextureFormat::R16Float;
        }
        let (front_face, cull, vertex_entry) = raster(handed, variant);
        make(&RenderPipelineDesc {
            label: "",
            shader,
            vertex_entry,
            fragment_entry: Some(entry::FRAGMENT),
            layouts: &layouts,
            vertex_buffers: buffers,
            topology: Topology::TriangleList,
            cull,
            front_face,
            depth: Some(DepthState {
                format: names::format(names::DEPTH).unwrap_or(TextureFormat::Depth32Float),
                write: true,
                compare: CompareFunction::LessEqual,
                bias: 0,
                bias_slope_scale: 0.0,
                bias_clamp: 0.0,
            }),
            color_targets: &targets,
            samples: 1,
        })
    }
}

impl PipelineSource for GbufferState {
    fn module_key(&self, key: u32) -> u64 {
        self.module_key_with(key, &End)
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        self.module_text_with(key, text, &End)
    }

    fn label(&self, key: u32) -> Label<'_> {
        self.label_of(key)
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        self.describe_with(key, shader, &End, make)
    }
}

#[cfg(test)]
mod tests {
    use super::super::scene::{KEY_MIRRORED, KEY_SPLIT};
    use super::{key, parts, view_depth_format, Of, KEY_HALF_VIEW_DEPTH};
    use crate::pipeline::keys::{self, KeyTable};
    use render_device::{Caps, TextureFormat};
    use render_shader::geometry::GeometryVariant;

    #[test]
    fn a_key_keeps_its_generation_handedness_variant_kind_and_streams() {
        let mut table = KeyTable::default();
        let variant = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::CUTOUT);
        let local = u32::from(variant.bits()) | KEY_SPLIT | KEY_MIRRORED;
        let mesh = Of::default();
        let plain = key(&mut table, 5, local, mesh).unwrap();
        assert_eq!(
            parts(&table, plain),
            Some((5, KEY_SPLIT | KEY_MIRRORED, variant, mesh))
        );
        // the key's number repeats the variant, in the pass's range
        assert_eq!(keys::pass_of(plain), Some(keys::Pass::Gbuffer));
        assert_eq!(keys::local(plain) & 0x3ff, u32::from(variant.bits()));
        let half = key(&mut table, 5, local | KEY_HALF_VIEW_DEPTH, mesh).unwrap();
        assert_eq!(
            parts(&table, half),
            Some((
                5,
                KEY_SPLIT | KEY_MIRRORED | KEY_HALF_VIEW_DEPTH,
                variant,
                mesh
            ))
        );
        // a kind and a stream mask are keys of their own, and each is the same key asked again
        let skinned = Of {
            kind: 3,
            streams: 8,
            ..Of::default()
        };
        let other = key(&mut table, 5, local, skinned).unwrap();
        assert!(other != plain && other != half);
        assert_eq!(parts(&table, other).unwrap().3, skinned);
        assert_eq!(key(&mut table, 5, local, mesh), Some(plain));
        // a number the table never gave is no key of the pass's
        assert_eq!(parts(&table, keys::key(keys::Pass::Gbuffer, 7).unwrap()), None);
    }

    #[test]
    fn the_view_depth_is_a_half_float_on_a_device_that_cannot_filter_32_bit_floats() {
        let caps = |float32_filterable| Caps {
            float32_filterable,
            ..Caps::default()
        };
        assert_eq!(view_depth_format(caps(true)), TextureFormat::R32Float);
        assert_eq!(view_depth_format(caps(false)), TextureFormat::R16Float);
    }
}
