/**
 * A terrain's one albedo for dynamic GI's material rows (ADR 0784 §4: a row reflects with one colour, the area mean of
 * what it draws): each layer's colour (its linear tint times its colour texture's mean, sRGB-decoded; white without a
 * texture) weighted by the share of the terrain its splat weights give it. A splat texel whose weights sum to nothing
 * counts as the first layer, as the terrain shader and the lightmap bake (`plugins/terrain/runtime/bakedTerrain.ts`)
 * read it. Pure; renderer-neutral, no Babylon. Internal: not public API.
 */
import { srgbToLinear } from "../../core/colorSpace";

/** One layer: its linear tint, and its colour texture's RGBA8 texels (null: none, white). */
export interface TerrainAlbedoLayer {
  readonly tint: readonly [number, number, number];
  readonly texels: Uint8Array | null;
}

/** The splat maps: RGBA8, `resolution²` texels each, four layers' weights per map. */
export interface TerrainAlbedoSplat {
  readonly resolution: number;
  readonly maps: readonly Uint8Array[];
}

const LAYERS_PER_MAP = 4;
const DECODE = Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

/** The mean linear colour of RGBA8 `texels` (white for none). */
function textureMean(texels: Uint8Array | null): [number, number, number] {
  if (!texels || texels.length < 4) return [1, 1, 1];
  const n = Math.floor(texels.length / 4);
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < n; i++) {
    r += DECODE[texels[i * 4]!]!;
    g += DECODE[texels[i * 4 + 1]!]!;
    b += DECODE[texels[i * 4 + 2]!]!;
  }
  return [r / n, g / n, b / n];
}

/** Each layer's share of the terrain (summing to 1): its splat weights averaged over the texels. */
function terrainLayerShares(layers: number, splat: TerrainAlbedoSplat | null): number[] {
  const shares = new Array<number>(layers).fill(0);
  if (layers === 0) return shares;
  const texels = splat ? splat.resolution * splat.resolution : 0;
  if (!splat || texels === 0 || splat.maps.length === 0) {
    shares[0] = 1;
    return shares;
  }
  const w = new Array<number>(layers);
  for (let t = 0; t < texels; t++) {
    let sum = 0;
    for (let l = 0; l < layers; l++) sum += w[l] = splat.maps[Math.floor(l / LAYERS_PER_MAP)]?.[t * 4 + (l % LAYERS_PER_MAP)] ?? 0;
    if (sum <= 0) shares[0]! += 1;
    else for (let l = 0; l < layers; l++) shares[l]! += w[l]! / sum;
  }
  for (let l = 0; l < layers; l++) shares[l]! /= texels;
  return shares;
}

/** The terrain's mean albedo (linear RGB); `fallback` when it has no layers. */
export function terrainAlbedo(layers: readonly TerrainAlbedoLayer[], splat: TerrainAlbedoSplat | null, fallback: readonly [number, number, number]): [number, number, number] {
  if (layers.length === 0) return [fallback[0], fallback[1], fallback[2]];
  const shares = terrainLayerShares(layers.length, splat);
  const out: [number, number, number] = [0, 0, 0];
  layers.forEach((l, i) => {
    const s = shares[i]!;
    if (s <= 0) return;
    const m = textureMean(l.texels);
    for (let c = 0; c < 3; c++) out[c] += s * l.tint[c]! * m[c]!;
  });
  return out;
}
