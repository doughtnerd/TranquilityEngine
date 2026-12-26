//! The terrain's details (grass and the like) (task D17b). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::TERRAIN_DETAILS`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::TerrainDetails`), and declares and draws nothing.
//! Task D17b fills this file and no other in `passes/`: its passes before `keys::Pass::Gbuffer`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the details' draws.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The terrain's details (grass and the like).
#[derive(Clone, Copy, Debug, Default)]
pub struct TerrainDetails;

impl TerrainDetails {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::TERRAIN_DETAILS;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;
}

impl Kind for TerrainDetails {
    const NAME: &'static str = Pass::TerrainDetails.name();
    const KEY: u8 = 10;
    const KEYS: Option<u8> = Some(Pass::TerrainDetails.id());
}
