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
//! | [`DETAIL_FRAME_WORDS`] on | a record a row of table 30, at the row's index, [`DETAIL_ROW_WORDS`] each |
//!
//! After a gap (the first frame, a frame number that does not follow, a time that went back or jumped more than
//! [`DETAIL_GAP_SECONDS`]) the frame before's values are this frame's: nothing was drawn to move from.
//!
//! **A row's record**: its terrain's corner (origin-relative metres), the geometry flags its pixels carry (its
//! first material row's), the distance its kind ends at, and its kind's healthy and dry colours (linear).
//!
//! # The instances' buffer (the host's; its copy is `terrainDetails.slots`, `array<u32>`)
//!
//! [`DETAIL_SLOT_WORDS`] words a slot. Slot 0 is zeros (a head of density 0 draws nothing). **A row's range** is a
//! head slot, then its instances; `TerrainDetail.healthy`'s fourth lane is the slot of its first instance.
//!
//! - **An instance**: the plugin's matrix (column-major, mesh units to metres in the terrain's own space), whose
//!   four `w` lanes hold instead: [`DETAIL_INSTANCE_RANDOM`] the instance's thinning random (0 to 1, a float),
//!   [`DETAIL_INSTANCE_NOISE`] its colour noise (0 to 1, a float), [`DETAIL_INSTANCE_HEAD`] the slot of its row's
//!   head (a whole number), and 0.
//! - **A head**: [`DETAIL_HEAD_ROW`] the row's index in table 30 (a whole number), [`DETAIL_HEAD_WIND`] the kind's
//!   sway (0 to 1), [`DETAIL_HEAD_DENSITY`] the share of its instances the tier keeps near the camera,
//!   [`DETAIL_HEAD_HEIGHT`] the mesh's height in mesh units (its tallest vertex); the rest 0.

pub const DETAIL_FRAME_EYE: usize = 0;
pub const DETAIL_FRAME_TIME: usize = 3;
pub const DETAIL_FRAME_PREV_EYE: usize = 4;
pub const DETAIL_FRAME_PREV_TIME: usize = 7;
pub const DETAIL_FRAME_WIND: usize = 8;
pub const DETAIL_FRAME_PREV_WIND: usize = 12;
pub const DETAIL_FRAME_PULSE: usize = 16;
pub const DETAIL_FRAME_PREV_PULSE: usize = 17;
pub const DETAIL_FRAME_ORIGIN: usize = 18;
pub const DETAIL_FRAME_WORDS: usize = 20;

pub const DETAIL_ROW_ORIGIN: usize = 0;
pub const DETAIL_ROW_GEOMETRY_FLAGS: usize = 3;
pub const DETAIL_ROW_DISTANCE: usize = 4;
pub const DETAIL_ROW_HEALTHY: usize = 8;
pub const DETAIL_ROW_DRY: usize = 12;
pub const DETAIL_ROW_WORDS: usize = 16;

pub const DETAIL_SLOT_WORDS: usize = 16;
pub const DETAIL_INSTANCE_RANDOM: usize = 3;
pub const DETAIL_INSTANCE_NOISE: usize = 7;
pub const DETAIL_INSTANCE_HEAD: usize = 11;
pub const DETAIL_HEAD_ROW: usize = 0;
pub const DETAIL_HEAD_WIND: usize = 1;
pub const DETAIL_HEAD_DENSITY: usize = 2;
pub const DETAIL_HEAD_HEIGHT: usize = 3;

/// A slot's bytes.
pub const DETAIL_SLOT_BYTES: u64 = (DETAIL_SLOT_WORDS * 4) as u64;

/// The longest step of the time the frame before's values are kept over (the plugin's Babylon drawing's
/// `MAX_FRAME_GAP`): past it, or back in time, the details have no motion for a frame.
pub const DETAIL_GAP_SECONDS: f64 = 0.25;
