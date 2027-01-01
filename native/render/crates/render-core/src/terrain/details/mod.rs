//! **A terrain's details** (task D17a part 2): the grass and the scattered meshes of the terrain plugin's detail
//! kinds (table 30, a row a 64-metre chunk of one kind), but for the passes' side
//! (`passes/kinds/terrain_details.rs`, which declares the buffers, copies the instances and plans the draws).
//!
//! # Who does what
//!
//! The plugin places the instances on the CPU, a chunk at a time, near the main camera. The host half
//! (`src/engine/render/core/frame/terrainDetails.ts`) keeps them in **one host buffer** ([`layout`]: 16 words a
//! slot, an instance a slot; a row's range is its instances) and writes a chunk's range when the plugin hands the
//! chunk, never in a steady frame; it writes the chunk's row (table 30) in the same frame. The core draws:
//!
//! - **in a view** one instanced draw a row and submesh of its mesh that the view's planes and the kind's distance
//!   do not rule out ([`plan`]). The draw's instances are the row's slots: the vertex stage reads a slot by the
//!   instance index (`terrain_detail_records.wgsl`), bends it by the frame's wind, and shrinks it by the distance
//!   fade and the thinning, both measured from the main camera;
//! - **in a shadow map** the same, for the rows that cast, in the passes that draw movers ([`feed`]);
//! - **in the pages of the virtual shadow maps** the instances a kernel pairs with each page
//!   (`passes/virtual_shadows/details.rs`).
//!
//! # The instances' buffer
//!
//! A draw's record names a buffer of the core's or of the graph, not one of the host's, so the kind keeps a copy
//! of the host's buffer in a graph buffer of its own ([`names::SLOTS`]) and copies, device to device, the ranges of
//! the rows written this frame (and of the rows that draw for the first time), or the whole buffer when the copy is
//! new or the host's buffer is another. Nothing of the instances crosses the core's memory. A buffer that is new
//! (a grown one, a device's replacement) draws in its first frame ([`plan`]'s two steps).
//!
//! # A row's own columns (layout revision 13)
//!
//! - **A row's first instance** in the buffer: `first_instance` (it rode in `healthy`'s fourth lane).
//! - **The kind's sway, the tier's density and the mesh's height**: `sway`, `density`, `mesh_height`, which the plan
//!   writes into the row's record (a head slot before a row's instances held them: it is gone, and an instance
//!   names its row).
//! - **How many material rows a mesh's surfaces have**: `material` names the first of a run, one a surface, and
//!   `material_count` how many; a submesh draws with the row its slot is at, and with the default material past
//!   the run, as a batch's does.
//!
//! Not a column: **the frame's eye** is the main camera's (the first geometry pass's view), read from the view
//! table.
//!
//! # A detail stands in its terrain's axes
//!
//! An instance's matrix is in its terrain's own space, and the terrain's matrix (`Terrain.world`, layout revision
//! 13; `super::placing`) places it: a detail on a turned, scaled terrain is turned and scaled with it, as a child
//! of the terrain's node would be. What is measured from the camera is measured in the world: a row's box
//! (`TerrainDetail.bounds`, which the host half makes from the chunk's box through the matrix), its kind's distance
//! (metres of the world) and an instance's own distance, from where the matrix puts its root. The wind blows along
//! the world's x and z, and bends a blade by a share of its height as it stands in the world.

pub mod feed;
pub mod layout;
pub mod plan;

/// The error record's `text_id` of the details' first reason ("td" in its high bytes); the reasons follow in
/// [`plan::LeftOut`]'s order (rows, buffers), with the count as `arg`.
pub const LEFT_OUT_TEXT: u32 = 0x7464_0001;

/// The names of the details' graph pass and buffers.
pub mod names {
    /// The graph pass that makes the details' buffers, uploads the frame's records and copies the instances.
    pub const FRAME_PASS: &str = "terrainDetailsFrame";
    /// The frame's records (`DETAIL_FRAME_*`, `DETAIL_ROW_*`): the kind's first data buffer, group 2 binding 8.
    pub const FRAME: &str = "terrainDetails.frame";
    /// The instances (`DETAIL_SLOT_WORDS` words a slot), a copy of the host's buffer kept from frame to frame: the
    /// kind's second data buffer, group 2 binding 9.
    pub const SLOTS: &str = "terrainDetails.slots";
    /// The template's instance record of a scene draw, which the chunks do not read.
    pub const INSTANCE: &str = "terrainDetails.instance";
    /// The casters' world matrix, which the chunks do not read.
    pub const WORLDS: &str = "terrainDetails.worlds";
}

/// The details' WGSL (`native/render/shaders/kinds/terrain_detail_*.wgsl`): the texts of the hooks the kind fills.
/// `terrain_detail_records.wgsl` is [`layout`] in WGSL and the place of a vertex; it is the first part of both
/// vertex chunks, so a view and a shadow map place a vertex with the one function.
pub mod chunks {
    /// The records, for a kernel that declares the two buffers itself.
    pub const RECORDS: &str = include_str!("../../../../../shaders/kinds/terrain_detail_records.wgsl");
    /// The `kind/vertex` chunk (the scene passes).
    pub const VERTEX: &str = concat!(
        include_str!("../../../../../shaders/kinds/terrain_detail_buffers.wgsl"),
        include_str!("../../../../../shaders/kinds/terrain_detail_records.wgsl"),
        include_str!("../../../../../shaders/kinds/terrain_detail_scene.wgsl"),
    );
    /// The `kind/caster_vertex` chunk (the shadow maps).
    pub const CASTER_VERTEX: &str = concat!(
        include_str!("../../../../../shaders/kinds/terrain_detail_buffers.wgsl"),
        include_str!("../../../../../shaders/kinds/terrain_detail_records.wgsl"),
        include_str!("../../../../../shaders/kinds/terrain_detail_caster.wgsl"),
    );
    /// The `kind/varyings` chunk: the instance's tint.
    pub const VARYINGS: &str = include_str!("../../../../../shaders/kinds/terrain_detail_varyings.wgsl");
    /// The `kind/surface` chunk: the tint over the base colour.
    pub const SURFACE: &str = include_str!("../../../../../shaders/kinds/terrain_detail_surface.wgsl");
}
