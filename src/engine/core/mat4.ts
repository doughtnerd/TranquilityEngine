// 4×4 matrix maths on `(array, offset)` pairs (ADR 0012, 0560): the engine's world matrices, their inverses, and the
// rotation a matrix's basis holds. Engine-internal; re-exported by `math.ts`.
import type { Storage } from "./vector";

/** @internal A 4x4 matrix's storage for `Mat4`. */
type MatArray = Float32Array | Float64Array;

/**
 * Column-major 4x4 matrix helpers operating on `(array, offset)` pairs, so world matrices
 * can live in one big Float32Array (ADR 0012). Layout matches WebGL/three.js. A Float64Array works too,
 * for maths that must not lose precision (the editor's gizmo poses).
 * @internal
 */
export const Mat4 = {
  identity(out: MatArray, o: number): void {
    out.fill(0, o, o + 16);
    out[o] = out[o + 5] = out[o + 10] = out[o + 15] = 1;
  },

  copy(out: MatArray, o: number, a: MatArray, ao: number): void {
    for (let i = 0; i < 16; i++) out[o + i] = a[ao + i];
  },

  /** Compose translation, rotation quaternion and scale. */
  compose(out: MatArray, o: number, p: Storage, po: number, q: Storage, qo: number, s: Storage, so: number): void {
    const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const sx = s[so], sy = s[so + 1], sz = s[so + 2];
    out[o] = (1 - (yy + zz)) * sx;
    out[o + 1] = (xy + wz) * sx;
    out[o + 2] = (xz - wy) * sx;
    out[o + 3] = 0;
    out[o + 4] = (xy - wz) * sy;
    out[o + 5] = (1 - (xx + zz)) * sy;
    out[o + 6] = (yz + wx) * sy;
    out[o + 7] = 0;
    out[o + 8] = (xz + wy) * sz;
    out[o + 9] = (yz - wx) * sz;
    out[o + 10] = (1 - (xx + yy)) * sz;
    out[o + 11] = 0;
    out[o + 12] = p[po];
    out[o + 13] = p[po + 1];
    out[o + 14] = p[po + 2];
    out[o + 15] = 1;
  },

  /** out = a * b. `out` may alias neither input. */
  multiply(out: MatArray, o: number, a: MatArray, ao: number, b: MatArray, bo: number): void {
    for (let col = 0; col < 4; col++) {
      const b0 = b[bo + col * 4], b1 = b[bo + col * 4 + 1], b2 = b[bo + col * 4 + 2], b3 = b[bo + col * 4 + 3];
      for (let row = 0; row < 4; row++) {
        out[o + col * 4 + row] = a[ao + row] * b0 + a[ao + 4 + row] * b1 + a[ao + 8 + row] * b2 + a[ao + 12 + row] * b3;
      }
    }
  },

  /**
   * out = a × b for affine matrices (bottom row 0, 0, 0, 1), like every world matrix built from
   * position, rotation and scale: about half the work of `multiply`. `out` may be `a` or `b` at the same offset.
   */
  multiplyAffine(out: MatArray, o: number, a: MatArray, ao: number, b: MatArray, bo: number): void {
    const a00 = a[ao], a01 = a[ao + 1], a02 = a[ao + 2];
    const a10 = a[ao + 4], a11 = a[ao + 5], a12 = a[ao + 6];
    const a20 = a[ao + 8], a21 = a[ao + 9], a22 = a[ao + 10];
    const a30 = a[ao + 12], a31 = a[ao + 13], a32 = a[ao + 14];
    const b00 = b[bo], b01 = b[bo + 1], b02 = b[bo + 2];
    const b10 = b[bo + 4], b11 = b[bo + 5], b12 = b[bo + 6];
    const b20 = b[bo + 8], b21 = b[bo + 9], b22 = b[bo + 10];
    const b30 = b[bo + 12], b31 = b[bo + 13], b32 = b[bo + 14];
    out[o] = a00 * b00 + a10 * b01 + a20 * b02;
    out[o + 1] = a01 * b00 + a11 * b01 + a21 * b02;
    out[o + 2] = a02 * b00 + a12 * b01 + a22 * b02;
    out[o + 3] = 0;
    out[o + 4] = a00 * b10 + a10 * b11 + a20 * b12;
    out[o + 5] = a01 * b10 + a11 * b11 + a21 * b12;
    out[o + 6] = a02 * b10 + a12 * b11 + a22 * b12;
    out[o + 7] = 0;
    out[o + 8] = a00 * b20 + a10 * b21 + a20 * b22;
    out[o + 9] = a01 * b20 + a11 * b21 + a21 * b22;
    out[o + 10] = a02 * b20 + a12 * b21 + a22 * b22;
    out[o + 11] = 0;
    out[o + 12] = a00 * b30 + a10 * b31 + a20 * b32 + a30;
    out[o + 13] = a01 * b30 + a11 * b31 + a21 * b32 + a31;
    out[o + 14] = a02 * b30 + a12 * b31 + a22 * b32 + a32;
    out[o + 15] = 1;
  },

  /** out = inverse(a). Returns false if not invertible. */
  invert(out: MatArray, o: number, a: MatArray, ao: number): boolean {
    const a00 = a[ao], a01 = a[ao + 1], a02 = a[ao + 2], a03 = a[ao + 3];
    const a10 = a[ao + 4], a11 = a[ao + 5], a12 = a[ao + 6], a13 = a[ao + 7];
    const a20 = a[ao + 8], a21 = a[ao + 9], a22 = a[ao + 10], a23 = a[ao + 11];
    const a30 = a[ao + 12], a31 = a[ao + 13], a32 = a[ao + 14], a33 = a[ao + 15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return false;
    det = 1 / det;
    out[o] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    out[o + 1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    out[o + 2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    out[o + 3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    out[o + 4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    out[o + 5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    out[o + 6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    out[o + 7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    out[o + 8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    out[o + 9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    out[o + 10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    out[o + 11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    out[o + 12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    out[o + 13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    out[o + 14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    out[o + 15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return true;
  },

  /** Decompose into translation, rotation and scale written to the given storages. */
  decompose(m: MatArray, mo: number, p: Storage, po: number, q: Storage, qo: number, s: Storage, so: number): void {
    let sx = Math.hypot(m[mo], m[mo + 1], m[mo + 2]);
    const sy = Math.hypot(m[mo + 4], m[mo + 5], m[mo + 6]);
    const sz = Math.hypot(m[mo + 8], m[mo + 9], m[mo + 10]);
    const det =
      m[mo] * (m[mo + 5] * m[mo + 10] - m[mo + 9] * m[mo + 6]) -
      m[mo + 4] * (m[mo + 1] * m[mo + 10] - m[mo + 9] * m[mo + 2]) +
      m[mo + 8] * (m[mo + 1] * m[mo + 6] - m[mo + 5] * m[mo + 2]);
    if (det < 0) sx = -sx;
    p[po] = m[mo + 12];
    p[po + 1] = m[mo + 13];
    p[po + 2] = m[mo + 14];
    s[so] = sx;
    s[so + 1] = sy;
    s[so + 2] = sz;
    const isx = sx ? 1 / sx : 0, isy = sy ? 1 / sy : 0, isz = sz ? 1 / sz : 0;
    const m11 = m[mo] * isx, m12 = m[mo + 4] * isy, m13 = m[mo + 8] * isz;
    const m21 = m[mo + 1] * isx, m22 = m[mo + 5] * isy, m23 = m[mo + 9] * isz;
    const m31 = m[mo + 2] * isx, m32 = m[mo + 6] * isy, m33 = m[mo + 10] * isz;
    basisToQuaternion(m11, m21, m31, m12, m22, m32, m13, m23, m33, q, qo);
  },

  /** The point (x, y, z) under the matrix at `m[mo..mo+15]` (any array: a plain `number[]` from `invertAffine` too). */
  transformPoint(m: ArrayLike<number>, mo: number, x: number, y: number, z: number): [number, number, number] {
    return [
      m[mo] * x + m[mo + 4] * y + m[mo + 8] * z + m[mo + 12],
      m[mo + 1] * x + m[mo + 5] * y + m[mo + 9] * z + m[mo + 13],
      m[mo + 2] * x + m[mo + 6] * y + m[mo + 10] * z + m[mo + 14],
    ];
  },
};

/** @internal The inverse of an affine column-major 4×4 matrix (bottom row 0, 0, 0, 1) as a new array; null if singular (a collapsed or flattened basis, judged against its own scale). */
export function invertAffine(m: ArrayLike<number>): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  // Singular relative to the matrix's own scale (a collapsed or flattened basis), not to an absolute size: a node
  // scaled by 1e-5 still has an inverse.
  const scale = Math.hypot(a, b, c) * Math.hypot(d, e, f) * Math.hypot(g, h, i);
  if (!(Math.abs(det) > 1e-12 * scale)) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((x) => x / det);
  // a…i read the column-major input row by row, so they spell the transpose of its 3×3 part and `inv` (row-major)
  // is the transpose of that part's inverse: the inverse's row r, column c is inv[c * 3 + r].
  const t = [m[12], m[13], m[14]];
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) out[col * 4 + row] = inv[col * 3 + row];
  for (let row = 0; row < 3; row++) out[12 + row] = -(inv[row] * t[0] + inv[3 + row] * t[1] + inv[6 + row] * t[2]);
  out[15] = 1;
  return out;
}

/**
 * @internal The unit quaternion `(x, y, z, w)` of an orthonormal basis given as its three columns (`m11, m21, m31`,
 * then `m12…`, then `m13…`), written to `out[o..o+3]`. The one basis-to-rotation rule: `Mat4.decompose` and
 * `Quaternion.lookRotation` both use it.
 */
export function basisToQuaternion(m11: number, m21: number, m31: number, m12: number, m22: number, m32: number, m13: number, m23: number, m33: number, out: Storage, o: number): void {
  const trace = m11 + m22 + m33;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const t = 0.5 / Math.sqrt(trace + 1);
    w = 0.25 / t; x = (m32 - m23) * t; y = (m13 - m31) * t; z = (m21 - m12) * t;
  } else if (m11 > m22 && m11 > m33) {
    const t = 2 * Math.sqrt(1 + m11 - m22 - m33);
    w = (m32 - m23) / t; x = 0.25 * t; y = (m12 + m21) / t; z = (m13 + m31) / t;
  } else if (m22 > m33) {
    const t = 2 * Math.sqrt(1 + m22 - m11 - m33);
    w = (m13 - m31) / t; x = (m12 + m21) / t; y = 0.25 * t; z = (m23 + m32) / t;
  } else {
    const t = 2 * Math.sqrt(1 + m33 - m11 - m22);
    w = (m21 - m12) / t; x = (m13 + m31) / t; y = (m23 + m32) / t; z = 0.25 * t;
  }
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
}
