//! The crowds' impostor cards (`crowd_lod`'s slot 4; task D8c′): the vertex stage of their draws, a card turned to
//! what the view looks from with its tile of the atlas (`shaders/kinds/crowd_cards.wgsl`). The atlas is the impostor
//! material's own base colour texture, so a card is a cutout as any other and needs no `Surface` chunk. **It plans no
//! draw itself**: `super::Crowds` plans every tier's records and gives the cards' this key kind. No pass, no
//! pipeline keys.

use super::{key, DataLayout, Hook, Hooks, Kind};
use crate::crowds::kernels;

/// The crowds' impostor cards.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdCards;

impl Kind for CrowdCards {
    const NAME: &'static str = "crowdCards";
    const KEY: u8 = key::CROWD_CARDS;

    fn hooks(&self) -> Hooks {
        Hooks::NONE
            .with(Hook::VertexInputs, kernels::VERTEX_INPUTS)
            .with(Hook::Vertex, kernels::CARD_VERTEX)
            .with(Hook::Varyings, kernels::VARYINGS)
            .with(Hook::CasterVertex, kernels::CARD_CASTER)
    }

    /// The draw list, the frame's records, the bake.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(3)
    }
}
