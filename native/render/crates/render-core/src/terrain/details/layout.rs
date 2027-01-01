//! The details' GPU records, in words (task D17a part 2): what `details::plan` writes into the frame's buffer, what
//! the host half writes into the instances' buffer, and what the chunks read
//! (`shaders/kinds/terrain_detail_records.wgsl` names every constant here, name for name:
//! `tests/terrain_details_wgsl.rs`; the host half's are compared by `terrainDetails.test.ts`).
//!
//! # The frame's buffer (`terrainDetails.frame`, `array<u32>`)
//!
//! | Words | What |
//! |---|---|
//! | [`DETAIL_FRAME_EYE`] (3), [`DETAIL_FRAME_TIME`] | the main camera's eye, origin-relative metres; the time, seconds |
//! | [`DETAIL_FRAME_PREV_EYE`] (3), [`DETAIL_FRAME_PREV_TIME`] | the frame before's, the eye in this frame's render space |
//! | [`DETAIL_FRAME_WIND`] (4) | the wind's direction x, z (a unit), its strength, its turbulence (`FrameSettings.detail_wind`) |
//! | [`DETAIL_FRAME_PREV_WIND`] (4) | the frame before's |
//! | [`DETAIL_FRAME_PULSE`], [`DETAIL_FRAME_PREV_PULSE`] | the gusts' pulse, hertz (`FrameSettings.detail_pulse`), and the frame before's |
//! | [`DETAIL_FRAME_ORIGIN`] (2) | the render origin's x and z, so the gusts are read in the world |
//! | [`DETAIL_FRAME_STILL_EYE`] (3), [`DETAIL_FRAME_PREV_STILL_EYE`] (3) | the place the shadows that are kept are thinned from, origin-relative, which follows the main camera in steps; and the frame before's, in this frame's render space |
//! | [`DETAIL_FRAME_WORDS`] on | a record a row of table 30, at the row's index, [`DETAIL_ROW_WORDS`] each |
//!
//! After a gap (the first frame, a frame number that does not follow, a time that went back or jumped more than
//! [`DETAIL_GAP_SECONDS`]) the frame before's values are this frame's: nothing was drawn to move from. The kept shadows'
//! place is not: it is what was said last, for a page drawn then may be kept still.
//!
//! **A row's record** ([`DETAIL_ROW_WORDS`] words): its terrain's matrix ([`DETAIL_ROW_WORLD`], twelve words: its
//! three axes, then its place, origin-relative metres; `terrain::placing`), its kind's healthy and dry colours
//! (linear), the geometry flags its pixels carry (its first material row's), the metres of the world from the main
//! camera's eye its kind ends at, its kind's sway (0 to 1), the share of its instances the tier keeps near the
//! camera, and its mesh's height in mesh units. All of the row's own columns (layout revision 13); a word is spare.
//!
//! # The instances' buffer (the host's; its copy is `terrainDetails.slots`, `array<u32>`)
//!
//! [`DETAIL_SLOT_WORDS`] words a slot (`render_abi`'s `terrain_detail_slot`), **an instance a slot and nothing
//! else**: a row's range is its `instance_count` slots from `TerrainDetail.first_instance`. Slot 0 is no row's
//! (a row whose first instance is 0 has none), and zeros.
//!
//! **An instance**: the plugin's matrix (column-major, mesh units to metres in the terrain's own space), whose
//! four `w` lanes hold instead: [`DETAIL_INSTANCE_RANDOM`] the instance's thinning random (0 to 1, a float),
//! [`DETAIL_INSTANCE_NOISE`] its colour noise (0 to 1, a float), [`DETAIL_INSTANCE_ROW`] its row's index in table
//! 30 (a whole number: the vertex stage finds the row's record by it), and 0.
//!
//! Until layout revision 13 a row's range began with a head slot (the row's index, the kind's sway, the tier's
//! density, the mesh's height) and an instance named its head: the row's columns hold those now, and a row costs
//! one slot (64 bytes) less.

pub const DETAIL_FRAME_EYE: usize = 0;
pub const DETAIL_FRAME_TIME: usize = 3;
pub const DETAIL_FRAME_PREV_EYE: usize = 4;
pub const DETAIL_FRAME_PREV_TIME: usize = 7;
pub const DETAIL_FRAME_WIND: usize = 8;
pub const DETAIL_FRAME_PREV_WIND: usize = 12;
pub const DETAIL_FRAME_PULSE: usize = 16;
pub const DETAIL_FRAME_PREV_PULSE: usize = 17;
pub const DETAIL_FRAME_ORIGIN: usize = 18;
pub const DETAIL_FRAME_STILL_EYE: usize = 20;
pub const DETAIL_FRAME_PREV_STILL_EYE: usize = 23;
pub const DETAIL_FRAME_WORDS: usize = 26;

/// The row's terrain's matrix: [`DETAIL_ROW_WORLD_WORDS`] words, an axis three (x, y, z), then its place.
pub const DETAIL_ROW_WORLD: usize = 0;
pub const DETAIL_ROW_WORLD_WORDS: usize = 12;
pub const DETAIL_ROW_HEALTHY: usize = 12;
pub const DETAIL_ROW_GEOMETRY_FLAGS: usize = 15;
pub const DETAIL_ROW_DRY: usize = 16;
pub const DETAIL_ROW_DISTANCE: usize = 19;
pub const DETAIL_ROW_SWAY: usize = 20;
pub const DETAIL_ROW_DENSITY: usize = 21;
pub const DETAIL_ROW_HEIGHT: usize = 22;
/// 1 where a back face is lit by the mesh's own normal (`terrain_detail_flags::KEEPS_NORMALS`), else 0.
pub const DETAIL_ROW_KEEPS_NORMALS: usize = 23;
pub const DETAIL_ROW_WORDS: usize = 24;

/// A slot's bytes: the layout's (`TERRAIN_DETAIL_SLOT_BYTES`), and its words.
pub const DETAIL_SLOT_BYTES: u64 = render_abi::tables::terrain_detail_slot::BYTES as u64;
pub const DETAIL_SLOT_WORDS: usize = (DETAIL_SLOT_BYTES / 4) as usize;
pub const DETAIL_INSTANCE_RANDOM: usize = render_abi::tables::terrain_detail_slot::RANDOM as usize;
pub const DETAIL_INSTANCE_NOISE: usize = render_abi::tables::terrain_detail_slot::NOISE as usize;
pub const DETAIL_INSTANCE_ROW: usize = render_abi::tables::terrain_detail_slot::ROW as usize;

/// The longest step of the time the frame before's values are kept over (the plugin's Babylon drawing's
/// `MAX_FRAME_GAP`): past it, or back in time, the details have no motion for a frame.
pub const DETAIL_GAP_SECONDS: f64 = 0.25;
