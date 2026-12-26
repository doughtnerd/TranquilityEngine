//! The core frame's cascade pass (task C17; design row C17 of `docs/design/0827-render-core/core-frame.md` §5, milestone
//! CM2): every cascaded light's cascades, drawn from the plan's shadow rows into the frame graph's persistent
//! `shadow.cascades`, with the cascade cache's saves and restores; and the shadow receiver's values the colour pass
//! binds. **Seam S0a made this file a stub with its final entry points**: it declares nothing, draws nothing and costs
//! nothing, and hands the colour pass a receiver of no light. C17 fills it without opening the dispatcher.
//!
//! # The contract (seam S0a; layout revision 10, `layouts.md` section 11; ruling R79)
//!
//! **What task F8 writes** (`render-plan`, in the plan before batching, on a frame with `frame_flags::CORE_FRAME`;
//! the hybrid frame's rows stay the host's, `passes/cascades.rs` reads those):
//!
//! - **Cascade view rows (table 9) from row 0**, `PlanSummary.cascade_count` of them. First every light flagged
//!   `light_flags::CASCADED` (the lighting writer's choice: at most `FrameSettings.cascaded_lights`), the frame's main
//!   light (`light_flags::MAIN`) first when it is one, the rest in light row order; a light's cascades one after
//!   another, nearest first, `FrameSettings.shadow_cascades` of them (its own `Light.cascade_count` where that is not
//!   0, at most `CASCADES_MOST`). Then the local lights' shadow views (`cascade_flags::LOCAL_SPOT`, one a spot light;
//!   `LOCAL_POINT`, six a point light, a face each). A row's `light` is the light's row in the light table (14);
//!   `layer` its layer in the frame graph's target (`shadow.cascades`: the light's slot times the tier's cascades plus
//!   the cascade, so a light keeps its layers while the set of cascaded lights holds; `shadow.spot`, `shadow.point`:
//!   the local light's place among the frame's spot or point maps, times six faces for a point light); `texture_slot`
//!   0; `view_projection`, `planes` and `plane_count` Babylon's for the cascade (`CascadedShadowGenerator`'s splits by
//!   `FrameSettings.cascade_lambda` over the followed view's near to `FrameSettings.shadow_distance`, stabilised, the
//!   view followed being the first view row with `view_flags::MAIN`); `split` the cascade's near and far in that view's
//!   space; `map_size` the light's map (`FrameSettings.shadow_map_log2`, at least 1,024 for a directional light, a
//!   light's own `shadow_size_log2` first; a spot map half, a point face a quarter, each at least 256); `caster_size`
//!   w `FrameSettings.shadow_caster_threshold` for a cascade; `depth_bias`, `normal_bias` from `Light.shadow_params`;
//!   `min_z`, `max_z` the light space depth range; `light_dir` the light's direction; `light_pos` for a local view.
//!   `cascade_flags::CACHED` on a cascade the cache keeps whole this frame.
//! - **Pass rows (table 8) after the host's**: the host writes the views' geometry rows (kind 7) from row 0,
//!   `FrameSettings.pass_count` of them; F8 appends the casters' row (kind 1, which the casters stage reads first) and
//!   then, a light at a time in cascade view row order, its shadow rows: kind 2 a cascade (`view` its cascade view row,
//!   `which` all, still or moving), kind 3 a spot map, kind 4 a point face, kind 5 a cache save and kind 6 a cache
//!   restore. Each with `graph_target` (`SHADOW_TARGET_CASCADES` 1 for kind 2 and the cascades' saves and restores,
//!   `SPOT` 2, `POINT` 3), `target_layer` the layer it draws or restores into, `source_layer` the cache layer it saves
//!   into or restores from (kinds 5 and 6), `load_mask` bit 0 set to draw over what the layer holds (a moving pass after
//!   a restore), `target_slot` and `source_slot` 0, `group` 0. `PlanSummary.pass_count` counts every row, the host's
//!   included. A frame with no shadowed light (or `FrameSettings.shadow_quality` off) has no row of kinds 2 to 6.
//!
//! **What this pass (C17) reads and writes.** Reads the pass rows of kinds 2, 5 and 6 whose `graph_target` is
//! `SHADOW_TARGET_CASCADES`, their cascade view rows, and the casters stage's ranges for them (`PassRange`, the
//! casters, the caster batches). In [`setup`] it declares one graph pass that writes the persistent `shadow.cascades`
//! (`texture_depth_2d_array`, `FrameSettings.cascaded_lights × shadow_cascades` layers at the largest cascaded map
//! size, kept across frames for the cache, with its cache layers beside it) and asks for its pipeline keys (the
//! range of `keys::Pass::Shadows`); in [`execute`] it draws each cascade into its layer, saving and restoring through
//! the device's texture-to-texture copy (ruling R80), timed under `PASS_NAME_SHADOW_FIRST + i` for the frame's
//! shadowed light `i` (cascaded and local together, in light row order), which the host reads `shadow<i>` as Babylon's
//! frame graph names that light's task. It fills [`receiver`]: the `Shadows` block's values a cascaded light, slot by
//! slot in cascade view row order (`render_shader::colour::ShadowsInputs`: the cascades' light matrices, `split` as
//! the view frustum Z and lengths, `shadowsInfo`, the depth values, the blend factor from
//! `FrameSettings.cascade_blend`, the filter from `Light.shadow_filter` and `tier_flags::SOFT_SHADOWS`, PCF's kernel
//! from the light's softness, the first layer and the light's row).
//!
//! **What task D7′ reads** (the colour pass's receiver): the `Shadows` block, which the dispatcher hands the colour
//! pass from [`receiver`] each frame (`colour::receive_shadows`, between the passes' `setup` and their `execute`), and
//! `shadow.cascades`, which D7′ declares a read of in the colour pass's `setup` and binds at group 3 binding 4 in
//! place of the 1×1 fallback the colour pass binds from S0a on. The local maps (`shadow.spot`, `shadow.point`, task
//! C7a, `passes/local_shadows.rs`) are received in CM4 (ruling R78).

