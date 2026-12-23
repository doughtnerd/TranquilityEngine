/**
 * The terrain's patch quadtree (ADR 0689 §2, chunked LOD after Ulrich 2002), renderer-neutral.
 *
 * - **The tree** (`TerrainTree`): every node of a complete quadtree over the heightmap's cells, each drawn as one patch
 *   of 32 × 32 cells (33 × 33 vertices) whatever its size, so a node `level` deep steps 2^(depth − level) samples
 *   between vertices and the leaves (level `depth`) draw every sample. Per node it keeps the height range (its box)
 *   and its geometric error: how far (0–1 of the height range) its coarse grid strays from the full-detail surface,
 *   at least its children's error so that splitting never shows more error. Built in O(samples); `update` redoes the
 *   nodes over a sculpted rectangle.
 * - **Selection** (`PatchSelection.select`): from the root, a node splits while its screen-space error (geometric
 *   error in metres × pixels per metre at its distance from the eye) is above the threshold (the tier's
 *   `TERRAIN_PIXEL_ERROR` over the Terrain's `lodBias`). Then neighbours are balanced to at most one level apart
 *   (a leaf beside one two levels finer splits), so each patch edge meets either an equal neighbour or one twice as
 *   coarse, which the stitched index buffers (`patchIndices.ts`) close: each selected patch gets a mask of its coarser
 *   sides. Leaves outside the view's frustum planes, when given, are left out last (they still counted for balance).
 *
 * - **Terrain tiles** (ADR 0786 §1.9, wave 4): a tile's selection can take its neighbours' levels along its four edges
 *   (`TileEdges`, the per-frame table `tiles.ts` keeps). Balance then also splits a border leaf two or more levels
 *   coarser than the neighbour across the edge, and the stitch mask closes a border side against a neighbour one level
 *   coarser, exactly as inside one terrain. `edgeLevels` gives a selection's own levels along an edge for its neighbours.
 *
 * All in the terrain's local space (metres, its corner at the origin). Nothing is allocated per selection: the
 * output arrays are sized for the tree once.
 */
import { HEIGHT_MAX, type Heightmap } from "./heightmap";

/** Cells a patch spans a side (33 vertices). */
export const PATCH_CELLS = 32;
/** A patch's vertices a side. */
export const PATCH_VERTICES = PATCH_CELLS + 1;

/** Stitch mask bits: the side (in local x and z) that meets a neighbour twice as coarse. */
export const STITCH_NEG_X = 1;
export const STITCH_POS_X = 2;
export const STITCH_NEG_Z = 4;
export const STITCH_POS_Z = 8;

/** The index of node (ix, iz) of level `level` in the tree's arrays: levels one after another, rows along z. */
export const nodeIndex = (level: number, ix: number, iz: number): number => ((1 << (2 * level)) - 1) / 3 + iz * (1 << level) + ix;

/** @internal The node arrays of a heightmap's quadtree. */
export class TerrainTree {
  /** Levels below the root: the leaves are `depth` deep. */
  readonly depth: number;
  /** Cells a side (resolution − 1). */
  readonly cells: number;
  /** Per node: the lowest and highest sample and the geometric error, each 0–1 of the height range. */
  readonly min: Float32Array;
  readonly max: Float32Array;
  readonly error: Float32Array;

  constructor(map: Heightmap) {
    this.cells = map.resolution - 1;
    this.depth = Math.max(0, Math.round(Math.log2(this.cells / PATCH_CELLS)));
    if (PATCH_CELLS << this.depth !== this.cells) throw new Error(`a terrain heightmap is 2ⁿ+1 samples a side, at least ${PATCH_VERTICES} (got ${map.resolution})`);
    const count = nodeIndex(this.depth + 1, 0, 0);
    this.min = new Float32Array(count);
    this.max = new Float32Array(count);
    this.error = new Float32Array(count);
    this.update(map, 0, 0, this.cells, this.cells);
  }

