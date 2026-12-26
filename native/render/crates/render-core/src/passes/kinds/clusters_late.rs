//! The clusters' late pass: what the pyramid uncovers, culled and drawn after it (task D8b′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CLUSTERS_LATE`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::ClustersLate`), and declares and draws nothing.
//! Task D8b′ fills this file and no other in `passes/`: its passes before `keys::Pass::Colour`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the cluster pages' late draws.

use render_abi::tables::pass_name;

use super::Kind;
use crate::pipeline::keys::Pass;

/// The clusters' late pass.
#[derive(Clone, Copy, Debug, Default)]
pub struct ClustersLate;

impl ClustersLate {
    /// The name its passes' timings are reported under (`render_abi::tables::pass_name`).
    pub const PASS_NAME: u32 = pass_name::CLUSTERS_LATE;
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;
}

impl Kind for ClustersLate {
    const NAME: &'static str = Pass::ClustersLate.name();
    const KEY: u8 = 7;
    const KEYS: Option<u8> = Some(Pass::ClustersLate.id());
}
