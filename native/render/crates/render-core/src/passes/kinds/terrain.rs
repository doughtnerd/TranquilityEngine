//! The terrain's patches (task D17a). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::TERRAIN`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::Terrain`), and declares and draws nothing.
//! Task D17a fills this file and no other in `passes/`: its passes before `keys::Pass::Gbuffer`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the patches' draws, the height's `Vertex` chunk and the splat's `Surface` chunk.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The terrain's patches.
#[derive(Clone, Copy, Debug, Default)]
pub struct Terrain;

impl Terrain {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::TERRAIN;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;
}

impl Kind for Terrain {
    const NAME: &'static str = Pass::Terrain.name();
    const KEY: u8 = 9;
    const KEYS: Option<u8> = Some(Pass::Terrain.id());
}
