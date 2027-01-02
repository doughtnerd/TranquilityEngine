//! Stage 5, the passes (ADR 0827; `architecture.md` sections 3.2 and 8, `api-and-models.md` sections 5.5 and 6,
//! `proof-layouts.md` sections 2.7 and 6): what the core draws. In the proof that is the main light's shadow
//! cascades, from the cascade passes' ranges and the caster geometry, through [`render_device::Device`].
//!
//! In a frame: [`reserve`] grows the pass's command and upload scratch; [`run`] turns the plan into the passes to
//! draw (no device call); the host then has them drawn at the two seams of its own frame ([`execute_seam`], ruling
//! R49), before and after its own shadow pass. [`execute`], the whole frame's draw, has nothing of its own in the
//! proof: it moves the pipelines along.
//!
//! **Not ready is not an error.** A seam answers [`Status::NotReady`] when something a draw of the frame needs is
//! not there yet, and then no seam of that frame draws anything ([`cascades`]). The host draws the frame's cascades
//! itself and asks again next frame.
//!
//! Until the crates that own them exist (`render-assets`, `render-shader`: later stages), the entry points for the
//! geometry and textures the passes draw with, and for their shaders and pipelines, are here too:
//! - [`mesh_alloc`] and [`mesh_commit`]: a mesh row's vertex and index bytes to the device ([`geometry`]);
//! - [`shader_register`]: another text for the caster shader ([`shader`]);
//! - [`pipeline_request`] and [`pipeline_stats`]: the pipelines to have made before a frame needs them, and how
//!   many are pending, made and failed.
//!
//! A cutout's alpha texture is not allocated here in the proof: it is the host's own texture, imported into the slot
//! its material row's `alpha_slot` names (layout revision 6), as the cascade map is; [`texture_release`] ends a
//! slot's hold on one (task B20). Material textures are the core's texture table's (`gpu/textures.rs`).

//!
//! # The core frame (ADR 0834; seam T14 of `docs/plans/2026-12-core-frame.md`)
//!
//! With `Graphics.renderCore.frame` on, the core draws the whole frame: [`execute_core_frame`], called once a frame by
//! `render_core::frame::execute_frame`, sets up the passes of [`CORE_FRAME`] in that order (the cascades, the local
//! shadow maps, geometry, colour, tone map, present) and runs them in the order the frame graph gives their passes
//! (D1b; a module whose passes were all culled, or that declared none, does not run). Each is a module of its own
//! file, filled by its task without opening this one (and the kinds, below, each a file of `passes/kinds`):
//!
//! | Module | Task | State |
//! |---|---|---|
//! | `shadows` | C17 (seam S0a's stub; the shadow rows' contract heads its file) | `ShadowsState` |
//! | `local_shadows` | C7a (seam S0a's stub) | `LocalShadowsState` |
//! | `gbuffer` | C7b | `GbufferState` |
//! | `colour` | F5 | `ColourState` |
//! | `tonemap` | D11a′ | `TonemapState` |
//! | `present` | D23 | `PresentState` |
//!
//! Every one has the same entry points: `reserve(&mut State, &Capacities) -> Status` (from [`reserve`], in
//! `frame_begin`), `setup(&mut State, &mut GraphState, &FrameContext, &mut Pipelines)` (declare into the graph, and
//! ask for the frame's pipeline keys before the manager is serviced, so a key first asked for is asked of the device
//! the same frame) and
//! `execute<D: Device>(&mut State, &mut CoreFrame<'_, D>) -> Status` (draw), and `impl PipelineSource for State` for
//! the keys of its range ([`crate::pipeline::keys`]), which [`core_pipelines`] routes to it. The cascades path
//! ([`run`], [`execute`], [`execute_seam`], [`execute_group`]) is the hybrid frame's and does not change.
//!
//! **The frame's lights** (`lighting`, seam S3 of milestone CM4): group 3 of every lit pipeline. The dispatcher has
//! it written before the colour pass's `setup`, from the frame's tables, the cascade pass's receiver values
//! (`shadows::receiver`) and what modules outside the graph give (`lighting::Given`).
//!
//! # The kinds, and the dispatcher's rule (CM3, seam S0c)
//!
//! **What is drawn comes from the kinds** ([`kinds`]): a kind is one source of draws, the four passes that draw
//! (`gbuffer`, `colour`, `shadows`, `local_shadows`) draw the kinds' records and know no kind, and a kind may declare
//! passes of its own at any place of the frame. The core frame is generic over the table of kinds
//! ([`execute_core_frame_with`]); [`execute_core_frame`] runs it with the engine's ([`kinds::BuiltIn`]), which the
//! passes' state holds.
//!
//! **The dispatcher steps pass by pass.** After the graph is compiled, the frame is the graph's order of running
//! passes, cut into *runs*: consecutive passes that one module, or one kind, declared ([`schedule`]). Each run is
//! performed where the order puts it, by one call of its owner's `execute` with the run's passes ([`kinds::Run`]),
//! so a module (or a kind) whose passes sit at several places of the frame is called once at each place and draws
//! there only the passes of that run. A kind's passes are declared in its `setup` before a module of [`CORE_FRAME`]
//! (`Kind::setup`, called before that module's own): a pass that names no graph kind and no phase runs where the
//! pass declared before it does, so "before the geometry pass" is `setup(Pass::Gbuffer)` and "after the geometry
//! pass" is `setup(Pass::Colour)`; a pass that names a kind, a phase or a pass to follow goes where the graph puts
//! it. What a module does once a frame (its uploads, its first-frame clears) it does in its first run
//! ([`kinds::Run::first`]). Timings are the device passes' own tags ([`timing_tag`]), whoever recorded them.
//!
//! **The shadow passes' room** counts what every module and every kind after them will declare
//! ([`passes_after`]: each module's own count, and `Kind::passes_wanted`).
//!
//! # Compute passes, indirect draws and buffer copies (CM3, seam S0b)
//!
//! A pass records a device pass through one of two wrappers, which count what the device recorded into the frame's
//! [`Drawn`]: [`render_pass`] its draws, [`compute_pass`] its dispatches. A copy pass no module declared is the
//! dispatcher's ([`Who::Copy`]): its texture copies and its buffer copies (`graph::copy` records both).
//!
//! **What an indirect draw counts** (ruling R102: F12 reads the frame's draw counts, indirect draws included). An
//! indirect draw (`PassCommand::DrawIndirect`, `DrawIndexedIndirect`) is **one draw call**, as a direct draw is
//! whatever its instance count: [`Drawn::add`] counts it. Its **triangles are in a buffer on the GPU**, written by a
//! kernel, which the CPU does not read in the frame that draws them, so the count is **the one the pass states**
//! ([`Drawn::indirect`], after the pass is recorded): what the pass knows without waiting, which is its to choose and
//! to say in its own notes. A pass whose kernel's counters are read back (the clusters') states the last answered
//! frame's count, a frame or a few late; a pass with no readback states what it wrote the arguments for (the
//! triangles before the GPU's cull: an upper bound). A pass that states nothing adds none, and the frame's
//! `triangles` are then the direct draws' alone. Stated counts are added, never checked: nothing on the CPU could.

mod caster_draws;
pub mod captures;
mod cascades;
mod colour;
pub mod distance_field;
pub mod environment;
mod fog;
mod froxels;
mod gbuffer;
mod geometry;
pub mod global_illumination;
pub mod kinds;
pub mod lighting;
mod local_shadows;
mod many_lights;
mod material_shape;
mod planar;
mod present;
mod rect;
mod scene;
mod shader;
mod shader_key;
mod shadows;
mod sky;
mod sources;
mod temporal;
mod tonemap;
mod virtual_shadows;

use alloc::boxed::Box;
use render_abi::{Status, View};
use render_device::{
    ComputeCommand, ComputePassDesc, Device, DeviceError, DeviceResult, EncoderId, PassCommand,
    RenderPassDesc,
};

use crate::gpu::GpuContext;
use crate::graph::{self, GraphState, PassId, PassSpan, PassWork};
use geometry::Sent;
use kinds::{Kinds, Run};
use crate::pipeline::keys::Pass;
use crate::pipeline::{self, PipelineState, Pipelines};
use crate::refused::Of;
use crate::results::Results;
use crate::scene::handles::index_of;
use crate::{Capacities, FrameContext};

pub use sources::CorePipelines;
// D23: the present surfaces' bodies (`render-wasm`'s `exports/present.rs`).
pub use present::{
    attach as present_surface_attach, configure as present_surface_configure,
    release as present_surface_release,
};