  /** The number of nodes. */
  get count(): number {
    return this.min.length;
  }

  /** Recompute the nodes over samples x0..x1, z0..z1 (inclusive; clamped), and every node above them. */
  update(map: Heightmap, x0: number, z0: number, x1: number, z1: number): void {
    const n = map.resolution, d = map.data, D = this.depth;
    for (let level = D; level >= 0; level--) {
      const span = this.cells >> level, nodes = 1 << level;
      const ax = Math.max(0, Math.floor((x0 - 1) / span)), bx = Math.min(nodes - 1, Math.floor((x1 + 1) / span));
      const az = Math.max(0, Math.floor((z0 - 1) / span)), bz = Math.min(nodes - 1, Math.floor((z1 + 1) / span));
      for (let iz = az; iz <= bz; iz++) {
        for (let ix = ax; ix <= bx; ix++) {
          const id = nodeIndex(level, ix, iz);
          const sx = ix * span, sz = iz * span;
          if (level === D) {
            let lo = HEIGHT_MAX, hi = 0;
            for (let j = sz; j <= sz + span; j++) {
              for (let i = sx, k = j * n + sx; i <= sx + span; i++, k++) {
                const h = d[k]!;
                if (h < lo) lo = h;
                if (h > hi) hi = h;
              }
            }
            this.min[id] = lo / HEIGHT_MAX;
            this.max[id] = hi / HEIGHT_MAX;
            this.error[id] = 0;
            continue;
          }
          // Box and error from the children; the error adds how far this node's grid misses the children's samples.
          let lo = Infinity, hi = -Infinity, err = 0;
          for (let c = 0; c < 4; c++) {
            const child = nodeIndex(level + 1, ix * 2 + (c & 1), iz * 2 + (c >> 1));
            lo = Math.min(lo, this.min[child]!);
            hi = Math.max(hi, this.max[child]!);
            err = Math.max(err, this.error[child]!);
          }
          const step = span / PATCH_CELLS, half = step >> 1;
          let dev = 0;
          for (let j = sz; j <= sz + span; j += half) {
            const oddZ = (j - sz) % step !== 0;
            const j0 = oddZ ? j - half : j, j1 = oddZ ? j + half : j;
            for (let i = sx; i <= sx + span; i += half) {
              const oddX = (i - sx) % step !== 0;
              if (!oddX && !oddZ) continue;
              const i0 = oddX ? i - half : i, i1 = oddX ? i + half : i;
              const coarse = (d[j0 * n + i0]! + d[j0 * n + i1]! + d[j1 * n + i0]! + d[j1 * n + i1]!) * 0.25;
              const e = Math.abs(d[j * n + i]! - coarse);
              if (e > dev) dev = e;
            }
          }
          this.min[id] = lo;
          this.max[id] = hi;
          this.error[id] = err + dev / HEIGHT_MAX;
        }
      }
    }
  }
}

/** How a view sees the terrain, in its local space (`PatchSelection.select`). */
export interface TerrainView {
  /** The eye in local metres. */
  readonly eye: ArrayLike<number>;
  /** Pixels a metre covers at distance 1 (perspective: the view's height in pixels over 2·tan(fovY/2)), or at any distance (orthographic). */
  readonly pixelsPerMetre: number;
  readonly orthographic: boolean;
  /** Split while a node's error is more than this many pixels. */
  readonly threshold: number;
  /** Six local frustum planes (a, b, c, d; inside where ax + by + cz + d ≥ 0) to leave patches out by, or null. */
  readonly planes: ArrayLike<number> | null;
}

/** No neighbour level at this place along an edge (`TileEdges`): no tile there, or one that isn't drawing. */
export const NO_EDGE = 255;

/** Sides of a tile, for `TileEdges` and `PatchSelection.edgeLevels`. */
export const TileSide = { NegX: 0, PosX: 1, NegZ: 2, PosZ: 3 } as const;
export type TileSide = (typeof TileSide)[keyof typeof TileSide];

