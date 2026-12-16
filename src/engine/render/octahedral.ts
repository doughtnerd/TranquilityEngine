/**
 * Octahedral mapping of unit vectors to the square −1…1 and back (Cigolle, Donow, Evangelakos, Mara, McGuire, Meyer, "A
 * Survey of Efficient Representations for Independent Unit Vectors", JCGT 3(2), 2014, §3.1). The direction is
 * projected onto the octahedron |x| + |y| + |z| = 1; the upper half (z ≥ 0) maps to the inner diamond and the lower
 * half folds out to the corners. Used by the DBuffer's packed normal (ADR 0785 §6.4) and point-light cookies, whose cube
 * is stored as one octahedral square in the cookie atlas (§2.2). Pure; allocates nothing.
 */

/** `±1` by the sign of `v`, with 0 counting as positive (so the fold is continuous across the axes). */
const signNotZero = (v: number): number => (v >= 0 ? 1 : -1);

/** A unit vector (any length but 0 is normalised by the projection) to octahedral coordinates in −1…1, in `out[0..1]`. */
export function octEncode(x: number, y: number, z: number, out: number[] | Float32Array): void {
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (!(l1 > 0)) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  const px = x / l1;
  const py = y / l1;
  if (z >= 0) {
    out[0] = px;
    out[1] = py;
  } else {
    out[0] = (1 - Math.abs(py)) * signNotZero(px);
    out[1] = (1 - Math.abs(px)) * signNotZero(py);
  }
}

/** Octahedral coordinates in −1…1 to a unit vector, in `out[0..2]`. */
export function octDecode(u: number, v: number, out: number[] | Float32Array): void {
  let x = u;
  let y = v;
  const z = 1 - Math.abs(u) - Math.abs(v);
  if (z < 0) {
    x = (1 - Math.abs(v)) * signNotZero(u);
    y = (1 - Math.abs(u)) * signNotZero(v);
  }
  const len = Math.sqrt(x * x + y * y + z * z);
  out[0] = x / len;
  out[1] = y / len;
  out[2] = z / len;
}
