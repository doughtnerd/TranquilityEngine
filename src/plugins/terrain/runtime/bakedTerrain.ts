/**
 * A terrain as baked lighting traces it (`engine/render/lightmaps/bakedSurfaceSource.ts`): its heightmap as a grid of
 * world-space triangles at a static-lighting level (every 2ᵏ-th sample, the coarsest no wider than the spacing asked
 * for; Unreal's landscape "static lighting LOD"), and per vertex its splat layers' weights averaged over the ground the
 * vertex stands for, with each layer's colour texture and tint, the local (x, z) its layers' textures repeat over
 * and, when it receives a lightmap (ADR 0808), the lightmap UV (the heightmap's own: x and z over the size, as the
 * terrain shader's) and its texels a side (one per heightmap cell at `lightmapScale` 1, Unreal's default Static
 * Lighting Resolution of one texel per landscape quad). Pure.
 */
import { parseHex, srgbToLinear } from "../../../engine/core/colorSpace";
import type { BakedSurface, BakedSurfaceMaterial } from "../../../engine/render/lightmaps/bakedSurfaceSource";
import { LAYERS_PER_SPLAT, type TerrainSettings } from "./format";
import { HEIGHT_MAX, type Heightmap } from "./heightmap";
import type { SplatMaps } from "./splat";

/** The sample stride for `spacing` metres: the largest power of two whose cells are no wider (at least 1). */
function bakedTerrainStride(cells: number, cellSize: number, spacing: number): number {
  let stride = 1;
  while (stride * 2 <= cells && stride * 2 * cellSize <= spacing) stride *= 2;
  return stride;
}