/// The passes' own state: device ids, pipelines by key, the caster geometry, the command scratch, and the core
/// frame's passes.
#[derive(Debug, Default)]
pub struct PassesState {
    geometry: geometry::Geometry,
    source: shader::Source,
    cascades: cascades::Cascades,
    scene: scene::SceneState,
    shadows: shadows::ShadowsState,
    local_shadows: local_shadows::LocalShadowsState,
    gbuffer: gbuffer::GbufferState,
    environment: environment::EnvironmentState,
    /// The reflection probes' cubes and the probe volumes (task D13b).
    captures: captures::CapturesState,
    /// The mirrors' pictures (task D13c).
    planar: planar::PlanarState,
    /// The contact shadows' channels, the last frame's until the next chooses.
    contact: kinds::contact_shadows::Channels,
    lighting: lighting::LightingState,
    /// The many lights (task D8c2). Boxed: seven chains' states, moved with this one's.
    many_lights: Box<many_lights::ManyLights>,
    /// Global illumination (task D8c3). Boxed, as they are.
    global_illumination: Box<global_illumination::GlobalIllumination>,
    froxels: froxels::FroxelsState,
    colour: colour::ColourState,
    sky: sky::SkyState,
    fog: fog::FogState,
    temporal: temporal::TemporalState,
    tonemap: tonemap::TonemapState,
    present: present::PresentState,
    /// The engine's kinds ([`kinds::BuiltIn`]): what [`execute_core_frame`] draws the frame with.
    kinds: Held,
}

/// The engine's kinds in their place, `None` while a frame has them ([`PassesState::take_kinds`]). Boxed: the table is
/// some 80 KiB, and it is taken out and put back every frame.
#[derive(Debug)]
struct Held(Option<Box<kinds::BuiltIn>>);

impl Default for Held {
    fn default() -> Self {
        Held(Some(Box::default()))
    }
}

/// Said where the kinds are asked for while a frame has them.
const IN_PLACE: &str = "the kinds are in their place between frames";

impl PassesState {
    /// Takes the engine's kinds out of the state for a frame drawn through [`execute_core_frame_with`] (they are a
    /// field of the state the frame also borrows); [`Self::put_kinds`] puts them back. Moves a pointer, allocates nothing.
    pub(crate) fn take_kinds(&mut self) -> Box<kinds::BuiltIn> {
        self.kinds.0.take().expect(IN_PLACE)
    }

    /// Puts back the kinds [`Self::take_kinds`] took.
    pub(crate) fn put_kinds(&mut self, kinds: Box<kinds::BuiltIn>) {
        self.kinds = Held(Some(kinds));
    }

    /// The engine's kinds where they are, for a reader between frames (task F25b: the diagnostics record reads what
    /// the GPU instance cull last counted, `instance_cull::counted`, without moving the table out and back).
    pub(crate) fn kinds_mut(&mut self) -> &mut kinds::BuiltIn {
        self.kinds.0.as_mut().expect(IN_PLACE)
    }

    /// [`Self::kinds_mut`], to read.
    pub(crate) fn kinds(&self) -> &kinds::BuiltIn {
        self.kinds.0.as_ref().expect(IN_PLACE)
    }

    /// `Diagnostics.environment_settled` ([`environment::EnvironmentState::settled`]).
    pub fn environment_settled(&self) -> u32 {
        self.environment.settled()
    }

    /// `Diagnostics.probe_capture` ([`captures::CapturesState::answer`]).
    pub fn probe_capture(&self) -> u32 {
        self.captures.answer()
    }

    /// The engine's registry (seam S0h; [`kinds::Registry`], the first of [`kinds::BuiltIn`]): what the boundary
    /// registers shaders and plugins with, gives the host's buffers to before a frame, and reads refusals from.
    pub fn registry(&mut self) -> &mut kinds::Registry {
        &mut self.kinds_mut().0
    }
}

/// The core frame's passes, in the order [`execute_core_frame`] sets them up (the order they declare in): the shadow
/// maps first (seam S0a). They execute in the graph's order ([`graph::GraphState::order`]), which today is this one.
pub const CORE_FRAME: [Pass; 6] = [
    Pass::Shadows,
    Pass::LocalShadows,
    Pass::Gbuffer,
    Pass::Colour,
    Pass::Tonemap,
    Pass::Present,
];

/// A timed pass's tag ([`render_device::RenderPassDesc::timestamp`]) on the core frame: the frame's number in the
/// high 24 bits and the pass's name ([`render_abi::tables::pass_name`]) in the low 8, so a timing that arrives frames later
/// still says which pass of which frame it measured (`frame.rs` writes it as a `PassTime`; C9).
pub fn timing_tag(frame: u32, name: u32) -> u32 {
    (frame << 8) | (name & 0xFF)
}

/// The pass's name in a [`timing_tag`].
pub fn timing_name(tag: u32) -> u32 {
    tag & 0xFF
}

/// The frame a [`timing_tag`] was made in, given the frame it is read in (`now`): the newest frame at or before
/// `now` whose low 24 bits are the tag's.
pub fn timing_frame(tag: u32, now: u32) -> u32 {
    now.wrapping_sub(now.wrapping_sub(tag >> 8) & 0x00FF_FFFF)
}

/// What a pass of the core frame is given to draw with, each frame ([`execute_core_frame`]).
pub struct CoreFrame<'a, D: Device> {
    /// The frame's context: the tables, the lists and every stage's published output, the summary, the rings.
    pub frame: &'a mut FrameContext,
    /// The attached device.
    pub device: &'a mut D,
    /// The frame graph, compiled for this frame: the targets by name ([`crate::graph::names`]).
    pub graph: &'a mut GraphState,
    /// The GPU context: buffer and texture pools, the bind-group cache, labels.
    pub gpu: &'a mut GpuContext,
    /// The pipeline manager: a pass asks for its keys ([`Pipelines::request`]) and resolves its draws' slots
    /// ([`Pipelines::resolve`]).
    pub pipelines: &'a mut Pipelines,
    /// The present surface the frame finishes on (`execute_frame`'s argument; `exports/present.rs`' handle), 0 for
    /// none: the frame draws its targets and presents nothing.
    pub surface: u32,
    /// What the frame's device passes drew so far (task S1): each pass records through [`render_pass`], which counts
    /// a device pass's draws once the device recorded it. The summary's `draw_calls` and `triangles` at the end.
    pub drawn: Drawn,
    /// The meshes' vertex and index buffers (`mesh_alloc`, `mesh_commit`), for the passes' own files.
    #[allow(dead_code)]
    geometry: &'a geometry::Geometry,
}

/// The device draws a core frame issued and the triangles they drew (task S1): what `Graphics.frameStats.drawCalls`
/// and `.triangles` mean on Babylon's frame (`FrameStats` in `src/engine/render/frameStats.ts`: "in every pass this
/// frame"), counted the way Babylon counts them (`babylon/drawCounter.ts`, Babylon's `_reportDrawCall`): one draw a
/// draw command whatever its instance count, and its triangles a third of its indices (or vertices) times its
/// instances. Every pass that records a draw counts: the shadow maps, geometry, colour (its background fills too),
/// tone map, present. A draw a pass skipped (its pipeline not ready, its mesh not committed) was never recorded and
/// is not counted; a device pass the device refused recorded nothing and counts nothing.
///
/// An indirect draw is one draw; its triangles are the ones its pass states ([`Self::indirect`]; the module's notes).
/// A compute pass's dispatches are counted beside the draws ([`compute_pass`]); they are no draw call and no
/// triangle, and no field of the summary holds them yet.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Drawn {
    /// Draw commands recorded, indirect ones included.
    pub calls: u32,
    /// Their triangles, every instance counted (saturating): the direct draws' own, and what the passes stated for
    /// their indirect draws.
    pub triangles: u32,
    /// Of `calls`, the indirect draws.
    pub indirect_calls: u32,
    /// Dispatches recorded in compute passes, indirect ones included.
    pub dispatches: u32,
}

