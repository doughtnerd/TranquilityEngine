/**
 * A water surface's baked depth map (ADR 0663 §2): how deep the water is under each point of the surface and how far
 * the shore is, so waves shoal and break near land (`gerstner.ts`), the wake field reflects off walls
 * (`depthMapSolidMask`) and spray is thrown where waves hit walls (`impactPoints`, `impacts.ts`).
 *
 * - `buildWaterDepthMap` makes one from a ground-height query (the editor's bake casts rays against static render
 *   geometry and passes the hits in); `encodeWaterDepthMap` / `decodeWaterDepthMap` are the `.waterdepth` asset file.
 * - `sampleDepthMap` reads it bilinearly, as the shader's filtered texture read does.
 * - `setSurfaceDepthMap` / `surfaceDepthMap` hold the map a surface has loaded; `sampleSurface` shoals with it.
 *
 * The grid is square, `resolution` texels a side, over the surface's local XZ (centred on the surface node, side
 * `size`, like `WaterSurface.size`). Texel (i, j) covers x in `[-size/2 + i·h, -size/2 + (i+1)·h)` (h = size /
 * resolution), z likewise with j, and holds the values at its centre: index `j · resolution + i`. Depths and
 * distances are in the surface's local units (metres on an unscaled node). Pure: no renderer, no IO.
 */
import type { WaterSolidMask } from "./wakeField";

/** The depth given where the bake found no ground (and outside the map): deep water, deeper than any wave feels. */
export const DEEP_WATER_DEPTH = 1000;
/** The shore distance where no shore is in the map (and outside it): far from shore. */
export const FAR_FROM_SHORE = 10000;
/** Ground steeper than this (degrees) along the shore line is a wall: it gets impact points. */
export const WALL_SLOPE_DEGREES = 60;
/** About how far apart impact points are along a wall (local units). */
export const IMPACT_POINT_SPACING = 1;

/** A point on a wall's water line where waves can throw spray, with the wall's normal pointing out into the water. */
export interface WaterImpactSite {
  x: number;
  z: number;
  nx: number;
  nz: number;
}

/** A surface's baked depth map (see the module comment for the grid). */
export interface WaterDepthMap {
  /** Texels a side. */
  resolution: number;
  /** Side of the square the map covers, in the surface's local units. */
  size: number;
  /** Depth from rest level down to the ground at each texel centre: negative inside ground or walls above rest level. */
  depth: Float32Array;
  /** Signed distance to the shore line (the depth-0 contour) at each texel centre: positive in water. */
  shore: Float32Array;
  /** One about every metre along the shore line where the ground rises steeper than 60° (a wall, not a beach). */
  impactPoints: WaterImpactSite[];
  /** What the map was baked from (the editor's hash of the static nodes), to tell when it is stale. */
  hash: string;
}

/** What `buildWaterDepthMap` bakes from. */
export interface WaterDepthMapInput {
  size: number;
  resolution: number;
  /** The ground's height above rest level at local (x, z), or null where there is no ground (deep water). */
  groundAt: (x: number, z: number) => number | null;
  hash: string;
}

// --- Half floats ---------------------------------------------------------------------------------------------------

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const HALF_MAX = 65504;

/** `v` as an IEEE 754 binary16 bit pattern, rounded to nearest even; clamped to the finite range, NaN as 0. */
function toHalf(v: number): number {
  f32[0] = Number.isNaN(v) ? 0 : Math.min(Math.max(v, -HALF_MAX), HALF_MAX);
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 0xff) - 127 + 15;
  let m = x & 0x7fffff;
  if (e <= 0) {
    if (e < -10) return sign;
    m |= 0x800000;
    const shift = 14 - e;
    let h = m >>> shift;
    const rem = m & ((1 << shift) - 1), half = 1 << (shift - 1);
    if (rem > half || (rem === half && (h & 1))) h++;
    return sign | h;
  }
  let h = (e << 10) | (m >>> 13);
  const rem = m & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (h & 1))) h++;
  return sign | h;
}

function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** `v` rounded to the nearest half float: what the asset file and the GPU texture hold. */
const halfRound = (v: number) => fromHalf(toHalf(v));

// --- Building ------------------------------------------------------------------------------------------------------

