/**
 * Where a terrain layer's details grow (ADR 0761 §2), pure and renderer-neutral: the terrain is split into
 * `DETAIL_CELL_SIZE` cells, and a cell's candidates for one detail are a jittered grid at the detail's density, seeded by
 * a hash of the cell, the layer and the detail, so the same plant stands in the same place in every view and every run.
 *
 * A candidate grows when the layer weighs at least `minWeight` there and a random draw falls under the weight (so the
 * density scales with the weight), and the ground is no steeper than `maxSlope`. Its height and normal come from the
 * CPU heightmap, its weight bilinearly from the CPU splat. Each instance gets a terrain-local matrix (random yaw and
 * uniform scale, tilted `alignToGround` of the way to the ground's normal) and two values for the shader: a random
 * 0–1 (the tier's density thinning drops instances by it) and the large-scale noise that mixes its healthy and dry
 * colours.
 */
import type { TerrainLayerDetail } from "./format";
import { localHeightAt, localNormalAt, type Heightmap } from "./heightmap";
import type { SplatMaps } from "./splat";
import { LAYERS_PER_SPLAT } from "./format";

/** Metres a side of the cells details are placed (and built and cached) by. */
export const DETAIL_CELL_SIZE = 16;
/** Floats per instance in `DetailInstances.matrices` and `.params`. */
export const DETAIL_MATRIX_FLOATS = 16;
export const DETAIL_PARAM_FLOATS = 4;
/** Metres across the healthy/dry colour noise's patches. */
const COLOR_NOISE_SCALE = 24;

/** What placement reads of a terrain: its heights, its weights and its extent. */
export interface DetailGround {
  readonly heights: Heightmap;
  readonly splat: SplatMaps;
  /** Metres along local x and z. */
  readonly sizeX: number;
  readonly sizeZ: number;
  /** Metres between the heightmap's lowest and highest value. */
  readonly height: number;
}

/** One cell's instances of one detail, in the terrain's local space. */
export interface DetailInstances {
  readonly count: number;
  /** 16 floats an instance: the column-major local matrix (translation in 12..14). */
  readonly matrices: Float32Array;
  /** 4 floats an instance: the thinning random (0–1), the colour noise (0 healthy … 1 dry), 0, 0. */
  readonly params: Float32Array;
  /** The lowest and highest instance origin (local y), for bounds; 0 when empty. */
  readonly minY: number;
  readonly maxY: number;
}

/** How many cells a side cover a terrain `sizeX` × `sizeZ` metres. */
export function detailCells(sizeX: number, sizeZ: number): [number, number] {
  return [Math.max(1, Math.ceil(sizeX / DETAIL_CELL_SIZE)), Math.max(1, Math.ceil(sizeZ / DETAIL_CELL_SIZE))];
}

