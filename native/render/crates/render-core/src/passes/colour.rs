//! The core frame's basic lit colour pass (task F5; design row F5 of `docs/design/0827-render-core/core-frame.md` §5):
//! the surface template's opaque lit fragment, the sun and the environment's ambient term, reading the geometry pass's
//! `depth` less-or-equal and writing `scene_colour` ([`crate::graph::names`]). **A stub until F5** (seams T14 and T17):
//! the entry points the core frame's dispatcher calls are here with their final signatures, and the pass makes
//! `scene_colour` and clears it to opaque black, so the tone map and present have the input they will have (the
//! declared chain: `core-frame.md` §3). F5 replaces the clear with the lit draws and keeps the name and the format.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and second of its passes:
//! [`setup`] (declare into the graph), then, after the graph compiled, [`execute`]. [`reserve`] is called from
//! `frame_begin` (`super::reserve`): the only place the pass allocates. Its pipelines are the keys of
//! [`keys::Pass::Colour`]'s range, described by this file's [`PipelineSource`]; the dispatching source routes them
//! here. **F5 edits this file only** (its shader is `native/render/shaders/colour.wgsl`).

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{ColorLoad, DepthLoad, Device, RenderPassDesc, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::{names, GraphState, PassId, TextureDecl};
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// What the stub clears `scene_colour` to: opaque black, linear.
const CLEAR: [f64; 4] = [0.0, 0.0, 0.0, 1.0];
/// The stub's one render pass, as the device labels it (`<pass>/<feature>/<view>`).
const CLEAR_LABEL: &str = "colour/clear/scene";

/// The pass's state across frames. Until F5: the pass's id in this frame's graph.
#[derive(Debug)]
pub struct ColourState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
}

impl Default for ColourState {
    fn default() -> Self {
        ColourState { pass: PassId::NONE }
    }
}

/// Grows the pass's scratch to `capacities`. Until F5: nothing to grow, `Ok`.
pub fn reserve(_state: &mut ColourState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares what the pass reads (`depth`, `gbuffer.*` as it needs them) and writes (`scene_colour`) this frame.
/// Asks `pipelines` for the keys its draws will need ([`Pipelines::request`]) before the manager is serviced, so a
/// key first asked for here is asked of the device this frame. Allocates nothing. Until F5: creates `scene_colour`
/// at the surface's size, cleared, loads the geometry pass's `depth` where that pass declared it, and asks for no
/// pipeline. A frame with no surface size (nothing presents: no
/// surface was configured) declares nothing, so it still runs.
pub fn setup(
    state: &mut ColourState,
    graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    if graph.surface_size().contains(&0) {
        return;
    }
    let format =
        names::format(names::SCENE_COLOUR).unwrap_or(render_device::TextureFormat::Rgba16Float);
    // The geometry pass's depth, where it is in the frame: the lit pass tests against it (F5), and a pass nothing
    // reads is culled from a frame that presents.
    let depth = graph.created(names::DEPTH);
    let mut pass = graph.add_pass(keys::Pass::Colour.name());
    pass.create(names::SCENE_COLOUR, TextureDecl::surface(format))
        .colour(names::SCENE_COLOUR, ColorLoad::Clear(CLEAR), true);
    if depth {
        pass.depth(names::DEPTH, DepthLoad::Load, true);
    }
    state.pass = pass.id();
}

/// Draws every camera's lit opaque colour. A draw whose pipeline is not ready is skipped and counted, never waited
/// for. Allocates nothing on the core's heap. Until F5: one render pass with no draws, which clears `scene_colour`.
pub fn execute<D: Device>(state: &mut ColourState, frame: &mut CoreFrame<'_, D>) -> Status {
    let Some(targets) = frame.graph.targets(state.pass) else {
        return Status::Ok;
    };
    let Ok(encoder) = frame.device.encoder_begin(CLEAR_LABEL) else {
        return Status::Device;
    };
    let desc = RenderPassDesc {
        label: CLEAR_LABEL,
        color: targets.colour,
        depth: targets.depth,
        timestamp: Some(super::timing_tag(
            frame.frame.settings.frame,
            render_abi::tables::pass_name::COLOUR,
        )),
    };
    let drawn = frame.device.render_pass(encoder, &desc, &[], &[]);
    let sent = frame.device.submit(encoder);
    if drawn.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// The pass's pipelines: the keys of [`keys::Pass::Colour`]'s range. Until F5 there are none: every key answers "no
/// such pipeline" (`module_text` false), which fails it in the manager.
impl PipelineSource for ColourState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn label(&self, _key: u32) -> Label<'_> {
        Label::new(keys::Pass::Colour.name(), "none", "none")
    }

    fn describe<R>(
        &self,
        _key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        make(&keys::unmade(shader))
    }
}
