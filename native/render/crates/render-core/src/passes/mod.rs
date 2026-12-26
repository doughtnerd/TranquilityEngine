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
//! file, filled by its task without opening this one:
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
//! **The shadow receiver's hand-off** (seam S0a): after every pass's `setup` and before any `execute`, the dispatcher
//! gives the colour pass the cascade pass's receiver values (`shadows::receiver` to `colour::receive_shadows`), so the
//! colour pass's group 3 holds the frame's `Shadows` block.
//!
//! # Compute passes, indirect draws and buffer copies (CM3, seam S0b)
//!
//! A pass records a device pass through one of two wrappers, which count what the device recorded into the frame's
//! [`Drawn`]: [`render_pass`] its draws, [`compute_pass`] its dispatches. A copy pass no module declared is the
//! dispatcher's ([`Step::Copy`]): its texture copies and its buffer copies (`graph::copy` records both).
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

mod cascades;
mod colour;
mod gbuffer;
mod geometry;
mod local_shadows;
mod present;
mod rect;
mod scene;
mod shader;
mod shadows;
mod sources;
mod tonemap;

use render_abi::Status;
use render_device::{
    ComputeCommand, ComputePassDesc, Device, DeviceResult, EncoderId, PassCommand, RenderPassDesc,
};

use crate::gpu::GpuContext;
use crate::graph::{self, GraphState, PassId, PassSpan, PassWork};
use crate::pipeline::keys::Pass;
use crate::pipeline::{self, PipelineState, Pipelines};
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
    colour: colour::ColourState,
    tonemap: tonemap::TonemapState,
    present: present::PresentState,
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

/// The core frame's dispatching pipeline source over `state`'s passes: what the manager is serviced with for the
/// core frame ([`execute_core_frame`]). Routes each key to the source in its pass's own file by its range.
pub fn core_pipelines(state: &PassesState) -> CorePipelines<'_> {
    CorePipelines {
        shadows: &state.shadows,
        local_shadows: &state.local_shadows,
        gbuffer: &state.gbuffer,
        colour: &state.colour,
        tonemap: &state.tonemap,
        present: &state.present,
    }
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
    // S1: the summary's counts are the draws this call records; a frame that stops before its passes drew none
    frame.summary.draw_calls = 0;
    frame.summary.triangles = 0;
    // The meshes' buffers are the device's that made them: on another device every mesh is uncommitted before a pass
    // reads one, so no draw gets an id of the device before (the cascades' service says the same on its path).
    state.geometry.attach(device.epoch());
    // D23: the frame's present surface and the present pass's layout on this device, and the graph's surface size
    // from that surface, before any pass declares.
    present::begin(&mut state.present, graph, device, surface);
    tonemap::begin(&mut state.tonemap, graph, gpu, device);
    graph::begin(graph, frame);
    let pipelines = &mut pipeline.pipelines;
    scene::plan(&mut state.scene, graph, frame);
    // each module's passes, as the graph numbers them: what tells the dispatcher whose a pass is
    let mut spans = [PassSpan::default(); CORE_FRAME.len()];
    for (span, pass) in spans.iter_mut().zip(CORE_FRAME) {
        let mark = graph.mark();
        match pass {
            Pass::Shadows => shadows::setup(&mut state.shadows, graph, frame, pipelines),
            Pass::LocalShadows => {
                local_shadows::setup(&mut state.local_shadows, graph, frame, pipelines)
            }
            Pass::Gbuffer => {
                gbuffer::setup(&mut state.gbuffer, &state.scene, graph, frame, pipelines)
            }
            Pass::Colour => {
                // before the colour pass packs its `Shadows` block: the cascade pass filled its receiver in its
                // own setup (it is earlier in `CORE_FRAME`), so the block is this frame's, not the last one's
                colour::receive_shadows(&mut state.colour, shadows::receiver(&state.shadows));
                colour::setup(&mut state.colour, &state.scene, graph, frame, pipelines)
            }
            Pass::Tonemap => tonemap::setup(&mut state.tonemap, graph, frame, pipelines),
            Pass::Present => present::setup(&mut state.present, graph, frame, pipelines),
            Pass::Cascades => {}
        }
        *span = graph.since(mark);
    }
    let status = graph::compile(graph, frame, gpu, device);
    if !status.is_ok() {
        frame.shadow_plan.forget_all(); // no shadow pass runs: nothing the plan kept as drawn was
        return status;
    }
    if pipeline::service(pipeline, gpu, frame, device, &core_pipelines(state)).is_err() {
        return Status::Device;
    }
    let mut steps = [Step::Module(0); graph::MAX_PASSES];
    let count = schedule(graph, &spans, &mut steps);
    let steps = &steps[..count];

    let PassesState {
        geometry,
        scene,
        shadows,
        local_shadows,
        gbuffer,
        colour,
        tonemap,
        present,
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
    for &step in steps {
        let status = match step {
            Step::Module(at) => match CORE_FRAME[at] {
                Pass::Shadows => shadows::execute(shadows, &mut context),
                Pass::LocalShadows => local_shadows::execute(local_shadows, &mut context),
                Pass::Gbuffer => gbuffer::execute(gbuffer, scene, &mut context),
                Pass::Colour => colour::execute(colour, scene, &mut context),
                Pass::Tonemap => tonemap::execute(tonemap, &mut context),
                Pass::Present => present::execute(present, &mut context),
                Pass::Cascades => Status::Ok,
            },
            Step::Copy(pass) => copy_pass(&mut context, pass),
        };
        if first.is_ok() {
            first = status;
        }
        if status == Status::Device {
            break;
        }
    }
    context.frame.summary.draw_calls = context.drawn.calls;
    context.frame.summary.triangles = context.drawn.triangles;
    first
}

