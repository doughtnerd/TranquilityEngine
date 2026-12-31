//! The area lights' tables, as `lighting/area.wgsl` samples them: the two 64×64 fits of the GGX highlight by a linearly
//! transformed cosine that Babylon's `RectAreaLight` shades with (`native/render/data/area_lights_ltc.bin`, which
//! `render/babylon/areaLightTables.ts` loads too). Apache-2.0, copyright The Babylon.js contributors
//! (`THIRD_PARTY_NOTICES.md`, "Area light tables").
//!
//! They are **level [`MIP`] of `lighting_luts`**, whose level 0 is the BRDF table ([`super::brdf`]): of its 128×128
//! texels the first [`HEIGHT`] rows, the first table left, the second right; the rest is never read. A level of a texture is
//! read by its number, so neither table meets the other's texels, and no texture binding is taken.
//!
//! Read at (u, v) = (perceptual roughness, √(1 − N·V)), each from the middle of its first texel to the middle of its
//! last. The first table holds the inverse transform (`area_transform` says where each number goes), the second
//! what F0 and F90 − F0 are weighed by, x and y.

/// The level of `lighting_luts` they are.
pub const MIP: u32 = 1;
/// Texels a row: a row of the first table, then of the second.
pub const WIDTH: u32 = 128;
/// Rows.
pub const HEIGHT: u32 = 64;
/// Bytes a texel: four half floats, little-endian.
pub const BYTES_PER_TEXEL: u32 = 8;
/// Bytes a row of [`DATA`].
pub const BYTES_PER_ROW: u32 = WIDTH * BYTES_PER_TEXEL;

const BYTES: usize = (BYTES_PER_ROW * HEIGHT) as usize;

/// The texels, rows from v = 0.
pub static DATA: [u8; BYTES] = side_by_side(include_bytes!("../../../../data/area_lights_ltc.bin"));

/// The file has a texel of the first table, then the same of the second, all the way.
const fn side_by_side(file: &[u8; BYTES]) -> [u8; BYTES] {
    let texel = BYTES_PER_TEXEL as usize;
    let side = WIDTH as usize / 2;
    let mut out = [0; BYTES];
    let mut byte = 0;
    while byte < BYTES {
        let (at, table, within) = (byte / (2 * texel), byte / texel % 2, byte % texel);
        out[((at / side * 2 + table) * side + at % side) * texel + within] = file[byte];
        byte += 1;
    }
    out
}