impl Drawn {
    /// Adds the draws of `commands`, one device pass the device recorded. Every pipeline of the core draws triangle
    /// lists. An indirect draw adds one call and no triangle: its pass states those ([`Self::indirect`]).
    pub fn add(&mut self, commands: &[PassCommand]) {
        for command in commands {
            let (count, instances) = match *command {
                PassCommand::DrawIndirect { .. } | PassCommand::DrawIndexedIndirect { .. } => {
                    self.calls = self.calls.saturating_add(1);
                    self.indirect_calls = self.indirect_calls.saturating_add(1);
                    continue;
                }
                PassCommand::Draw {
                    vertex_count,
                    instance_count,
                    ..
                } => (vertex_count, instance_count),
                PassCommand::DrawIndexed {
                    index_count,
                    instance_count,
                    ..
                } => (index_count, instance_count),
                _ => continue,
            };
            self.calls = self.calls.saturating_add(1);
            let triangles = u64::from(count / 3) * u64::from(instances);
            self.triangles = self
                .triangles
                .saturating_add(u32::try_from(triangles).unwrap_or(u32::MAX));
        }
    }

    /// Adds `triangles`: what a pass states its indirect draws drew, every instance counted, once the device
    /// recorded them (the module's notes say which count a pass states). The calls were counted by [`Self::add`].
    pub fn indirect(&mut self, triangles: u32) {
        self.triangles = self.triangles.saturating_add(triangles);
    }

    /// Adds the dispatches of `commands`, one compute pass the device recorded.
    pub fn add_dispatches(&mut self, commands: &[ComputeCommand]) {
        let dispatches = commands
            .iter()
            .filter(|command| {
                matches!(
                    command,
                    ComputeCommand::Dispatch { .. } | ComputeCommand::DispatchIndirect { .. }
                )
            })
            .count();
        self.dispatches = self
            .dispatches
            .saturating_add(u32::try_from(dispatches).unwrap_or(u32::MAX));
    }
}

/// [`Device::render_pass`] for a pass of the core frame: records the device pass and, when the device recorded it,
/// counts its draws into `drawn` ([`Drawn::add`]).
pub fn render_pass<D: Device>(
    device: &mut D,
    drawn: &mut Drawn,
    encoder: EncoderId,
    desc: &RenderPassDesc<'_>,
    commands: &[PassCommand],
    dynamic_offsets: &[u32],
) -> DeviceResult<()> {
    let recorded = device.render_pass(encoder, desc, commands, dynamic_offsets);
    if recorded.is_ok() {
        drawn.add(commands);
    }
    recorded
}

/// [`Device::compute_pass`] for a pass of the core frame (CM3, seam S0b), as [`render_pass`] is for a render pass:
/// records the compute pass and, when the device recorded it, counts its dispatches into `drawn`
/// ([`Drawn::add_dispatches`]). A kernel whose pipeline is not ready ([`Pipelines::resolve_compute`] answers the null
/// id) is the pass's to leave out before it calls: the device refuses a pass that sets a null pipeline.
pub fn compute_pass<D: Device>(
    device: &mut D,
    drawn: &mut Drawn,
    encoder: EncoderId,
    desc: &ComputePassDesc<'_>,
    commands: &[ComputeCommand],
    dynamic_offsets: &[u32],
) -> DeviceResult<()> {
    let recorded = device.compute_pass(encoder, desc, commands, dynamic_offsets);
    if recorded.is_ok() {
        drawn.add_dispatches(commands);
    }
    recorded
}

/// The core frame's dispatching pipeline source over `state`'s passes and the engine's kinds: what the manager is
/// serviced with for the core frame ([`execute_core_frame`]). Routes each key to the source in its pass's own file
/// (or its kind's) by its range.
pub fn core_pipelines(state: &PassesState) -> CorePipelines<'_> {
    core_pipelines_with(state, state.kinds())
}

/// [`core_pipelines`] with the table of kinds `kinds` (the one the frame is drawn with,
/// [`execute_core_frame_with`]).
pub(crate) fn core_pipelines_with<'a, K: Kinds>(
    state: &'a PassesState,
    kinds: &'a K,
) -> CorePipelines<'a, K> {
    CorePipelines {
        shadows: &state.shadows,
        local_shadows: &state.local_shadows,
        shapes: state.scene.shapes(),
        lighting: state.lighting.layout(),
        gbuffer: &state.gbuffer,
        many_lights: &state.many_lights,
        global_illumination: &state.global_illumination,
        froxels: &state.froxels,
        colour: &state.colour,
        fog: &state.fog,
        sky: &state.sky,
        temporal: &state.temporal,
        tonemap: &state.tonemap,
        present: &state.present,
        kinds,
    }
}

/// The graph passes the modules of [`CORE_FRAME`] after `after`, and the kinds at the places after it, declare at
/// most this frame: what the shadow passes leave of the graph's room ([`graph::MAX_PASSES`]). The geometry, colour
/// and tone map passes one each and one more each for every own target set the frame has (`scene::own_targets`),
/// the present pass one, and what each kind says it will declare before each of those modules
/// (`Kind::passes_wanted`); and the captures and the mirrors (`lighting::captures_wanted`). The local shadow maps' own rows are not counted here: the cascade pass gives them a
/// share of the room (`shadows::setup`).
pub(super) fn passes_after<K: Kinds>(
    after: Pass,
    kinds: &K,
    graph: &GraphState,
    frame: &FrameContext,
) -> usize {
    let sets = scene::own_targets(frame, graph).count();
    let mut total = lighting::captures_wanted(frame);
    let mut later = false;
    for pass in CORE_FRAME {
        if later {
            total += kinds.passes_wanted(pass, graph, frame);
            total += match pass {
                Pass::Gbuffer => gbuffer::passes_wanted(sets),
                Pass::Colour => {
                    many_lights::passes_wanted(frame, sets)
                        + global_illumination::passes_wanted(frame, sets)
                        + froxels::passes_wanted(frame, sets)
                        + colour::passes_wanted(sets)
                        + sky::passes_wanted(frame, sets)
                }
                Pass::Tonemap => {
                    fog::passes_wanted(frame, sets) + temporal::passes_wanted(frame, sets) + tonemap::passes_wanted(sets)
                }
                Pass::Present => present::passes_wanted(),
                _ => 0,
            };
        }
        later |= pass == after;
    }
    total
}

/// The share of the surface's size each way the frame's cameras are drawn at (`View.dr_scale`, one for the whole canvas:
/// `render_plan::views`), 1 in a frame with none.
fn drawn_scale(frame: &FrameContext) -> f32 {
    let views = frame.scene.views();
    let rows = usize::from(frame.settings.view_count).min(frame.scene.rows(View::DESC.id) as usize);
    // SAFETY: inside `execute_frame`, after the plan that published the view table and before the next `frame_begin`.
    let (kinds, scales) = unsafe { (views.column(View::kind), views.column(View::dr_scale)) };
    let canvas = kinds.iter().zip(scales).take(rows).find(|(kind, _)| scene::CANVAS_KINDS.contains(kind));
    canvas.map_or(1.0, |(_, &scale)| scale)
}

/// The core frame's passes for one frame (class A2; seam T14), on `device`, after `plan`: the mesh geometry told which
/// device it draws on ([`geometry::Geometry::attach`]), the graph's [`graph::begin`], each pass's `setup` in
/// [`CORE_FRAME`] order (each may ask the pipelines for its keys), [`graph::compile`], the pipeline manager moved along with
/// [`core_pipelines`] ([`pipeline::service`]), then each pass's `execute` in the graph's order (`schedule`). The
/// device's frame is polled before and ended after, by the caller (`render_core::frame::execute_frame`).
///
/// Returns `Ok`, or the first status that was not: the graph's (and no pass runs), [`Status::Device`] when the
/// device was lost while the pipelines moved along (and no pass runs), or the first pass's that was not `Ok` (the
/// passes after it still run, but after [`Status::Device`]). A pass not ready skips its draws and counts them; it
/// answers `Ok`.
///
/// **The frame's draws** (task S1): the summary's `draw_calls` and `triangles` are set to what the passes recorded
/// ([`Drawn`]), replacing the plan's (the cascade planner's, which plans nothing on a core frame); 0 when the frame
/// stops before its passes. The caller publishes the summary again (`render_core::frame::execute_frame`).
pub fn execute_core_frame<D: Device>(
    state: &mut PassesState,
    graph: &mut GraphState,
    pipeline: &mut PipelineState,
    gpu: &mut GpuContext,
    frame: &mut FrameContext,
    device: &mut D,
    surface: u32,
) -> Status {
    let mut kinds = state.take_kinds();
    let status =
        execute_core_frame_with(state, &mut *kinds, graph, pipeline, gpu, frame, device, surface);
    state.put_kinds(kinds);
    status
}