/// One step of the core frame's execution, in the graph's order ([`schedule`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    /// The `execute` of [`CORE_FRAME`]'s module at this index: once a frame, where the first of its passes that runs
    /// runs. The module draws all its passes in that one call, in its own order.
    Module(usize),
    /// A copy pass no module declared, which the dispatcher performs itself ([`copy_pass`]).
    Copy(PassId),
}

/// The core frame's steps for this frame, into `out`; how many. The graph's order ([`GraphState::order`]) decides:
/// each module of [`CORE_FRAME`] runs at the place of the first of its passes (`spans`, what each module's `setup`
/// declared) that runs, so a module whose passes the graph culled, or that declared none (the shadow stubs on a frame
/// without shadows), does not run at all, and a module whose pass the graph orders before another's runs first. A
/// running copy pass outside every module's span (none is declared today; a later pass of the dispatcher's own) is a
/// [`Step::Copy`]; a copy pass a module declared is that module's to perform in its `execute` (`graph::copy`).
fn schedule(graph: &GraphState, spans: &[PassSpan], out: &mut [Step]) -> usize {
    let mut count = 0;
    let mut started = 0u64;
    for (pass, _) in graph.order() {
        let step = match spans.iter().position(|span| span.contains(pass)) {
            Some(at) if started & (1 << at) == 0 => {
                started |= 1 << at;
                Step::Module(at)
            }
            Some(_) => continue,
            None if graph
                .targets(pass)
                .is_some_and(|targets| targets.work == PassWork::Copy) =>
            {
                Step::Copy(pass)
            }
            None => continue,
        };
        if let Some(slot) = out.get_mut(count) {
            *slot = step;
            count += 1;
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
    for pass in CORE_FRAME {
        if !status.is_ok() {
            break;
        }
        status = match pass {
            Pass::Shadows => shadows::reserve(&mut state.shadows, capacities),
            Pass::LocalShadows => local_shadows::reserve(&mut state.local_shadows, capacities),
            Pass::Gbuffer => gbuffer::reserve(&mut state.gbuffer, capacities),
            Pass::Colour => colour::reserve(&mut state.colour, capacities),
            Pass::Tonemap => tonemap::reserve(&mut state.tonemap, capacities),
            Pass::Present => present::reserve(&mut state.present, capacities),
            Pass::Cascades => Status::Ok,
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

/// `mesh_commit` (class A2): uploads `mesh`'s bytes and gives their room back. Until then, and after a refusal
/// here, a frame that draws the mesh is not ready.
pub fn mesh_commit<D: Device>(state: &mut PassesState, device: &mut D, mesh: u32) {
    state.geometry.commit(device, mesh);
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

    use super::{
        colour, gbuffer, local_shadows, mesh_alloc, mesh_commit, present, scene, shadows, tonemap,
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
        mesh_commit(&mut core.passes, &mut old, mesh);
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
        ) = colour::setup;
        let _: fn(&mut tonemap::TonemapState, &mut GraphState, &FrameContext, &mut Pipelines) =
            tonemap::setup;
        let _: fn(&mut present::PresentState, &mut GraphState, &FrameContext, &mut Pipelines) =
            present::setup;
        let _: fn(&mut shadows::ShadowsState, &mut GraphState, &FrameContext, &mut Pipelines) =
            shadows::setup;
        let _: fn(
            &mut local_shadows::LocalShadowsState,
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

    /// Compiles a frame whose modules each declare what `modules[n]` declares, as `execute_core_frame` brackets each
    /// module's `setup`, and answers its steps.
    fn steps_of(modules: &[fn(&mut GraphState)]) -> alloc::vec::Vec<super::Step> {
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
        for (span, setup) in spans.iter_mut().zip(modules) {
            let mark = graph.mark();
            setup(&mut graph);
            *span = graph.since(mark);
        }
        let status = graph::compile(&mut graph, &mut frame, &mut gpu.context, &mut device);
        assert_eq!(status, Status::Ok, "{:?}", graph.error());
        let mut out = [super::Step::Module(0); graph::MAX_PASSES];
        let count = super::schedule(&graph, &spans[..modules.len()], &mut out);
        out[..count].to_vec()
    }

    #[test]
    fn a_module_whose_passes_the_graph_culled_or_that_declared_none_does_not_run() {
        use super::Step;
        use crate::graph::TextureDecl;
        use render_device::{ColorLoad, TextureFormat};
        const TARGET: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm);
        let steps = steps_of(&[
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
        ]);
        assert_eq!(steps, [Step::Module(2), Step::Module(3)]);
    }

    #[test]
    fn modules_run_in_the_order_the_graph_gives_their_passes() {
        use super::Step;
        use crate::graph::{PassKind, Phase, TextureDecl};
        use render_device::{ColorLoad, TextureFormat};
        const TARGET: TextureDecl = TextureDecl::surface(TextureFormat::Rgba8Unorm);
        // declared post first, then the geometry it reads: the graph runs the geometry first, and so the modules
        let steps = steps_of(&[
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
            // two passes of one module around another module's: the module runs once, at its first
            |graph| {
                graph
                    .add_pass("shadow")
                    .phase(Phase::Shadows)
                    .create("s", TARGET)
                    .colour("s", ColorLoad::Clear([0.0; 4]), true);
                graph.add_pass("overlay").phase(Phase::Overlay).sample("s");
            },
        ]);
        assert_eq!(steps, [Step::Module(2), Step::Module(1), Step::Module(0)]);
    }

    #[test]
    fn a_copy_pass_no_module_declared_is_the_dispatchers_and_one_a_module_declared_is_the_modules()
    {
        use super::Step;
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
        let copy = graph
            .add_pass("save")
            .work(PassWork::Copy)
            .copy_layer("array", 0, 1)
            .id();
        let status = crate::graph::compile(&mut graph, &mut frame, &mut gpu.context, &mut device);
        assert_eq!(status, Status::Ok, "{:?}", graph.error());
        let mut out = [Step::Module(0); 4];
        let count = super::schedule(&graph, &[module], &mut out);
        assert_eq!(&out[..count], [Step::Module(0), Step::Copy(copy)]);
        // the same copy inside the module's span is the module's
        let count = super::schedule(&graph, &[graph.since(mark)], &mut out);
        assert_eq!(&out[..count], [Step::Module(0)]);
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