/**
 * The levels of the patches across each edge of a tile (ADR 0786 §1.9), per finest cell along it (`2^depth` entries:
 * along z for the x sides, along x for the z sides), `NO_EDGE` where there is none; a side with no neighbour is null.
 * Neighbours must have the same depth.
 */
export interface TileEdges {
  readonly sides: readonly [Uint8Array | null, Uint8Array | null, Uint8Array | null, Uint8Array | null];
}

/** The terrain's shape for selection: its tree, extent and height range in local metres. */
export interface TerrainShape {
  readonly tree: TerrainTree;
  readonly sizeX: number;
  readonly sizeZ: number;
  readonly height: number;
}

/** @internal The patches a view draws, reused from one selection to the next. */
export class PatchSelection {
  /** How many patches the last selection chose. Patch `p`'s fields are entry `p` of each array. */
  count = 0;
  /** Its node's level and position in nodes of that level. */
  readonly level: Uint8Array;
  readonly ix: Int32Array;
  readonly iz: Int32Array;
  /** Its stitch mask (`STITCH_*`): the sides meeting a neighbour twice as coarse. */
  readonly stitch: Uint8Array;
  /** Its node's lowest and highest sample, 0–1 of the height range (its box, for what culls or caches by patch). */
  readonly low: Float32Array;
  readonly high: Float32Array;
  /** Patches chosen before culling, and how many a balance split (diagnostics). */
  chosen = 0;
  balanced = 0;

  private readonly stack: Int32Array;
  private readonly leaves: Int32Array;
  private readonly grid: Uint8Array;
  private readonly side: number;

  constructor(readonly tree: TerrainTree) {
    const most = 1 << (2 * tree.depth);
    this.level = new Uint8Array(most);
    this.ix = new Int32Array(most);
    this.iz = new Int32Array(most);
    this.stitch = new Uint8Array(most);
    this.low = new Float32Array(most);
    this.high = new Float32Array(most);
    this.stack = new Int32Array(4 * tree.depth + 4).fill(0);
    this.leaves = new Int32Array(most * 3);
    this.side = 1 << tree.depth;
    this.grid = new Uint8Array(this.side * this.side);
  }

