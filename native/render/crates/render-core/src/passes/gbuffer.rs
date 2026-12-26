//! The core frame's geometry pass (task C7b; design row C7b of `docs/design/0827-render-core/core-frame.md` §5): pass
//! kind 7 with `load_mask`, every camera's G-buffer ([`crate::graph::names`]' `depth` and `gbuffer.*`) from the core's
//! lists; the first caller of the pipeline manager and of the GPU context. **Empty until C7b** (seam T14): the entry
//! points the core frame's dispatcher calls are here with their final signatures and do nothing.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and first of its passes:
//! [`setup`] (declare into the graph), then, after the graph compiled, [`execute`]. [`reserve`] is called from
//! `frame_begin` (`super::reserve`): the only place the pass allocates. Its pipelines are the keys of
//! [`keys::Pass::Gbuffer`]'s range, described by this file's [`PipelineSource`]; the dispatching source routes them
//! here. **C7b edits this file only.**

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{Device, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// The pass's state across frames. Empty until C7b.
#[derive(Debug, Default)]
pub struct GbufferState {}

/// Grows the pass's scratch to `capacities`. Until C7b: nothing to grow, `Ok`.
pub fn reserve(_state: &mut GbufferState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares what the pass writes this frame (`depth`, `gbuffer.*`), and asks `pipelines` for the keys its draws will
/// need ([`Pipelines::request`]), before the manager is serviced: a key first asked for here is asked of the device
/// this frame. Allocates nothing. Until C7b: declares nothing and asks for nothing.
pub fn setup(
    _state: &mut GbufferState,
    _graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
}

/// Draws every camera's G-buffer. A draw whose pipeline is not ready is skipped and counted, never waited for.
/// Allocates nothing on the core's heap. Until C7b: draws nothing, `Ok`.
pub fn execute<D: Device>(_state: &mut GbufferState, _frame: &mut CoreFrame<'_, D>) -> Status {
    Status::Ok
}

/// The pass's pipelines: the keys of [`keys::Pass::Gbuffer`]'s range. Until C7b there are none: every key answers
/// "no such pipeline" (`module_text` false), which fails it in the manager.
impl PipelineSource for GbufferState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn label(&self, _key: u32) -> Label<'_> {
        Label::new(keys::Pass::Gbuffer.name(), "none", "none")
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
