//! The few `Matrix` and `Vector3` operations of Babylon.js 9.32 the shadow views are made with
//! (`@babylonjs/core/Maths/math.vector.pure.js`, `thinMath.matrix.functions.js`, `math.frustum.js`), **as Babylon does
//! them**: a matrix is a `Float32Array` (every element rounded to `f32` when stored), a vector is three JavaScript
//! numbers (`f64`), and each operation reads the `f32` elements widened to `f64`, computes in the order Babylon writes
//! it and rounds once on the store. The splits and cascades then come out of the same roundings as Babylon's own, the
//! texel snap included (a `Math.round` of a value computed from stored `f32`s), so a cascade's matrix equals the one
//! Babylon's `CascadedShadowGenerator` makes from the same inputs (`testdata/shadows/`).
//!
//! Conventions (Babylon's): left-handed, row vectors (`p × M`), the translation at `[12..14]`.

use crate::views::math::{sqrt, tan};

/// A Babylon `Matrix`: sixteen `f32`, a point times it.
pub type Mat = [f32; 16];

/// A Babylon `Vector3`: three JavaScript numbers.
pub type Vec3 = [f64; 3];

/// `Vector3.Up()`.
pub const UP: Vec3 = [0.0, 1.0, 0.0];

/// `Matrix.FromValuesToRef`: each value stored as `f32`.
pub fn from_values(v: [f64; 16]) -> Mat {
    let mut m = [0.0f32; 16];
    for (o, x) in m.iter_mut().zip(v) {
        *o = x as f32;
    }
    m
}

/// `a.multiplyToRef(b, result)`: `a × b` (`MultiplyMatricesToArray`), each element summed left to right in `f64`.
pub fn multiply(a: &Mat, b: &Mat) -> Mat {
    let mut out = [0.0f64; 16];
    for r in 0..4 {
        let (t0, t1, t2, t3) = (
            a[r * 4] as f64,
            a[r * 4 + 1] as f64,
            a[r * 4 + 2] as f64,
            a[r * 4 + 3] as f64,
        );
        for c in 0..4 {
            out[r * 4 + c] = t0 * b[c] as f64
                + t1 * b[4 + c] as f64
                + t2 * b[8 + c] as f64
                + t3 * b[12 + c] as f64;
        }
    }
    from_values(out)
}

/// `Vector3.TransformCoordinatesFromFloatsToRef`: `(x, y, z, 1) × m`, divided by its w (one reciprocal, then three
/// products, as Babylon writes it).
pub fn transform_coordinates(p: Vec3, m: &Mat) -> Vec3 {
    let e = |i: usize| m[i] as f64;
    let (x, y, z) = (p[0], p[1], p[2]);
    let rx = x * e(0) + y * e(4) + z * e(8) + e(12);
    let ry = x * e(1) + y * e(5) + z * e(9) + e(13);
    let rz = x * e(2) + y * e(6) + z * e(10) + e(14);
    let rw = 1.0 / (x * e(3) + y * e(7) + z * e(11) + e(15));
    [rx * rw, ry * rw, rz * rw]
}

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub fn scale(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

/// `Vector3.Dot`.
pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// `Vector3.CrossToRef(left, right)`.
pub fn cross(l: Vec3, r: Vec3) -> Vec3 {
    [
        l[1] * r[2] - l[2] * r[1],
        l[2] * r[0] - l[0] * r[2],
        l[0] * r[1] - l[1] * r[0],
    ]
}

/// `Vector3.length()`.
pub fn length(a: Vec3) -> f64 {
    sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
}

/// `normalizeFromLength(len)`: unchanged for a length of 0 or 1, else times its reciprocal.
pub fn normalize_from_length(a: Vec3, len: f64) -> Vec3 {
    if len == 0.0 || len == 1.0 {
        a
    } else {
        scale(a, 1.0 / len)
    }
}

/// `normalize()` and `Vector3.NormalizeToRef`.
pub fn normalize(a: Vec3) -> Vec3 {
    normalize_from_length(a, length(a))
}

/// `Matrix.LookAtLHToRef(eye, target, up)`.
pub fn look_at_lh(eye: Vec3, target: Vec3, up: Vec3) -> Mat {
    let z = normalize(sub(target, eye));
    let x = cross(up, z);
    let x_len2 = x[0] * x[0] + x[1] * x[1] + x[2] * x[2];
    let x = if x_len2 == 0.0 {
        [1.0, x[1], x[2]]
    } else {
        normalize_from_length(x, sqrt(x_len2))
    };
    let y = normalize(cross(z, x));
    let ex = -dot(x, eye);
    let ey = -dot(y, eye);
    let ez = -dot(z, eye);
    from_values([
        x[0], y[0], z[0], 0.0, x[1], y[1], z[1], 0.0, x[2], y[2], z[2], 0.0, ex, ey, ez, 1.0,
    ])
}

/// Babylon's `mtxConvertNDCToHalfZRange`: depth from -1..1 to 0..1 (WebGPU's `isNDCHalfZRange`).
pub const HALF_Z: Mat = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 0.0, 0.5, 1.0,
];

