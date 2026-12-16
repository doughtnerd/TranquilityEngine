//! Myco's mesh distance-field builder (ADR 0784 §1; Lumen, Wright et al. SIGGRAPH 2022, p. 34–36 and 47): the signed
//! distance field of one triangle mesh in its own space, stored as one byte a voxel in a narrow band, with one
//! half-resolution mip.
//!
//! The build (`build`):
//! 1. **Voxels.** The voxel is `max(longest side / (resolution − 2 × PADDING), MIN_VOXEL)`; every axis gets
//!    `ceil(side / voxel) + 2 × PADDING` voxels (at most `resolution`), centred on the mesh's box, so the band reaches
//!    `PADDING` voxels past the mesh on every side. Voxel `(i, j, k)`'s centre is `min + (i + ½, j + ½, k + ½) × voxel`.
//! 2. **Distance.** The distance from each voxel centre to the nearest triangle, by a closest-point walk of lb-core's
//!    BVH (`Bvh::closest_point`), searched only out to the band (beyond it the byte clamps anyway).
//! 3. **Sign.** For voxels inside the band, `SIGN_RAYS` rays (a fixed spherical Fibonacci set) from the centre: inside
//!    where more than half of them hit a back face. Elsewhere where more than a quarter do, the voxel is behind an open
//!    or one-sided surface and gets the **virtual surface** `VIRTUAL_SURFACE_VOXELS` voxels behind it (Lumen p. 47): the
//!    distance of a slab that thick. Voxels outside the band take the sign of the band voxels around them (a flood
//!    fill of each connected region, by majority). With `two_sided` every face is a thin sheet: the unsigned distance
//!    less half a voxel, so the sheet is a voxel thick and has an inside.
//! 4. **Bytes.** `encode_distance`: −`BAND_VOXELS` … +`BAND_VOXELS` voxels to 0 … 255 (`r8unorm`). The mip holds the
//!    exact distance at its own voxel centres (twice the voxel, the same box corner) in its own band, so it reaches
//!    twice as far: the coarse field that skips empty space.
//!
//! The winding: a back face is one whose normal (`(v1 − v0) × (v2 − v0)`) faces along the ray. A mesh whose signed
//! volume is negative is wound the other way, so its faces are flipped first (`FLAG_FLIPPED`).
//!
//! Deterministic: no randomness, no threads, so the native and wasm builds agree up to their maths libraries' last
//! bits. The packed form (`packed`) is what the wasm boundary hands back.
pub mod build;
pub mod packed;
pub mod sign;

pub use build::build;

/// Voxels of signed distance a byte holds on each side of the surface (Lumen's narrow band, p. 34).
pub const BAND_VOXELS: f32 = 4.0;
/// The smallest voxel, metres (ADR 0784 §1).
pub const MIN_VOXEL: f32 = 0.05;
/// The fewest voxels a mesh's longest side may get.
pub const RESOLUTION_MIN: u32 = 16;
/// The most (ADR 0784 §1: never past 128).
pub const RESOLUTION_MAX: u32 = 128;
/// The import setting's default.
pub const RESOLUTION_DEFAULT: u32 = 64;
/// Voxels of band past the mesh's box on every side.
pub const PADDING: u32 = 2;
/// Rays a voxel casts for its sign (Lumen p. 34).
pub const SIGN_RAYS: u32 = 64;
/// How far behind an open face its virtual surface sits, in voxels (Lumen p. 47).
pub const VIRTUAL_SURFACE_VOXELS: f32 = 4.0;

/// `MeshField::flags`: some voxels sit behind open or one-sided faces (virtual surfaces were made).
pub const FLAG_OPEN: u32 = 1;
/// Built with `two_sided`: every face a thin sheet.
pub const FLAG_TWO_SIDED: u32 = 2;
/// The mesh's signed volume was negative, so its faces were flipped before the sign rays.
pub const FLAG_FLIPPED: u32 = 4;

/// What a build takes (the import setting `ImportSettings.distanceField`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    /// Voxels along the mesh's longest side, padding included; clamped to `RESOLUTION_MIN ..= RESOLUTION_MAX`.
    pub resolution: u32,
    /// Every face is two-sided (a thin sheet).
    pub two_sided: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            resolution: RESOLUTION_DEFAULT,
            two_sided: false,
        }
    }
}

/// A mesh's field: level 0 and its mip, one byte a voxel, x fastest, then y, then z.
#[derive(Clone, Debug, PartialEq)]
pub struct MeshField {
    /// Level 0's voxels per axis.
    pub dims: [u32; 3],
    /// The mip's voxels per axis: `ceil(dims / 2)`.
    pub mip_dims: [u32; 3],
    /// The field box's minimum corner in mesh space (both levels share it).
    pub min: [f32; 3],
    /// Level 0's voxel size; the mip's is twice it.
    pub voxel: f32,
    /// `FLAG_*`.
    pub flags: u32,
    /// The mesh's triangle count (statistics).
    pub triangles: u32,
    /// Level 0's bytes (`encode_distance` of the distance in voxels).
    pub voxels: Vec<u8>,
    /// The mip's bytes (in the mip's own voxels).
    pub mip: Vec<u8>,
}

/// Why a build failed.
#[derive(Clone, Debug, PartialEq)]
pub enum BuildError {
    /// `positions` isn't xyz triples, or `indices` isn't triangles.
    BadLengths,
    /// An index past the vertices.
    IndexOutOfRange,
    /// No triangle with any area, or a position that isn't finite.
    NoSurface,
}

impl core::fmt::Display for BuildError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(match self {
            BuildError::BadLengths => "positions must be xyz triples and indices whole triangles",
            BuildError::IndexOutOfRange => "an index is past the vertices",
            BuildError::NoSurface => "the mesh has no triangle with area, or a position that isn't finite",
        })
    }
}

/// A distance in voxels to its byte: −`BAND_VOXELS` → 0, +`BAND_VOXELS` → 255, clamped (round to nearest).
#[inline]
pub fn encode_distance(voxels: f32) -> u8 {
    let s = (voxels / BAND_VOXELS).clamp(-1.0, 1.0) * 0.5 + 0.5;
    (s * 255.0 + 0.5).floor().clamp(0.0, 255.0) as u8
}

/// A byte back to a distance in voxels (what the GPU computes from the `r8unorm` sample `byte / 255`).
#[inline]
pub fn decode_distance(byte: u8) -> f32 {
    (byte as f32 / 255.0 * 2.0 - 1.0) * BAND_VOXELS
}