/**
 * Bake a depth map: the depth at each texel centre from `groundAt`, the signed distance to the shore line by a
 * distance transform, and the impact points along walls. Values are rounded to half floats, as the file stores them,
 * so a built map and the same map loaded back are identical.
 *
 * The shore distance: texels next to a texel on the other side of the shore line get the exact distance to the line
 * through the depth-0 crossings on their edges (depth interpolated linearly between texel centres); those nearest
 * shore points are then carried across the grid by a two-pass 8-neighbour sweep (dead reckoning, a vector-propagating
 * Euclidean distance transform, O(n)), each texel keeping the nearest point it is offered.
 */
export function buildWaterDepthMap(input: WaterDepthMapInput): WaterDepthMap {
  const n = Math.floor(input.resolution);
  if (!(n >= 1 && n <= 8192)) throw new Error(`Water depth map resolution must be 1–8192, got ${input.resolution}`);
  const size = input.size;
  if (!(size > 0 && Number.isFinite(size))) throw new Error(`Water depth map size must be a positive number, got ${input.size}`);
  const h = size / n;
  const x0 = -size / 2 + h / 2;
  const depth = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const g = input.groundAt(x0 + i * h, x0 + j * h);
      depth[j * n + i] = halfRound(g == null || !Number.isFinite(g) ? DEEP_WATER_DEPTH : -g);
    }
  }
  const { shore, nearX, nearZ } = shoreDistance(depth, n, h, x0);
  const impactPoints = findImpactPoints(depth, shore, n, h, nearX, nearZ);
  return { resolution: n, size, depth, shore, impactPoints, hash: String(input.hash ?? "") };
}

const wet = (d: number) => d > 0;

/** The signed shore distance per texel, and each texel's nearest shore point (NaN where there is no shore). */
function shoreDistance(depth: Float32Array, n: number, h: number, x0: number): { shore: Float32Array; nearX: Float64Array; nearZ: Float64Array } {
  const count = n * n;
  const nearX = new Float64Array(count).fill(NaN);
  const nearZ = new Float64Array(count).fill(NaN);
  const dist = new Float64Array(count).fill(Infinity);
  // Seeds: texels with a 4-neighbour across the shore line.
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i, a = depth[k], wa = wet(a);
      let ax = Infinity, sx = 0, az = Infinity, sz = 0;
      const cross = (b: number) => (a / (a - b)) * h; // distance from this centre to the depth-0 crossing
      if (i > 0 && wet(depth[k - 1]) !== wa) { const t = cross(depth[k - 1]); if (t < ax) { ax = t; sx = -1; } }
      if (i < n - 1 && wet(depth[k + 1]) !== wa) { const t = cross(depth[k + 1]); if (t < ax) { ax = t; sx = 1; } }
      if (j > 0 && wet(depth[k - n]) !== wa) { const t = cross(depth[k - n]); if (t < az) { az = t; sz = -1; } }
      if (j < n - 1 && wet(depth[k + n]) !== wa) { const t = cross(depth[k + n]); if (t < az) { az = t; sz = 1; } }
      if (ax === Infinity && az === Infinity) continue;
      const cx = x0 + i * h, cz = x0 + j * h;
      let fx: number, fz: number;
      if (az === Infinity) { fx = cx + sx * ax; fz = cz; }
      else if (ax === Infinity) { fx = cx; fz = cz + sz * az; }
      else {
        // The foot of the perpendicular on the line through both crossings.
        const s2 = ax * ax + az * az;
        fx = cx + (sx * ax * az * az) / s2;
        fz = cz + (sz * az * ax * ax) / s2;
      }
      nearX[k] = fx; nearZ[k] = fz;
      dist[k] = Math.hypot(fx - cx, fz - cz);
    }
  }
  // Dead reckoning: a forward and a backward sweep, each texel taking its neighbours' nearest points.
  const offer = (k: number, from: number, cx: number, cz: number) => {
    const fx = nearX[from];
    if (fx !== fx) return; // NaN: none
    const d = Math.hypot(fx - cx, nearZ[from] - cz);
    if (d < dist[k]) { dist[k] = d; nearX[k] = fx; nearZ[k] = nearZ[from]; }
  };
  // 8SSEDT order: each pass sweeps its rows one way taking the row behind and the texel before, then back the other
  // way taking the texel after, so a nearest point can travel in every direction within the two passes.
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i, cx = x0 + i * h, cz = x0 + j * h;
      if (j > 0) {
        if (i > 0) offer(k, k - n - 1, cx, cz);
        offer(k, k - n, cx, cz);
        if (i < n - 1) offer(k, k - n + 1, cx, cz);
      }
      if (i > 0) offer(k, k - 1, cx, cz);
    }
    for (let i = n - 2; i >= 0; i--) offer(j * n + i, j * n + i + 1, x0 + i * h, x0 + j * h);
  }
  for (let j = n - 1; j >= 0; j--) {
    for (let i = n - 1; i >= 0; i--) {
      const k = j * n + i, cx = x0 + i * h, cz = x0 + j * h;
      if (j < n - 1) {
        if (i > 0) offer(k, k + n - 1, cx, cz);
        offer(k, k + n, cx, cz);
        if (i < n - 1) offer(k, k + n + 1, cx, cz);
      }
      if (i < n - 1) offer(k, k + 1, cx, cz);
    }
    for (let i = 1; i < n; i++) offer(j * n + i, j * n + i - 1, x0 + i * h, x0 + j * h);
  }
  const shore = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const d = Math.min(dist[k], FAR_FROM_SHORE);
    shore[k] = halfRound(wet(depth[k]) ? d : -d);
  }
  return { shore, nearX, nearZ };
}

