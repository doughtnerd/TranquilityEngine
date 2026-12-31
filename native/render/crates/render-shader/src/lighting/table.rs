//! `lighting_luts`: one texture for every table a lighting term looks up, for a lit fragment has no sampled texture left
//! to give a table of its own. Each level is a table, read at that very level: the levels have nothing to do with each
//! other but their sizes, each half of the one before.

/// Texels a side of level 0.
pub const SIDE: u32 = 512;
pub const LEVELS: u32 = 3;
/// The shadow of the sky's clouds (`lighting/clouds.wgsl`), which `sky/shade.wgsl` writes while a World has them.
pub const CLOUD_SHADOW: u32 = 0;
/// The environment BRDF table ([`super::brdf`]).
pub const BRDF: u32 = 1;
/// The area lights' tables ([`super::area_tables`]), over the level's upper half.
pub const AREA: u32 = 2;

const _: () = assert!(SIDE >> BRDF == super::brdf::WIDTH && SIDE >> BRDF == super::brdf::HEIGHT);
const _: () = assert!(SIDE >> AREA == super::area_tables::WIDTH && SIDE >> AREA >= super::area_tables::HEIGHT);
