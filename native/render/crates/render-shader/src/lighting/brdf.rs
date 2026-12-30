//! Babylon's environment BRDF table, as the lit fragment samples it: Babylon 9.32.0's `environmentBRDFTexture`
//! (`@babylonjs/core/Misc/brdfTextureTools.js`), decoded from its RGBD PNG exactly as Babylon expands it
//! (`tools/environment-brdf/make.mjs` gives each step with its file and line; `native/render/data/
//! environment_brdf.json` records the source, version, licence and SHA-256). Apache-2.0, copyright The Babylon.js
//! contributors (`THIRD_PARTY_NOTICES.md`, "Render core").
//!
//! One level of `WIDTH` × `HEIGHT` `FORMAT` texels. Channels: r the weight of F90 − F0 and g of F0 in the
//! split-sum reflectance (Babylon's height-correlated form, `(F90 − F0) · r + F0 · g`; g is the directional albedo
//! the multiple-scattering energy conservation divides by), b the sheen term, a 1. Read at (u, v) = (NdotV,
//! perceptual roughness).

use crate::geometry::TargetFormat;

/// The table's texels, rows from v = 0 (perceptual roughness 0; Babylon's, made with no Y flip), each from u = 0
/// (NdotV 0), half floats little-endian, no header: upload as they are, no flip.
pub const DATA: &[u8] = include_bytes!("../../../../data/environment_brdf.bin");
/// Texels a row (along u, NdotV from 0 to 1).
pub const WIDTH: u32 = 256;
/// Rows (along v, perceptual roughness from 0 to 1).
pub const HEIGHT: u32 = 256;
/// Mip levels: one (Babylon's has no mips).
pub const MIP_LEVELS: u32 = 1;
/// The texture's format (Babylon expands the table to half floats).
pub const FORMAT: TargetFormat = TargetFormat::Rgba16Float;
/// Channels a texel.
pub const CHANNELS: u32 = 4;
/// Bytes a texel.
pub const BYTES_PER_TEXEL: u32 = CHANNELS * 2;
/// Bytes a row of [`DATA`] (a multiple of 256, as WebGPU's `bytesPerRow` must be).
pub const BYTES_PER_ROW: u32 = WIDTH * BYTES_PER_TEXEL;

/// The sampler's filter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Filter {
    Nearest,
    Linear,
}

/// The sampler's address mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Address {
    ClampToEdge,
    Repeat,
}

/// The table's sampler: Babylon's (`brdfTextureTools.js` 32 bilinear, 41-42 clamped).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sampler {
    /// u, v and w.
    pub address: [Address; 3],
    pub mag: Filter,
    pub min: Filter,
    /// One level: the mip filter reads nothing.
    pub mip: Filter,
}

/// Bilinear, clamped to the edges.
pub const SAMPLER: Sampler = Sampler {
    address: [Address::ClampToEdge; 3],
    mag: Filter::Linear,
    min: Filter::Linear,
    mip: Filter::Nearest,
};