  /** Choose `shape`'s patches for `view`; `edges`: the neighbouring tiles' levels along its edges, to match them. */
  select(shape: TerrainShape, view: TerrainView, edges: TileEdges | null = null): void {
    const { tree, sizeX, sizeZ, height } = shape;
    const D = tree.depth, side = this.side;
    const cellX = sizeX / tree.cells, cellZ = sizeZ / tree.cells;
    const ex = view.eye[0]!, ey = view.eye[1]!, ez = view.eye[2]!;
    const threshold = Math.max(view.threshold, 1e-6);
    // 1. Split by screen-space error, depth first. Leaves are stored as (level, packed position).
    let leaves = 0;
    const stack = this.stack;
    let top = 0;
    stack[top++] = 0; // level 0, (0, 0)
    while (top > 0) {
      const packed = stack[--top]!;
      const level = packed & 0xff, ix = (packed >>> 8) & 0xfff, iz = packed >>> 20;
      const id = nodeIndex(level, ix, iz);
      let split = false;
      if (level < D) {
        const span = tree.cells >> level;
        const x0 = ix * span * cellX, x1 = x0 + span * cellX, z0 = iz * span * cellZ, z1 = z0 + span * cellZ;
        const y0 = tree.min[id]! * height, y1 = tree.max[id]! * height;
        const dx = ex < x0 ? x0 - ex : ex > x1 ? ex - x1 : 0;
        const dy = ey < y0 ? y0 - ey : ey > y1 ? ey - y1 : 0;
        const dz = ez < z0 ? z0 - ez : ez > z1 ? ez - z1 : 0;
        const dist = Math.hypot(dx, dy, dz);
        const pixels = (tree.error[id]! * height * view.pixelsPerMetre) / (view.orthographic ? 1 : Math.max(dist, 1e-3));
        split = pixels > threshold;
      }
      if (split) {
        for (let c = 3; c >= 0; c--) stack[top++] = (level + 1) | ((ix * 2 + (c & 1)) << 8) | ((iz * 2 + (c >> 1)) << 20);
      } else {
        this.leaves[leaves] = packed;
        leaves++;
      }
    }
    this.chosen = leaves;
    // 2. Each finest cell holds the level of the leaf over it.
    for (let l = 0; l < leaves; l++) this.fill(this.leaves[l]!);
    // 3. Balance: a leaf beside a cell two or more levels finer splits, until none does; across a tile's edge, the
    //    neighbour's levels count as cells beside it.
    const nx = edges?.sides[TileSide.NegX] ?? null, px = edges?.sides[TileSide.PosX] ?? null;
    const nz = edges?.sides[TileSide.NegZ] ?? null, pz = edges?.sides[TileSide.PosZ] ?? null;
    let balanced = 0;
    for (let changed = true; changed; ) {
      changed = false;
      const end = leaves;
      for (let l = 0; l < end; l++) {
        const packed = this.leaves[l]!;
        if (packed < 0) continue;
        const level = packed & 0xff, ix = (packed >>> 8) & 0xfff, iz = packed >>> 20;
        if (level >= D) continue;
        const cs = side >> level, cx0 = ix * cs, cz0 = iz * cs;
        let finest = 0;
        for (let k = 0; k < cs && finest <= level + 1; k++) {
          if (cx0 > 0) finest = Math.max(finest, this.grid[(cz0 + k) * side + cx0 - 1]!);
          if (cx0 + cs < side) finest = Math.max(finest, this.grid[(cz0 + k) * side + cx0 + cs]!);
          if (cz0 > 0) finest = Math.max(finest, this.grid[(cz0 - 1) * side + cx0 + k]!);
          if (cz0 + cs < side) finest = Math.max(finest, this.grid[(cz0 + cs) * side + cx0 + k]!);
          if (cx0 === 0 && nx) finest = Math.max(finest, edgeLevel(nx[cz0 + k]!));
          if (cx0 + cs === side && px) finest = Math.max(finest, edgeLevel(px[cz0 + k]!));
          if (cz0 === 0 && nz) finest = Math.max(finest, edgeLevel(nz[cx0 + k]!));
          if (cz0 + cs === side && pz) finest = Math.max(finest, edgeLevel(pz[cx0 + k]!));
        }
        if (finest <= level + 1) continue;
        this.leaves[l] = -1;
        for (let c = 0; c < 4; c++) {
          const child = (level + 1) | ((ix * 2 + (c & 1)) << 8) | ((iz * 2 + (c >> 1)) << 20);
          this.leaves[leaves++] = child;
          this.fill(child);
        }
        balanced++;
        changed = true;
      }
    }
    this.balanced = balanced;
    // 4. Stitch masks and frustum culling.
    const planes = view.planes;
    let count = 0;
    for (let l = 0; l < leaves; l++) {
      const packed = this.leaves[l]!;
      if (packed < 0) continue;
      const level = packed & 0xff, ix = (packed >>> 8) & 0xfff, iz = packed >>> 20;
      const cs = side >> level, cx0 = ix * cs, cz0 = iz * cs, mid = cs >> 1;
      let mask = 0;
      if (cx0 > 0 && this.grid[(cz0 + mid) * side + cx0 - 1]! < level) mask |= STITCH_NEG_X;
      if (cx0 + cs < side && this.grid[(cz0 + mid) * side + cx0 + cs]! < level) mask |= STITCH_POS_X;
      if (cz0 > 0 && this.grid[(cz0 - 1) * side + cx0 + mid]! < level) mask |= STITCH_NEG_Z;
      if (cz0 + cs < side && this.grid[(cz0 + cs) * side + cx0 + mid]! < level) mask |= STITCH_POS_Z;
      if (cx0 === 0 && nx && nx[cz0 + mid]! < level) mask |= STITCH_NEG_X;
      if (cx0 + cs === side && px && px[cz0 + mid]! < level) mask |= STITCH_POS_X;
      if (cz0 === 0 && nz && nz[cx0 + mid]! < level) mask |= STITCH_NEG_Z;
      if (cz0 + cs === side && pz && pz[cx0 + mid]! < level) mask |= STITCH_POS_Z;
      const id = nodeIndex(level, ix, iz);
      if (planes) {
        const span = tree.cells >> level;
        const x0 = ix * span * cellX, x1 = x0 + span * cellX, z0 = iz * span * cellZ, z1 = z0 + span * cellZ;
        if (!boxInFrustum(planes, x0, tree.min[id]! * height, z0, x1, tree.max[id]! * height, z1)) continue;
      }
      this.level[count] = level;
      this.ix[count] = ix;
      this.iz[count] = iz;
      this.stitch[count] = mask;
      this.low[count] = tree.min[id]!;
      this.high[count] = tree.max[id]!;
      count++;
    }
    this.count = count;
  }

