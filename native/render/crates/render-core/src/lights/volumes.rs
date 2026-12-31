//! The fog volumes each view applies (`fogVolumes.ts`: `fogVolumeShape` and `selectFogVolumes`, as `fog.ts` calls
//! them for its camera), and the fog volume table's `world_bounds`.
//!
//! **The shape.** A volume's `world` is the unit sphere's matrix (its node's matrix times its radius, in 32 bits as
//! the TypeScript's scratch holds it). Its bounding sphere is centred on the translation, with the longest of the
//! three axis columns as its radius (`Math.hypot`, V8's), and a matrix whose 4×4 determinant (with its last row
//! `0, 0, 0, 1`, by `Mat4.invert`'s formula) is 0, or whose radius is not positive and finite, has no shape.
//!
//! **The choice.** Of the live, enabled volumes with a density above 0 (and, unless volumetric fog runs, not
//! volumetric-only), those whose sphere reaches inside every plane of the view (`a·x + b·y + c·z + d >= -r`), the
//! [`limit`] nearest the view's eye, by the distance to the sphere's surface (0 inside it), then to its centre,
//! then by row (the TypeScript's sort is stable over component order). The eye is derived from the view row's
//! `view_matrix` (`-Rᵀ·t`, in doubles): the view table holds no camera position.
//!
//! **`world_bounds`** (the core's column, for the rows in the log): the ellipsoid's box, centre ± each row's length of
//! the matrix's 3×3 part, in metres, origin-relative.

use super::math;

/// The most volumes a view applies (`FOG_VOLUME_MAX`), and on the low particle quality (`FOG_VOLUME_MAX_LOW`).
pub const MAX_VOLUMES: usize = 8;
const MAX_VOLUMES_LOW: usize = 4;

/// The most volumes a view applies on `particle_quality` (`fogVolumeLimit`).
pub fn limit(particle_quality: u8) -> usize {
    if particle_quality == render_abi::tables::particle_quality::LOW {
        MAX_VOLUMES_LOW
    } else {
        MAX_VOLUMES
    }
}

/// A volume's bounding sphere `(x, y, z, r)`, or `None` without a shape (`fogVolumeShape`).
pub fn shape(w: &[f32; 16]) -> Option<[f64; 4]> {
    let mut a = w.map(f64::from);
    a[3] = 0.0;
    a[7] = 0.0;
    a[11] = 0.0;
    a[15] = 1.0;
    let (a00, a01, a02, a03) = (a[0], a[1], a[2], a[3]);
    let (a10, a11, a12, a13) = (a[4], a[5], a[6], a[7]);
    let (a20, a21, a22, a23) = (a[8], a[9], a[10], a[11]);
    let (a30, a31, a32, a33) = (a[12], a[13], a[14], a[15]);
    let b00 = a00 * a11 - a01 * a10;
    let b01 = a00 * a12 - a02 * a10;
    let b02 = a00 * a13 - a03 * a10;
    let b03 = a01 * a12 - a02 * a11;
    let b04 = a01 * a13 - a03 * a11;
    let b05 = a02 * a13 - a03 * a12;
    let b06 = a20 * a31 - a21 * a30;
    let b07 = a20 * a32 - a22 * a30;
    let b08 = a20 * a33 - a23 * a30;
    let b09 = a21 * a32 - a22 * a31;
    let b10 = a21 * a33 - a23 * a31;
    let b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if det == 0.0 || det.is_nan() {
        return None;
    }
    let axis = |o: usize| math::hypot3(a[o], a[o + 1], a[o + 2]);
    let bound = math::max(math::max(axis(0), axis(4)), axis(8));
    if !(bound > 0.0) || !bound.is_finite() {
        return None;
    }
    Some([a[12], a[13], a[14], bound])
}

/// The eye of a rigid view matrix, `-Rᵀ·t`.
pub fn eye(m: &[f32; 16]) -> [f64; 3] {
    let m = m.map(f64::from);
    [
        -(m[0] * m[12] + m[1] * m[13] + m[2] * m[14]),
        -(m[4] * m[12] + m[5] * m[13] + m[6] * m[14]),
        -(m[8] * m[12] + m[9] * m[13] + m[10] * m[14]),
    ]
}

/// One view's volumes: `spheres[i]` (with its row `rows[i]`) are the candidates; writes the chosen rows, nearest
/// first, into `out`, as many as it has room for, and returns how many. `keyed` is scratch of at least `spheres.len()`.
pub fn select(
    planes: &[f32; 24],
    eye: [f64; 3],
    spheres: &[[f64; 4]],
    rows: &[u32],
    keyed: &mut [(f64, f64, u32)],
    out: &mut [u32],
) -> usize {
    let mut n = 0;
    for (i, s) in spheres.iter().enumerate() {
        let r = math::max(0.0, s[3]);
        if !(r > 0.0) {
            continue;
        }
        let inside = planes.as_chunks::<4>().0.iter().all(|p| {
            f64::from(p[0]) * s[0]
                + f64::from(p[1]) * s[1]
                + f64::from(p[2]) * s[2]
                + f64::from(p[3])
                >= -r
        });
        if !inside {
            continue;
        }
        let centre = math::hypot3(s[0] - eye[0], s[1] - eye[1], s[2] - eye[2]);
        keyed[n] = (math::max(0.0, centre - r), centre, i as u32);
        n += 1;
    }
    let keyed = &mut keyed[..n];
    keyed.sort_unstable_by(|a, b| {
        let by = |x: f64, y: f64| x.partial_cmp(&y).unwrap_or(core::cmp::Ordering::Equal);
        by(a.0, b.0).then(by(a.1, b.1)).then(a.2.cmp(&b.2))
    });
    let chosen = n.min(out.len());
    for (o, k) in out.iter_mut().zip(keyed.iter()).take(chosen) {
        *o = rows[k.2 as usize];
    }
    chosen
}

/// The box of the ellipsoid `w`: min xyz, 0, max xyz, 0.
pub fn bounds(w: &[f32; 16]) -> [f32; 8] {
    let m = w.map(f64::from);
    let mut out = [0.0f32; 8];
    for i in 0..3 {
        let h = libm::sqrt(m[i] * m[i] + m[4 + i] * m[4 + i] + m[8 + i] * m[8 + i]);
        out[i] = (m[12 + i] - h) as f32;
        out[4 + i] = (m[12 + i] + h) as f32;
    }
    out
}
