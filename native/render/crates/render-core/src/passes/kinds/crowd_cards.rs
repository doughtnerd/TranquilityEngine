//! The crowds' impostor cards (`crowd_lod`'s slot 4; task D8c′): the vertex stage of their draws, a card turned to
//! what the view looks from with its tile of the atlas (`shaders/kinds/crowd_cards.wgsl`). The atlas is the impostor
//! material's own base colour texture, so a card is a cutout as any other and needs no `Surface` chunk. **It plans no
//! draw itself**: `super::Crowds` plans every tier's records and gives the cards' this key kind. No pass, no
//! pipeline keys.

use super::crowds::tier_hooks;
use super::{key, DataLayout, Hooks, Kind, StreamLayout};
use crate::crowds::kernels;

/// The crowds' impostor cards.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdCards;

impl Kind for CrowdCards {
    const NAME: &'static str = "crowdCards";
    const KEY: u8 = key::CROWD_CARDS;

    fn hooks(&self) -> Hooks {
        tier_hooks(kernels::CARD_VERTEX, kernels::CARD_CASTER)
    }

    fn stream_layout(&self, _streams: u16) -> StreamLayout {
        StreamLayout::ONE_VERTEX
    }

    /// The draw list, the frame's records, the bake.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(3)
    }
}
