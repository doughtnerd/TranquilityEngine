//! The packed result: one `MeshField` as bytes, what the wasm boundary returns (one transferable buffer) and what
//! `src/engine/models/distanceField/build.ts` reads. Little-endian.
//!
//! | Word | Field |
//! |---|---|
//! | 0 | `MAGIC` ("MSDF") |
//! | 1 | `VERSION` |
//! | 2–4 | `dims` (u32) |
//! | 5–7 | `mip_dims` (u32) |
//! | 8–10 | `min` (f32) |
//! | 11 | `voxel` (f32) |
//! | 12 | `flags` (u32) |
//! | 13 | the band in voxels (u32, `BAND_VOXELS`) |
//! | 14 | `triangles` (u32) |
//! | 15 | 0 |
//!
//! Then level 0's bytes, then the mip's, with nothing between.
use crate::{MeshField, BAND_VOXELS};

/// "MSDF" read little-endian.
pub const MAGIC: u32 = 0x4644_534d;
/// The packed layout's version.
pub const VERSION: u32 = 1;
/// Header words before the voxels.
pub const HEADER_WORDS: usize = 16;

fn product(d: [u32; 3]) -> usize {
    d[0] as usize * d[1] as usize * d[2] as usize
}

/// `field` packed.
pub fn to_bytes(field: &MeshField) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEADER_WORDS * 4 + field.voxels.len() + field.mip.len());
    let words: [u32; HEADER_WORDS] = [
        MAGIC,
        VERSION,
        field.dims[0],
        field.dims[1],
        field.dims[2],
        field.mip_dims[0],
        field.mip_dims[1],
        field.mip_dims[2],
        field.min[0].to_bits(),
        field.min[1].to_bits(),
        field.min[2].to_bits(),
        field.voxel.to_bits(),
        field.flags,
        BAND_VOXELS as u32,
        field.triangles,
        0,
    ];
    for w in words {
        out.extend_from_slice(&w.to_le_bytes());
    }
    out.extend_from_slice(&field.voxels);
    out.extend_from_slice(&field.mip);
    out
}

/// A packed field back, or None for bytes that aren't one.
pub fn from_bytes(bytes: &[u8]) -> Option<MeshField> {
    if bytes.len() < HEADER_WORDS * 4 {
        return None;
    }
    let w = |i: usize| {
        u32::from_le_bytes([
            bytes[i * 4],
            bytes[i * 4 + 1],
            bytes[i * 4 + 2],
            bytes[i * 4 + 3],
        ])
    };
    if w(0) != MAGIC || w(1) != VERSION || w(13) != BAND_VOXELS as u32 {
        return None;
    }
    let dims = [w(2), w(3), w(4)];
    let mip_dims = [w(5), w(6), w(7)];
    let n = product(dims);
    let m = product(mip_dims);
    let start = HEADER_WORDS * 4;
    if bytes.len() != start + n + m {
        return None;
    }
    Some(MeshField {
        dims,
        mip_dims,
        min: [
            f32::from_bits(w(8)),
            f32::from_bits(w(9)),
            f32::from_bits(w(10)),
        ],
        voxel: f32::from_bits(w(11)),
        flags: w(12),
        triangles: w(14),
        voxels: bytes[start..start + n].to_vec(),
        mip: bytes[start + n..].to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        let field = MeshField {
            dims: [3, 2, 1],
            mip_dims: [2, 1, 1],
            min: [-1.5, 0.25, 2.0],
            voxel: 0.125,
            flags: 5,
            triangles: 12,
            voxels: vec![0, 1, 2, 3, 4, 255],
            mip: vec![7, 9],
        };
        let bytes = to_bytes(&field);
        assert_eq!(bytes.len(), 64 + 8);
        assert_eq!(&bytes[0..4], b"MSDF");
        assert_eq!(from_bytes(&bytes), Some(field));
    }

    #[test]
    fn refuses_other_bytes() {
        assert_eq!(from_bytes(&[0; 10]), None);
        let mut bytes = to_bytes(&MeshField {
            dims: [1, 1, 1],
            mip_dims: [1, 1, 1],
            min: [0.0; 3],
            voxel: 1.0,
            flags: 0,
            triangles: 1,
            voxels: vec![1],
            mip: vec![2],
        });
        bytes.push(0);
        assert_eq!(
            from_bytes(&bytes),
            None,
            "a length that doesn't match the dims"
        );
        bytes.pop();
        bytes[0] = b'X';
        assert_eq!(from_bytes(&bytes), None, "another magic");
    }
}
