//! The crowds' impostor cards (`crowd_lod`'s slot 4): their draws (task D8c′). **A stub** (CM3's seam S0h, as seam
//! S0c's are): it holds the module's place in the table (`super::BuiltIn`) and its key kind (`key::CROWD_CARDS`),
//! and draws nothing. **It has no pass, no pass name and no range of pipeline keys**: the crowd's passes are
//! `super::Crowds`'s, and the cards' draws go to the frame's four record-drawing passes with its chunks (one kind
//! fills a pipeline's hooks, so a second vertex stage is a second kind).
//! Task D8c′ fills this file and no other in `passes/`: the cards' draws and casters ([`Kind::view_draws`],
//! [`Kind::caster_draws`]), the card's `Vertex` and `CasterVertex` chunks and its `Surface` chunk
//! ([`Kind::hooks`]); the impostor atlas is a draw's own texture (`DrawRecord::with_textures`).

use super::{key, Kind};

/// The crowds' impostor cards.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdCards;

impl Kind for CrowdCards {
    const NAME: &'static str = "crowdCards";
    const KEY: u8 = key::CROWD_CARDS;
}