/** The terrain's surface for the bake, its local grid placed by `matrix` (column-major, 16, at `o`). */
export function bakedTerrainSurface(settings: TerrainSettings, heights: Heightmap, splat: SplatMaps, matrix: ArrayLike<number>, o: number, spacing: number, lightmapScale: number | null = null): BakedSurface {
  const n = heights.resolution, cells = n - 1;
  const [sizeX, sizeZ] = settings.size;
  const stride = bakedTerrainStride(cells, Math.max(sizeX, sizeZ) / cells, spacing);
  const count = cells / stride + 1;
  const scale = settings.height / HEIGHT_MAX;
  const at = (i: number, j: number) => heights.data[Math.min(cells, j) * n + Math.min(cells, i)]! * scale;
  const m = (k: number) => matrix[o + k]!;
  // Normals by the cofactor matrix of the upper 3 × 3 (det · inverse transpose), the front kept under mirroring: `cRC`
  // is the cofactor of row R, column C, and a normal is its rows times n.
  const c00 = m(5) * m(10) - m(6) * m(9), c01 = m(2) * m(9) - m(1) * m(10), c02 = m(1) * m(6) - m(2) * m(5);
  const c10 = m(6) * m(8) - m(4) * m(10), c11 = m(0) * m(10) - m(2) * m(8), c12 = m(2) * m(4) - m(0) * m(6);
  const c20 = m(4) * m(9) - m(5) * m(8), c21 = m(1) * m(8) - m(0) * m(9), c22 = m(0) * m(5) - m(1) * m(4);
  const sign = m(0) * c00 + m(4) * c01 + m(8) * c02 < 0 ? -1 : 1;

  const layers = settings.layers.length;
  const positions = new Float32Array(count * count * 3), normals = new Float32Array(count * count * 3);
  const weights = new Float32Array(count * count * Math.max(1, layers));
  const uv = new Float32Array(count * count * 2), lightmapUv = new Float32Array(count * count * 2);
  const dx = sizeX / cells, dz = sizeZ / cells;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      const i = c * stride, j = r * stride, v = r * count + c;
      const x = i * dx, z = j * dz, y = at(i, j);
      uv[v * 2] = x;
      uv[v * 2 + 1] = z;
      lightmapUv[v * 2] = i / cells;
      lightmapUv[v * 2 + 1] = j / cells;
      positions[v * 3] = m(0) * x + m(4) * y + m(8) * z + m(12);
      positions[v * 3 + 1] = m(1) * x + m(5) * y + m(9) * z + m(13);
      positions[v * 3 + 2] = m(2) * x + m(6) * y + m(10) * z + m(14);
      // The slope over the grid's own spacing (central where there are neighbours).
      const i0 = Math.max(0, i - stride), i1 = Math.min(cells, i + stride), j0 = Math.max(0, j - stride), j1 = Math.min(cells, j + stride);
      const sx = (at(i1, j) - at(i0, j)) / ((i1 - i0) * dx), sz = (at(i, j1) - at(i, j0)) / ((j1 - j0) * dz);
      const lx = -sx, ly = 1, lz = -sz;
      normals[v * 3] = sign * (c00 * lx + c01 * ly + c02 * lz);
      normals[v * 3 + 1] = sign * (c10 * lx + c11 * ly + c12 * lz);
      normals[v * 3 + 2] = sign * (c20 * lx + c21 * ly + c22 * lz);
      splatWeights(splat, layers, c / (count - 1), r / (count - 1), 1 / (count - 1), weights, v * Math.max(1, layers));
    }
  }
  const indices = new Uint32Array((count - 1) * (count - 1) * 6);
  let t = 0;
  for (let r = 0; r + 1 < count; r++) {
    for (let c = 0; c + 1 < count; c++) {
      const a = r * count + c, b = a + 1, d = a + count, e = d + 1;
      indices.set([a, d, b, b, d, e], t);
      t += 6;
    }
  }
  const materials: BakedSurfaceMaterial[] = settings.layers.map((l) => {
    const tint = parseHex(l.tint) ?? [1, 1, 1, 1];
    return { texture: l.albedo, tint: [srgbToLinear(tint[0]), srgbToLinear(tint[1]), srgbToLinear(tint[2])], tiling: l.tiling };
  });
  if (!materials.length) materials.push({ texture: "", tint: [1, 1, 1], tiling: 1 });
  else if (!layers) weights.fill(1);
  const texels = lightmapScale !== null && lightmapScale > 0 && Number.isFinite(lightmapScale) ? Math.max(1, Math.round(cells * lightmapScale)) : 0;
  return { positions, normals, indices, materials, weights, uv, ...(texels ? { lightmap: { uv: lightmapUv, texels } } : {}) };
}

/**
 * The layers' weights averaged over the splat texels within `half` × the terrain's side of (u, v) (0–1 along x and z),
 * into `out` at `o` (summing to 1; a texel whose weights sum to nothing counts as the first layer).
 */
function splatWeights(splat: SplatMaps, layers: number, u: number, v: number, extent: number, out: Float32Array, o: number): void {
  if (layers === 0) return;
  const res = splat.resolution;
  const x0 = Math.max(0, Math.floor((u - extent / 2) * res)), x1 = Math.min(res - 1, Math.floor((u + extent / 2) * res));
  const y0 = Math.max(0, Math.floor((v - extent / 2) * res)), y1 = Math.min(res - 1, Math.floor((v + extent / 2) * res));
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const texel = y * res + x;
      let sum = 0;
      for (let l = 0; l < layers; l++) sum += splat.maps[Math.floor(l / LAYERS_PER_SPLAT)]?.[texel * 4 + (l % LAYERS_PER_SPLAT)] ?? 0;
      if (sum <= 0) {
        out[o] += 1;
      } else {
        for (let l = 0; l < layers; l++) out[o + l] += (splat.maps[Math.floor(l / LAYERS_PER_SPLAT)]?.[texel * 4 + (l % LAYERS_PER_SPLAT)] ?? 0) / sum;
      }
      total++;
    }
  }
  for (let l = 0; l < layers; l++) out[o + l] /= Math.max(1, total);
}
