//! The clusters' cull for the shadow maps: a compute pass before the shadow passes, whose casters the cascade, spot and point rows draw indirectly (task D8b′). **A stub** (CM3's seam S0c): it holds the
//! module's place in the table (`super::BuiltIn`), its pass name (`pass_name::CLUSTER_SHADOW_CULL`, which `PassRecord.ts` reports
//! under), its key kind and its range of pipeline keys (`keys::Pass::ClusterShadowCull`), and declares and draws nothing.
//! Task D8b′ fills this file and no other in `passes/`: its passes before `keys::Pass::Shadows`'s
//! ([`Kind::setup`], [`Kind::passes_wanted`], [`Kind::execute`]), and casters through `Kind::caster_draws`.
//!
//! **Still a stub after D8b′'s first session.** What is written for it: the caster chunk
//! (`shaders/kinds/clusters_caster.wgsl`, composed and validated in both caster templates), the bin map's shadow
//! column (`clusters::layout::BIN_SET_SHADOW`) and a view block's planes, layers and smallest size
//! (`VIEW_PLANE_COUNT`, `VIEW_LAYERS`, `VIEW_MIN_SIZE`: a layer's box alone and its rule for small casters, R113).
//! What is left: a view block a shadow layer drawn this frame (cascades, the plain map, each local light's map;
//! the camera's sides only for a layer drawn and used in the frame, R113a), the three culls over them (this kind
//! runs first in the frame, so the frame's uploads move here from `clusters_early.rs`), a bin a caster material,
//! the indirect caster records with an identity `worlds` buffer, and the shadow bins in `clusters::plan`.

use render_abi::tables::pass_name;

use super::{key, Kind};
use crate::pipeline::keys::Pass;

/// The clusters' cull for the shadow maps.
#[derive(Clone, Copy, Debug, Default)]
pub struct ClusterShadowCull;

impl ClusterShadowCull {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Shadows;
}

impl Kind for ClusterShadowCull {
    const NAME: &'static str = Pass::ClusterShadowCull.name();
    const KEY: u8 = key::CLUSTER_SHADOW_CULL;
    const PASS_NAME: u32 = pass_name::CLUSTER_SHADOW_CULL;
    const KEYS: Option<u8> = Some(Pass::ClusterShadowCull.id());
}
