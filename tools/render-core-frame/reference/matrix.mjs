// The scene reference's matrix arithmetic (task H6, ruling R107): the operations the core states its shadow views
// with, ported from `native/render/crates/render-plan/src/shadows/babylon.rs` (each function names its Rust function;
// the line numbers are that file's at the commit "CM3 wave 1: the briefs"). Babylon's conventions, as the core keeps
// them: a matrix is sixteen numbers each rounded to f32 when stored (`Math.fround`), a vector three f64, row vectors
// (`p × M`), the translation at [12..14], left-handed. Nothing here is Babylon's or the core's code: it is the core's
// stated arithmetic, so the reference's projection is the one the core says it draws with.

const f32 = Math.fround;

/** `from_values` (babylon.rs 23): each value stored as f32. */
export function fromValues(v) {
  return Float32Array.from(v, f32);
}

/** `multiply` (babylon.rs 32): `a × b`, each element summed left to right in f64, stored once. */
export function multiply(a, b) {
  const out = new Array(16);
  for (let r = 0; r < 4; r++) {
    const t0 = a[r * 4], t1 = a[r * 4 + 1], t2 = a[r * 4 + 2], t3 = a[r * 4 + 3];
    for (let c = 0; c < 4; c++) out[r * 4 + c] = t0 * b[c] + t1 * b[4 + c] + t2 * b[8 + c] + t3 * b[12 + c];
  }
  return fromValues(out);
}

/** `transform_coordinates` (babylon.rs 53): `(x, y, z, 1) × m` over its w. */
export function transformCoordinates(p, m) {
  const [x, y, z] = p;
  const rx = x * m[0] + y * m[4] + z * m[8] + m[12];
  const ry = x * m[1] + y * m[5] + z * m[9] + m[13];
  const rz = x * m[2] + y * m[6] + z * m[10] + m[14];
  const rw = 1 / (x * m[3] + y * m[7] + z * m[11] + m[15]);
  return [rx * rw, ry * rw, rz * rw];
}

/** `(x, y, z, 1) × m` without the division: clip coordinates `[x, y, z, w]`. */
export function transformClip(p, m) {
  const [x, y, z] = p;
  return [x * m[0] + y * m[4] + z * m[8] + m[12], x * m[1] + y * m[5] + z * m[9] + m[13], x * m[2] + y * m[6] + z * m[10] + m[14], x * m[3] + y * m[7] + z * m[11] + m[15]];
}

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (l, r) => [l[1] * r[2] - l[2] * r[1], l[2] * r[0] - l[0] * r[2], l[0] * r[1] - l[1] * r[0]];
export const length = (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);

/** `normalize_from_length` (babylon.rs 98): unchanged for a length of 0 or 1. */
export const normalizeFromLength = (a, len) => (len === 0 || len === 1 ? a : scale(a, 1 / len));
/** `normalize` (babylon.rs 107). */
export const normalize = (a) => normalizeFromLength(a, length(a));

/** `Vector3.Up()`. */
export const UP = Object.freeze([0, 1, 0]);