/**
 * Impact points: the nearest shore points of wet texels on the shore line whose depth gradient (central differences)
 * is steeper than `WALL_SLOPE_DEGREES`, thinned greedily (in raster order, through a spatial hash) to about
 * `IMPACT_POINT_SPACING` apart. The normal points from the shore point to the texel centre: out into the water.
 */
function findImpactPoints(depth: Float32Array, shore: Float32Array, n: number, h: number, nearX: Float64Array, nearZ: Float64Array): WaterImpactSite[] {
  const steep = Math.tan((WALL_SLOPE_DEGREES * Math.PI) / 180);
  const spacing = IMPACT_POINT_SPACING;
  const cells = new Map<number, WaterImpactSite[]>();
  const cellKey = (cx: number, cz: number) => cx * 73856093 + cz * 19349663;
  const out: WaterImpactSite[] = [];
  const clampI = (i: number) => Math.min(Math.max(i, 0), n - 1);
  const at = (grid: Float32Array, i: number, j: number) => grid[clampI(j) * n + clampI(i)];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      if (!wet(depth[k])) continue;
      const onShore = (i > 0 && !wet(depth[k - 1])) || (i < n - 1 && !wet(depth[k + 1])) || (j > 0 && !wet(depth[k - n])) || (j < n - 1 && !wet(depth[k + n]));
      if (!onShore) continue;
      const spanX = (clampI(i + 1) - clampI(i - 1)) * h, spanZ = (clampI(j + 1) - clampI(j - 1)) * h;
      const gx = (at(depth, i + 1, j) - at(depth, i - 1, j)) / spanX;
      const gz = (at(depth, i, j + 1) - at(depth, i, j - 1)) / spanZ;
      if (!(Math.hypot(gx, gz) > steep)) continue;
      const x = nearX[k], z = nearZ[k];
      // The normal: the shore distance's gradient (smoother than any one texel's nearest point), else the depth's.
      let nx = (at(shore, i + 1, j) - at(shore, i - 1, j)) / spanX, nz = (at(shore, i, j + 1) - at(shore, i, j - 1)) / spanZ;
      let len = Math.hypot(nx, nz);
      if (!(len > 1e-6)) { nx = gx; nz = gz; len = Math.hypot(nx, nz); }
      if (!(len > 0) || x !== x) continue;
      nx /= len; nz /= len;
      // Thin: skip if an accepted point is within `spacing`.
      const hx = Math.floor(x / spacing), hz = Math.floor(z / spacing);
      let near = false;
      for (let dz = -1; dz <= 1 && !near; dz++) {
        for (let dx = -1; dx <= 1 && !near; dx++) {
          for (const p of cells.get(cellKey(hx + dx, hz + dz)) ?? []) {
            if (Math.hypot(p.x - x, p.z - z) < spacing) { near = true; break; }
          }
        }
      }
      if (near) continue;
      // Rounded to f32, as the file stores them, so a built map and the same map loaded back are identical.
      const site = { x: Math.fround(x), z: Math.fround(z), nx: Math.fround(nx), nz: Math.fround(nz) };
      out.push(site);
      const key = cellKey(hx, hz);
      const list = cells.get(key);
      if (list) list.push(site); else cells.set(key, [site]);
    }
  }
  return out;
}