  /**
   * The last selection's levels along one edge (`TileSide`) into `out` (`2^depth` entries, one per finest cell along it):
   * what a neighbouring tile's `TileEdges` holds for the side it shares. Returns whether any entry changed.
   */
  edgeLevels(edge: TileSide, out: Uint8Array): boolean {
    const side = this.side, grid = this.grid;
    let changed = false;
    for (let k = 0; k < side; k++) {
      const at = edge === TileSide.NegX ? k * side : edge === TileSide.PosX ? k * side + side - 1 : edge === TileSide.NegZ ? k : (side - 1) * side + k;
      const level = grid[at]!;
      if (out[k] !== level) {
        out[k] = level;
        changed = true;
      }
    }
    return changed;
  }

  /** Set the finest cells under leaf `packed` to its level. */
  private fill(packed: number): void {
    const level = packed & 0xff, ix = (packed >>> 8) & 0xfff, iz = packed >>> 20;
    const side = this.side, cs = side >> level;
    for (let z = iz * cs; z < (iz + 1) * cs; z++) this.grid.fill(level, z * side + ix * cs, z * side + (ix + 1) * cs);
  }
}

/** A neighbour's level at a place along an edge, as balance reads it (none: no constraint). */
const edgeLevel = (level: number): number => (level === NO_EDGE ? 0 : level);

/** Whether a box is at least partly inside six planes (its corner furthest along each plane's normal is inside every one). */
export function boxInFrustum(planes: ArrayLike<number>, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  for (let p = 0; p < 6; p++) {
    const a = planes[p * 4]!, b = planes[p * 4 + 1]!, c = planes[p * 4 + 2]!, d = planes[p * 4 + 3]!;
    if (a * (a >= 0 ? x1 : x0) + b * (b >= 0 ? y1 : y0) + c * (c >= 0 ? z1 : z0) + d < 0) return false;
  }
  return true;
}

/**
 * World frustum planes into the terrain's local space (`out`, 24 numbers): a plane p (inside where p · (x, 1) ≥ 0)
 * becomes Mᵀ p for a column-major local-to-world matrix M at `offset`.
 */
export function planesToLocal(planes: ArrayLike<number>, m: ArrayLike<number>, offset: number, out: Float64Array | Float32Array): typeof out {
  for (let p = 0; p < 6; p++) {
    const a = planes[p * 4]!, b = planes[p * 4 + 1]!, c = planes[p * 4 + 2]!, d = planes[p * 4 + 3]!;
    for (let col = 0; col < 4; col++) {
      const o = offset + col * 4;
      out[p * 4 + col] = m[o]! * a + m[o + 1]! * b + m[o + 2]! * c + m[o + 3]! * d;
    }
  }
  return out;
}
