/**
 * Tidying numbers that are stored or shown (ADR 0484): one rule for "round to a fixed number of decimals, with no -0"
 * and one for the canonical sign of a quaternion. The decimals differ by caller on purpose (a scene file keeps 7, a CSS
 * length 4 or 6); the rule doesn't. Snapping to a user's step is `snapTo` in `snap.ts` (ADR 0476), not this.
 * Internal: not public API.
 */

/** A quaternion as scene files and the math layer store it: `[x, y, z, w]` (ADR 0163). */
export type QuatTuple = [number, number, number, number];

const SCALES = Array.from({ length: 16 }, (_, i) => 10 ** i);

/**
 * @internal `n` rounded to `places` decimals (an integer from 0 to 15) with the result's float noise gone and no -0:
 * `tidy(0.1 + 0.2, 7)` is 0.3, `tidy(-0.00000001, 7)` is 0. Halves round up (`Math.round`). Not finite: unchanged
 * (NaN stays NaN). It multiplies by an exact power of ten rather than formatting text, so it is cheap enough for
 * values written every frame.
 */
export function tidy(n: number, places: number): number {
  const scale = SCALES[places] ?? 10 ** places;
  return Math.round(n * scale) / scale + 0;
}

/**
 * @internal The canonical one of `q` and `-q` (the same rotation), so equal rotations read and compare alike: w ≥ 0,
 * and when w is 0 (a half turn) the first of x, y, z that isn't 0 is positive. A new tuple with no -0; all zeros (not a
 * rotation) come back as they are. Tidy the components first (`tidy`) when they are written, so the sign is chosen on
 * the stored values: a w of float noise either side of 0 then picks the same sign.
 */
export function canonicalQuat(q: ArrayLike<number>): QuatTuple {
  const x = q[0]!, y = q[1]!, z = q[2]!, w = q[3]!;
  const lead = w !== 0 ? w : x !== 0 ? x : y !== 0 ? y : z;
  return lead < 0 ? [-x + 0, -y + 0, -z + 0, -w + 0] : [x + 0, y + 0, z + 0, w + 0];
}
