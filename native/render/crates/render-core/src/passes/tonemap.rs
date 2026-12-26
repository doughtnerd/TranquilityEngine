//! The core frame's tone map and the finish's sRGB encode (task D11a′; design row D11a′ of
//! `docs/design/0827-render-core/core-frame.md` §5, from post chain A): reads `scene_colour`, writes `finish`
//! ([`crate::graph::names`]). **A stub until D11a′** (seams T14 and T17): the entry points the core frame's dispatcher
//! calls are here with their final signatures, and the pass declares its read of `scene_colour`, makes `finish` and
//! clears it to opaque black, so present has the input it will have (the declared chain: `core-frame.md` §3). D11a′
//! replaces the clear with the tone-mapping draw and keeps the names and the formats.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and third of its passes:
//! [`setup`] (declare into the graph), then, after the graph compiled, [`execute`]. [`reserve`] is called from
//! `frame_begin` (`super::reserve`): the only place the pass allocates. Its pipelines are the keys of
//! [`keys::Pass::Tonemap`]'s range, described by this file's [`PipelineSource`]; the dispatching source routes them
//! here. **D11a′ edits this file only** (its shader is `native/render/shaders/tonemap.wgsl`).

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{ColorLoad, Device, RenderPassDesc, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::{names, GraphState, PassId, TextureDecl};
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// What the stub clears `finish` to: opaque black.
const CLEAR: [f64; 4] = [0.0, 0.0, 0.0, 1.0];
/// The stub's one render pass, as the device labels it (`<pass>/<feature>/<view>`).
const CLEAR_LABEL: &str = "tonemap/clear/finish";

/// The pass's state across frames. Until D11a′: the pass's id in this frame's graph.
#[derive(Debug)]
pub struct TonemapState {
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
}

impl Default for TonemapState {
    fn default() -> Self {
        TonemapState { pass: PassId::NONE }
    }
}

/// Grows the pass's scratch to `capacities`. Until D11a′: nothing to grow, `Ok`.
pub fn reserve(_state: &mut TonemapState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares what the pass reads (`scene_colour`) and writes (`finish`) this frame, and asks `pipelines` for the keys
/// its draws will need ([`Pipelines::request`]) before the manager is serviced, so a key first asked for here is asked
/// of the device this frame. Allocates nothing. Until D11a′: declares the read of `scene_colour`, creates `finish`
/// at the surface's size, cleared, and asks for no pipeline. A frame with no surface size declares nothing.
pub fn setup(
    state: &mut TonemapState,
    graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    if graph.surface_size().contains(&0) {
        return;
    }
    let format = names::format(names::FINISH).unwrap_or(render_device::TextureFormat::Rgba8Unorm);
    state.pass = graph
        .add_pass(keys::Pass::Tonemap.name())
        .sample(names::SCENE_COLOUR)
        .create(names::FINISH, TextureDecl::surface(format))
        .colour(names::FINISH, ColorLoad::Clear(CLEAR), true)
        .id();
}

/// Tone-maps and encodes every camera's colour into its finish. Allocates nothing on the core's heap. Until D11a′:
/// one render pass with no draws, which clears `finish`.
pub fn execute<D: Device>(state: &mut TonemapState, frame: &mut CoreFrame<'_, D>) -> Status {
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
        timestamp: None,
    };
    let drawn = frame.device.render_pass(encoder, &desc, &[], &[]);
    let sent = frame.device.submit(encoder);
    if drawn.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// The pass's pipelines: the keys of [`keys::Pass::Tonemap`]'s range. Until D11a′ there are none: every key answers
/// "no such pipeline" (`module_text` false), which fails it in the manager.
impl PipelineSource for TonemapState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn label(&self, _key: u32) -> Label<'_> {
        Label::new(keys::Pass::Tonemap.name(), "none", "none")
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
