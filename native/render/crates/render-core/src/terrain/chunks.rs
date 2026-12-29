//! The terrain's WGSL (task D17a; `native/render/shaders/kinds/terrain_*.wgsl`): the texts of the hooks its kind
//! fills, each joined from its parts. `terrain_records.wgsl` is [`super::layout`] in WGSL and what both vertex
//! stages read; it is the first part of both vertex chunks, so a view and a shadow map place a vertex with the one
//! function.

/// The `kind/vertex` chunk (the scene passes): the records, then the scene's `kind_vertex` and `kind_varyings`.
pub const VERTEX: &str = concat!(
    include_str!("../../../../shaders/kinds/terrain_records.wgsl"),
    include_str!("../../../../shaders/kinds/terrain_scene.wgsl"),
);
/// The `kind/caster_vertex` chunk (the shadow maps): the records, then the casters' `kind_vertex`.
pub const CASTER_VERTEX: &str = concat!(
    include_str!("../../../../shaders/kinds/terrain_records.wgsl"),
    include_str!("../../../../shaders/kinds/terrain_caster.wgsl"),
);
/// The `kind/varyings` chunk: where the pixel is in the terrain, and which terrain's record it reads.
pub const VARYINGS: &str = include_str!("../../../../shaders/kinds/terrain_varyings.wgsl");
/// The `kind/surface` chunk: the layers.
pub const SURFACE: &str = include_str!("../../../../shaders/kinds/terrain_surface.wgsl");
