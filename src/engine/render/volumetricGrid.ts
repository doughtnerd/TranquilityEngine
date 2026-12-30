/**
 * Volumetric fog's froxel grid (ADR 0675), renderer-neutral: how a camera's view frustum is cut into froxels (frustum-
 * aligned voxels; ADR 0771: as many as the view's render size and the quality's froxel size make) and laid out as tiles
 * of a 2D atlas, where the depth slices lie, the per-frame jitter within a froxel, a camera's matrices packed the way the froxel shaders read them, and the binning of fog particle spheres into
 * the grid's screen tiles. Pure maths; the Babylon module (`babylon/volumetricFog.ts`) calls it and runs the passes.
 *
 * Conventions (the shaders, `fog/froxelLookup.ts`, `fog/froxelShaders.ts` and `fog/froxelMedia.ts`, use the same):
 * - A camera is a world-to-view matrix (left-handed, +Z forward: view depth is `z`) and a projection whose clip
 *   position is `x_c = P0·x + P8·z + P12`, `y_c = P5·y + P9·z + P13`, `w_c = P11·z + P15` (Babylon's matrices, perspective
 *   or orthographic, centred or not); `uv = (x_c, y_c) / w_c · 0.5 + 0.5`.
 * - Depth slices lie between `start` (the camera's near plane, at least `SLICE_START_MIN`) and `end` (the Fog's
 *   `volumetricDistance`, at most the far plane) in Unreal's distribution (ADR 0771, `r.VolumetricFog.DepthDistributionScale`):
 *   slice coordinate `w` (0 at start, Z at end) is at depth `start + (2^(w / S) − 1) / B`, with S =
 *   `DEPTH_DISTRIBUTION_SCALE` and B = `(2^(Z / S) − 1) / (end − start)`: nearly even close to the camera, each slice
 *   deeper than the last further away. Slice k spans `[k, k + 1]`.
 * - Slice k is the atlas tile `(k mod tilesX, ⌊k / tilesX⌋)`; froxel (i, j, k) is texel `(tx·X + i, ty·Y + j)`.
 */
import type { VolumetricFogQuality } from "../core/graphics";
import { VOLUMETRIC_FOG_FROXELS } from "../core/graphics";

/** A froxel grid: columns, rows and depth slices. */
export type FroxelGrid = readonly [number, number, number];

/** How fine a quality's froxels are (ADR 0771): a froxel column's side in render pixels, and the depth slices. */
export interface FroxelQuality {
  readonly pixels: number;
  readonly slices: number;
}

/** A quality's froxels, or null when it's off. */
export function froxelQuality(quality: VolumetricFogQuality): FroxelQuality | null {
  return VOLUMETRIC_FOG_FROXELS[quality] ?? null;
}

/** The largest texture side the grid's textures may have, whatever the GPU allows (WebGL2 guarantees less; most allow this). */
export const FROXEL_TEXTURE_MAX = 8192;

/**
 * The grid of a view `size` render pixels big (ADR 0771, as Unreal's `GridPixelSize`): a column per `pixels` × `pixels`
 * (rounded up, so the grid covers the view), `slices` deep. Where the textures the grid sizes (the atlas, the sphere tile
 * list, the GPU particle cells) wouldn't fit within `maxTexture` texels a side (at most `FROXEL_TEXTURE_MAX`), the froxels
 * grow a pixel at a time until they do.
 */
export function froxelGridFor(size: { readonly width: number; readonly height: number }, froxels: FroxelQuality, maxTexture = FROXEL_TEXTURE_MAX): FroxelGrid {
  const width = Math.max(1, Math.round(size.width)), height = Math.max(1, Math.round(size.height));
  const z = Math.max(1, Math.round(froxels.slices));
  const limit = maxTexture >= 1 ? Math.min(FROXEL_TEXTURE_MAX, Math.floor(maxTexture)) : FROXEL_TEXTURE_MAX;
  const { tilesX, tilesY } = froxelAtlas([1, 1, z]);
  // The smallest froxel the atlas could take, then a pixel at a time until every texture fits.
  let px = Math.max(1, Math.round(froxels.pixels), Math.ceil((width * tilesX) / limit), Math.ceil((height * tilesY) / limit));
  for (;;) {
    const grid: FroxelGrid = [Math.ceil(width / px), Math.ceil(height / px), z];
    if (froxelTexturesFit(grid, limit) || (grid[0] === 1 && grid[1] === 1)) return grid;
    px++;
  }
}

