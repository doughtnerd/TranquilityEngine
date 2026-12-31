//! Cluster meshes in the core frame (task D8b′ of CM3; ADR 0781 is the TypeScript renderer's): what the four cluster
//! kinds (`passes/kinds/cluster_shadow_cull.rs`, `clusters_early.rs`, `pyramid.rs`, `clusters_late.rs`) share.
//!
//! - [`layout`]: the GPU records, in words. The model's records are `src/engine/render/clusters/layout.ts`' word
//!   for word; the view block and the queues are the core's.
//! - [`twin`]: every kernel as a pure function over those words. The WGSL is written from it line for line, and the
//!   null device runs no kernel, so what a GPU must answer for a scene is what the twin answers.
//! - [`kernels`]: the WGSL (`native/render/shaders/kinds/`), put together.
//!
//! # How a view is culled
//!
//! Three kernels a view, each a pass spec of its own (`graph::spec`), a repetition a view (ruling R112):
//!
//! 1. **The walk** (`walk`, a thread an instance): hidden, layers, casting, the planes, the smallest size, the
//!    pyramid; then the instance's hierarchy on the thread's own stack, down to the groups whose parent's error can
//!    be seen, whose clusters are pushed for the cut.
//! 2. **The cut** (`cut`, a thread a cluster pushed): drawn when its own error cannot be seen or nothing finer is in
//!    the pool (a page not resident is drawn by its parent: never a hole), inside the planes, not behind the pyramid.
//!    A cluster drawn counts in its bin and marks its group drawn; one whose error can be seen marks the group that
//!    refines it wanted (the streaming's requests, read back a frame late).
//! 3. **The bins** (`prefix`, `scatter`): each bin its first slot of the draw list and its indirect arguments, each
//!    cluster into its bin's next slot.
//!
//! The cut's size is written by the walk and the scatter's by the cut, each into a buffer of its own: a buffer a
//! spec's group binds for writing cannot size a dispatch of that spec (WebGPU's usage scope of a dispatch holds the
//! group and the indirect buffer), which is also why the hierarchy is not walked a level a dispatch as the
//! TypeScript's is (`kernels/bvh.ts`): one dispatch walks every level, and the passes are three whatever the depth.
//! Unreal's Nanite walks its hierarchy in one dispatch too, with threads that share a queue (Karis, Stubbe,
//! Wihlidal, "Nanite: A Deep Dive", SIGGRAPH 2021; from memory, not re-read); here a thread keeps to its instance.
//!
//! # How a bin is drawn
//!
//! One indirect draw a bin a view, of [`layout::DRAW_VERTICES`] vertices a cluster, its vertices pulled from the
//! pool (`clusters_pull.wgsl`). The device starts an indirect draw at instance 0 and binds a buffer whole, so a bin's
//! draw cannot start at its first slot of the draw list as the TypeScript's does (`firstInstance`); it starts at a
//! first vertex of its own instead, by which the vertex stage finds the bin. The templates want a vertex buffer and
//! an instance record a draw, which a cluster's draw has no use for: the kind binds a buffer of zeros for the first
//! and rewrites what the template made of the second (`clusters_scene.wgsl`, `clusters_caster.wgsl`).
//!
//! # Shadows
//!
//! [`shadow`] (tasks D8b4 and K49; rulings R133 and R137): the draw rows of a cascade, of a spot light's map and of a
//! point light's face are cluster views too, culled by the same three kernels with the light's view and an error of one
//! shadow texel over the tier's LOD bias, still and moving casters apart, before the shadow passes, and drawn a shadow
//! bin a view through the caster templates. Their records follow the cameras' in the same buffers. A plain directional
//! map keeps the plain meshes, and so does a local light's map past the views a frame has.

