// Quaternion maths on `(array, offset)` pairs (ADR 0560, 0565): the array form of `quaternion.ts`, for code that keeps
// rotations in tuples, scene-file arrays or Float64Array slices (the base-scene import, the editor's shape kit, the IK
// frame, model import spaces) and must not allocate a `Quaternion` per turn. Quaternions are `[x, y, z, w]`.
// Engine-internal; re-exported by `math.ts`. A leaf: imports nothing.

/** @internal Storage read from: a tuple, a plain array or a typed array. */
type Floats = ArrayLike<number>;
/** @internal Storage written to. */
type OutFloats = { [index: number]: number };

/** @internal Quaternion helpers on `(array, offset)` pairs. */
export const QuatArray = {
  /**
   * `out = a ⊗ b` (Hamilton product: turn by `b`, then by `a`, so a parent's rotation times a child's gives the
   * child's world rotation). `out` may be `a` or `b` at the same offset.
   */
  multiply(out: OutFloats, o: number, a: Floats, ao: number, b: Floats, bo: number): void {
    const ax = a[ao]!, ay = a[ao + 1]!, az = a[ao + 2]!, aw = a[ao + 3]!;
    const bx = b[bo]!, by = b[bo + 1]!, bz = b[bo + 2]!, bw = b[bo + 3]!;
    out[o] = aw * bx + ax * bw + ay * bz - az * by;
    out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
    out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
    out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
  },

  /**
   * The vector (vx, vy, vz) turned by the unit quaternion at `q[qo]` (`inverse`: by its inverse), written to `out` at
   * `o`. Allocates nothing.
   */
  rotate(out: OutFloats, o: number, q: Floats, qo: number, vx: number, vy: number, vz: number, inverse = false): void {
    const x = q[qo]!, y = q[qo + 1]!, z = q[qo + 2]!;
    // q and -q are one rotation, so the inverse (-x, -y, -z, w) turns the same as (x, y, z, -w).
    const w = inverse ? -q[qo + 3]! : q[qo + 3]!;
    // t = 2 (q.xyz × v); v' = v + w t + q.xyz × t
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    out[o] = vx + w * tx + (y * tz - z * ty);
    out[o + 1] = vy + w * ty + (z * tx - x * tz);
    out[o + 2] = vz + w * tz + (x * ty - y * tx);
  },

  /**
   * `out = q / |q|`. A quaternion of no length (or not a number) becomes the identity, which is how the engine turns
   * by one (a world matrix composed from a zero quaternion has no rotation). `out` may be `q` at the same offset.
   */
  normalize(out: OutFloats, o: number, q: Floats, qo: number): void {
    const x = q[qo]!, y = q[qo + 1]!, z = q[qo + 2]!, w = q[qo + 3]!;
    const l = Math.hypot(x, y, z, w);
    if (l > 0) {
      out[o] = x / l;
      out[o + 1] = y / l;
      out[o + 2] = z / l;
      out[o + 3] = w / l;
    } else {
      out[o] = out[o + 1] = out[o + 2] = 0;
      out[o + 3] = 1;
    }
  },
};