/**
 * This frame's grid within `resource`, the grid the textures were sized for (ADR 0821 gap 34; Unreal's view grid within
 * its resource grid): a column per `pixels` × `pixels` of the `size` the view draws at this frame (rounded up), never
 * more columns or rows than `resource`, and its slices. Dynamic resolution draws a view smaller than its targets
 * (ADR 0780 §2.3); the fog then has the froxels those pixels make, laid out from each texture's first texel as a grid
 * of that size is (`froxelAtlas`, `gpuCellsSize`, the sphere tiles), so the passes cost what the frame's size asks.
 * Written into `out` (no allocation: it runs every frame) and returned.
 */
export function froxelViewGrid(resource: FroxelGrid, size: { readonly width: number; readonly height: number }, froxels: FroxelQuality, out: [number, number, number]): FroxelGrid {
  const px = Math.max(1, Math.round(froxels.pixels));
  const width = Math.max(1, Math.round(size.width)), height = Math.max(1, Math.round(size.height));
  out[0] = Math.max(1, Math.min(resource[0], Math.ceil(width / px)));
  out[1] = Math.max(1, Math.min(resource[1], Math.ceil(height / px)));
  out[2] = resource[2];
  return out;
}

/** Whether every texture a grid sizes fits within `limit` texels a side. */
function froxelTexturesFit(grid: FroxelGrid, limit: number): boolean {
  const atlas = froxelAtlas(grid);
  const [tx, ty] = tileCounts(grid);
  const cells = gpuCellsSize(grid);
  return atlas.width <= limit && atlas.height <= limit && tx * ty <= limit && cells.width <= limit && cells.height <= limit;
}

/** How a grid's slices tile a 2D atlas: tiles across and down, and the atlas's size in texels. */
export interface FroxelAtlas {
  readonly tilesX: number;
  readonly tilesY: number;
  readonly width: number;
  readonly height: number;
}

/** The atlas a grid's slices tile (nearly square in tiles: 64 slices are 8 × 8). */
export function froxelAtlas(grid: FroxelGrid): FroxelAtlas {
  const [x, y, z] = grid;
  const tilesX = Math.max(1, Math.ceil(Math.sqrt(z)));
  const tilesY = Math.max(1, Math.ceil(z / tilesX));
  return { tilesX, tilesY, width: x * tilesX, height: y * tilesY };
}

/** How many prefix-scan passes integrate Z slices: ⌈log₂ Z⌉ (5 for 32, 6 for 48 and 64). */
export function scanPasses(slices: number): number {
  return Math.max(1, Math.ceil(Math.log2(Math.max(2, slices))));
}

/** The nearest the slices start: a camera's near plane is often closer, and exponential slices there would be wasted. */
export const SLICE_START_MIN = 0.1;

/** Where a camera's slices start and end, in view depth: from its near plane (≥ `SLICE_START_MIN`) to `distance` (≤ far). */
export function sliceRange(near: number, far: number, distance: number): { start: number; end: number } {
  const start = Math.max(SLICE_START_MIN, near);
  const end = Math.max(start * 1.001, Math.min(Math.max(distance, 0), far > 0 ? far : Infinity));
  return { start, end };
}

/**
 * Unreal's `r.VolumetricFog.DepthDistributionScale` (ADR 0771): slices are nearly even over the first `(end − start) /
 * (2^(Z / S) − 1)` metres, and every S slices beyond twice as deep. Larger is more even.
 */
export const DEPTH_DISTRIBUTION_SCALE = 32;

/** B of the slice distribution: `(2^(Z / S) − 1) / (end − start)`. */
function sliceScale(slices: number, start: number, end: number): number {
  return (2 ** (slices / DEPTH_DISTRIBUTION_SCALE) - 1) / Math.max(end - start, 1e-6);
}