//!
//! # The models' records and pages
//!
//! [`store`] (task D8b″): what the boundary's `cluster_records` and `cluster_page` hand in, as the kernels read it.
//! It is the early kind's (`passes/kinds/clusters_early.rs`, which declares its buffers and writes them); the
//! boundary reaches it through [`with_store`], a test with a table of its own through [`store_of`].
//!
//! # Streaming
//!
//! [`streaming`] (task D8b″): the cuts' marks, read back by the early kind after the frame's last cut, become the
//! cluster page table's `wanted` and `drawn`, from which the host fetches and evicts pages.

pub mod drops;
pub mod kernels;
pub mod layout;
pub mod plan;
pub mod shadow;
pub mod store;
pub mod streaming;
pub mod twin;

use crate::passes::kinds::{BuiltIn, ClustersEarly};

/// Whether the clusters can draw this frame, as the shadow plan asks before it writes its rows
/// (`render_plan::shadows::ShadowIn::clusters`; task D8b4): some pass row of the host's is a cluster view's and the
/// World has a cluster model row ([`plan::Plan::wanted`]: what the early kind declares its buffers by). Every
/// cascade's draw rows are then flagged `pass_flags::CLUSTERS`, and the casters stage flags the local lights' by the same
/// answer ([`shadow::flag_local_rows`]): it leaves each drawable flagged
/// `CLUSTERED` out of them, and the early kind culls and draws those drawables' clusters into them
/// ([`shadow`]). Known from the frame's rows alone, so the plan can ask before any pass is declared; a frame it
/// holds for in which the kind then cannot draw (its kernels' pipelines are not made yet, a queue had no room) is
/// told to the plan layer by layer (`ShadowPlanner::forget_layers`), as a plain caster skipped is.
pub fn can_draw(frame: &crate::FrameContext) -> bool {
    plan::Plan::wanted(frame)
}

/// The early cluster kind in the engine's table of kinds.
fn early_of(kinds: &mut BuiltIn) -> &mut ClustersEarly {
    // Registry, Skin, ClusterShadowCull, CrowdShadowCull, InstanceCull, then the early kind: a table in another
    // order does not compile
    &mut kinds.1 .1 .1 .1 .1 .0
}

/// The clusters' shadow counters of `core`'s kinds (R141; task D8b4): the cluster instances drawn into cascades,
/// as last read back, and the cascade layers the clusters drew into in the last frame
/// ([`ClustersEarly::shadow_stats`]). `Diagnostics.cluster_shadow_instances` and `cluster_shadow_layers`
/// (`results::diagnostics`).
pub fn shadow_counted(core: &mut crate::Core) -> [u32; 2] {
    early_of(core.passes.kinds_mut()).shadow_stats()
}

/// The clusters' store in the engine's table of kinds: the early kind's.
pub fn store_of(kinds: &mut BuiltIn) -> &mut store::Store {
    early_of(kinds).store_mut()
}

/// Sets the error threshold of every cluster view of the engine's table of kinds, in pixels (the quality tier's
/// `clusterPixelError` over its `lodBias`; [`plan::Plan::set_pixel_error`] has the bounds and what changes
/// nothing). Returns the threshold in effect.
pub fn set_pixel_error_of(kinds: &mut BuiltIn, pixels: f32) -> f32 {
    early_of(kinds).set_pixel_error(pixels)
}

/// [`set_pixel_error_of`] for `core`'s kinds: what the boundary's `cluster_pixel_error` does.
pub fn set_pixel_error(core: &mut crate::Core, pixels: f32) -> f32 {
    let mut kinds = core.passes.take_kinds();
    let out = set_pixel_error_of(&mut kinds, pixels);
    core.passes.put_kinds(kinds);
    out
}

/// Runs `call` with the store of `core`'s kinds: what the boundary's cluster exports do.
pub fn with_store<R>(core: &mut crate::Core, call: impl FnOnce(&mut store::Store) -> R) -> R {
    let mut kinds = core.passes.take_kinds();
    let out = call(store_of(&mut kinds));
    core.passes.put_kinds(kinds);
    out
}
