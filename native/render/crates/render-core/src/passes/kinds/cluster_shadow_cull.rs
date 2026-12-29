//! The clusters' cull for the shadow maps: its place in the table (`super::BuiltIn`), its pass name
//! (`pass_name::CLUSTER_SHADOW_CULL`, which `PassRecord.ts` reports under), its key kind and its range of pipeline
//! keys (`keys::Pass::ClusterShadowCull`). **It declares and draws nothing, and that is its finished state** (task
//! D8b4; the seam S0c's line stays so the table's order and the names do not move).
//!
//! The shadow views' culls are the early kind's (`clusters_early.rs`, "The shadow views"; `crate::clusters::shadow`):
//! they read the frame's plan, the store's records and pool and the frame's buffers, which are that kind's, and a
//! kind shares with another by graph names alone, so a second kind would have had to be handed all of them. They
//! are declared before `keys::Pass::Shadows`' passes all the same (the early kind's `SHADOWS_BEFORE`), their time is
//! reported under this kind's pass name (the shadow walk's spec), and their casters are the early kind's
//! `Kind::caster_draws`. Their pipeline keys are in the early kind's range, so this kind's range holds none.

use render_abi::tables::pass_name;

use super::{key, Kind};
use crate::pipeline::keys::Pass;

/// The clusters' cull for the shadow maps: the module's notes.
#[derive(Clone, Copy, Debug, Default)]
pub struct ClusterShadowCull;

impl ClusterShadowCull {
    /// The module of the core frame the shadow views' culls are declared before (by the early kind).
    pub const BEFORE: Pass = Pass::Shadows;
}

impl Kind for ClusterShadowCull {
    const NAME: &'static str = Pass::ClusterShadowCull.name();
    const KEY: u8 = key::CLUSTER_SHADOW_CULL;
    const PASS_NAME: u32 = pass_name::CLUSTER_SHADOW_CULL;
    const KEYS: Option<u8> = Some(Pass::ClusterShadowCull.id());
}