// --- Sampling ------------------------------------------------------------------------------------------------------

/** A depth map read at a point. */
export interface DepthMapSample {
  /** Depth from rest level to the ground. */
  depth: number;
  /** Signed distance to the shore line, positive in water. */
  shore: number;
  /** The gradient of `shore`: pointing away from the shore, out into the water (not normalised). */
  gx: number;
  gz: number;
}

/**
 * The map at local (x, z), bilinear between texel centres (clamped to the edge texels within the map's square), with
 * the gradient of the shore distance. Outside the square: deep water, far from shore.
 */
export function sampleDepthMap(map: WaterDepthMap, x: number, z: number, out: DepthMapSample = { depth: 0, shore: 0, gx: 0, gz: 0 }): DepthMapSample {
  AT.px = x;
  AT.pz = z;
  return sampleDepthMapAt(map, AT, out);
}

/** Where `sampleDepthMap` hands its point on. */
const AT = { px: 0.5, pz: 0.5 };

/**
 * @internal `sampleDepthMap` at the local point in `at` (`px`, `pz`): a sampler called many times a frame hands its
 * point in fields, since V8 boxes a number passed across a call it doesn't inline.
 */
export function sampleDepthMapAt(map: WaterDepthMap, at: { readonly px: number; readonly pz: number }, out: DepthMapSample): DepthMapSample {
  const x = at.px, z = at.pz;
  const n = map.resolution, size = map.size, half = size / 2;
  if (!(Math.abs(x) <= half && Math.abs(z) <= half)) {
    out.depth = DEEP_WATER_DEPTH; out.shore = FAR_FROM_SHORE; out.gx = 0; out.gz = 0;
    return out;
  }
  const h = size / n;
  const fx = Math.min(Math.max((x + half) / h - 0.5, 0), n - 1);
  const fz = Math.min(Math.max((z + half) / h - 0.5, 0), n - 1);
  const i0 = Math.min(Math.floor(fx), Math.max(n - 2, 0)), j0 = Math.min(Math.floor(fz), Math.max(n - 2, 0));
  const i1 = Math.min(i0 + 1, n - 1), j1 = Math.min(j0 + 1, n - 1);
  const tx = fx - i0, tz = fz - j0;
  const k00 = j0 * n + i0, k10 = j0 * n + i1, k01 = j1 * n + i0, k11 = j1 * n + i1;
  const d = map.depth, s = map.shore;
  out.depth = (d[k00] * (1 - tx) + d[k10] * tx) * (1 - tz) + (d[k01] * (1 - tx) + d[k11] * tx) * tz;
  out.shore = (s[k00] * (1 - tx) + s[k10] * tx) * (1 - tz) + (s[k01] * (1 - tx) + s[k11] * tx) * tz;
  out.gx = i1 > i0 ? ((s[k10] - s[k00]) * (1 - tz) + (s[k11] - s[k01]) * tz) / h : 0;
  out.gz = j1 > j0 ? ((s[k01] - s[k00]) * (1 - tx) + (s[k11] - s[k10]) * tx) / h : 0;
  return out;
}

/** A depth map's site at a point, as the water shader reads it (`mycoShoreAt`). */
export interface ShoreSite {
  depth: number;
  shore: number;
  /** The unit direction out to sea (the shore distance's gradient, normalised); 0, 0 where it has none. */
  sx: number;
  sz: number;
}

/**
 * The map at local (x, z) as the water shader's `mycoShoreAt` reads it (ADR 0765): depth and shore distance, and the
 * direction out to sea from forward differences of the shore distance one texel each way, normalised. Without a map:
 * deep water far from shore, with no direction.
 */
