//! **The terrain** (task D17a): what the core does with the terrain plugin's rows, but for the passes' side
//! (`passes/kinds/terrain.rs`, which declares the buffers and plans the draws).
//!
//! # Who does what
//!
//! The plugin keeps the quadtree: each frame it writes the patches the main camera sees (the patch list, table 29)
//! and, a terrain, its row (table 28). The host half (`src/engine/render/core/frame/terrainRows.ts`) makes the
//! terrain's maps and its material row. The core draws:
//!
//! - **in a view** the patch list's rows, one instanced draw a terrain and stitch mask ([`plan`]), over its own
//!   grid mesh ([`grid`]: 33 × 33 vertices and skirts, 16 index runs for the stitch masks);
//! - **in a shadow map** the patches that map needs, which the core chooses itself ([`select`], ruling R136): a
//!   level by the map's texel, every patch of it the map's planes meet. A shadow map's patches are then a function
//!   of the map and the terrain alone, never of where the camera is, so a layer the shadow plan keeps stays true
//!   (R113) until the terrain's row is written again, which [`feed`] tells the plan (R137).
//!
//! # Where the five maps are bound
//!
//! | Map | Table 28 | Bound at | Read by |
//! |---|---|---|---|
//! | height (and the normal) | `height` | group 1, the material row's own slot 5 (binding 12) | both stages, the casters |
//! | splat 0 | `splat[0]` | the material row's own slot 6 (binding 14) | the fragment stage |
//! | splat 1 | `splat[1]` | the material row's own slot 7 (binding 16) | the fragment stage |
//! | the layers' albedo, an array | `albedo` | the draw's own texture 0, slot 10 (binding 22) | the fragment stage |
//! | the layers' normals, an array | `normal` | the draw's own texture 1, slot 11 (binding 24) | the fragment stage |
//!
//! All five are textures of the core's texture table, as table 28's columns say (`TextureId`s). The task's brief
//! asked for the height and the splat maps as storage buffers of the kind; they are textures here because the
//! columns name textures, because a host buffer has no content version and there are 64 of them at most, and
//! because a texture is filtered by the hardware across its mip chain where a buffer would be filtered by hand a
//! texel at a time. A draw has two textures of its own, which the two arrays take; the other three are a material
//! row's own textures, which every template binds for both stages. Table 28 has no column for that row, so
//! [`plan`] finds it by the handles it holds (its notes).
//!
//! # What the core does not know
//!
//! - **A terrain's turn or scale.** Table 28 holds an origin, no matrix: a terrain is drawn axis-aligned at its
//!   corner. The host half says so once for a terrain node that is turned or scaled.
//! - **A patch's span along z** when a terrain is not square: table 29's `span` is one number, read as the span
//!   along x; the span along z follows from the terrain's shape (a patch is as many cells along each).

pub mod chunks;
pub mod details;
pub mod feed;
pub mod grid;
pub mod layout;
pub mod plan;
pub mod select;

/// The names of the terrain's graph pass and buffers.
pub mod names {
    /// The graph pass that makes the terrain's buffers and uploads them.
    pub const FRAME_PASS: &str = "terrainFrame";
    /// The frame's records (`TERRAIN_*`): the kind's one data buffer, group 2 binding 8.
    pub const FRAME: &str = "terrain.frame";
    /// The patch's grid mesh, kept from frame to frame: its vertices, and its index runs.
    pub const VERTICES: &str = "terrain.vertices";
    pub const INDICES: &str = "terrain.indices";
    /// The template's instance record of a scene draw, which the chunks do not read.
    pub const INSTANCE: &str = "terrain.instance";
    /// The casters' world matrix, which the chunks do not read.
    pub const WORLDS: &str = "terrain.worlds";
}