/// [`execute_core_frame`] with the table of kinds `kinds` (the module's notes, "The kinds"): the frame's draws are
/// what these kinds give, and their passes run where the graph's order puts them. The engine's frame is this
/// function with [`kinds::BuiltIn`]; a table of another crate's (a test's kinds before the engine's) is drawn the
/// same way, after `Kinds::reserve` has sized it as [`reserve`] sizes the engine's.
#[allow(clippy::too_many_arguments)]
pub fn execute_core_frame_with<D: Device, K: Kinds>(
    state: &mut PassesState,
    kinds: &mut K,
    graph: &mut GraphState,
    pipeline: &mut PipelineState,
    gpu: &mut GpuContext,
    frame: &mut FrameContext,
    device: &mut D,
    surface: u32,
) -> Status {
    // S1: the summary's counts are the draws this call records; a frame that stops before its passes drew none
    frame.summary.draw_calls = 0;
    frame.summary.triangles = 0;
    // The meshes' buffers are the device's that made them: on another device every mesh is uncommitted before a pass
    // reads one, so no draw gets an id of the device before (the cascades' service says the same on its path).
    state.geometry.attach(device.epoch());
    // Q34: what the device has said since of the memory it was asked for, before a pass draws with any of it.
    state.geometry.answers(device, &mut frame.results);
    gpu.texture_answers(device, &mut frame.results);
    // the environment's cube, filtered in encoders of its own before the frame's: no pass of the graph
    let environment = environment::EnvironmentInputs::of(&frame.settings);
    // the sky first, whose light is the environment's where the World has one
    let (table, fog_light) = (state.lighting.table(device.epoch()), state.lighting.fog_light());
    sky::prepare(&mut state.sky, table, fog_light, frame, gpu, device);
    let baked = state.sky.light(frame, fog_light);
    environment::prepare(&mut state.environment, &environment, baked.as_ref(), gpu, device);
    global_illumination::prepare(&mut state.global_illumination, frame, gpu, device);
    // the probes, whose cubes are filtered the same way
    captures::prepare(&mut state.captures, state.global_illumination.grid(), frame, gpu, device);
    // before anything is declared: the kind that marches and the lights' records both read it
    state.contact = state.contact.next(frame);
    let lights = lighting::Given {
        sky: state.environment.sky(&environment),
        contact: state.contact,
        clouds: state.sky.cloud_shadow(frame),
        ..lighting::Given::default()
    };
    // D23: the frame's present surface and the present pass's layout on this device, and the graph's surface size
    // from that surface, before any pass declares.
    present::begin(&mut state.present, graph, device, surface);
    // and the size the cameras' pictures are drawn at, which the anti-aliasing makes the surface's again
    let [width, height] = rect::drawn_size(graph.surface_size(), drawn_scale(frame));
    graph.set_internal_size(width, height);
    tonemap::begin(&mut state.tonemap, graph, gpu, device);
    graph::begin(graph, frame);
    captures::declare(&state.captures, graph);
    let pipelines = &mut pipeline.pipelines;
    scene::plan(&mut state.scene, kinds, graph, frame);
    // each module's passes, and each kind's at each place, as the graph numbers them: what tells the dispatcher
    // whose a pass is
    let mut spans = [PassSpan::default(); CORE_FRAME.len()];
    let mut owners = kinds::Owners::default();
    // the host's buffers given for this frame, for every kind's setup wherever it sits in the table (a copy: `setup`
    // borrows the table that holds them)
    let mut given = [kinds::HostBuffer::default(); kinds::registry::HOST_BUFFERS_MOST];
    let host = kinds.host_buffers();
    let given_count = host.len().min(given.len());
    given[..given_count].copy_from_slice(&host[..given_count]);
    for (span, pass) in spans.iter_mut().zip(CORE_FRAME) {
        // the kinds' passes that sit before this module's
        kinds.setup(
            0,
            pass,
            &mut kinds::Setup {
                graph: &mut *graph,
                frame: &*frame,
                pipelines: &mut *pipelines,
                host: &given[..given_count],
                contact: state.contact,
                caps: device.caps(),
            },
            &mut owners,
        );
        let mark = graph.mark();
        match pass {
            Pass::Shadows => shadows::setup(&mut state.shadows, kinds, graph, frame, pipelines),
            Pass::LocalShadows => {
                local_shadows::setup(&mut state.local_shadows, kinds, graph, frame, pipelines)
            }
            Pass::Gbuffer => {
                gbuffer::setup(&mut state.gbuffer, &state.scene, graph, frame, pipelines)
            }
            Pass::Colour => {
                // the lights, before the first pass that draws with them: the shadow passes filled their receivers in
                // their own setups (they are earlier in `CORE_FRAME`), so the lights' maps are this frame's
                let targets = scene::own_targets(frame, graph);
                // the fog is worked out before them, for a view's row says where its froxels are, and made after, for
                // they light it (its particles: none yet, their systems' feed is a later milestone's)
                froxels::plan(
                    &mut state.froxels,
                    state.scene.view_draws(),
                    &targets,
                    &[],
                    graph,
                    frame,
                    pipelines,
                );
                // the mirrors, which the lights' rows name the layer of
                planar::setup(&mut state.planar, state.scene.view_draws(), &targets, graph, frame, gpu, device);
                // which of the local lights the many lights light, before the lights' records say so
                lighting::setup_atlas(&mut state.lighting, graph, frame);
                many_lights::setup(
                    &mut state.many_lights,
                    &state.lighting,
                    froxels::air(&state.froxels),
                    frame.served.any() && state.scene.shapes_light(kinds),
                    &targets,
                    &mut kinds::Setup {
                        graph: &mut *graph,
                        frame: &*frame,
                        pipelines: &mut *pipelines,
                        host: &given[..given_count],
                        contact: state.contact,
                        caps: device.caps(),
                    },
                );
                global_illumination::setup(
                    &mut state.global_illumination,
                    &state.lighting,
                    lights.sky.as_ref(),
                    &targets,
                    &mut kinds::Setup {
                        graph: &mut *graph,
                        frame: &*frame,
                        pipelines: &mut *pipelines,
                        host: &given[..given_count],
                        contact: state.contact,
                        caps: device.caps(),
                    },
                );
                if let Some(volumes) = state.global_illumination.volumes() {
                    state.captures.world_probes(&volumes);
                }
                lighting::setup(
                    &mut state.lighting,
                    state.scene.view_draws(),
                    &targets,
                    lighting::Maps {
                        suns: shadows::receiver(&state.shadows),
                        locals: &state.local_shadows,
                    },
                    lighting::Given {
                        froxels: froxels::rows(&state.froxels),
                        sampled: many_lights::sampled(frame),
                        gathered: state.global_illumination.gathered(),
                        captures: [
                            state.captures.probes(),
                            lighting::Records::default(),
                            state.captures.volumes(),
                            lighting::Records::default(),
                        ],
                        ..lights
                    },
                    graph,
                    frame,
                );
                froxels::declare(&mut state.froxels, &state.many_lights, graph, frame);
                // what stands behind what the colour pass draws, and the fog over both: in a mirror before its picture is
                // taken, elsewhere the sky after the colour, and the fog over all that lights it (`Pass::Tonemap`)
                let views = state.scene.view_draws();
                let (sky, fog, planar) = (&mut state.sky, &mut state.fog, &mut state.planar);
                sky::setup(sky, views, &targets, state.environment.of_map(), graph, frame, pipelines);
                fog::setup(fog, views, &targets, sky.fog_scale(&frame.settings), graph, frame, pipelines);
                colour::setup(&mut state.colour, &state.scene, graph, frame, pipelines, |graph| {
                    sky::declare(sky, &targets, graph, true);
                    fog::declare(fog, &targets, graph, true);
                    planar::declare(planar, &targets, graph, frame)
                });
                sky::declare(sky, &targets, graph, false)
            }
            Pass::Tonemap => {
                // over what every pass before it lit, the reflections included (ruling R165)
                let targets = scene::own_targets(frame, graph);
                // (the fog is between the eye and a surface, not on it)
                global_illumination::setup_keep(
                    &mut state.global_illumination,
                    &mut kinds::Setup {
                        graph: &mut *graph,
                        frame: &*frame,
                        pipelines: &mut *pipelines,
                        host: &given[..given_count],
                        contact: state.contact,
                        caps: device.caps(),
                    },
                );
                fog::declare(&mut state.fog, &targets, graph, false);
                let (temporal, views) = (&mut state.temporal, state.scene.view_draws());
                temporal::setup(temporal, views, &targets, graph, frame, pipelines);
                tonemap::setup(&mut state.tonemap, graph, frame, pipelines, |set| temporal.output(set))
            }
            Pass::Present => present::setup(&mut state.present, graph, frame, pipelines),
            _ => {}
        }
        *span = graph.since(mark);
    }
    // of no module's span: the dispatcher copies it (`Who::Copy`)
    captures::declare_face(&mut state.captures, &scene::own_targets(frame, graph), graph);
    let status = graph::compile(graph, frame, gpu, device);
    // the layouts the scene passes' new keys are described with; a refused one's pipelines fail and are counted
    scene::make_layouts(&mut state.scene, device);
    if !status.is_ok() {
        frame.shadow_plan.forget_all(); // no shadow pass runs: nothing the plan kept as drawn was
        return status;
    }
    if pipeline::service(
        pipeline,
        gpu,
        frame,
        device,
        &kinds::decals::Composed { source: core_pipelines_with(state, &*kinds), kinds: &*kinds },
    )
    .is_err()
    {
        frame.shadow_plan.forget_all(); // as above
        return Status::Device;
    }
    captures::fill(&mut state.captures, graph, gpu, device, &mut frame.results);
    // (a draw whose pipeline is still being made is skipped: such a frame's face is drawn again)
    let settled = pipeline.pipelines.stats()[0] == 0;
    let mut order = [PassId::NONE; graph::MAX_PASSES];
    let mut steps = [Step::default(); graph::MAX_PASSES];
    let mirrors = |pass| state.planar.has(pass);
    let count = schedule(graph, &spans, owners.as_slice(), mirrors, &mut order, &mut steps);
    let steps = &steps[..count];

    let PassesState {
        geometry,
        scene,
        shadows,
        local_shadows,
        gbuffer,
        lighting,
        many_lights,
        global_illumination,
        froxels,
        colour,
        sky,
        fog,
        temporal,
        tonemap,
        present,
        captures,
        planar,
        ..
    } = state;
    let mut context = CoreFrame {
        frame,
        device,
        graph,
        gpu,
        pipelines: &mut pipeline.pipelines,
        surface,
        drawn: Drawn::default(),
        geometry,
    };
    let mut first = Status::Ok;
    for step in steps {
        let run = Run {
            passes: &order[usize::from(step.from)..usize::from(step.from + step.count)],
            first: step.first,
        };
        let status = match step.who {
            Who::Module(at) => match CORE_FRAME[at] {
                Pass::Shadows => shadows::execute(shadows, &run, &mut context),
                Pass::LocalShadows => local_shadows::execute(local_shadows, &run, &mut context),
                Pass::Gbuffer => gbuffer::execute(gbuffer, scene, &run, &mut context),
                // the lights' lists, then what reads them
                Pass::Colour => match lighting::execute(lighting, &run, &mut context) {
                    Status::Ok => match light_first(many_lights, global_illumination, &run, &mut context) {
                        Status::Ok => match froxels::execute(froxels, (lighting, many_lights), &run, &mut context) {
                            Status::Ok => match colour::execute(colour, lighting, scene, &run, &mut context) {
                                // (the fog's: the views' blocks, and what it lays on a mirror's light)
                                Status::Ok => match sky::execute(sky, lighting, &run, &mut context) {
                                    Status::Ok => fog::execute(fog, lighting, &run, &mut context),
                                    refused => refused,
                                },
                                refused => refused,
                            },
                            refused => refused,
                        },
                        refused => refused,
                    },
                    refused => refused,
                },
                Pass::Tonemap => match global_illumination::execute_keep(global_illumination, &run, &mut context) {
                    Status::Ok => match fog::execute(fog, lighting, &run, &mut context) {
                        Status::Ok => match temporal::execute(temporal, &run, &mut context) {
                            Status::Ok => tonemap::execute(tonemap, &run, &mut context),
                            refused => refused,
                        },
                        refused => refused,
                    },
                    refused => refused,
                },
                Pass::Present => present::execute(present, &mut context),
                _ => Status::Ok,
            },
            Who::Kind(at) => kinds.execute(at, &run, &mut context),
            Who::Planar => planar::execute(planar, &run, &mut context),
            Who::Copy => copy_pass(&mut context, run.passes[0]),
        };
        if first.is_ok() {
            first = status;
        }
        if status == Status::Device {
            context.frame.shadow_plan.forget_all(); // a shadow pass after this one does not run
            break;
        }
    }
    context.frame.summary.draw_calls = context.drawn.calls;
    context.frame.summary.triangles = context.drawn.triangles;
    captures::drawn(captures, first.is_ok() && settled);
    // F25b: of those calls, the indirect ones, for the diagnostics record (`Diagnostics.indirect_draws`)
    context.frame.results.drew(context.drawn.indirect_calls);
    first
}

