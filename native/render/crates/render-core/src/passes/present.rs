//! The core frame's present (task D23; design row D23 of `docs/design/0827-render-core/core-frame.md` §5): every
//! camera's `finish` ([`crate::graph::names`]) over the canvas, in camera order, on the frame's present surface (the
//! handle `execute_frame` was given; `exports/present.rs` attaches and configures it). **Empty until D23** (seam T14):
//! the entry points the core frame's dispatcher calls are here with their final signatures and do nothing.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and last of its passes:
//! [`setup`] (declare into the graph), then, after the graph compiled, [`execute`]. [`reserve`] is called from
//! `frame_begin` (`super::reserve`): the only place the pass allocates. Its pipelines are the keys of
//! [`keys::Pass::Present`]'s range, described by this file's [`PipelineSource`]; the dispatching source routes them
//! here. **D23 edits this file only** (with `render-wasm/src/exports/present.rs` and the page's `frame/present.ts`).
//!
//! The device ends its frame after the dispatcher returns (`render_core::frame::execute_frame`), which presents what
//! a pass acquired: this pass acquires the surface (`Device::surface_acquire`) and draws into it, nothing more.

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{Device, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// The pass's state across frames: the present surfaces and their sizes, from D23. Empty until D23.
#[derive(Debug, Default)]
pub struct PresentState {}

/// Grows the pass's scratch to `capacities`. Until D23: nothing to grow, `Ok`.
pub fn reserve(_state: &mut PresentState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares what the pass reads (every camera's `finish`) this frame, and asks `pipelines` for the keys its draws will
/// need ([`Pipelines::request`]) before the manager is serviced, so a key first asked for here is asked of the device
/// this frame. Allocates nothing. Until D23: declares nothing and asks for nothing.
pub fn setup(
    _state: &mut PresentState,
    _graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
}

/// Draws every camera's finish over the frame's present surface (`frame.surface`; 0: none, nothing presented), in
/// camera order. Allocates nothing on the core's heap. Until D23: draws nothing, `Ok`.
pub fn execute<D: Device>(_state: &mut PresentState, _frame: &mut CoreFrame<'_, D>) -> Status {
    Status::Ok
}

/// The pass's pipelines: the keys of [`keys::Pass::Present`]'s range. Until D23 there are none: every key answers "no
/// such pipeline" (`module_text` false), which fails it in the manager.
impl PipelineSource for PresentState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn label(&self, _key: u32) -> Label<'_> {
        Label::new(keys::Pass::Present.name(), "none", "none")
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