/// `Matrix.Invert` (`InvertMatrixToArray`: the transpose of the cofactors over the determinant, in its order); the
/// zero matrix for a singular one (Babylon leaves the target as it was).
pub fn invert(source: &Mat) -> Mat {
    let m = source.map(|x| x as f64);
    let (m00, m01, m02, m03) = (m[0], m[1], m[2], m[3]);
    let (m10, m11, m12, m13) = (m[4], m[5], m[6], m[7]);
    let (m20, m21, m22, m23) = (m[8], m[9], m[10], m[11]);
    let (m30, m31, m32, m33) = (m[12], m[13], m[14], m[15]);
    let det_22_33 = m22 * m33 - m32 * m23;
    let det_21_33 = m21 * m33 - m31 * m23;
    let det_21_32 = m21 * m32 - m31 * m22;
    let det_20_33 = m20 * m33 - m30 * m23;
    let det_20_32 = m20 * m32 - m22 * m30;
    let det_20_31 = m20 * m31 - m30 * m21;
    let cofact_00 = m11 * det_22_33 - m12 * det_21_33 + m13 * det_21_32;
    let cofact_01 = -(m10 * det_22_33 - m12 * det_20_33 + m13 * det_20_32);
    let cofact_02 = m10 * det_21_33 - m11 * det_20_33 + m13 * det_20_31;
    let cofact_03 = -(m10 * det_21_32 - m11 * det_20_32 + m12 * det_20_31);
    let det = m00 * cofact_00 + m01 * cofact_01 + m02 * cofact_02 + m03 * cofact_03;
    if det == 0.0 {
        return [0.0; 16];
    }
    let det_inv = 1.0 / det;
    let det_12_33 = m12 * m33 - m32 * m13;
    let det_11_33 = m11 * m33 - m31 * m13;
    let det_11_32 = m11 * m32 - m31 * m12;
    let det_10_33 = m10 * m33 - m30 * m13;
    let det_10_32 = m10 * m32 - m30 * m12;
    let det_10_31 = m10 * m31 - m30 * m11;
    let det_12_23 = m12 * m23 - m22 * m13;
    let det_11_23 = m11 * m23 - m21 * m13;
    let det_11_22 = m11 * m22 - m21 * m12;
    let det_10_23 = m10 * m23 - m20 * m13;
    let det_10_22 = m10 * m22 - m20 * m12;
    let det_10_21 = m10 * m21 - m20 * m11;
    let cofact_10 = -(m01 * det_22_33 - m02 * det_21_33 + m03 * det_21_32);
    let cofact_11 = m00 * det_22_33 - m02 * det_20_33 + m03 * det_20_32;
    let cofact_12 = -(m00 * det_21_33 - m01 * det_20_33 + m03 * det_20_31);
    let cofact_13 = m00 * det_21_32 - m01 * det_20_32 + m02 * det_20_31;
    let cofact_20 = m01 * det_12_33 - m02 * det_11_33 + m03 * det_11_32;
    let cofact_21 = -(m00 * det_12_33 - m02 * det_10_33 + m03 * det_10_32);
    let cofact_22 = m00 * det_11_33 - m01 * det_10_33 + m03 * det_10_31;
    let cofact_23 = -(m00 * det_11_32 - m01 * det_10_32 + m02 * det_10_31);
    let cofact_30 = -(m01 * det_12_23 - m02 * det_11_23 + m03 * det_11_22);
    let cofact_31 = m00 * det_12_23 - m02 * det_10_23 + m03 * det_10_22;
    let cofact_32 = -(m00 * det_11_23 - m01 * det_10_23 + m03 * det_10_21);
    let cofact_33 = m00 * det_11_22 - m01 * det_10_22 + m02 * det_10_21;
    from_values([
        cofact_00 * det_inv,
        cofact_10 * det_inv,
        cofact_20 * det_inv,
        cofact_30 * det_inv,
        cofact_01 * det_inv,
        cofact_11 * det_inv,
        cofact_21 * det_inv,
        cofact_31 * det_inv,
        cofact_02 * det_inv,
        cofact_12 * det_inv,
        cofact_22 * det_inv,
        cofact_32 * det_inv,
        cofact_03 * det_inv,
        cofact_13 * det_inv,
        cofact_23 * det_inv,
        cofact_33 * det_inv,
    ])
}

