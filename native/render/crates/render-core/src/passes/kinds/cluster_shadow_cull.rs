//! The clusters' cull for the shadow maps: a compute pass before the shadow passes, whose casters the cascade, spot and point rows draw indirectly (task D8b′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CLUSTER_SHADOW_CULL`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::ClusterShadowCull`), and declares and draws nothing.
//! Task D8b′ fills this file and no other in `passes/`: its passes before `keys::Pass::Shadows`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and casters through `Kind::caster_draws`.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The clusters' cull for the shadow maps.
#[derive(Clone, Copy, Debug, Default)]
pub struct ClusterShadowCull;

impl ClusterShadowCull {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::CLUSTER_SHADOW_CULL;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Shadows;
}

impl Kind for ClusterShadowCull {
    const NAME: &'static str = Pass::ClusterShadowCull.name();
    const KEY: u8 = 2;
    const KEYS: Option<u8> = Some(Pass::ClusterShadowCull.id());
}
