/**
 * The water's detail ripples (its "detail normals"): two layers of value noise drifting over the surface, whose slope
 * tilts the normal. Written once, in KSL (ADR 0250), for Babylon's water plugin (`render/babylon/water.ts`) and tests.
 *
 * Seamless forever (wave 31): the shader gets the water clock wrapped to `RIPPLE_PERIOD` seconds in doubles
 * (`rippleTime`), as `gerstner.ts` wraps wave phases, so it never multiplies a large time in 32-bit floats. The wrap is
 * invisible because the noise repeats every `RIPPLE_CELLS` cells (its hash reads the cell index modulo that, exact in
 * f32 for any cell) and each layer drifts a whole number of those in one period: `RIPPLE_PERIOD` × each drift below
 * (0.11, 0.07, 0.05, 0.13 cells per second) is a multiple of `RIPPLE_CELLS`. Before, the hash read the raw cell
 * index, so in f32 the noise only roughly repeated and the ripples jumped when the clock wrapped.
 */
import { shaderSource } from "../shaderSource/shaderSource";

/** The ripple noise repeats every this many cells, in x and in z. */
export const RIPPLE_CELLS = 100;
/** Seconds after which the ripples are where they started: each layer has drifted a whole number of `RIPPLE_CELLS`. */
export const RIPPLE_PERIOD = 10000;

/** The water clock (seconds) as the ripple shader reads it: wrapped to `[0, RIPPLE_PERIOD)`, in doubles. */
export function rippleTime(time: number): number {
  if (!Number.isFinite(time)) return 0;
  const t = time % RIPPLE_PERIOD;
  return t < 0 ? t + RIPPLE_PERIOD : t;
}

/**
 * `mycoRippleNoise(p)`: value noise at `p` (in cells), with its gradient (v, ∂v/∂x, ∂v/∂y), repeating every
 * `RIPPLE_CELLS` cells. `mycoRippleSlope(rest, t, detail)`: the ripples' slope at the rest position `rest` at ripple
 * time `t` (`rippleTime`), scaled by `detail`, and the first layer's value (xy slope, z value).
 */
export const RIPPLE_SHADER = shaderSource(/* KSL */ `
FN(KF, mycoRippleHash, KV2 cell) {
  // The cell index modulo RIPPLE_CELLS (floored; +0.5 keeps the floor away from a rounding edge).
  VAR(KV2, c) = cell - floor((cell + KV2(0.5)) * ${1 / RIPPLE_CELLS}) * ${RIPPLE_CELLS}.0;
  VAR(KV2, p) = fract(c * KV2(123.34, 456.21));
  p = p + KV2(dot(p, p + KV2(45.32)));
  return fract(p.x * p.y);
}
FN(KV3, mycoRippleNoise, KV2 p) {
  VAR(KV2, i) = floor(p);
  VAR(KV2, f) = fract(p);
  VAR(KV2, u) = f * f * (3.0 - 2.0 * f);
  VAR(KV2, du) = 6.0 * f * (1.0 - f);
  VAR(KF, a) = mycoRippleHash(i);
  VAR(KF, b) = mycoRippleHash(i + KV2(1.0, 0.0));
  VAR(KF, c) = mycoRippleHash(i + KV2(0.0, 1.0));
  VAR(KF, d) = mycoRippleHash(i + KV2(1.0, 1.0));
  VAR(KF, v) = a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
  VAR(KV2, g) = du * KV2(b - a + (a - b - c + d) * u.y, c - a + (a - b - c + d) * u.x);
  return KV3(v, g);
}
FN(KV3, mycoRippleSlope, KV2 rest, KF t, KF detail) {
  VAR(KV3, r1) = mycoRippleNoise(rest * 0.35 + KV2(t * 0.11, t * 0.07));
  VAR(KV3, r2) = mycoRippleNoise(rest * 0.9 + KV2(-t * 0.05, t * 0.13));
  VAR(KV2, slope) = (r1.yz * 0.35 + r2.yz * 0.9 * 0.5) * detail * 0.25;
  return KV3(slope, r1.x);
}
`);