export function sampleShoreSite(map: WaterDepthMap | null, x: number, z: number, out: ShoreSite = { depth: 0, shore: 0, sx: 0, sz: 0 }): ShoreSite {
  SITE_AT.px = x;
  SITE_AT.pz = z;
  return sampleShoreSiteAt(map, SITE_AT, out);
}

/** Where `sampleShoreSite` hands its point on, and where `sampleShoreSiteAt` reads the map's three texels from. */
const SITE_AT = { px: 0.5, pz: 0.5 };
const TEXEL_AT = { px: 0.5, pz: 0.5 };

/** @internal `sampleShoreSite` at the local point in `at` (`px`, `pz`), handed in fields as `sampleDepthMapAt` is. */
export function sampleShoreSiteAt(map: WaterDepthMap | null, at: { readonly px: number; readonly pz: number }, out: ShoreSite): ShoreSite {
  if (!map) {
    out.depth = DEEP_WATER_DEPTH; out.shore = FAR_FROM_SHORE; out.sx = 0; out.sz = 0;
    return out;
  }
  const x = at.px, z = at.pz;
  const s = siteScratch;
  sampleDepthMapAt(map, at, s);
  out.depth = s.depth;
  out.shore = s.shore;
  const h = map.size / map.resolution;
  TEXEL_AT.px = x + h;
  TEXEL_AT.pz = z;
  const gx = sampleDepthMapAt(map, TEXEL_AT, s).shore - out.shore;
  TEXEL_AT.px = x;
  TEXEL_AT.pz = z + h;
  const gz = sampleDepthMapAt(map, TEXEL_AT, s).shore - out.shore;
  const len = Math.sqrt(gx * gx + gz * gz); // not Math.hypot, which V8 doesn't inline (it boxes its numbers)
  out.sx = len > 1e-6 ? gx / len : 0;
  out.sz = len > 1e-6 ? gz / len : 0;
  return out;
}

const siteScratch: DepthMapSample = { depth: 0, shore: 0, gx: 0, gz: 0 };

// Where water can't be (world XZ): the wake field's interface, re-exported so map users can name it from here.
export type { WaterSolidMask };

/**
 * The map's solid ground (depth ≤ 0) in world XZ, for a surface whose node has the world matrix `matrix` (16 numbers,
 * column-major, as `World.worldMatrix` stores them, starting at `offset`; pass `world.worldMatrix(e), e * 16`). The
 * node is level (turned about Y only, maybe scaled), as `WaterSurface` requires. The matrix is read once: make a new
 * mask when the surface moves.
 */
export function depthMapSolidMask(map: WaterDepthMap, matrix: ArrayLike<number>, offset = 0): WaterSolidMask {
  const a = matrix[offset], b = matrix[offset + 8], c = matrix[offset + 2], d = matrix[offset + 10];
  const tx = matrix[offset + 12], tz = matrix[offset + 14];
  const det = a * d - b * c;
  const s: DepthMapSample = { depth: 0, shore: 0, gx: 0, gz: 0 };
  return {
    solidAt(x: number, z: number): boolean {
      const rx = x - tx, rz = z - tz;
      const lx = det ? (d * rx - b * rz) / det : rx;
      const lz = det ? (-c * rx + a * rz) / det : rz;
      return sampleDepthMap(map, lx, lz, s).depth <= 0;
    },
  };
}

// --- The surface's loaded map --------------------------------------------------------------------------------------

const loaded = new WeakMap<object, WaterDepthMap>();

/** Give a surface (a `WaterSurface`) the depth map it has loaded, or take it away with null. */
export function setSurfaceDepthMap(surface: object, map: WaterDepthMap | null): void {
  if (map) loaded.set(surface, map);
  else loaded.delete(surface);
}

/** The depth map a surface has loaded, or null. */
export function surfaceDepthMap(surface: object): WaterDepthMap | null {
  return loaded.get(surface) ?? null;
}

// --- The .waterdepth file ------------------------------------------------------------------------------------------

/** "MWDM": Myco water depth map. */
const MAGIC = [0x4d, 0x57, 0x44, 0x4d];
/** The file format's version. */
export const WATER_DEPTH_FORMAT_VERSION = 1;
const HEADER = 28;

