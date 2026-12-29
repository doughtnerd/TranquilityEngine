//! The terrain's GPU records, in words (task D17a): what `terrain::plan` writes into the frame's buffer and the
//! chunks read (`shaders/kinds/terrain_records.wgsl` names every constant here, name for name:
//! `tests/terrain_wgsl.rs`), and the slots of a material row's own textures the terrain's maps are bound at.
//!
//! # The frame's buffer (`terrain.frame`, `array<u32>`)
//!
//! | Words | What |
//! |---|---|
//! | [`TERRAIN_FRAME_PATCHES_AT`] | the word the patch records start at |
//! | [`TERRAIN_FRAME_WORDS`] on | a terrain record a drawn terrain, [`TERRAIN_RECORD_WORDS`] each |
//! | from the patches' word on | a patch record an instance, [`TERRAIN_PATCH_WORDS`] each: a draw's instance `i` reads record `i` |
//!
//! **A terrain record**: its matrix (twelve words: its three axes, then its place, origin-relative metres;
//! `super::placing`), its flags ([`TERRAIN_HAS_ALBEDO`] and [`TERRAIN_HAS_NORMAL`] as `terrain_flags` has them,
//! [`TERRAIN_SPLAT_0`] and [`TERRAIN_SPLAT_1`] for each splat map it names), its size along x and z, its height
//! range, its heightmap's samples a side, its layers (how many, then tint r, g, b and tiling each), the cosine past
//! which a layer is read triplanar, and the geometry flags its pixels carry (its material row's, as a mesh's draw
//! reads them from its instance's tags).
//!
//! **A patch record**: its corner in its terrain's own space (x, z metres from the terrain's corner), its span
//! along x and along z, its skirt's depth, and the word its terrain's record is at.

/// The frame buffer's header: one word.
pub const TERRAIN_FRAME_WORDS: usize = 1;
pub const TERRAIN_FRAME_PATCHES_AT: usize = 0;

/// The terrain's matrix: [`TERRAIN_WORLD_WORDS`] words, an axis three (x, y, z), then its place.
pub const TERRAIN_WORLD: usize = 0;
pub const TERRAIN_WORLD_WORDS: usize = 12;
pub const TERRAIN_FLAGS: usize = 12;
pub const TERRAIN_SIZE: usize = 13;
pub const TERRAIN_HEIGHT: usize = 15;
pub const TERRAIN_SAMPLES: usize = 16;
pub const TERRAIN_LAYER_COUNT: usize = 17;
pub const TERRAIN_TRIPLANAR: usize = 18;
pub const TERRAIN_GEOMETRY_FLAGS: usize = 19;
pub const TERRAIN_LAYERS: usize = 20;
pub const TERRAIN_LAYER_WORDS: usize = 4;
pub const TERRAIN_LAYERS_MOST: usize = render_abi::tables::TERRAIN_LAYERS_MOST as usize;
pub const TERRAIN_RECORD_WORDS: usize = TERRAIN_LAYERS + TERRAIN_LAYERS_MOST * TERRAIN_LAYER_WORDS;

/// `terrain_flags::HAS_ALBEDO` and `HAS_NORMAL`, at their bits.
pub const TERRAIN_HAS_ALBEDO: u32 = render_abi::tables::terrain_flags::HAS_ALBEDO as u32;
pub const TERRAIN_HAS_NORMAL: u32 = render_abi::tables::terrain_flags::HAS_NORMAL as u32;
/// The terrain names its first, its second splat map (a map it does not name reads as the first layer alone, and as
/// nothing: `Terrain.splat`'s rule, where the group binds the white fallback).
pub const TERRAIN_SPLAT_0: u32 = 1 << 8;
pub const TERRAIN_SPLAT_1: u32 = 1 << 9;

pub const TERRAIN_PATCH_ORIGIN: usize = 0;
pub const TERRAIN_PATCH_SPAN: usize = 2;
pub const TERRAIN_PATCH_SKIRT: usize = 4;
pub const TERRAIN_PATCH_TERRAIN: usize = 5;
pub const TERRAIN_PATCH_WORDS: usize = 6;

/// A patch's cells a side, and its grid's vertices a side (`plugins/terrain/runtime/quadtree.ts`' `PATCH_CELLS`).
pub const TERRAIN_CELLS: usize = 32;

/// **Where the maps are bound**: own texture slots of the material row the terrain's draws name
/// (`render_shader::geometry::bind::own_texture`), which every template binds for both stages. The height map
/// (`Terrain.height`) at slot 5, the splat maps (`Terrain.splat`) at 6 and 7; the layer arrays are the draw's own
/// textures, slots 10 and 11.
pub const TERRAIN_SLOT_HEIGHT: usize = 5;
pub const TERRAIN_SLOT_SPLAT: usize = 6;
