//! The clusters' late pass: what the pyramid uncovers, culled and drawn after it (task D8b′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CLUSTERS_LATE`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::ClustersLate`), and declares and draws nothing.
//! Task D8b′ fills this file and no other in `passes/`: its passes before `keys::Pass::Colour`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and the cluster pages' late draws.
//!
//! **Still a stub after D8b′'s first session, and why.** The late phase culls what the early phase kept back
//! (the kernels already defer an occluded instance, node and cluster into the late queues, `clusters::layout`'s
//! `QUEUE_LATE_*`, when a view's block has `VIEW_OCCLUSION`) against the pyramid `pyramid.rs` builds, and draws
//! what it uncovers **into the G-buffer**. The geometry pass draws a view's records once, before the pyramid; a
//! kind cannot draw into its targets after it. Until `gbuffer.rs` draws a kind's late records in a second pass
//! over the same targets (loads, no clear), no view block sets `VIEW_OCCLUSION` (`clusters::plan`), so the early
//! phase draws everything the frustum, the size and the error keep and the late queues stay empty. What is left
//! here: the walk, the cut and the bins again with `VIEW_PHASE` late over the late queues (the same three
//! modules), their draw records, and the merge of the two phases' counters.

use render_abi::tables::pass_name;

use super::{key, Kind};
use crate::pipeline::keys::Pass;

/// The clusters' late pass.
#[derive(Clone, Copy, Debug, Default)]
pub struct ClustersLate;

impl ClustersLate {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Colour;
}

impl Kind for ClustersLate {
    const NAME: &'static str = Pass::ClustersLate.name();
    const KEY: u8 = key::CLUSTERS_LATE;
    const PASS_NAME: u32 = pass_name::CLUSTERS_LATE;
    const KEYS: Option<u8> = Some(Pass::ClustersLate.id());
}
