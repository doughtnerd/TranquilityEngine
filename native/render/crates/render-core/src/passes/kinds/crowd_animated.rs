//! The crowds' vertex-animated tier (`crowd_lod`'s slot 3; task D8c′): the vertex stage of its draws, from the baked
//! vertex animation in the crowds' bake (`shaders/kinds/crowd_animated.wgsl`). **It plans no draw itself**: one plan
//! of the frame's crowds is enough, so `super::Crowds` plans every tier's records and gives this tier's this key
//! kind, by which a pipeline takes the chunks and the data layout stated here. No pass, no pipeline keys.

use super::{key, DataLayout, Hook, Hooks, Kind};
use crate::crowds::kernels;

/// The crowds' vertex-animated tier.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdAnimated;

impl Kind for CrowdAnimated {
    const NAME: &'static str = "crowdAnimated";
    const KEY: u8 = key::CROWD_ANIMATED;

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, kernels::VERTEX_INPUTS)
            .with(Hook::Vertex, kernels::ANIMATED_VERTEX)
            .with(Hook::Varyings, kernels::VARYINGS)
            .with(Hook::CasterVertex, kernels::ANIMATED_CASTER)
    }

    /// The draw list, the frame's records, the bake.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(3)
    }
}