use alloc::string::String;

use render_abi::{Capacities, Status};
use render_device::{Device, RenderPipelineDesc, ShaderId};
use render_shader::colour::ShadowsInputs;

use super::CoreFrame;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::pipeline::{keys, PipelineSource, Pipelines};
use crate::FrameContext;

/// The pass's state across frames. S0a's stub holds the receiver it hands the colour pass: no light.
#[derive(Debug, Default)]
pub struct ShadowsState {
    /// The `Shadows` block's values for the colour pass (the module's notes); count 0 until C17.
    receiver: ShadowsInputs,
}

/// Grows the pass's scratch to `capacities`: called from `frame_begin` (`super::reserve`), the only place the pass
/// allocates. The stub has nothing to grow.
pub fn reserve(_state: &mut ShadowsState, _capacities: &Capacities) -> Status {
    Status::Ok
}

/// Declares the frame's cascade pass into the graph and asks for its pipeline keys, before the pipeline manager is
/// serviced; first of the core frame's passes. The stub declares nothing and asks for nothing: no graph pass, so the
/// frame graph has no `shadow.cascades` and nothing of this pass is drawn, made or timed.
pub fn setup(
    _state: &mut ShadowsState,
    _graph: &mut GraphState,
    _frame: &FrameContext,
    _pipelines: &mut Pipelines,
) {
}

/// Draws the frame's cascades (the module's notes). The stub draws nothing.
pub fn execute<D: Device>(_state: &mut ShadowsState, _frame: &mut CoreFrame<'_, D>) -> Status {
    Status::Ok
}

/// The `Shadows` block's values this pass gives the colour pass this frame (the module's notes).
pub fn receiver(state: &ShadowsState) -> &ShadowsInputs {
    &state.receiver
}

/// The keys of `keys::Pass::Shadows`' range: none yet. Every key fails (`module_text` false), never described.
impl PipelineSource for ShadowsState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, _key: u32, _text: &mut String) -> bool {
        false
    }

    fn label(&self, _key: u32) -> Label<'_> {
        Label::new(keys::Pass::Shadows.name(), "none", "none")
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

#[cfg(test)]
mod tests {
    use render_abi::tables::{CASCADED_LIGHTS_MOST, CASCADES_MOST};
    use render_shader::colour::{SHADOW_CASCADES, SHADOW_LIGHTS};

    use super::{receiver, ShadowsState};

    #[test]
    fn the_receiver_holds_the_layouts_limits_and_no_light_until_c17() {
        // the `Shadows` block's slots are the layout's limits (`render-shader` has no layout dependency to check it)
        assert_eq!(SHADOW_LIGHTS, CASCADED_LIGHTS_MOST as usize);
        assert_eq!(SHADOW_CASCADES, CASCADES_MOST as usize);
        assert_eq!(receiver(&ShadowsState::default()).count, 0);
    }
}