/** A 32-bit integer hash of four integers (murmur3's finaliser over a mix). */
export function detailSeed(cx: number, cz: number, layer: number, detail: number): number {
  let h = Math.imul(cx | 0, 0x8da6b343) ^ Math.imul(cz | 0, 0xd8163841) ^ Math.imul(layer + 1, 0xcb1ab31f) ^ Math.imul(detail + 1, 0x2c1b3c6d);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** mulberry32: a small, fast, seeded generator of 0–1 values. */
class Random {
  constructor(private s: number) {}
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

/** A lattice value in 0–1 for integer point (x, z). */
function lattice(x: number, z: number): number {
  return detailSeed(x, z, 97, 13) / 4294967296;
}

/** Smooth value noise in 0–1 at (x, z) lattice units. */
function valueNoise(x: number, z: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = lattice(x0, z0), b = lattice(x0 + 1, z0), c = lattice(x0, z0 + 1), d = lattice(x0 + 1, z0 + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** The healthy (0) … dry (1) noise at local (x, z): two octaves of value noise, stretched to fill 0–1. */
export function detailColorNoise(x: number, z: number): number {
  const s = 1 / COLOR_NOISE_SCALE;
  const n = valueNoise(x * s, z * s) * 0.7 + valueNoise(x * s * 3.1 + 17.3, z * s * 3.1 - 5.1) * 0.3;
  return Math.min(1, Math.max(0, (n - 0.5) * 1.8 + 0.5));
}

/** Layer `layer`'s weight (0–1) at local (x, z), bilinear over the splat texels (which span the terrain as the heights do). */
export function layerWeightAt(ground: DetailGround, layer: number, x: number, z: number): number {
  const splat = ground.splat, map = splat.maps[Math.floor(layer / LAYERS_PER_SPLAT)];
  if (!map) return 0;
  const c = layer % LAYERS_PER_SPLAT, n = splat.resolution, last = n - 1;
  const gx = Math.min(Math.max((x / ground.sizeX) * last, 0), last), gz = Math.min(Math.max((z / ground.sizeZ) * last, 0), last);
  const x0 = Math.min(Math.floor(gx), last - 1), z0 = Math.min(Math.floor(gz), last - 1);
  const fx = gx - x0, fz = gz - z0;
  const at = (i: number, j: number) => map[(j * n + i) * 4 + c]!;
  const top = at(x0, z0) + (at(x0 + 1, z0) - at(x0, z0)) * fx;
  const bottom = at(x0, z0 + 1) + (at(x0 + 1, z0 + 1) - at(x0, z0 + 1)) * fx;
  return (top + (bottom - top) * fz) / 255;
}

// Scratch, grown as needed: what a cell's placement collects before it is copied out at its size.
let scratchMatrices = new Float32Array(1024 * DETAIL_MATRIX_FLOATS);
let scratchParams = new Float32Array(1024 * DETAIL_PARAM_FLOATS);
const normal = new Float64Array(3);

function grow(count: number): void {
  if (count * DETAIL_MATRIX_FLOATS <= scratchMatrices.length) return;
  const m = new Float32Array(Math.max(count, scratchMatrices.length / DETAIL_MATRIX_FLOATS * 2) * DETAIL_MATRIX_FLOATS);
  m.set(scratchMatrices);
  scratchMatrices = m;
  const p = new Float32Array((m.length / DETAIL_MATRIX_FLOATS) * DETAIL_PARAM_FLOATS);
  p.set(scratchParams);
  scratchParams = p;
}

/**
 * Write the local matrix of an instance at (x, y, z) into `out` at `o`: yaw `yaw` about its own up, uniform `scale`,
 * its up tilted from +y toward the unit ground normal `n` by `align` (0–1).
 */
export function detailMatrix(out: Float32Array, o: number, x: number, y: number, z: number, nx: number, ny: number, nz: number, align: number, yaw: number, scale: number): void {
  // The up axis: +y leaned toward the normal.
  let ux = nx * align, uy = 1 + (ny - 1) * align, uz = nz * align;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  // The rotation R taking +y to u (Rodrigues: axis y × u = (uz, 0, −ux), cos = uy); rIJ is row I, column J.
  const k = 1 / (1 + uy);
  const r00 = 1 - ux * ux * k, r01 = ux, r02 = -ux * uz * k;
  const r10 = -ux, r11 = uy, r12 = -uz;
  const r20 = -ux * uz * k, r21 = uz, r22 = 1 - uz * uz * k;
  // M = R · yaw · scale. The yaw about y takes x̂ to (c, 0, −s) and ẑ to (s, 0, c), scaled; M's columns are R of those.
  const c = Math.cos(yaw) * scale, s = Math.sin(yaw) * scale;
  out[o] = r00 * c - r02 * s;
  out[o + 1] = r10 * c - r12 * s;
  out[o + 2] = r20 * c - r22 * s;
  out[o + 3] = 0;
  out[o + 4] = r01 * scale;
  out[o + 5] = r11 * scale;
  out[o + 6] = r21 * scale;
  out[o + 7] = 0;
  out[o + 8] = r00 * s + r02 * c;
  out[o + 9] = r10 * s + r12 * c;
  out[o + 10] = r20 * s + r22 * c;
  out[o + 11] = 0;
  out[o + 12] = x;
  out[o + 13] = y;
  out[o + 14] = z;
  out[o + 15] = 1;
}

/**
 * Detail `detail` (the `index`th of layer `layer`) in cell (cx, cz): its instances, in a fresh pair of arrays sized to
 * fit. Deterministic: the same ground and settings give the same instances.
 */
export function placeDetails(ground: DetailGround, layer: number, index: number, detail: TerrainLayerDetail, cx: number, cz: number): DetailInstances {
  const density = Math.max(0, detail.density);
  if (density <= 0 || !(ground.sizeX > 0) || !(ground.sizeZ > 0)) return { count: 0, matrices: new Float32Array(0), params: new Float32Array(0), minY: 0, maxY: 0 };
  const size = DETAIL_CELL_SIZE;
  // A k × k jittered grid whose points each grow with chance p, so the density comes out exactly.
  const k = Math.max(1, Math.ceil(size * Math.sqrt(density)));
  const spacing = size / k;
  const p = Math.min(1, density * spacing * spacing);
  const random = new Random(detailSeed(cx, cz, layer, index));
  const minN = Math.cos((Math.min(Math.max(detail.maxSlope, 0), 90) * Math.PI) / 180) - 1e-6;
  const align = Math.min(Math.max(detail.alignToGround, 0), 1);
  const lo = Math.min(detail.scale[0], detail.scale[1]), hi = Math.max(detail.scale[0], detail.scale[1]);
  const x0 = cx * size, z0 = cz * size;
  let count = 0, minY = Infinity, maxY = -Infinity;
  for (let j = 0; j < k; j++) {
    for (let i = 0; i < k; i++) {
      // Every candidate draws all its numbers, kept or not, so one's fate never shifts another's.
      const jx = random.next(), jz = random.next(), chance = random.next(), pick = random.next(), yawR = random.next(), scaleR = random.next(), thin = random.next();
      if (chance >= p) continue;
      const x = x0 + (i + jx) * spacing, z = z0 + (j + jz) * spacing;
      if (x > ground.sizeX || z > ground.sizeZ) continue;
      const w = layerWeightAt(ground, layer, x, z);
      if (w < detail.minWeight || pick >= w) continue;
      localNormalAt(ground.heights, ground.sizeX, ground.sizeZ, ground.height, x, z, normal);
      if (normal[1]! < minN) continue;
      const y = localHeightAt(ground.heights, ground.sizeX, ground.sizeZ, ground.height, x, z);
      grow(count + 1);
      detailMatrix(scratchMatrices, count * DETAIL_MATRIX_FLOATS, x, y, z, normal[0]!, normal[1]!, normal[2]!, align, yawR * Math.PI * 2, lo + (hi - lo) * scaleR);
      const q = count * DETAIL_PARAM_FLOATS;
      scratchParams[q] = thin;
      scratchParams[q + 1] = detailColorNoise(x, z);
      scratchParams[q + 2] = 0;
      scratchParams[q + 3] = 0;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count++;
    }
  }
  return {
    count,
    matrices: scratchMatrices.slice(0, count * DETAIL_MATRIX_FLOATS),
    params: scratchParams.slice(0, count * DETAIL_PARAM_FLOATS),
    minY: count ? minY : 0,
    maxY: count ? maxY : 0,
  };
}
