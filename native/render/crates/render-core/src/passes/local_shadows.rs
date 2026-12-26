//! The core frame's local shadow maps (task C7a; design row C7a of `docs/design/0827-render-core/core-frame.md` §5,
//! milestone CM2): each shadowed spot light's map into the frame graph's `shadow.spot` and each shadowed point light's
//! six faces into `shadow.point`, from the plan's shadow rows. **Seam S0a made this file a stub with its final entry
//! points**: it declares nothing, draws nothing and costs nothing. C7a fills it without opening the dispatcher.
//!
//! The rows it reads are task F8's (the contract is at the head of `passes/shadows.rs`): pass rows of kind 3 (a spot
//! map) and kind 4 (a point face), with kinds 5 and 6 for the local cache, whose `graph_target` is
//! `SHADOW_TARGET_SPOT` or `SHADOW_TARGET_POINT` and whose `target_layer` is the layer of that target; their cascade
//! view rows (`cascade_flags::LOCAL_SPOT`, `LOCAL_POINT`: `light_pos` gives a point face's depth as the distance to the
//! light over its range); the casters stage's local lists for them. In [`setup`] it declares one graph pass that
//! writes `shadow.spot` and `shadow.point` and asks for the keys of `keys::Pass::LocalShadows`' range; in [`execute`]
//! it draws them, timed under `PASS_NAME_SHADOW_FIRST + i` for the frame's shadowed light `i` (Babylon's `shadow<i>`).
//! Nothing receives them in CM2 (ruling R78: the colour pass lights with one sun until the light lists, CM4); CM2's
//! exit judges them by depth against Babylon's maps (task H1).

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{Device, RenderPipelineDesc, ShaderId};

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// The pass's state across frames. S0a's stub holds nothing.
#[derive(Debug, Default)]
pub struct LocalShadowsState {}

/// Grows the pass's scratch to `capacities`: called from `frame_begin` (`super::reserve`), the only place the pass
/// allocates. The stub has nothing to grow.
pub fn reserve(_state: &mut LocalShadowsState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares the frame's local shadow pass into the graph and asks for its pipeline keys, before the pipeline manager
/// is serviced; second of the core frame's passes. The stub declares nothing and asks for nothing.
pub fn setup(
    _state: &mut LocalShadowsState,
    _graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
}

/// Draws the frame's local shadow maps (the module's notes). The stub draws nothing.
pub fn execute<D: Device>(_state: &mut LocalShadowsState, _frame: &mut CoreFrame<'_, D>) -> Status {
    Status::Ok
}

/// The keys of `keys::Pass::LocalShadows`' range: none yet. Every key fails (`module_text` false), never described.
impl PipelineSource for LocalShadowsState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn label(&self, _key: u32) -> Label<'_> {
        Label::new(keys::Pass::LocalShadows.name(), "none", "none")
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