/// Performs the passes of `run` that light a view's pixels before its surfaces are drawn: the many lights', then the
/// light from everywhere.
fn light_first<D: Device>(
    many: &mut many_lights::ManyLights,
    everywhere: &mut global_illumination::GlobalIllumination,
    run: &Run<'_>,
    frame: &mut CoreFrame<'_, D>,
) -> Status {
    match many_lights::execute(many, run, frame) {
        Status::Ok => global_illumination::execute(everywhere, run, frame),
        refused => refused,
    }
}

/// Says that what draws with a material row, or one draw of it with textures of its own (`of`), is left out of a pass
/// (`left_out`: "is not drawn", "casts no shadow"), for what the device just refused of its group ([`crate::refused`]):
/// once a pass (`name`) and `of` and reason, until that group is made (`Results::made`, with the same `name` and
/// `of`). A device that is lost refused nothing of the row's. False when the device refused nothing.
fn say_material<D: Device>(
    frame: &mut CoreFrame<'_, D>,
    name: &str,
    of: Of,
    left_out: &str,
) -> bool {
    let Some(refused) = frame.gpu.take_refused() else {
        return false;
    };
    if refused.error != DeviceError::Lost {
        frame
            .frame
            .results
            .push_refused(name, of, format_args!("{of} {left_out}: {refused}"));
    }
    true
}

/// Who performs a run of the core frame ([`schedule`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Who {
    /// [`CORE_FRAME`]'s module at this index.
    Module(usize),
    /// The kind at this place of the frame's table.
    Kind(usize),
    /// The mirrors ([`planar`]), whose passes sit between two of the colour module's.
    Planar,
    /// The dispatcher: a copy pass no module and no kind declared ([`copy_pass`]).
    #[default]
    Copy,
}

/// One step of the core frame's execution: a run, in the graph's order ([`schedule`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Step {
    who: Who,
    /// The run's passes: `count` of the scheduled order from `from` on.
    from: u16,
    count: u16,
    /// The owner's first run of the frame.
    first: bool,
}

/// The core frame's steps for this frame, into `out`, and the running passes they perform, in order, into `order`;
/// how many steps. The graph's order ([`GraphState::order`]) decides (the module's notes, "The dispatcher steps pass
/// by pass"): consecutive running passes of one owner are one run, performed there by its `execute`. A pass's owner
/// is the module of [`CORE_FRAME`] whose `setup` declared it (`spans`), else the kind whose `setup` did (`owners`);
/// (`mirrors` says which are the planar mirrors', whose passes the colour module's `setup` has among its own);
/// a module whose passes the graph culled, or that declared none (the shadow stubs on a frame without shadows), has
/// no run, and one whose passes sit at two places of the order has two. A running copy pass nobody declared (none is
/// declared today; a later pass of the dispatcher's own) is a [`Who::Copy`] step of its own; a copy pass a module
/// declared is that module's to perform in its `execute` (`graph::copy`).
fn schedule(
    graph: &GraphState,
    spans: &[PassSpan],
    owners: &[kinds::Owner],
    mirrors: impl Fn(PassId) -> bool,
    order: &mut [PassId],
    out: &mut [Step],
) -> usize {
    let mut count = 0usize;
    let mut placed = 0usize;
    for (pass, _) in graph.order() {
        let who = if mirrors(pass) {
            Who::Planar
        } else if let Some(at) = spans.iter().position(|span| span.contains(pass)) {
            Who::Module(at)
        } else if let Some(owner) = owners.iter().find(|owner| owner.span.contains(pass)) {
            Who::Kind(usize::from(owner.kind))
        } else if graph
            .targets(pass)
            .is_some_and(|targets| targets.work == PassWork::Copy)
        {
            Who::Copy
        } else {
            continue;
        };
        let Some(place) = order.get_mut(placed) else {
            break;
        };
        *place = pass;
        placed += 1;
        // one more pass of the run before it, or a run of its own
        match out[..count].last_mut() {
            Some(last) if last.who == who && who != Who::Copy => last.count += 1,
            _ => {
                let first = who == Who::Copy || !out[..count].iter().any(|step| step.who == who);
                if let Some(slot) = out.get_mut(count) {
                    *slot = Step {
                        who,
                        from: (placed - 1) as u16,
                        count: 1,
                        first,
                    };
                    count += 1;
                }
            }
        }
    }
    count
}

