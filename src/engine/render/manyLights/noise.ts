/**
 * The many-lights blue noise (ADR 0783 §3, T7): the 64 × 64 void-and-cluster rank mask (`noiseData.ts`, made by
 * `tools/blue-noise/generate.mjs`) tiled over the screen, offset each frame by the golden ratio so each pixel's number
 * walks a low-discrepancy sequence over frames (the temporal axis; Wolfe et al.'s spatio-temporal masks are a later
 * option). Sampling's numbers come from here: `mlSampleNumber` (`samplingMath.ts`) stratifies a pixel's several samples
 * from one. Internal.
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { BLUE_NOISE_RANKS, BLUE_NOISE_SIZE } from "./noiseData";

export { BLUE_NOISE_SIZE };

let ranks: Uint32Array | null = null;

/** The mask's ranks, row-major, as the GPU buffer holds them (decoded once). */
export function blueNoiseRanks(): Uint32Array {
  if (ranks) return ranks;
  const text = atob(BLUE_NOISE_RANKS);
  const out = new Uint32Array(BLUE_NOISE_SIZE * BLUE_NOISE_SIZE);
  for (let i = 0; i < out.length; i++) out[i] = text.charCodeAt(2 * i) | (text.charCodeAt(2 * i + 1) << 8);
  return (ranks = out);
}

/**
 * KSL: pixel `(x, y)`'s mask index (the mask tiles the screen), and its number in [0, 1) at `frame` from its rank:
 * the rank's centre, plus `frame` times the golden ratio's fraction (the frame wraps at 1024, where f32 still holds it).
 */
export const BLUE_NOISE = shaderSource(/* KSL */ `
CONST(KU, ML_NOISE_SIZE) = ${BLUE_NOISE_SIZE}u;
CONST(KF, ML_NOISE_RANKS) = ${(BLUE_NOISE_SIZE * BLUE_NOISE_SIZE).toFixed(1)};
CONST(KF, ML_GOLDEN) = 0.6180339887;

FN(KU, mlNoiseIndex, KU x, KU y) {
  return (y % ML_NOISE_SIZE) * ML_NOISE_SIZE + x % ML_NOISE_SIZE;
}

FN(KF, mlNoiseNumber, KU rank, KU frame) {
  return fract((KF(rank) + 0.5) / ML_NOISE_RANKS + KF(frame % 1024u) * ML_GOLDEN);
}
`);