/** The view depth at slice coordinate `w` (0 at `start`, `slices` at `end`; Unreal's distribution, ADR 0771). */
export function sliceDepth(w: number, slices: number, start: number, end: number): number {
  return start + (2 ** (w / DEPTH_DISTRIBUTION_SCALE) - 1) / sliceScale(slices, start, end);
}

/** The slice coordinate of view depth `z` (the inverse of `sliceDepth`; negative before `start`, past `slices` beyond `end`). */
export function sliceOf(z: number, slices: number, start: number, end: number): number {
  return DEPTH_DISTRIBUTION_SCALE * Math.log2(Math.max(1 + sliceScale(slices, start, end) * (z - start), 1e-6));
}

/** The radical inverse of `index` in `base` (the Halton sequence): 1 → ½, 2 → ¼, 3 → ¾, 4 → ⅛ … in base 2. */
export function halton(index: number, base: number): number {
  let f = 1, r = 0, i = Math.max(0, Math.floor(index));
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/** How many frames the depth jitter cycles through. */
export const JITTER_STEPS = 8;

/**
 * Where in its slice a froxel samples the fog on frame `frame` (0 to 1 of the slice): an 8-step base-2 Halton sequence
 * when temporal (the blend with earlier frames averages the steps), the middle otherwise. The steps are the Halton
 * points 0 … 7/8 moved half a step on, so they're the centres of 8 equal parts of the slice in a well-spread order
 * (½+1/16, ¼+1/16 …): their mean is the slice's middle, not ahead of or behind it.
 */
export function sliceJitter(frame: number, temporal: boolean): number {
  if (!temporal) return 0.5;
  return halton(((Math.floor(frame) % JITTER_STEPS) + JITTER_STEPS) % JITTER_STEPS, 2) + 0.5 / JITTER_STEPS;
}

/**
 * Where in its column a froxel samples the fog on frame `frame` (ADR 0771, as Unreal's `r.VolumetricFog.Jitter`), as
 * the media pass's `mycoVolJitter` (x and y, 0 to 1 across the froxel): when temporal, the same offset for every froxel,
 * the base-2 steps `sliceJitter` takes across and the base-3 Halton points 1 … 8 down (both averaging to the middle over
 * the `JITTER_STEPS` frames), so the blend with earlier frames averages each froxel over its whole column and shadow
 * edges come out smooth rather than stepped; the middle otherwise.
 */
export function cellJitter(frame: number, temporal: boolean, out: Float32Array | number[] = new Float32Array(2)): Float32Array | number[] {
  if (!temporal) {
    out[0] = out[1] = 0.5;
    return out;
  }
  const i = ((Math.floor(frame) % JITTER_STEPS) + JITTER_STEPS) % JITTER_STEPS;
  out[0] = sliceJitter(i, true);
  out[1] = halton(i + 1, 3);
  return out;
}

/**
 * Where a froxel reads the media in its slice on frame `frame` (ADR 0677), as the media pass's `mycoVolSampling`: the
 * point count n, the frame's jitter j (point i is at (i + j) / n of the slice), how far a froxel's own hash turns j
 * (0 to 1), and 1 when the lighting is read at the point rather than the slice's middle. `stable`: four points, j = ½
 * (the quarters' centres). `jittered`: one point at `sliceJitter`, turned by the froxel's hash, lit there.
 * `jitteredSupersampled`: four points, each jittered within its quarter. Without `temporal` nothing jitters: there is
 * no blend to average it.
 */
export function slicePoints(
  sampling: "stable" | "jittered" | "jitteredSupersampled",
  temporal: boolean,
  frame: number,
  out: Float32Array = new Float32Array(4),
): Float32Array {
  const n = sampling === "jittered" ? 1 : 4;
  const jitter = temporal && sampling !== "stable";
  out[0] = n;
  out[1] = jitter ? sliceJitter(frame, true) : 0.5;
  out[2] = jitter ? 1 : 0;
  out[3] = n === 1 ? 1 : 0;
  return out;
}

// --- a camera, packed for the shaders ----------------------------------------------------------------------

/** A camera as the froxel shaders read it: world-to-view rows, the projection's terms, and the slice range. */
export interface FroxelCamera {
  /** The world-to-view matrix's first three rows (12 numbers: view `x_i = row_i · (p, 1)`). */
  readonly view: ArrayLike<number>;
  /** `[P0, P5, P8, P9]`. */
  readonly proj: ArrayLike<number>;
  /** `[P12, P13, P11, P15]`. */
  readonly proj2: ArrayLike<number>;
  readonly start: number;
  readonly end: number;
}

/**
 * The first three rows of a matrix stored the way Babylon stores it (`m[row * 4 + col]` for row vectors, so the point
 * transforms as `p · M`), as rows of the column-vector form (`x_i = row_i · (p, 1)`), written at `out[offset…+12]`.
 */
export function matrixRows(m: ArrayLike<number>, out: Float32Array | number[], offset = 0, rows = 3): void {
  for (let r = 0; r < rows; r++) {
    out[offset + r * 4] = m[r]!;
    out[offset + r * 4 + 1] = m[4 + r]!;
    out[offset + r * 4 + 2] = m[8 + r]!;
    out[offset + r * 4 + 3] = m[12 + r]!;
  }
}

/** A projection matrix (Babylon's layout) as the shaders' two vec4s: `[P0, P5, P8, P9]` and `[P12, P13, P11, P15]`. */
export function projectionTerms(m: ArrayLike<number>, proj: Float32Array | number[], proj2: Float32Array | number[], offset = 0, offset2 = 0): void {
  proj[offset] = m[0]!;
  proj[offset + 1] = m[5]!;
  proj[offset + 2] = m[8]!;
  proj[offset + 3] = m[9]!;
  proj2[offset2] = m[12]!;
  proj2[offset2 + 1] = m[13]!;
  proj2[offset2 + 2] = m[11]!;
  proj2[offset2 + 3] = m[15]!;
}

/** A world point in view space (`out`: x, y, view depth). */
export function toView(cam: FroxelCamera, p: ArrayLike<number>, out: number[] = [0, 0, 0]): number[] {
  const v = cam.view;
  for (let r = 0; r < 3; r++) out[r] = v[r * 4]! * p[0]! + v[r * 4 + 1]! * p[1]! + v[r * 4 + 2]! * p[2]! + v[r * 4 + 3]!;
  return out;
}

/** A view-space point's screen position (0 to 1 across the camera's view; `out`). */
export function viewToUv(cam: FroxelCamera, v: ArrayLike<number>, out: number[] = [0, 0]): number[] {
  const p = cam.proj, q = cam.proj2;
  const w = q[2]! * v[2]! + q[3]!;
  out[0] = ((p[0]! * v[0]! + p[2]! * v[2]! + q[0]!) / w) * 0.5 + 0.5;
  out[1] = ((p[1]! * v[1]! + p[3]! * v[2]! + q[1]!) / w) * 0.5 + 0.5;
  return out;
}

// --- fog particle spheres --------------------------------------------------------------------------------------

/** Numbers per sphere in a `SphereList`: x, y, z, radius, r, g, b, density, falloff. */
export const SPHERE_STRIDE = 9;

/**
 * Spheres of fog (ADR 0675's Volumetric Fog particle output), world space: each `density · (1 − (r/R)²)^falloff`
 * extinction per metre at distance r from its centre, scattering with its colour. A growable flat list a media source
 * writes into each frame (`clear`, then `push` per particle); no allocation once it has grown.
 */
export class SphereList {
  data = new Float32Array(SPHERE_STRIDE * 64);
  count = 0;

  clear(): void {
    this.count = 0;
  }

  push(x: number, y: number, z: number, radius: number, r: number, g: number, b: number, density: number, falloff: number): void {
    if (!(radius > 0) || !(density > 0)) return;
    if ((this.count + 1) * SPHERE_STRIDE > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const o = this.count++ * SPHERE_STRIDE, d = this.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = radius;
    d[o + 4] = r;
    d[o + 5] = g;
    d[o + 6] = b;
    d[o + 7] = density;
    d[o + 8] = Math.max(0, falloff);
  }
}

/** Froxel columns per side of a screen tile the spheres are binned into. */
export const TILE_FROXELS = 8;
/** The most spheres one tile lists. */
export const TILE_SPHERES = 32;
/** The most spheres a frame uploads (the nearest). */
export const FRAME_SPHERES = 1024;
/** Spheres per row of the sphere texture (three texels each). */
export const SPHERES_PER_ROW = 128;
/** The sphere texture's size in texels: three per sphere, `SPHERES_PER_ROW` spheres a row. */
export const SPHERE_TEXTURE = { width: SPHERES_PER_ROW * 3, height: FRAME_SPHERES / SPHERES_PER_ROW } as const;
/** Texels per tile row of the tile texture: the count, then the indices four to a texel. */
export const TILE_TEXELS = 1 + TILE_SPHERES / 4;

/** Depth slices per cell of a screen tile that GPU systems' spheres are binned into. */
export const CELL_SLICES = 8;
/** GPU sphere slots one texel of the cell texture covers: a bit each, eight to a channel. */
export const CELL_TEXEL_SLOTS = 32;

/** The most GPU-executor particle systems the media pass reads a frame. */
export const VOLUMETRIC_GPU_SYSTEMS = 4;
/** The most slots of one GPU-executor system the media pass reads. */
export const VOLUMETRIC_GPU_SLOTS = 256;
/** Texels of the cell texture per system and cell: a bit for each of its slots. */
export const GPU_CELL_TEXELS = Math.ceil(VOLUMETRIC_GPU_SLOTS / CELL_TEXEL_SLOTS);

/**
 * The size of the cell texture (ADR 0750) for a grid: a screen tile's `GPU_CELL_TEXELS` texels side by side across, a
 * row per tile row, depth cell (`CELL_SLICES` slices) and system down: tile (tx, ty)'s cell c of system s starts at texel
 * `(tx · GPU_CELL_TEXELS, (s · cells + c) · tilesY + ty)`. (ADR 0771: two-dimensional, so a view-sized grid's tiles fit.)
 */
export function gpuCellsSize(grid: FroxelGrid): { width: number; height: number } {
  const [tilesX, tilesY] = tileCounts(grid);
  return { width: tilesX * GPU_CELL_TEXELS, height: tilesY * Math.ceil(grid[2] / CELL_SLICES) * VOLUMETRIC_GPU_SYSTEMS };
}

/** A grid's screen tiles across and down. */
export function tileCounts(grid: FroxelGrid): [number, number] {
  return [Math.ceil(grid[0] / TILE_FROXELS), Math.ceil(grid[1] / TILE_FROXELS)];
}

/**
 * The spheres binned for upload: `spheres` (RGBA float texels, `SPHERE_TEXTURE`: per sphere (x, y, z, R),
 * (r, g, b, density), (falloff, 0, 0, 0)) and `tiles` (RGBA float texels, `TILE_TEXELS` per tile row, one row per tile:
 * (count, 0, 0, 0), then sphere indices), and how many spheres were kept.
 */
export interface SphereBins {
  readonly spheres: Float32Array;
  readonly tiles: Float32Array;
  count: number;
}

/** Empty bins for a grid. */
export function sphereBins(grid: FroxelGrid): SphereBins {
  const [tx, ty] = tileCounts(grid);
  return { spheres: new Float32Array(SPHERE_TEXTURE.width * SPHERE_TEXTURE.height * 4), tiles: new Float32Array(TILE_TEXELS * tx * ty * 4), count: 0 };
}

const order: number[] = [];
const keys: number[] = [];
const corner = [0, 0, 0];
const cornerUv = [0, 0];
const centre = [0, 0, 0];

/**
 * Bin `list`'s spheres into `cam`'s grid tiles (8 × 8 froxel columns each), writing `out`: spheres wholly before the
 * grid's start, past its end or off screen are dropped; of the rest the `FRAME_SPHERES` nearest (to their surface) are
 * kept, nearest first, and each is listed in every tile its screen bounds touch while the tile has room
 * (`TILE_SPHERES`). Returns how many were kept.
 */
export function binSpheres(list: SphereList, cam: FroxelCamera, grid: FroxelGrid, out: SphereBins): number {
  const [tilesX, tilesY] = tileCounts(grid);
  out.tiles.fill(0);
  out.count = 0;
  order.length = 0;
  keys.length = 0;
  const d = list.data;
  for (let s = 0; s < list.count; s++) {
    const o = s * SPHERE_STRIDE;
    const r = d[o + 3]!;
    toView(cam, [d[o]!, d[o + 1]!, d[o + 2]!], centre);
    if (centre[2]! + r < cam.start || centre[2]! - r > cam.end) continue;
    keys[s] = Math.max(0, Math.hypot(centre[0]!, centre[1]!, centre[2]!) - r);
    order.push(s);
  }
  order.sort((a, b) => keys[a]! - keys[b]!);
  const perspective = Math.abs(cam.proj2[3]!) < 1e-9;
  for (const s of order) {
    if (out.count >= FRAME_SPHERES) break;
    const o = s * SPHERE_STRIDE;
    const r = d[o + 3]!;
    toView(cam, [d[o]!, d[o + 1]!, d[o + 2]!], centre);
    let u0 = 0, u1 = 1, v0 = 0, v1 = 1;
    // A sphere reaching the camera's plane covers whatever part of the screen: list it everywhere. Otherwise the screen
    // bounds of its view-space box (in front of the camera, the box's projection holds the sphere's, and its extremes are
    // at the corners).
    if (!perspective || centre[2]! - r > 1e-3) {
      u0 = v0 = Infinity;
      u1 = v1 = -Infinity;
      for (let c = 0; c < 8; c++) {
        corner[0] = centre[0]! + (c & 1 ? r : -r);
        corner[1] = centre[1]! + (c & 2 ? r : -r);
        corner[2] = centre[2]! + (c & 4 ? r : -r);
        viewToUv(cam, corner, cornerUv);
        u0 = Math.min(u0, cornerUv[0]!);
        u1 = Math.max(u1, cornerUv[0]!);
        v0 = Math.min(v0, cornerUv[1]!);
        v1 = Math.max(v1, cornerUv[1]!);
      }
    }
    if (u1 < 0 || v1 < 0 || u0 > 1 || v0 > 1) continue;
    const x0 = Math.max(0, Math.floor((Math.max(0, u0) * grid[0]) / TILE_FROXELS));
    const x1 = Math.min(tilesX - 1, Math.floor((Math.min(1, u1) * grid[0]) / TILE_FROXELS));
    const y0 = Math.max(0, Math.floor((Math.max(0, v0) * grid[1]) / TILE_FROXELS));
    const y1 = Math.min(tilesY - 1, Math.floor((Math.min(1, v1) * grid[1]) / TILE_FROXELS));
    const index = out.count;
    let listed = false;
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const row = (ty * tilesX + tx) * TILE_TEXELS * 4;
        const n = out.tiles[row]!;
        if (n >= TILE_SPHERES) continue;
        out.tiles[row + 4 + n] = index;
        out.tiles[row] = n + 1;
        listed = true;
      }
    }
    if (!listed) continue;
    const t = ((index % SPHERES_PER_ROW) * 3 + Math.floor(index / SPHERES_PER_ROW) * SPHERE_TEXTURE.width) * 4;
    const sp = out.spheres;
    sp[t] = d[o]!;
    sp[t + 1] = d[o + 1]!;
    sp[t + 2] = d[o + 2]!;
    sp[t + 3] = r;
    sp[t + 4] = d[o + 4]!;
    sp[t + 5] = d[o + 5]!;
    sp[t + 6] = d[o + 6]!;
    sp[t + 7] = d[o + 7]!;
    sp[t + 8] = d[o + 8]!;
    sp[t + 9] = 0;
    sp[t + 10] = 0;
    sp[t + 11] = 0;
    out.count++;
  }
  return out.count;
}
