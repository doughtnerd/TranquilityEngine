//! The core frame's tone map and the finish's sRGB encode (task D11a′; design row D11a′ of
//! `docs/design/0827-render-core/core-frame.md` §5, from post chain A): reads `scene_colour`, writes `finish`
//! ([`crate::graph::names`]). **Empty until D11a′** (seam T14): the entry points the core frame's dispatcher calls are
//! here with their final signatures and do nothing.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and third of its passes:
//! [`setup`] (declare into the graph), then, after the graph compiled, [`execute`]. [`reserve`] is called from
//! `frame_begin` (`super::reserve`): the only place the pass allocates. Its pipelines are the keys of
//! [`keys::Pass::Tonemap`]'s range, described by this file's [`PipelineSource`]; the dispatching source routes them
//! here. **D11a′ edits this file only** (its shader is `native/render/shaders/tonemap.wgsl`).

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{Device, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// The pass's state across frames. Empty until D11a′.
#[derive(Debug, Default)]
pub struct TonemapState {}

/// Grows the pass's scratch to `capacities`. Until D11a′: nothing to grow, `Ok`.
pub fn reserve(_state: &mut TonemapState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares what the pass reads (`scene_colour`) and writes (`finish`) this frame, and asks `pipelines` for the keys
/// its draws will need ([`Pipelines::request`]) before the manager is serviced, so a key first asked for here is asked
/// of the device this frame. Allocates nothing. Until D11a′: declares nothing and asks for nothing.
pub fn setup(
    _state: &mut TonemapState,
    _graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
}

/// Tone-maps and encodes every camera's colour into its finish. Allocates nothing on the core's heap. Until D11a′:
/// draws nothing, `Ok`.
pub fn execute<D: Device>(_state: &mut TonemapState, _frame: &mut CoreFrame<'_, D>) -> Status {
    Status::Ok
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
