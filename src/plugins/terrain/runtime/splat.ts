/**
 * Splat maps (ADR 0689 §2), renderer-neutral: up to two RGBA8 grids, four layer weights per texel (map m channel c is
 * layer 4m + c). The weights of a texel sum to 255, so the shader's blend needs no division; `normalizeSplatTexel`
 * keeps them so after an edit and `normalizeSplat` after a load (a hand-made splat png need not sum to 255; one whose
 * texel sums to nothing gives that texel to the first layer).
 */
import { LAYERS_PER_SPLAT } from "./format";

export interface SplatMaps {
  /** Texels a side. */
  readonly resolution: number;
  /** RGBA8 grids, resolution² texels each, row by row (row j along +z, as the heightmap). */
  readonly maps: Uint8Array[];
}

/** Splat maps for `layers` layers (at least one map), every texel all first layer. */
export function blankSplat(resolution: number, layers: number): SplatMaps {
  const count = Math.max(1, Math.ceil(layers / LAYERS_PER_SPLAT));
  const maps = Array.from({ length: count }, () => new Uint8Array(resolution * resolution * 4));
  for (let t = 0; t < resolution * resolution; t++) maps[0]![t * 4] = 255;
  return { resolution, maps };
}

const weights = new Float64Array(8);

/**
 * Make texel `t`'s weights sum to 255. With `keep` (a layer), that layer's weight stays and the others share what is
 * left in proportion to what they had (all of it goes to `keep` when they had nothing); without, all scale together.
 * Rounding leftovers go to the largest weights.
 */
export function normalizeSplatTexel(splat: SplatMaps, t: number, keep = -1): void {
  const maps = splat.maps, layers = maps.length * LAYERS_PER_SPLAT;
  let sum = 0;
  for (let l = 0; l < layers; l++) sum += weights[l] = maps[l >> 2]![t * 4 + (l & 3)]!;
  if (keep >= 0 && keep < layers) {
    const kept = weights[keep]!, others = sum - kept;
    if (others <= 0) {
      for (let l = 0; l < layers; l++) weights[l] = l === keep ? 255 : 0;
    } else {
      const scale = (255 - kept) / others;
      for (let l = 0; l < layers; l++) if (l !== keep) weights[l] = weights[l]! * scale;
    }
  } else if (sum <= 0) {
    for (let l = 0; l < layers; l++) weights[l] = l === 0 ? 255 : 0;
  } else {
    for (let l = 0; l < layers; l++) weights[l] = (weights[l]! * 255) / sum;
  }
  let total = 0;
  for (let l = 0; l < layers; l++) total += Math.floor(weights[l]!);
  let left = 255 - total;
  // Leftovers to the largest fractions, the kept layer last (it keeps what it had).
  while (left > 0) {
    let best = -1, frac = -1;
    for (let l = 0; l < layers; l++) {
      const f = weights[l]! - Math.floor(weights[l]!);
      if (l !== keep && f > frac && f > 0) (best = l), (frac = f);
    }
    if (best < 0) best = keep >= 0 ? keep : 0;
    weights[best] = Math.floor(weights[best]!) + 1;
    left--;
  }
  for (let l = 0; l < layers; l++) maps[l >> 2]![t * 4 + (l & 3)] = Math.floor(weights[l]!);
}

/** Normalise every texel (after loading maps that may not sum to 255). */
export function normalizeSplat(splat: SplatMaps): void {
  const texels = splat.resolution * splat.resolution;
  for (let t = 0; t < texels; t++) normalizeSplatTexel(splat, t);
}