/// `Matrix.OrthoOffCenterLHToRef(left, right, bottom, top, znear, zfar, result, halfZRange = true)`.
pub fn ortho_off_center_lh(l: f64, r: f64, b: f64, t: f64, n: f64, f: f64) -> Mat {
    let a = 2.0 / (r - l);
    let bb = 2.0 / (t - b);
    let c = 2.0 / (f - n);
    let d = -(f + n) / (f - n);
    let i0 = (l + r) / (l - r);
    let i1 = (t + b) / (b - t);
    let m = from_values([
        a, 0.0, 0.0, 0.0, 0.0, bb, 0.0, 0.0, 0.0, 0.0, c, 0.0, i0, i1, d, 1.0,
    ]);
    multiply(&m, &HALF_Z)
}

/// `Matrix.PerspectiveFovLHToRef(fov, aspect, znear, zfar, result, true, halfZRange = true)`, forward depth, no tilt.
pub fn perspective_fov_lh(fov: f64, aspect: f64, n: f64, f: f64) -> Mat {
    let t = 1.0 / tan(fov * 0.5);
    let a = t / aspect;
    let b = t;
    let c = if f != 0.0 { (f + n) / (f - n) } else { 1.0 };
    let d = if f != 0.0 {
        (-2.0 * f * n) / (f - n)
    } else {
        -2.0 * n
    };
    // `Math.tan(0)`, the tilt, is 0
    let m = from_values([
        a, 0.0, 0.0, 0.0, 0.0, b, 0.0, 0.0, 0.0, 0.0, c, 1.0, 0.0, 0.0, d, 0.0,
    ]);
    multiply(&m, &HALF_Z)
}

/// `Matrix.TranslationToRef(x, y, z)`.
pub fn translation(x: f64, y: f64, z: f64) -> Mat {
    from_values([
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, x, y, z, 1.0,
    ])
}

/// `Frustum.GetPlanesToRef(transform)`: near, far, left, right, top, bottom, each `normal.x, y, z, d` normalised by
/// `Plane.normalize()` (times the reciprocal of the normal's length; all zero for a zero normal).
pub fn frustum_planes(m: &Mat) -> [[f64; 4]; 6] {
    let e = |i: usize| m[i] as f64;
    let raw = [
        [e(3) + e(2), e(7) + e(6), e(11) + e(10), e(15) + e(14)],
        [e(3) - e(2), e(7) - e(6), e(11) - e(10), e(15) - e(14)],
        [e(3) + e(0), e(7) + e(4), e(11) + e(8), e(15) + e(12)],
        [e(3) - e(0), e(7) - e(4), e(11) - e(8), e(15) - e(12)],
        [e(3) - e(1), e(7) - e(5), e(11) - e(9), e(15) - e(13)],
        [e(3) + e(1), e(7) + e(5), e(11) + e(9), e(15) + e(13)],
    ];
    let mut out = [[0.0; 4]; 6];
    for (o, p) in out.iter_mut().zip(raw) {
        let norm = sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
        let k = if norm != 0.0 { 1.0 / norm } else { 0.0 };
        *o = [p[0] * k, p[1] * k, p[2] * k, p[3] * k];
    }
    out
}

/// `Math.floor` for the values here (finite or not).
pub fn floor(x: f64) -> f64 {
    if !x.is_finite() || x.abs() >= 4_503_599_627_370_496.0 {
        return x;
    }
    let t = x as i64 as f64;
    if t > x {
        t - 1.0
    } else {
        t
    }
}

/// `Math.ceil`.
pub fn ceil(x: f64) -> f64 {
    -floor(-x)
}

/// `Math.round`: the nearest integer, a half rounded towards +∞.
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = floor(x);
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_follows_javascript() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(-2.6), -3.0);
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(floor(-0.5), -1.0);
        assert_eq!(ceil(1.0000001), 2.0);
        assert_eq!(ceil(-1.5), -1.0);
    }

    #[test]
    fn look_at_maps_the_target_onto_plus_z() {
        let m = look_at_lh([1.0, 2.0, 3.0], [1.0, 2.0, 5.0], UP);
        let p = transform_coordinates([1.0, 2.0, 5.0], &m);
        assert!(p[0].abs() < 1e-6 && p[1].abs() < 1e-6 && (p[2] - 2.0).abs() < 1e-6);
    }

    #[test]
    fn the_ortho_projection_maps_its_box_to_half_z() {
        let m = ortho_off_center_lh(-2.0, 2.0, -1.0, 1.0, 1.0, 5.0);
        let near = transform_coordinates([-2.0, -1.0, 1.0], &m);
        let far = transform_coordinates([2.0, 1.0, 5.0], &m);
        assert_eq!(near, [-1.0, -1.0, 0.0]);
        assert_eq!(far, [1.0, 1.0, 1.0]);
    }
}