/// Performs copy pass `pass`, which no module declared: its copies (`graph::copy`: its texture copies, then its
/// buffer copies, CM3's seam S0b) in an encoder of its own, labelled with its name, submitted at its place in the
/// frame. [`Status::Device`] for a refusal. A readback such a pass declares is not asked for here: a readback has a
/// reader, which is a module, and the module asks (`graph::readback`) in its own `execute`.
fn copy_pass<D: Device>(context: &mut CoreFrame<'_, D>, pass: PassId) -> Status {
    let name = context
        .graph
        .targets(pass)
        .map_or("copy", |targets| targets.name);
    let device = &mut *context.device;
    let Ok(encoder) = device.encoder_begin(name) else {
        return Status::Device;
    };
    let copied = graph::copy(context.graph, pass, device, encoder);
    let submitted = device.submit(encoder);
    match (copied, submitted) {
        (Ok(_), Ok(())) => Status::Ok,
        _ => Status::Device,
    }
}

/// What [`run`] publishes. Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct PassesOut {
    /// The draws the frame's cascade passes make when the core draws them, both seams together.
    pub draws: u32,
    /// The triangles of those draws, every instance counted.
    pub triangles: u32,
}

/// Grows the command and upload scratch to `capacities`. The only place the passes allocate in a frame.
pub fn reserve(state: &mut PassesState, capacities: &Capacities) -> Status {
    let mut status = state.cascades.reserve(capacities);
    if status.is_ok() {
        status = scene::reserve(&mut state.scene, capacities);
    }
    if status.is_ok() && !state.kinds_mut().reserve(capacities) {
        status = Status::MemoryRefused;
    }
    if status.is_ok() {
        status = captures::reserve(&mut state.captures, capacities);
    }
    if status.is_ok() {
        status = planar::reserve(&mut state.planar, capacities);
    }
    for pass in CORE_FRAME {
        if !status.is_ok() {
            break;
        }
        status = match pass {
            Pass::Shadows => shadows::reserve(&mut state.shadows, capacities),
            Pass::LocalShadows => local_shadows::reserve(&mut state.local_shadows, capacities),
            Pass::Gbuffer => gbuffer::reserve(&mut state.gbuffer, capacities),
            Pass::Colour => match lighting::reserve(&mut state.lighting, capacities) {
                Status::Ok => match froxels::reserve(&mut state.froxels, capacities) {
                    Status::Ok => match colour::reserve(&mut state.colour, capacities) {
                        Status::Ok => match many_lights::reserve(&mut state.many_lights, capacities) {
                            Status::Ok => {
                                match global_illumination::reserve(&mut state.global_illumination, capacities) {
                                    Status::Ok => sky::reserve(&mut state.sky, capacities),
                                    refused => refused,
                                }
                            }
                            refused => refused,
                        },
                        refused => refused,
                    },
                    refused => refused,
                },
                refused => refused,
            },
            Pass::Tonemap => match fog::reserve(&mut state.fog, capacities) {
                Status::Ok => match temporal::reserve(&mut state.temporal, capacities) {
                    Status::Ok => tonemap::reserve(&mut state.tonemap, capacities),
                    refused => refused,
                },
                refused => refused,
            },
            Pass::Present => present::reserve(&mut state.present, capacities),
            _ => Status::Ok,
        };
    }
    status
}

/// Decides this frame's passes from the plan. Allocates nothing and calls no device. Timed in the summary's
/// `pass_us`; the draws and triangles it counts are the summary's `draw_calls` and `triangles` (on a core frame,
/// until [`execute_core_frame`] replaces them with the draws it recorded).
pub fn run(state: &mut PassesState, frame: &mut FrameContext) {
    let started = frame.now_micros();
    let (draws, triangles) = state.cascades.plan(frame);
    frame.passes = PassesOut { draws, triangles };
    frame.summary.draw_calls = draws;
    frame.summary.triangles = triangles;
    // F25b: no pass has recorded an indirect draw yet; a core frame's passes say how many they did
    // ([`execute_core_frame_with`]), and a frame whose passes the core does not draw keeps none
    frame.results.drew(0);
    let micros = frame.now_micros().saturating_sub(started);
    frame.summary.pass_us = u32::try_from(micros).unwrap_or(u32::MAX);
}

/// Draws this frame's passes on `device` (`execute`, class A2). The proof's passes are all drawn at the seams
/// ([`execute_seam`]); what is left for the frame's own call is to move the pipelines along.
pub fn execute<D: Device>(
    state: &mut PassesState,
    frame: &mut FrameContext,
    device: &mut D,
) -> Status {
    let PassesState {
        geometry,
        source,
        cascades,
        ..
    } = state;
    match cascades.service(frame, geometry, source, device) {
        Ok(()) => Status::Ok,
        Err(_) => Status::Device,
    }
}

/// Draws the passes of seam `seam` (`render_abi`'s `seam`; ruling R49) on `device`: the cascade passes whose
/// `which` is all or still before the host's own shadow pass, each layer cleared first, and the moving ones after
/// it, over what the layers hold. The passes of a layer in `leave` (bit `n`: layer `n`; ruling R59) are neither
/// cleared nor drawn: the host draws that layer whole.
///
/// [`Status::NotReady`]: something a draw of the frame needs is not there yet, and nothing was drawn, in this seam
/// or the frame's other one. [`Status::BadArgument`]: no such seam. [`Status::Device`]: the device refused a call.
pub fn execute_seam<D: Device>(
    state: &mut PassesState,
    frame: &mut FrameContext,
    device: &mut D,
    seam: u32,
    leave: u32,
) -> Status {
    let PassesState {
        geometry,
        source,
        cascades,
        ..
    } = state;
    if cascades.service(frame, geometry, source, device).is_err() {
        return Status::Device;
    }
    cascades.seam(frame, geometry, device, seam, leave)
}

/// `execute_group(GROUP_DEPTH)` (class A2; layout revision 7, rulings R59 to R63): the depth group's pass rows (today
/// the main light's cascade passes, kind 2) but those `leave` leaves, in row order, into one command buffer,
/// submitted before this returns; `done` gets each row encoded. A chain the core can't encode is decided before
/// anything is encoded and left to the host whole ([`cascades::Cascades::group`]). Returns the status and the rows
/// `leave` left.
pub fn execute_group<D: Device>(
    state: &mut PassesState,
    frame: &mut FrameContext,
    device: &mut D,
    leave: &[u32],
    done: &mut [u32],
) -> (Status, u32) {
    let PassesState {
        geometry,
        source,
        cascades,
        ..
    } = state;
    if cascades.service(frame, geometry, source, device).is_err() {
        done.fill(0);
        return (Status::Device, 0);
    }
    cascades.group(frame, geometry, device, leave, done)
}

/// `asset_declare` (class A1): declares a mesh or a texture from the descriptor at `desc`. Returns its handle, 0
/// when refused. Not in the proof: a mesh is its row, and a texture is imported.
pub fn asset_declare(_state: &mut PassesState, _kind: u32, _desc: *const u8) -> u32 {
    0
}

/// `mesh_alloc` (class A1): room for the vertex and index bytes of mesh row `mesh` (its handle) in vertex layout
/// `layout` (`render_abi`'s `mesh_vertex_layout`). Returns where the host writes them, the vertex bytes first and
/// the index bytes from the next 4-byte boundary, or null when refused ([`geometry`]).
pub fn mesh_alloc(
    state: &mut PassesState,
    mesh: u32,
    vertex_bytes: u32,
    index_bytes: u32,
    layout: u32,
) -> *mut u8 {
    state
        .geometry
        .alloc(mesh, vertex_bytes, index_bytes, layout)
}

/// What a mesh's refusals are said under (`crate::refused`).
const MESH: &str = "mesh";

