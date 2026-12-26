//! The clusters' early pass: what the frame before saw, culled and drawn with the geometry pass, before the depth pyramid (task D8b′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CLUSTERS_EARLY`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::ClustersEarly`), and declares and draws nothing.
//! Task D8b′ fills this file and no other in `passes/`: its passes before `keys::Pass::Gbuffer`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the cluster pages' draws and their `Vertex` chunk.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The clusters' early pass.
#[derive(Clone, Copy, Debug, Default)]
pub struct ClustersEarly;

impl ClustersEarly {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::CLUSTERS_EARLY;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;
}

impl Kind for ClustersEarly {
    const NAME: &'static str = Pass::ClustersEarly.name();
    const KEY: u8 = 5;
    const KEYS: Option<u8> = Some(Pass::ClustersEarly.id());
}
