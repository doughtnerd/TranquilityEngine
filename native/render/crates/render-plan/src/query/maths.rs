//! The arithmetic of the queries: a drawable's world box (the core's `bounds` loop, `render-core/src/cull/bounds.rs`,
//! operation for operation), slab tests, an affine inverse, the editor picker's ray-triangle test and a square root.
//!
//! **Which precision where.** The world box is the core's, in `f32`, so a box recomputed here on demand has the bits
//! the next `plan` writes. The exact tests (a ray in a mesh's own space, a triangle) are the TypeScript picker's
//! (`editorViewport.ts`'s `nearestHit` over Babylon's `Ray.Transform`, `Matrix.invert` and
//! `Ray.intersectsTriangle`), which run in doubles over `f32` matrices and positions: so here in `f64` too.
//!
//! **Four lanes.** The box tests are written on `[f32; 4]` lanes (`x`, `y`, `z`, pad), one row's box at a time, the
//! form of the core's `F4` loops; `render-plan` has no dependency on `myco-simd`, so the lanes are plain arrays that
//! the compiler keeps in one 128-bit register (the wasm build has `simd128`). Products, sums and differences only,
//! no fused multiply-add.

/// Four lanes.
pub(crate) type L4 = [f32; 4];

#[inline(always)]
fn add(a: L4, b: L4) -> L4 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]]
}

#[inline(always)]
fn sub(a: L4, b: L4) -> L4 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]]
}

#[inline(always)]
fn mul(a: L4, b: L4) -> L4 {
    [a[0] * b[0], a[1] * b[1], a[2] * b[2], a[3] * b[3]]
}

#[inline(always)]
fn splat(v: f32) -> L4 {
    [v; 4]
}

#[inline(always)]
fn abs(a: L4) -> L4 {
    [
        f32::from_bits(a[0].to_bits() & 0x7fff_ffff),
        f32::from_bits(a[1].to_bits() & 0x7fff_ffff),
        f32::from_bits(a[2].to_bits() & 0x7fff_ffff),
        f32::from_bits(a[3].to_bits() & 0x7fff_ffff),
    ]
}

#[inline(always)]
fn abs1(v: f32) -> f32 {
    f32::from_bits(v.to_bits() & 0x7fff_ffff)
}

/// The share of the summed terms' size each face of a world box moves out by: the core's `INFLATE`.
pub(crate) const INFLATE: f32 = 1.0 / 1_048_576.0;

/// A drawable's world box: `local` (min `x, y, z`, max) through the column-major `world`, the minimum in lanes 0 to
/// 2 of the first vector and the maximum in those of the second, pads `+0.0`. **The core's `world_box`, bit for
/// bit** (Arvo's centre and half-size, each face moved out by [`INFLATE`] times the summed terms' size).
pub(crate) fn world_box(local: &[f32; 6], world: &[f32; 16]) -> [L4; 2] {
    let (cx, cy, cz) = (
        (local[0] + local[3]) * 0.5,
        (local[1] + local[4]) * 0.5,
        (local[2] + local[5]) * 0.5,
    );
    let (ex, ey, ez) = (
        (local[3] - local[0]) * 0.5,
        (local[4] - local[1]) * 0.5,
        (local[5] - local[2]) * 0.5,
    );
    let col = |i: usize| -> L4 { [world[i], world[i + 1], world[i + 2], world[i + 3]] };
    let (m0, m1, m2, t) = (col(0), col(4), col(8), col(12));
    let (a0, a1, a2) = (abs(m0), abs(m1), abs(m2));
    let centre = add(
        add(
            add(mul(m0, splat(cx)), mul(m1, splat(cy))),
            mul(m2, splat(cz)),
        ),
        t,
    );
    let half = add(
        add(mul(a0, splat(ex)), mul(a1, splat(ey))),
        mul(a2, splat(ez)),
    );
    let size = add(
        add(
            add(
                mul(a0, splat(abs1(cx) + abs1(ex))),
                mul(a1, splat(abs1(cy) + abs1(ey))),
            ),
            mul(a2, splat(abs1(cz) + abs1(ez))),
        ),
        abs(t),
    );
    let reach = add(half, mul(size, splat(INFLATE)));
    let mut lo = sub(centre, reach);
    let mut hi = add(centre, reach);
    // the pad lane cleared, as the core's mask does (`+0.0`)
    lo[3] = 0.0;
    hi[3] = 0.0;
    [lo, hi]
}

/// Where a ray enters the box `lo..hi` (lanes 0 to 2), as a distance along it from 0 to `far`: 0 from inside, `None`
/// when it misses. `inv` is `1 / direction` per lane (infinite for a zero lane); a zero lane with the origin outside
/// the slab misses. Four lanes, the pad lane neutral.
#[inline(always)]
pub(crate) fn slab(origin: L4, inv: L4, lo: L4, hi: L4, far: f32) -> Option<f32> {
    let t1 = mul(sub(lo, origin), inv);
    let t2 = mul(sub(hi, origin), inv);
    let mut near = 0.0f32;
    let mut out = far;
    for i in 0..3 {
        let (a, b) = (t1[i], t2[i]);
        // a zero lane: (lo − o)·∞ and (hi − o)·∞ are both +∞ or both −∞ outside the slab, or NaN on its face
        let (a, b) = if a.is_nan() || b.is_nan() {
            (f32::NEG_INFINITY, f32::INFINITY)
        } else if a <= b {
            (a, b)
        } else {
            (b, a)
        };
        if a > near {
            near = a;
        }
        if b < out {
            out = b;
        }
    }
    if near <= out {
        Some(near)
    } else {
        None
    }
}

