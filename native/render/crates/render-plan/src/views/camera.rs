//! A view's matrices and frustum planes from its camera, **the arithmetic of the engine's `cameraView()` and
//! `writeView()`** (`src/engine/render/visibility/views.ts`), operation for operation in `f64`, rounded to `f32` once
//! when stored, as a `Float32Array` store rounds. The visibility service's views and the proof's view rows were written
//! by that code; the vectors in `testdata/views/` check the bits.
//!
//! Conventions (theirs): left-handed, +Y up, the view looks along its node's +Z (ADR 0164); matrices column-major with
//! the translation at `[12..14]`; the view-projection maps the view volume to x, y in -1..1 (+y up) and depth in 0..1
//! (near to far); the planes are normalised, inside where `ax + by + cz + d >= 0`, in the order near, far, left, right,
//! bottom, top. Everything is relative to the frame's render origin (the request's `world` is).

use super::math::{sqrt, tan};

/// What a view's camera gives its matrices: `ViewRequest`'s fields, widened to `f64` (each value an `f32`'s), and the
/// view's drawn size in pixels.
#[derive(Clone, Copy, Debug)]
pub(crate) struct CameraIn<'a> {
    /// The camera's `LocalToWorld`, origin-relative.
    pub world: &'a [f32; 16],
    pub orthographic: bool,
    /// Radians (perspective).
    pub fov_y: f64,
    /// Half the view's height in metres (orthographic; 0 for a perspective camera, as `cameraView()` passes).
    pub half_height: f64,
    pub near: f64,
    pub far: f64,
    pub width: f64,
    pub height: f64,
}

/// The four arrays a view row holds of its camera.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CameraOut {
    /// Projection times view (`View.view_projection`).
    pub view_projection: [f32; 16],
    /// `View.planes`.
    pub planes: [f32; 24],
    /// World to view (`View.view_matrix`): rows right, up, forward, each with minus its dot with the position.
    pub view_matrix: [f32; 16],
    /// `View.projection`: `view_projection` is this times `view_matrix` (the products of `writeView()`'s formulas
    /// with zeros, which add nothing, so the factors' `f64` product is its `view_projection` exactly).
    pub projection: [f32; 16],
}

/// `cameraView()` then `writeView()`: the node's axes are its world matrix's columns 0 to 2 normalised (scale
/// ignored), its position the translation.
pub(crate) fn camera_view(c: &CameraIn<'_>) -> CameraOut {
    let m = c.world;
    let mut axis = [0.0f64; 9];
    for col in 0..3 {
        let x = m[col * 4] as f64;
        let y = m[col * 4 + 1] as f64;
        let z = m[col * 4 + 2] as f64;
        let l = sqrt(x * x + y * y + z * z);
        // `Math.sqrt(...) || 1`: 0 and NaN are both falsy.
        let l = if l == 0.0 || l.is_nan() { 1.0 } else { l };
        axis[col * 3] = x / l;
        axis[col * 3 + 1] = y / l;
        axis[col * 3 + 2] = z / l;
    }
    let (px, py, pz) = (m[12] as f64, m[13] as f64, m[14] as f64);
    let (rx, ry, rz) = (axis[0], axis[1], axis[2]);
    let (ux, uy, uz) = (axis[3], axis[4], axis[5]);
    let (fx, fy, fz) = (axis[6], axis[7], axis[8]);
    let (near, far, width_px, height_px) = (c.near, c.far, c.width, c.height);
    let aspect = if width_px > 0.0 && height_px > 0.0 {
        width_px / height_px
    } else {
        1.0
    };
    let perspective = !c.orthographic;

    let mut pl = [0.0f64; 24];
    let fp = fx * px + fy * py + fz * pz;
    let rp = rx * px + ry * py + rz * pz;
    let up = ux * px + uy * py + uz * pz;
    pl[0] = fx;
    pl[1] = fy;
    pl[2] = fz;
    pl[3] = -fp - near;
    pl[4] = -fx;
    pl[5] = -fy;
    pl[6] = -fz;
    pl[7] = fp + far;
    let (sx, sy);
    if perspective {
        let ty = tan(c.fov_y / 2.0);
        let tx = ty * aspect;
        let hx = sqrt(1.0 + tx * tx);
        let hy = sqrt(1.0 + ty * ty);
        for i in 2..6 {
            let sign = if i & 1 != 0 { -1.0 } else { 1.0 };
            let side = i < 4;
            let (ax, ay, az) = if side { (rx, ry, rz) } else { (ux, uy, uz) };
            let (t, len) = if side { (tx, hx) } else { (ty, hy) };
            let nx = (sign * ax + t * fx) / len;
            let ny = (sign * ay + t * fy) / len;
            let nz = (sign * az + t * fz) / len;
            let o = i * 4;
            pl[o] = nx;
            pl[o + 1] = ny;
            pl[o + 2] = nz;
            pl[o + 3] = -(nx * px + ny * py + nz * pz);
        }
        sy = 1.0 / ty;
        sx = sy / aspect;
    } else {
        let hh = c.half_height;
        let hw = hh * aspect;
        pl[8] = rx;
        pl[9] = ry;
        pl[10] = rz;
        pl[11] = -rp + hw;
        pl[12] = -rx;
        pl[13] = -ry;
        pl[14] = -rz;
        pl[15] = rp + hw;
        pl[16] = ux;
        pl[17] = uy;
        pl[18] = uz;
        pl[19] = -up + hh;
        pl[20] = -ux;
        pl[21] = -uy;
        pl[22] = -uz;
        pl[23] = up + hh;
        sx = 1.0 / max(hw, 1e-9);
        sy = 1.0 / max(hh, 1e-9);
    }
    let range = max(far - near, 1e-9);
    let a = if perspective {
        far / range
    } else {
        1.0 / range
    };
    let b = if perspective {
        (-near * far) / range
    } else {
        -near / range
    };

    let mut vp = [0.0f64; 16];
    vp[0] = sx * rx;
    vp[4] = sx * ry;
    vp[8] = sx * rz;
    vp[12] = -sx * rp;
    vp[1] = sy * ux;
    vp[5] = sy * uy;
    vp[9] = sy * uz;
    vp[13] = -sy * up;
    vp[2] = a * fx;
    vp[6] = a * fy;
    vp[10] = a * fz;
    vp[14] = -a * fp + b;
    vp[3] = if perspective { fx } else { 0.0 };
    vp[7] = if perspective { fy } else { 0.0 };
    vp[11] = if perspective { fz } else { 0.0 };
    vp[15] = if perspective { -fp } else { 1.0 };

    let view = [
        rx, ux, fx, 0.0, ry, uy, fy, 0.0, rz, uz, fz, 0.0, -rp, -up, -fp, 1.0,
    ];
    let mut proj = [0.0f64; 16];
    proj[0] = sx;
    proj[5] = sy;
    proj[10] = a;
    proj[14] = b;
    proj[11] = if perspective { 1.0 } else { 0.0 };
    proj[15] = if perspective { 0.0 } else { 1.0 };

    CameraOut {
        view_projection: narrow(&vp),
        planes: narrow(&pl),
        view_matrix: narrow(&view),
        projection: narrow(&proj),
    }
}

/// `Math.max(a, b)` for the values here (neither is NaN but by a camera's own NaN, which `Math.max` keeps).
fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

/// Each value rounded to `f32` (round to nearest, ties to even: a `Float32Array` store).
fn narrow<const N: usize>(v: &[f64; N]) -> [f32; N] {
    let mut out = [0.0f32; N];
    for (o, &x) in out.iter_mut().zip(v) {
        *o = x as f32;
    }
    out
}
