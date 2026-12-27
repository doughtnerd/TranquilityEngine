//! The crowds' vertex-animated tier (`crowd_lod`'s slot 3): its draws (task D8c′). **A stub** (CM3's seam S0h, as
//! seam S0c's are): it holds the module's place in the table (`super::BuiltIn`) and its key kind
//! (`key::CROWD_ANIMATED`), and draws nothing. **It has no pass, no pass name and no range of pipeline keys**: the
//! crowd's passes are `super::Crowds`'s, and this tier's draws go to the frame's four record-drawing passes with its
//! chunks (one kind fills a pipeline's hooks, so a second vertex stage is a second kind).
//! Task D8c′ fills this file and no other in `passes/`: the tier's draws and casters ([`Kind::view_draws`],
//! [`Kind::caster_draws`]) and its `Vertex` and `CasterVertex` chunks ([`Kind::hooks`]); the baked animation it
//! reads is a draw's own texture (`DrawRecord::with_textures`) or the kind's data ([`Kind::data_layout`]).

use super::{key, Kind};

/// The crowds' vertex-animated tier.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdAnimated;

impl Kind for CrowdAnimated {
    const NAME: &'static str = "crowdAnimated";
    const KEY: u8 = key::CROWD_ANIMATED;
}