/// The affine inverse of the column-major `m` in doubles (its upper 3 × 3 inverted by cofactors, the translation
/// carried through), or `None` when the 3 × 3 is singular. Babylon's `Matrix.invertToRef` computes the full 4 × 4 by
/// cofactors; for an affine matrix (a world matrix's last row is `0 0 0 1`) the two are the same matrix.
pub(crate) fn affine_inverse(m: &[f32; 16]) -> Option<[f64; 12]> {
    let a = |c: usize, r: usize| f64::from(m[c * 4 + r]);
    let (m00, m01, m02) = (a(0, 0), a(1, 0), a(2, 0));
    let (m10, m11, m12) = (a(0, 1), a(1, 1), a(2, 1));
    let (m20, m21, m22) = (a(0, 2), a(1, 2), a(2, 2));
    let c00 = m11 * m22 - m12 * m21;
    let c01 = m12 * m20 - m10 * m22;
    let c02 = m10 * m21 - m11 * m20;
    let det = m00 * c00 + m01 * c01 + m02 * c02;
    if det == 0.0 || det.is_nan() {
        return None;
    }
    let inv = 1.0 / det;
    // rows of the inverse 3 × 3
    let i00 = c00 * inv;
    let i01 = (m02 * m21 - m01 * m22) * inv;
    let i02 = (m01 * m12 - m02 * m11) * inv;
    let i10 = c01 * inv;
    let i11 = (m00 * m22 - m02 * m20) * inv;
    let i12 = (m02 * m10 - m00 * m12) * inv;
    let i20 = c02 * inv;
    let i21 = (m01 * m20 - m00 * m21) * inv;
    let i22 = (m00 * m11 - m01 * m10) * inv;
    let (tx, ty, tz) = (a(3, 0), a(3, 1), a(3, 2));
    Some([
        i00,
        i01,
        i02,
        -(i00 * tx + i01 * ty + i02 * tz),
        i10,
        i11,
        i12,
        -(i10 * tx + i11 * ty + i12 * tz),
        i20,
        i21,
        i22,
        -(i20 * tx + i21 * ty + i22 * tz),
    ])
}

/// A point through the affine inverse rows `r` (as [`affine_inverse`] gives them).
#[inline]
pub(crate) fn inverse_point(r: &[f64; 12], p: [f64; 3]) -> [f64; 3] {
    [
        r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3],
        r[4] * p[0] + r[5] * p[1] + r[6] * p[2] + r[7],
        r[8] * p[0] + r[9] * p[1] + r[10] * p[2] + r[11],
    ]
}

/// A direction through the affine inverse rows `r` (no translation).
#[inline]
pub(crate) fn inverse_vector(r: &[f64; 12], d: [f64; 3]) -> [f64; 3] {
    [
        r[0] * d[0] + r[1] * d[1] + r[2] * d[2],
        r[4] * d[0] + r[5] * d[1] + r[6] * d[2],
        r[8] * d[0] + r[9] * d[1] + r[10] * d[2],
    ]
}

#[inline]
fn sub3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline]
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// How far outside a triangle (in barycentric weight) a ray still hits it: Babylon's `Ray.epsilon`, whose default is
/// its math constants' `Epsilon` (0.001), so shared edges leave no gaps.
pub(crate) const TRIANGLE_EPSILON: f64 = 0.001;

/// The distance along the ray `origin + t·direction` to triangle `v0 v1 v2`, both sides, or `None`: Babylon's
/// `Ray.intersectsTriangle` (Möller and Trumbore: a zero determinant misses, as does a barycentric weight more than
/// [`TRIANGLE_EPSILON`] below 0 or a sum more than that above 1) with its rule that a hit behind the origin does not
/// count.
#[inline]
pub(crate) fn ray_triangle(
    origin: [f64; 3],
    direction: [f64; 3],
    v0: [f64; 3],
    v1: [f64; 3],
    v2: [f64; 3],
) -> Option<f64> {
    let edge1 = sub3(v1, v0);
    let edge2 = sub3(v2, v0);
    let pvec = cross(direction, edge2);
    let det = dot(edge1, pvec);
    if det == 0.0 {
        return None;
    }
    let invdet = 1.0 / det;
    let tvec = sub3(origin, v0);
    let bv = dot(tvec, pvec) * invdet;
    if !(-TRIANGLE_EPSILON..=1.0 + TRIANGLE_EPSILON).contains(&bv) {
        return None;
    }
    let qvec = cross(tvec, edge1);
    let bw = dot(direction, qvec) * invdet;
    if bw < -TRIANGLE_EPSILON || bv + bw > 1.0 + TRIANGLE_EPSILON {
        return None;
    }
    let t = dot(edge2, qvec) * invdet;
    if t < 0.0 || t.is_nan() {
        None
    } else {
        Some(t)
    }
}

