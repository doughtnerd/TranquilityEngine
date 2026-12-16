//! The sign of a voxel by rays (Lumen p. 34): from the voxel's centre, `SIGN_RAYS` rays in a fixed spherical Fibonacci
//! set; a ray that hits a face from behind (the face's normal along the ray) counts as a back hit. More than half back
//! hits: inside a closed surface. More than a quarter: behind an open or one-sided surface (it gets a virtual surface).
//! Otherwise outside. Rays stop being cast once the answer can't change.
use crate::SIGN_RAYS;
use lb_core::bvh::Bvh;
use lb_core::math::Vec3;

/// What the rays decided.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// More than half the rays hit back faces.
    Inside,
    /// More than a quarter did: behind an open or one-sided surface.
    Behind,
    /// Otherwise.
    Outside,
}

/// The `SIGN_RAYS` directions: a spherical Fibonacci set (Keinert et al. 2015), unit length, the same for every voxel.
pub fn directions() -> Vec<Vec3> {
    let n = SIGN_RAYS as usize;
    let golden = core::f32::consts::PI * (3.0 - 5.0f32.sqrt());
    (0..n)
        .map(|i| {
            let z = 1.0 - (2.0 * i as f32 + 1.0) / n as f32;
            let r = (1.0 - z * z).max(0.0).sqrt();
            let phi = golden * i as f32;
            // A small fixed tilt keeps the set off the axes, so no ray runs exactly along an axis-aligned face.
            Vec3::new(r * (phi + 0.1).cos(), z, r * (phi + 0.1).sin()).normalize()
        })
        .collect()
}

/// How `p` sits against the triangles of `bvh`, whose outward normals (ADR 0546) are `normals` (by input triangle index).
/// Rays reach `max_t`.
pub fn classify(bvh: &Bvh, normals: &[Vec3], dirs: &[Vec3], p: Vec3, max_t: f32) -> Side {
    let rays = dirs.len() as u32;
    let half = rays / 2;
    let quarter = rays / 4;
    let mut back = 0u32;
    for (k, &d) in dirs.iter().enumerate() {
        if let Some(hit) = bvh.intersect(p, d, 0.0, max_t, &mut |_| true) {
            if normals[hit.tri as usize].dot(d) > 0.0 {
                back += 1;
            }
        }
        let left = rays - (k as u32 + 1);
        if back > half {
            return Side::Inside;
        }
        if back + left <= half {
            // Inside is out of reach: decide between behind and outside once that is settled too.
            if back > quarter {
                return Side::Behind;
            }
            if back + left <= quarter {
                return Side::Outside;
            }
        }
    }
    if back > half {
        Side::Inside
    } else if back > quarter {
        Side::Behind
    } else {
        Side::Outside
    }
}
