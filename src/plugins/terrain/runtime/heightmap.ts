/**
 * A terrain's heights (ADR 0689 §2), renderer-neutral: a square grid of 16-bit samples, `resolution` (2ⁿ+1) a side.
 * Sample (i, j) sits at x = i / (resolution - 1) · size.x and z = j / (resolution - 1) · size.z in the terrain's local
 * space (its corner at the node's origin), at height value / 65535 · height; row j is the png's row j from the top.
 *
 * The CPU copy scripts read (`heightAt`, `normalAt`: bilinear over the grid's cells, as the vertex shader samples them at
 * full detail), what the physics heightfield is built from, and what sculpting edits before the GPU texture follows.
 */

export const HEIGHT_MAX = 65535;

export interface Heightmap {
  /** Samples a side: 2ⁿ+1. */
  readonly resolution: number;
  /** resolution² samples, row by row (row j along +z). */
  readonly data: Uint16Array;
}

/** A flat heightmap of `resolution` samples a side at `value` (0–65535). */
export function flatHeightmap(resolution: number, value = 0): Heightmap {
  const data = new Uint16Array(resolution * resolution);
  if (value) data.fill(value);
  return { resolution, data };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** The height at grid coordinates (gx, gz) (samples, fractional; clamped to the grid), 0–1, bilinear. */
export function sampleGrid(map: Heightmap, gx: number, gz: number): number {
  const n = map.resolution, last = n - 1;
  const x = clamp(gx, 0, last), z = clamp(gz, 0, last);
  const i = Math.min(Math.floor(x), last - 1), j = Math.min(Math.floor(z), last - 1);
  const fx = x - i, fz = z - j, d = map.data, k = j * n + i;
  const h00 = d[k]!, h10 = d[k + 1]!, h01 = d[k + n]!, h11 = d[k + n + 1]!;
  return ((h00 + (h10 - h00) * fx) * (1 - fz) + (h01 + (h11 - h01) * fx) * fz) / HEIGHT_MAX;
}

/** The terrain's local height (metres above its node's origin) at local (x, z), clamped to its extent. */
export function localHeightAt(map: Heightmap, sizeX: number, sizeZ: number, height: number, x: number, z: number): number {
  const last = map.resolution - 1;
  return sampleGrid(map, (x / sizeX) * last, (z / sizeZ) * last) * height;
}

/**
 * The terrain's local surface normal at local (x, z), written into `out` (x, y, z) and returned: from the height's
 * slope over one grid cell on each side (central differences, one-sided at the edges).
 */
export function localNormalAt(map: Heightmap, sizeX: number, sizeZ: number, height: number, x: number, z: number, out: number[] | Float32Array | Float64Array = [0, 1, 0]): typeof out {
  const last = map.resolution - 1;
  const gx = clamp((x / sizeX) * last, 0, last), gz = clamp((z / sizeZ) * last, 0, last);
  const x0 = Math.max(gx - 1, 0), x1 = Math.min(gx + 1, last), z0 = Math.max(gz - 1, 0), z1 = Math.min(gz + 1, last);
  const cx = sizeX / last, cz = sizeZ / last;
  const dhdx = ((sampleGrid(map, x1, gz) - sampleGrid(map, x0, gz)) * height) / ((x1 - x0) * cx || 1);
  const dhdz = ((sampleGrid(map, gx, z1) - sampleGrid(map, gx, z0)) * height) / ((z1 - z0) * cz || 1);
  const len = Math.hypot(dhdx, 1, dhdz);
  out[0] = -dhdx / len;
  out[1] = 1 / len;
  out[2] = -dhdz / len;
  return out;
}

/** The smallest resolution of 2ⁿ+1 at or above `n` (at least 33, at most 4097). */
export function terrainResolutionFor(n: number): number {
  let r = 33;
  while (r < n && r < 4097) r = (r - 1) * 2 + 1;
  return r;
}

/**
 * Resample a grid of `w` × `h` samples (values 0–65535, row by row) to a heightmap `resolution` a side, bilinear (what
 * an imported heightmap whose size isn't 2ⁿ+1 becomes).
 */
export function resampleHeights(src: ArrayLike<number>, w: number, h: number, resolution: number): Heightmap {
  const out = new Uint16Array(resolution * resolution);
  const last = resolution - 1;
  for (let j = 0; j < resolution; j++) {
    const sz = (j / last) * (h - 1), j0 = Math.min(Math.floor(sz), Math.max(h - 2, 0)), fz = h > 1 ? sz - j0 : 0;
    for (let i = 0; i < resolution; i++) {
      const sx = (i / last) * (w - 1), i0 = Math.min(Math.floor(sx), Math.max(w - 2, 0)), fx = w > 1 ? sx - i0 : 0;
      const i1 = Math.min(i0 + 1, w - 1), j1 = Math.min(j0 + 1, h - 1);
      const a = src[j0 * w + i0]!, b = src[j0 * w + i1]!, c = src[j1 * w + i0]!, d = src[j1 * w + i1]!;
      out[j * resolution + i] = Math.round((a + (b - a) * fx) * (1 - fz) + (c + (d - c) * fx) * fz);
    }
  }
  return { resolution, data: out };
}

/**
 * Heights from a `.raw` file (ADR 0689 "Import heightmap"): square, 16-bit little-endian samples (Unity's and World
 * Machine's default), or 8-bit when the byte count is a square; resampled to 2ⁿ+1. Throws when the size isn't square.
 */
export function heightsFromRaw(bytes: Uint8Array, bigEndian = false): Heightmap {
  const n16 = Math.round(Math.sqrt(bytes.length / 2));
  if (bytes.length % 2 === 0 && n16 * n16 * 2 === bytes.length && n16 > 1) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const src = new Uint16Array(n16 * n16);
    for (let k = 0; k < src.length; k++) src[k] = view.getUint16(k * 2, !bigEndian);
    return resampleHeights(src, n16, n16, terrainResolutionFor(n16));
  }
  const n8 = Math.round(Math.sqrt(bytes.length));
  if (n8 * n8 === bytes.length && n8 > 1) {
    const src = new Uint16Array(n8 * n8);
    for (let k = 0; k < src.length; k++) src[k] = bytes[k]! * 257;
    return resampleHeights(src, n8, n8, terrainResolutionFor(n8));
  }
  throw new Error(`a .raw heightmap must be square (${bytes.length} bytes is neither n² 16-bit nor n² 8-bit samples)`);
}

/**
 * Heights from a decoded png's samples (`channels` per pixel, 8 or 16 bits): the first channel (grey, or red), scaled
 * to 16 bits, resampled to 2ⁿ+1 when its size isn't (non-square images are stretched to square).
 */
export function heightsFromImage(width: number, height: number, channels: number, depth: 8 | 16, data: ArrayLike<number>): Heightmap {
  const src = new Uint16Array(width * height);
  const scale = depth === 8 ? 257 : 1;
  for (let k = 0; k < src.length; k++) src[k] = data[k * channels]! * scale;
  if (width === height && terrainResolutionFor(width) === width) return { resolution: width, data: src };
  return resampleHeights(src, width, height, terrainResolutionFor(Math.max(width, height)));
}
