//! Hair's depth prepass (`PassKind::HairPrepass`), before the colour pass (task D18′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::HAIR_PREPASS`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::HairPrepass`), and declares and draws nothing.
//! Task D18′ fills this file and no other in `passes/`: its passes before `keys::Pass::Colour`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the strands' prepass draws.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// Hair's depth prepass (`PassKind.
#[derive(Clone, Copy, Debug, Default)]
pub struct HairPrepass;

impl HairPrepass {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::HAIR_PREPASS;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;
}

impl Kind for HairPrepass {
    const NAME: &'static str = Pass::HairPrepass.name();
    const KEY: u8 = 11;
    const KEYS: Option<u8> = Some(Pass::HairPrepass.id());
}
