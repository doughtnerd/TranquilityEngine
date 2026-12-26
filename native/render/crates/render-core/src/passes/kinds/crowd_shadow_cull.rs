//! The crowds' cull for the shadow maps: a compute pass before the shadow passes (task D8c′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CROWD_SHADOW_CULL`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::CrowdShadowCull`), and declares and draws nothing.
//! Task D8c′ fills this file and no other in `passes/`: its passes before `keys::Pass::Shadows`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and casters through `Kind::caster_draws`.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The crowds' cull for the shadow maps.
#[derive(Clone, Copy, Debug, Default)]
pub struct CrowdShadowCull;

impl CrowdShadowCull {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::CROWD_SHADOW_CULL;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Shadows;
}

impl Kind for CrowdShadowCull {
    const NAME: &'static str = Pass::CrowdShadowCull.name();
    const KEY: u8 = 3;
    const KEYS: Option<u8> = Some(Pass::CrowdShadowCull.id());
}