/** `look_at_lh` (babylon.rs 109 to 125): `Matrix.LookAtLHToRef(eye, target, up)`. */
export function lookAtLH(eye, target, up) {
  const z = normalize(sub(target, eye));
  let x = cross(up, z);
  const xl2 = x[0] * x[0] + x[1] * x[1] + x[2] * x[2];
  x = xl2 === 0 ? [1, x[1], x[2]] : normalizeFromLength(x, Math.sqrt(xl2));
  const y = normalize(cross(z, x));
  return fromValues([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}

/** `HALF_Z` (babylon.rs 128): depth from -1..1 to 0..1 (WebGPU). */
export const HALF_Z = fromValues([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0.5, 0, 0, 0, 0.5, 1]);

/** `invert` (babylon.rs 135): the transpose of the cofactors over the determinant, in Babylon's order; zero if singular. */
export function invert(m) {
  const [m00, m01, m02, m03, m10, m11, m12, m13, m20, m21, m22, m23, m30, m31, m32, m33] = m;
  const d2233 = m22 * m33 - m32 * m23, d2133 = m21 * m33 - m31 * m23, d2132 = m21 * m32 - m31 * m22;
  const d2033 = m20 * m33 - m30 * m23, d2032 = m20 * m32 - m22 * m30, d2031 = m20 * m31 - m30 * m21;
  const c00 = m11 * d2233 - m12 * d2133 + m13 * d2132;
  const c01 = -(m10 * d2233 - m12 * d2033 + m13 * d2032);
  const c02 = m10 * d2133 - m11 * d2033 + m13 * d2031;
  const c03 = -(m10 * d2132 - m11 * d2032 + m12 * d2031);
  const det = m00 * c00 + m01 * c01 + m02 * c02 + m03 * c03;
  if (det === 0) return new Float32Array(16);
  const k = 1 / det;
  const d1233 = m12 * m33 - m32 * m13, d1133 = m11 * m33 - m31 * m13, d1132 = m11 * m32 - m31 * m12;
  const d1033 = m10 * m33 - m30 * m13, d1032 = m10 * m32 - m30 * m12, d1031 = m10 * m31 - m30 * m11;
  const d1223 = m12 * m23 - m22 * m13, d1123 = m11 * m23 - m21 * m13, d1122 = m11 * m22 - m21 * m12;
  const d1023 = m10 * m23 - m20 * m13, d1022 = m10 * m22 - m20 * m12, d1021 = m10 * m21 - m20 * m11;
  const c10 = -(m01 * d2233 - m02 * d2133 + m03 * d2132);
  const c11 = m00 * d2233 - m02 * d2033 + m03 * d2032;
  const c12 = -(m00 * d2133 - m01 * d2033 + m03 * d2031);
  const c13 = m00 * d2132 - m01 * d2032 + m02 * d2031;
  const c20 = m01 * d1233 - m02 * d1133 + m03 * d1132;
  const c21 = -(m00 * d1233 - m02 * d1033 + m03 * d1032);
  const c22 = m00 * d1133 - m01 * d1033 + m03 * d1031;
  const c23 = -(m00 * d1132 - m01 * d1032 + m02 * d1031);
  const c30 = -(m01 * d1223 - m02 * d1123 + m03 * d1122);
  const c31 = m00 * d1223 - m02 * d1023 + m03 * d1022;
  const c32 = -(m00 * d1123 - m01 * d1023 + m03 * d1021);
  const c33 = m00 * d1122 - m01 * d1022 + m02 * d1021;
  return fromValues([c00 * k, c10 * k, c20 * k, c30 * k, c01 * k, c11 * k, c21 * k, c31 * k, c02 * k, c12 * k, c22 * k, c32 * k, c03 * k, c13 * k, c23 * k, c33 * k]);
}

/** `ortho_off_center_lh` (babylon.rs 200 to 211): `Matrix.OrthoOffCenterLHToRef`, half-Z. */
export function orthoOffCenterLH(l, r, b, t, n, f) {
  const m = fromValues([2 / (r - l), 0, 0, 0, 0, 2 / (t - b), 0, 0, 0, 0, 2 / (f - n), 0, (l + r) / (l - r), (t + b) / (b - t), -(f + n) / (f - n), 1]);
  return multiply(m, HALF_Z);
}

/** `perspective_fov_lh` (babylon.rs 214 to 229): `Matrix.PerspectiveFovLHToRef`, half-Z, forward depth. */
export function perspectiveFovLH(fov, aspect, n, f) {
  const t = 1 / Math.tan(fov * 0.5);
  const c = f !== 0 ? (f + n) / (f - n) : 1;
  const d = f !== 0 ? (-2 * f * n) / (f - n) : -2 * n;
  return multiply(fromValues([t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, c, 1, 0, 0, d, 0]), HALF_Z);
}

/** `translation` (babylon.rs 232). */
export const translation = (x, y, z) => fromValues([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);

/** `frustum_planes` (babylon.rs 240): near, far, left, right, top, bottom, `[nx, ny, nz, d]`, normalised; inside ≥ 0. */
export function frustumPlanes(m) {
  const raw = [
    [m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]],
    [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]],
    [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]],
    [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]],
    [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]],
    [m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]],
  ];
  return raw.map((p) => {
    const norm = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
    const k = norm !== 0 ? 1 / norm : 0;
    return [p[0] * k, p[1] * k, p[2] * k, p[3] * k];
  });
}

/** `round` (babylon.rs 278): JavaScript's `Math.round` (a half towards +∞), which is what the core ports. */
export const round = Math.round;

/**
 * A node's world matrix in Babylon's layout from a position, a unit quaternion `[x, y, z, w]` (the engine's Transform,
 * a standard Hamilton rotation) and a scale, stored as f32: rows are the scaled, turned axes, then the translation.
 */
export function worldMatrix(position, q, s = [1, 1, 1]) {
  // As the World composes it (src/engine/core/World.ts 246 to 247: rotation and scale stored as f32, the position as
  // f64; core/mat4.ts `compose`, term for term), then stored as f32. The f32 rotation matters where a light looks
  // straight down: a spot node pitched 90° has the rotation (0.7071068, 0, 0, 0.7071068), whose f32 0.70710677 puts the
  // +Z axis's z at +6e-8 where the scene file's decimals give -5e-8, and the sign of that z picks the view's up
  // (lookAtLH of a forward parallel to +Y): the map turned half a turn (H6's GPU run: every spot texel off until this).
  const [x, y, z, w] = q.map(Math.fround), [sx, sy, sz] = s.map(Math.fround);
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  return fromValues([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    position[0], position[1], position[2], 1,
  ]);
}

/** `v` turned by the unit quaternion `q` (`q v q*`). */
export function rotate(q, v) {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * v[2] - qz * v[1]), ty = 2 * (qz * v[0] - qx * v[2]), tz = 2 * (qx * v[1] - qy * v[0]);
  return [v[0] + qw * tx + (qy * tz - qz * ty), v[1] + qw * ty + (qz * tx - qx * tz), v[2] + qw * tz + (qx * ty - qy * tx)];
}