/// `mesh_commit` (class A2): uploads `mesh`'s bytes and gives their room back. Until then, and after a refusal
/// here, a frame that draws the mesh is not ready. False when the device refused them: they stay, so the host
/// commits again without [`mesh_alloc`], and the refusal is on `results`' error ring once, by name (nothing is said
/// on a device that is lost: it refused nothing of the mesh's). A refusal **for good**
/// ([`PassesState::mesh_refused_for_good`]) keeps no byte, and each later commit is false without the device being
/// asked, until the mesh is allocated again. True for a mesh with nothing to send.
///
/// True too while the device has yet to say whether it had the memory ([`PassesState::mesh_waits`], task Q34): the
/// host asks the same again, once a frame, until it is over. When the device had not, the frame that hears so says it
/// on the error ring once, by name and bytes, and this is false: with the bytes gone ([`PassesState::mesh_lost`]) until
/// the mesh is allocated again, else the next try, as after any refusal ([`geometry`]).
pub fn mesh_commit<D: Device>(
    state: &mut PassesState,
    results: &mut Results,
    device: &mut D,
    mesh: u32,
) -> bool {
    if state.mesh_refused_for_good(mesh) {
        return false; // said when it was
    }
    let refused = match state.geometry.commit(device, mesh) {
        Ok(Sent::Nothing | Sent::Taken) => {
            results.made(MESH, mesh);
            return true;
        }
        Ok(Sent::Asked) => return true,
        Ok(Sent::Lost) => return false, // said when the device did
        Err(refused) => refused,
    };
    if refused.error != DeviceError::Lost {
        let row = index_of(mesh);
        results.push_refused(
            MESH,
            mesh,
            format_args!("mesh row {row} is not drawn: {refused}"),
        );
    }
    false
}

/// `seam_texture_release`'s body (class A2; layout revision 6, task B20), and what an import over a slot does first:
/// ends `device`'s hold on the texture import slot `slot` holds, and destroys what the passes made of it (a cutout
/// material's bind group and view, a map layer's view) now, so a slot that takes another texture is never drawn
/// with the one before. The texture is its maker's: the device drops only its own entry, and the texture's id is
/// dead from here (ids carry a generation, so it never names a later import). An empty slot, or one past the
/// device's slots, is left as it is. The capacity and the device are the caller's to check.
pub fn texture_release<D: Device>(state: &mut PassesState, device: &mut D, slot: u32) {
    if let Some(texture) = device.texture_imported(slot) {
        state.cascades.texture_released(device, texture);
        device.texture_destroy(texture);
    }
}

/// `shader_register` (class A1): one WGSL module, by name. The proof has one, `caster`, whose text this replaces
/// from the next pipeline on (every pipeline made of the text before is made again). Returns the shader's handle,
/// 1, or 0 when refused: another name, text that is not UTF-8, or conditional lines that do not pair.
pub fn shader_register(state: &mut PassesState, name: &[u8], source: &[u8]) -> u32 {
    if name != shader::CASTER_NAME {
        return 0;
    }
    u32::from(state.source.register(source))
}

/// `shader_layout` (class A0): `shader`'s uniform name to offset table into `out`. Returns the bytes written. Not
/// in the proof: the caster shader's uniforms are `render_abi`'s `gpu` structs.
pub fn shader_layout(_state: &mut PassesState, _shader: u32, _out: &mut [u8]) -> u32 {
    0
}

/// `pipeline_request` (class A1): asks for the pipeline keys in `keys` (the warm-up set), each four bytes, a
/// little-endian `u32` of `render_abi`'s `caster_key` bits. The device is asked at the next `execute` or
/// `execute_seam`. A key that no draw can have is left out.
pub fn pipeline_request(state: &mut PassesState, keys: &[u8]) {
    for key in keys.as_chunks::<4>().0 {
        state.cascades.want(u32::from_le_bytes(*key));
    }
}

/// `pipeline_stats` (class A0): the address of three `u32` counters, pipelines pending, done and failed, as the
/// last `execute` or `execute_seam` found them.
pub fn pipeline_stats(state: &mut PassesState) -> *const u32 {
    state.cascades.stats().as_ptr()
}

#[cfg(test)]
mod tests {
    use render_abi::tables::mesh_vertex_layout::POSITION;
    use render_device::Device;
    use render_null::{MadeKind, NullDevice};

    use super::kinds::{BuiltIn, Owner};
    use super::{
        colour, gbuffer, local_shadows, mesh_alloc, mesh_commit, present, scene, shadows, tonemap,
        Step, Who,
    };
    use crate::graph::GraphState;
    use crate::pipeline::Pipelines;
    use crate::scene::handles::handle;
    use crate::{frame, Capacities, Core, FrameContext, FrameSettings, Status};

    fn clock() -> u64 {
        0
    }

    fn begin_and_plan(core: &mut Core, number: u32) {
        let settings = FrameSettings {
            frame: number,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(core, &Capacities::default(), &settings),
            Status::Ok
        );
        frame::plan(core);
    }

    #[test]
    fn the_core_frame_uncommits_the_meshes_of_a_device_it_no_longer_draws_on() {
        let mut core = Core::new(&[], clock).unwrap();
        let mesh = handle(3, 1);
        let mut old = NullDevice::new();
        assert!(!mesh_alloc(&mut core.passes, mesh, 36, 12, u32::from(POSITION)).is_null());
        assert!(mesh_commit(&mut core.passes, &mut core.frame.results, &mut old, mesh));
        let committed = core.passes.geometry.get(3, mesh).expect("committed");
        assert_eq!(old.log().made_of(MadeKind::Buffer).count(), 2);

        // The replacement hands out the same ids from 1 again: a buffer id kept from the old device names nothing,
        // or something else, on it.
        let mut new = NullDevice::new();
        assert_ne!(old.epoch(), new.epoch());
        begin_and_plan(&mut core, 1);
        assert_eq!(frame::execute_frame(&mut core, &mut new, 0), Status::Ok);
        assert!(
            core.passes.geometry.get(3, mesh).is_none(),
            "a pass reading the mesh after the core frame began on the new device finds it uncommitted, not {:?}",
            committed.vertex
        );
    }

    #[test]
    fn each_pass_is_given_the_pipelines_in_its_setup() {
        // A pass asks for a key in `setup`, before `pipeline::service`, so the device is asked the same frame.
        let _: fn(
            &mut gbuffer::GbufferState,
            &scene::SceneState,
            &mut GraphState,
            &FrameContext,
            &mut Pipelines,
        ) = gbuffer::setup;
        let _: fn(
            &mut colour::ColourState,
            &scene::SceneState,
            &mut GraphState,
            &FrameContext,
            &mut Pipelines,
            fn(&mut GraphState),
        ) = colour::setup;
        type Picture = fn(usize) -> &'static str;
        let _: fn(&mut tonemap::TonemapState, &mut GraphState, &FrameContext, &mut Pipelines, Picture) = tonemap::setup;
        let _: fn(&mut present::PresentState, &mut GraphState, &FrameContext, &mut Pipelines) =
            present::setup;
        // the shadow passes plan their rows through the frame's kinds (seam S0c)
        let _: fn(
            &mut shadows::ShadowsState,
            &mut BuiltIn,
            &mut GraphState,
            &FrameContext,
            &mut Pipelines,
        ) = shadows::setup;
        let _: fn(
            &mut local_shadows::LocalShadowsState,
            &mut BuiltIn,
            &mut GraphState,
            &FrameContext,
            &mut Pipelines,
        ) = local_shadows::setup;
    }

    #[test]
    fn the_shadow_maps_are_drawn_before_the_geometry_and_the_colour_that_receives_them() {
        // Seam S0a: the cascades and the local maps first, then CM1's four in their order.
        use super::{Pass, CORE_FRAME};
        assert_eq!(
            CORE_FRAME,
            [
                Pass::Shadows,
                Pass::LocalShadows,
                Pass::Gbuffer,
                Pass::Colour,
                Pass::Tonemap,
                Pass::Present
            ]
        );
    }

