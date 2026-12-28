//! The crowds' vertex-animated tier (`crowd_lod`'s slot 3; task D8c′): the vertex stage of its draws, from the baked
//! vertex animation in the crowds' bake (`shaders/kinds/crowd_animated.wgsl`). **It plans no draw itself**: one plan
//! of the frame's crowds is enough, so `super::Crowds` plans every tier's records and gives this tier's this key
//! kind, by which a pipeline takes the chunks and the data layout stated here. No pass, no pipeline keys.

use super::crowds::tier_hooks;
use super::{key, DataLayout, Hooks, Kind, StreamLayout};
use crate::crowds::kernels;

/// The crowds' vertex-animated tier.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdAnimated;

impl Kind for CrowdAnimated {
    const NAME: &'static str = "crowdAnimated";
    const KEY: u8 = key::CROWD_ANIMATED;

    fn hooks(&self) -> Hooks {
        tier_hooks(kernels::ANIMATED_VERTEX, kernels::ANIMATED_CASTER)
    }

    fn stream_layout(&self, _streams: u16) -> StreamLayout {
        StreamLayout::ONE_VERTEX
    }

    /// The draw list, the frame's records, the bake.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(3)
    }
}