/**
 * The map as a `.waterdepth` file. Little-endian:
 * - 0: magic "MWDM"; 4: u16 version (1); 6: u16 flags (0); 8: u32 resolution; 12: u32 impact point count;
 *   16: f64 size; 24: u32 hash length in bytes;
 * - 28: the hash, UTF-8, padded with zeros to a multiple of 4 bytes;
 * - the impact points, 4 × f32 each (x, z, nx, nz);
 * - the depth grid, then the shore grid: resolution² binary16 half floats each, row by row (index j·resolution + i).
 */
export function encodeWaterDepthMap(map: WaterDepthMap): Uint8Array {
  const n = map.resolution, cells = n * n;
  if (map.depth.length !== cells || map.shore.length !== cells) throw new Error("Water depth map grids don't match its resolution");
  const hash = new TextEncoder().encode(map.hash);
  const hashPadded = (hash.length + 3) & ~3;
  const points = map.impactPoints;
  const length = HEADER + hashPadded + points.length * 16 + cells * 4;
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC, 0);
  view.setUint16(4, WATER_DEPTH_FORMAT_VERSION, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, n, true);
  view.setUint32(12, points.length, true);
  view.setFloat64(16, map.size, true);
  view.setUint32(24, hash.length, true);
  bytes.set(hash, HEADER);
  let o = HEADER + hashPadded;
  for (const p of points) {
    view.setFloat32(o, p.x, true);
    view.setFloat32(o + 4, p.z, true);
    view.setFloat32(o + 8, p.nx, true);
    view.setFloat32(o + 12, p.nz, true);
    o += 16;
  }
  for (let k = 0; k < cells; k++, o += 2) view.setUint16(o, toHalf(map.depth[k]), true);
  for (let k = 0; k < cells; k++, o += 2) view.setUint16(o, toHalf(map.shore[k]), true);
  return bytes;
}

/** A `.waterdepth` file read back. Throws a clear error on anything that isn't a whole, valid file of this format. */
export function decodeWaterDepthMap(bytes: Uint8Array): WaterDepthMap {
  const bad = (why: string): never => {
    throw new Error(`Not a valid water depth map (.waterdepth): ${why}`);
  };
  if (!(bytes instanceof Uint8Array)) bad("expected bytes");
  if (bytes.length < HEADER) bad(`too short (${bytes.length} bytes)`);
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) bad("wrong magic number");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version !== WATER_DEPTH_FORMAT_VERSION) bad(`unsupported version ${version}`);
  const n = view.getUint32(8, true);
  if (n < 1 || n > 8192) bad(`resolution ${n} out of range`);
  const pointCount = view.getUint32(12, true);
  const size = view.getFloat64(16, true);
  if (!(size > 0 && Number.isFinite(size))) bad(`size ${size} is not a positive number`);
  const hashLength = view.getUint32(24, true);
  const hashPadded = (hashLength + 3) & ~3;
  const cells = n * n;
  const expected = HEADER + hashPadded + pointCount * 16 + cells * 4;
  if (bytes.length !== expected) bad(`${bytes.length} bytes where the header describes ${expected} (truncated or corrupt)`);
  let hash = "";
  try {
    hash = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(HEADER, HEADER + hashLength));
  } catch {
    bad("the hash isn't UTF-8");
  }
  let o = HEADER + hashPadded;
  const impactPoints: WaterImpactSite[] = [];
  for (let i = 0; i < pointCount; i++, o += 16) {
    const p = { x: view.getFloat32(o, true), z: view.getFloat32(o + 4, true), nx: view.getFloat32(o + 8, true), nz: view.getFloat32(o + 12, true) };
    if (!(Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.nx) && Number.isFinite(p.nz))) bad(`impact point ${i} isn't finite`);
    impactPoints.push(p);
  }
  const depth = new Float32Array(cells), shore = new Float32Array(cells);
  for (let k = 0; k < cells; k++, o += 2) depth[k] = fromHalf(view.getUint16(o, true));
  for (let k = 0; k < cells; k++, o += 2) shore[k] = fromHalf(view.getUint16(o, true));
  for (let k = 0; k < cells; k++) if (!(Number.isFinite(depth[k]) && Number.isFinite(shore[k]))) bad(`texel ${k} isn't finite`);
  return { resolution: n, size, depth, shore, impactPoints, hash };
}
