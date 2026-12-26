//! The core frame's basic lit colour pass (task F5; design row F5 of `docs/design/0827-render-core/core-frame.md` §5):
//! the surface template's opaque lit fragment, the sun and the environment's ambient term, reading the geometry pass's
//! `depth` less-or-equal and writing `scene_colour` ([`crate::graph::names`]). **Empty until F5** (seam T14): the entry
//! points the core frame's dispatcher calls are here with their final signatures and do nothing.
//!
//! The dispatcher (`super::execute_core_frame`) calls, every frame of the core frame and second of its passes:
//! [`setup`] (declare into the graph), then, after the graph compiled, [`execute`]. [`reserve`] is called from
//! `frame_begin` (`super::reserve`): the only place the pass allocates. Its pipelines are the keys of
//! [`keys::Pass::Colour`]'s range, described by this file's [`PipelineSource`]; the dispatching source routes them
//! here. **F5 edits this file only** (its shader is `native/render/shaders/colour.wgsl`).

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{Device, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// The pass's state across frames. Empty until F5.
#[derive(Debug, Default)]
pub struct ColourState {}

/// Grows the pass's scratch to `capacities`. Until F5: nothing to grow, `Ok`.
pub fn reserve(_state: &mut ColourState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares what the pass reads (`depth`, `gbuffer.*` as it needs them) and writes (`scene_colour`) this frame.
/// Asks `pipelines` for the keys its draws will need ([`Pipelines::request`]) before the manager is serviced, so a
/// key first asked for here is asked of the device this frame. Allocates nothing. Until F5: declares nothing and asks
/// for nothing.
pub fn setup(
    _state: &mut ColourState,
    _graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
}

/// Draws every camera's lit opaque colour. A draw whose pipeline is not ready is skipped and counted, never waited
/// for. Allocates nothing on the core's heap. Until F5: draws nothing, `Ok`.
pub fn execute<D: Device>(_state: &mut ColourState, _frame: &mut CoreFrame<'_, D>) -> Status {
    Status::Ok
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