/// The ray in a box's own space, the slab test in doubles: where it enters `lo..hi` from 0 to `far` (0 from inside),
/// or `None`. The TypeScript picker's `rayBoxDistance`, which a mesh without vertex data is picked by.
pub(crate) fn ray_box(
    origin: [f64; 3],
    direction: [f64; 3],
    lo: [f64; 3],
    hi: [f64; 3],
    far: f64,
) -> Option<f64> {
    let (mut near, mut out) = (0.0f64, far);
    for i in 0..3 {
        let d = direction[i];
        if d.abs() < 1e-12 {
            if origin[i] < lo[i] || origin[i] > hi[i] {
                return None;
            }
            continue;
        }
        let (mut t1, mut t2) = ((lo[i] - origin[i]) / d, (hi[i] - origin[i]) / d);
        if t1 > t2 {
            core::mem::swap(&mut t1, &mut t2);
        }
        if t1 > near {
            near = t1;
        }
        if t2 < out {
            out = t2;
        }
        if near > out {
            return None;
        }
    }
    Some(near)
}

/// The square root of a non-negative `x` (NaN for a negative one): `core` has none. Newton's iteration from the
/// exponent's half, to the last bit of a double (five steps from an estimate within a factor of two).
pub(crate) fn sqrt(x: f64) -> f64 {
    if x.is_nan() || x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 || x.is_infinite() {
        return x;
    }
    // halve the exponent: within a factor of 2 of the root
    let mut y = f64::from_bits((x.to_bits() >> 1) + (0x3ff0_0000_0000_0000 >> 1));
    for _ in 0..6 {
        y = 0.5 * (y + x / y);
    }
    y
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqrt_is_the_root() {
        for &(x, r) in &[
            (4.0, 2.0),
            (2.0, core::f64::consts::SQRT_2),
            (1e-300, 1e-150),
            (9e20, 3e10),
        ] {
            let y = sqrt(x);
            assert!(((y - r) / r).abs() < 1e-15, "{x}: {y}");
        }
        assert!(sqrt(-1.0).is_nan());
        assert_eq!(sqrt(0.0), 0.0);
    }

    #[test]
    fn the_inverse_undoes_the_matrix() {
        // turned about y, scaled, moved
        let (c, s) = (0.6f32, 0.8f32);
        let m = [
            2.0 * c,
            0.0,
            -2.0 * s,
            0.0,
            0.0,
            3.0,
            0.0,
            0.0,
            0.5 * s,
            0.0,
            0.5 * c,
            0.0,
            4.0,
            -5.0,
            6.0,
            1.0,
        ];
        let r = affine_inverse(&m).unwrap();
        let p = [1.0f64, 2.0, 3.0];
        let w = [
            f64::from(m[0]) * p[0]
                + f64::from(m[4]) * p[1]
                + f64::from(m[8]) * p[2]
                + f64::from(m[12]),
            f64::from(m[1]) * p[0]
                + f64::from(m[5]) * p[1]
                + f64::from(m[9]) * p[2]
                + f64::from(m[13]),
            f64::from(m[2]) * p[0]
                + f64::from(m[6]) * p[1]
                + f64::from(m[10]) * p[2]
                + f64::from(m[14]),
        ];
        let back = inverse_point(&r, w);
        for i in 0..3 {
            assert!((back[i] - p[i]).abs() < 1e-6);
        }
        assert!(affine_inverse(&[0.0; 16]).is_none());
    }

    #[test]
    fn a_triangle_is_hit_from_both_sides_and_not_behind() {
        let (a, b, c) = ([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]);
        assert_eq!(
            ray_triangle([0.2, 0.2, -1.0], [0.0, 0.0, 1.0], a, b, c),
            Some(1.0)
        );
        assert_eq!(
            ray_triangle([0.2, 0.2, 1.0], [0.0, 0.0, -1.0], a, b, c),
            Some(1.0)
        );
        assert_eq!(
            ray_triangle([0.2, 0.2, 1.0], [0.0, 0.0, 1.0], a, b, c),
            None
        );
        assert_eq!(
            ray_triangle([0.8, 0.8, -1.0], [0.0, 0.0, 1.0], a, b, c),
            None
        );
    }

    #[test]
    fn slabs_enter_and_miss() {
        let inv = [1.0, f32::INFINITY, f32::INFINITY, f32::INFINITY];
        let (lo, hi) = ([1.0, -1.0, -1.0, 0.0], [2.0, 1.0, 1.0, 0.0]);
        assert_eq!(slab([0.0; 4], inv, lo, hi, 10.0), Some(1.0));
        assert_eq!(slab([0.0, 2.0, 0.0, 0.0], inv, lo, hi, 10.0), None);
        assert_eq!(slab([0.0; 4], inv, lo, hi, 0.5), None);
        assert_eq!(slab([1.5, 0.0, 0.0, 0.0], inv, lo, hi, 10.0), Some(0.0));
    }
}