    /// A run, as the tests below write one: who performs it, its passes' names in order, and whether it is the
    /// owner's first.
    type Told = (Who, alloc::vec::Vec<&'static str>, bool);

    /// The steps of a compiled graph for the modules' `spans` and the kinds' `owners`, each with its passes' names.
    fn told(graph: &GraphState, spans: &[crate::graph::PassSpan], owners: &[Owner]) -> alloc::vec::Vec<Told> {
        let mut order = [crate::graph::PassId::NONE; crate::graph::MAX_PASSES];
        let mut out = [Step::default(); crate::graph::MAX_PASSES];
        let count = super::schedule(graph, spans, owners, |_| false, &mut order, &mut out);
        out[..count]
            .iter()
            .map(|step| {
                let passes = &order[usize::from(step.from)..usize::from(step.from + step.count)];
                let names = passes
                    .iter()
                    .map(|&pass| graph.targets(pass).expect("a running pass").name)
                    .collect();
                (step.who, names, step.first)
            })
            .collect()
    }

    /// Compiles a frame whose modules each declare what `modules[n]` declares, as `execute_core_frame` brackets each
    /// module's `setup`, with a kind (kind `n` of a table) declaring what `kinds[n]` declares before module `n`'s,
    /// and answers its steps.
    fn steps_of(
        modules: &[fn(&mut GraphState)],
        kinds: &[fn(&mut GraphState)],
    ) -> alloc::vec::Vec<Told> {
        use crate::gpu::GpuState;
        use crate::graph::{self, PassSpan};
        let mut graph = GraphState::default();
        let mut gpu = GpuState::default();
        let mut frame = FrameContext::new(clock);
        let mut device = NullDevice::new();
        assert!(graph::reserve(&mut graph, &Capacities::default()).is_ok());
        gpu.context.reserve();
        graph.set_surface_size(64, 64);
        graph::begin(&mut graph, &frame);
        let mut spans = [PassSpan::default(); 8];
        let mut owners = alloc::vec::Vec::new();
        for (at, (span, setup)) in spans.iter_mut().zip(modules).enumerate() {
            if let Some(kind) = kinds.get(at) {
                let mark = graph.mark();
                kind(&mut graph);
                owners.push(Owner {
                    kind: at as u16,
                    span: graph.since(mark),
                });
            }
            let mark = graph.mark();
            setup(&mut graph);
            *span = graph.since(mark);
        }
        let status = graph::compile(&mut graph, &mut frame, &mut gpu.context, &mut device);
        assert_eq!(status, Status::Ok, "{:?}", graph.error());
        told(&graph, &spans[..modules.len()], &owners)
    }

    #[test]
    fn a_module_whose_passes_the_graph_culled_or_that_declared_none_does_not_run() {
        use crate::graph::TextureDecl;
        use render_device::{ColorLoad, TextureFormat};
        const TARGET: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm);
        let steps = steps_of(
            &[
                // nothing reads what it draws: culled
                |graph| {
                    graph.add_pass("unread").create("unread", TARGET).colour(
                        "unread",
                        ColorLoad::Clear([0.0; 4]),
                        true,
                    );
                },
                // a stub: no pass
                |_| {},
                |graph| {
                    graph.add_pass("draw").create("picture", TARGET).colour(
                        "picture",
                        ColorLoad::Clear([0.0; 4]),
                        true,
                    );
                },
                // writes nothing of the graph's: a root, as present is
                |graph| {
                    graph.add_pass("show").sample("picture");
                },
            ],
            &[],
        );
        assert_eq!(
            steps,
            [
                (Who::Module(2), alloc::vec!["draw"], true),
                (Who::Module(3), alloc::vec!["show"], true)
            ]
        );
    }

    #[test]
    fn each_pass_runs_where_the_graphs_order_puts_it_whichever_module_declared_it() {
        use crate::graph::{PassKind, Phase, TextureDecl};
        use render_device::{ColorLoad, TextureFormat};
        const TARGET: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm);
        // declared post first, then the geometry it reads: the graph runs the geometry first, and so the modules
        let steps = steps_of(
            &[
                |graph| {
                    graph.add_pass("finish").kind(PassKind::Finish).sample("g");
                },
                |graph| {
                    graph
                        .add_pass("geometry")
                        .phase(Phase::Geometry)
                        .create("g", TARGET)
                        .colour("g", ColorLoad::Clear([0.0; 4]), true);
                },
                // two passes of one module around the other modules': the module runs twice, each time the passes
                // that are there (before seam S0c it ran once, at its first, and drew both)
                |graph| {
                    graph
                        .add_pass("shadow")
                        .phase(Phase::Shadows)
                        .create("s", TARGET)
                        .colour("s", ColorLoad::Clear([0.0; 4]), true);
                    graph.add_pass("overlay").phase(Phase::Overlay).sample("s");
                },
            ],
            &[],
        );
        assert_eq!(
            steps,
            [
                (Who::Module(2), alloc::vec!["shadow"], true),
                (Who::Module(1), alloc::vec!["geometry"], true),
                (Who::Module(0), alloc::vec!["finish"], true),
                (Who::Module(2), alloc::vec!["overlay"], false),
            ]
        );
    }

    #[test]
    fn a_kinds_passes_run_before_and_after_a_modules_and_consecutive_ones_are_one_run() {
        use crate::graph::{BufferDecl, Phase, TextureDecl};
        use render_device::{ColorLoad, TextureFormat};
        const TARGET: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm);
        const BYTES: BufferDecl = BufferDecl::new(64);
        let steps = steps_of(
            &[
                // the geometry: reads what the kind's cull wrote
                |graph| {
                    graph
                        .add_pass("geometry")
                        .phase(Phase::Geometry)
                        .storage_read("culled")
                        .create("g", TARGET)
                        .colour("g", ColorLoad::Clear([0.0; 4]), true);
                },
                // the colour: reads the geometry and what the kind made of it
                |graph| {
                    graph
                        .add_pass("colour")
                        .phase(Phase::Opaque)
                        .sample("g")
                        .storage_read("pyramid");
                },
            ],
            &[
                // kind 0, before the geometry: two passes that name no phase, so they run where the pass before
                // them does (the frame's start), one run
                |graph| {
                    graph
                        .add_pass("cull.reset")
                        .create_buffer("args", BYTES)
                        .storage_write("args");
                    graph
                        .add_pass("cull")
                        .storage_read("args")
                        .create_buffer("culled", BYTES)
                        .storage_write("culled");
                },
                // kind 1, before the colour and so after the geometry
                |graph| {
                    graph
                        .add_pass("pyramid")
                        .sample("g")
                        .create_buffer("pyramid", BYTES)
                        .storage_write("pyramid");
                },
            ],
        );
        assert_eq!(
            steps,
            [
                (Who::Kind(0), alloc::vec!["cull.reset", "cull"], true),
                (Who::Module(0), alloc::vec!["geometry"], true),
                (Who::Kind(1), alloc::vec!["pyramid"], true),
                (Who::Module(1), alloc::vec!["colour"], true),
            ]
        );
    }

    #[test]
    fn a_copy_pass_no_module_declared_is_the_dispatchers_and_one_a_module_declared_is_the_modules()
    {
        use crate::graph::{PassWork, Subresource, TextureDecl};
        use render_device::{ColorLoad, TextureFormat};
        const ARRAY: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm).layers(2);
        let mut graph = GraphState::default();
        let mut gpu = crate::gpu::GpuState::default();
        let mut frame = FrameContext::new(clock);
        let mut device = NullDevice::new();
        assert!(crate::graph::reserve(&mut graph, &Capacities::default()).is_ok());
        gpu.context.reserve();
        graph.set_surface_size(64, 64);
        crate::graph::begin(&mut graph, &frame);
        let mark = graph.mark();
        graph
            .add_pass("draw")
            .create("array", ARRAY.persistent())
            .colour_at(
                "array",
                Subresource::layer(0),
                ColorLoad::Clear([0.0; 4]),
                true,
            );
        let module = graph.since(mark);
        // declared outside every module's span
        graph
            .add_pass("save")
            .work(PassWork::Copy)
            .copy_layer("array", 0, 1);
        let status = crate::graph::compile(&mut graph, &mut frame, &mut gpu.context, &mut device);
        assert_eq!(status, Status::Ok, "{:?}", graph.error());
        assert_eq!(
            told(&graph, &[module], &[]),
            [
                (Who::Module(0), alloc::vec!["draw"], true),
                (Who::Copy, alloc::vec!["save"], true)
            ]
        );
        // the same copy inside the module's span is the module's
        assert_eq!(
            told(&graph, &[graph.since(mark)], &[]),
            [(Who::Module(0), alloc::vec!["draw", "save"], true)]
        );
    }

    #[test]
    fn a_key_asked_for_before_the_service_is_decided_in_the_same_frame() {
        // Where `setup` asks: before `pipeline::service`. Until the passes' tasks a key of theirs has no text, so the
        // manager fails it, in the frame it was asked for.
        let mut core = Core::new(&[], clock).unwrap();
        let mut device = NullDevice::new();
        begin_and_plan(&mut core, 1);
        let key = crate::pipeline::keys::key(super::Pass::Gbuffer, 1).unwrap();
        let slot = core
            .pipeline
            .pipelines
            .request(key, crate::pipeline::NO_SLOT);
        assert_eq!(frame::execute_frame(&mut core, &mut device, 0), Status::Ok);
        assert_eq!(
            core.pipeline.pipelines.state(slot),
            Some(crate::pipeline::KeyState::Failed)
        );
    }
}
