/**
 * Terrain tiles (ADR 0786 §1.9, wave 4, T32): a world larger than one terrain asset is a grid of terrain assets, each
 * drawn by a `Terrain` node whose `tile` field is its grid key `[ix, iz]`, placed at `key × size` with the same size and
 * resolution as its neighbours (a multiple of the partition's cell size). Renderer-neutral.
 *
 * - **Grid keys** (`readTileKey`, `tileProblems`): a key is two whole numbers; the problems list says what keeps a set of
 *   tiles from meeting (a key used twice, a node not at its key's corner, sizes or resolutions that differ, a size that
 *   isn't a multiple of the cell size).
 * - **Edge levels** (`TileSet`): each frame every drawn tile chooses its patches alone, then the set resolves their
 *   edges: each tile chooses again with its neighbours' levels along the shared edges (`quadtree.ts`'s `TileEdges`, the
 *   per-frame table of tile edge levels), until no tile's edge changes. Selection only splits more when its neighbours
 *   are finer, so this settles (in at most the tree's depth rounds past the first); patches across an edge are then at
 *   most one level apart and the finer side stitches to the coarser, as inside one terrain. A side with no drawn
 *   neighbour (an unloaded tile, which the HLOD stands in for) has no constraint.
 * - **A collider per tile**: each tile's node carries its own `TerrainCollider` over its own heights (`Terrain`'s
 *   heightfield, in its node's space), so a tile's collider streams with the tile. `weldTileSeams` makes the samples two
 *   tiles share along an edge equal, so neither the surfaces nor the heightfields step at the seam.
 *
 * Nothing is allocated per frame once a tile's entry exists.
 */
import type { Heightmap } from "./heightmap";
import { NO_EDGE, TileSide, type PatchSelection, type TerrainShape, type TerrainView, type TileEdges } from "./quadtree";

/** A tile's grid key. */
export type TileKey = readonly [ix: number, iz: number];

/** |ix| and |iz| stay below this (keys pack into one small integer, which V8 keeps unboxed: no allocation a lookup). */
export const TILE_KEY_LIMIT = 1 << 14;

/** Whether a `Terrain.tile` value is a key: two whole numbers within the limit (empty: not a tile). Allocates nothing. */
export function isTileKey(raw: unknown): raw is TileKey {
  if (!Array.isArray(raw) || raw.length !== 2) return false;
  const ix = raw[0] as unknown, iz = raw[1] as unknown;
  return Number.isInteger(ix) && Number.isInteger(iz) && Math.abs(ix as number) < TILE_KEY_LIMIT && Math.abs(iz as number) < TILE_KEY_LIMIT;
}

/** A `Terrain.tile` value as a key (a copy), or null when it names none. */
export function readTileKey(raw: unknown): TileKey | null {
  return isTileKey(raw) ? [raw[0], raw[1]] : null;
}

/** A key packed into one number (no strings per frame). */
export const packTileKey = (ix: number, iz: number): number => (ix + TILE_KEY_LIMIT) * (TILE_KEY_LIMIT * 2) + (iz + TILE_KEY_LIMIT);

/** One tile as `tileProblems` checks it: its key, its asset's size and resolution, and its node's position. */
export interface TileFacts {
  readonly name: string;
  readonly key: TileKey;
  readonly size: readonly [number, number];
  readonly resolution: number;
  readonly position: readonly [number, number, number];
}

/**
 * What keeps a set of tiles from meeting edge to edge: a key used twice, a node not at its key's corner (`key × size`,
 * within a millimetre), a size or resolution unlike the first tile's, a size that isn't a whole number of partition cells
 * (`cellSize`; null: no partition). Empty when they tile.
 */
export function tileProblems(tiles: readonly TileFacts[], cellSize: number | null): string[] {
  const problems: string[] = [];
  const seen = new Map<number, string>();
  const first = tiles[0];
  for (const t of tiles) {
    const packed = packTileKey(t.key[0], t.key[1]);
    const other = seen.get(packed);
    if (other !== undefined) problems.push(`terrain tiles "${other}" and "${t.name}" both have tile [${t.key[0]}, ${t.key[1]}]`);
    else seen.set(packed, t.name);
    const x = t.key[0] * t.size[0], z = t.key[1] * t.size[1];
    if (Math.abs(t.position[0] - x) > 1e-3 || Math.abs(t.position[2] - z) > 1e-3) problems.push(`terrain tile "${t.name}" [${t.key[0]}, ${t.key[1]}] is at (${t.position[0]}, ${t.position[2]}), not at its corner (${x}, ${z})`);
    if (first && t !== first && (t.size[0] !== first.size[0] || t.size[1] !== first.size[1])) problems.push(`terrain tile "${t.name}" is ${t.size[0]} × ${t.size[1]} m, unlike "${first.name}" (${first.size[0]} × ${first.size[1]} m): tiles must be the same size`);
    if (first && t !== first && t.resolution !== first.resolution) problems.push(`terrain tile "${t.name}" has ${t.resolution} samples a side, unlike "${first.name}" (${first.resolution}): their edges can't match`);
    if (cellSize !== null && cellSize > 0) {
      for (const s of t.size) if (Math.abs(s / cellSize - Math.round(s / cellSize)) > 1e-6 || s < cellSize) problems.push(`terrain tile "${t.name}" is ${t.size[0]} × ${t.size[1]} m: a tile is a whole number of ${cellSize} m partition cells a side`);
    }
  }
  return problems;
}

/**
 * Make the samples tiles `a` and `b` share along an edge equal, `b` being `a`'s neighbour on `side` of `a` (`TileSide`;
 * `b` at `a`'s key + 1 along x for `PosX`): their mean (`keep` "both", for two tiles made apart, such as imports), or
 * `a`'s (`keep` "a", when only `a` was edited: a brush stroke along the seam then moves both edges the whole way). Both
 * must have the same resolution. Returns how many samples differed. The editor runs it whenever it writes a tile's
 * heights (`terrainEditing.ts`'s `weldTerrainTile`), so the heightfields and the drawn edges agree.
 */
export function weldTileSeams(a: Heightmap, b: Heightmap, side: TileSide, keep: "both" | "a" = "both"): number {
  if (a.resolution !== b.resolution) throw new Error(`terrain tiles of ${a.resolution} and ${b.resolution} samples a side can't be welded`);
  const n = a.resolution, last = n - 1;
  let changed = 0;
  for (let k = 0; k < n; k++) {
    let ia: number, ib: number;
    if (side === TileSide.PosX) (ia = k * n + last), (ib = k * n);
    else if (side === TileSide.NegX) (ia = k * n), (ib = k * n + last);
    else if (side === TileSide.PosZ) (ia = last * n + k), (ib = k);
    else (ia = k), (ib = last * n + k);
    const ha = a.data[ia]!, hb = b.data[ib]!;
    if (ha === hb) continue;
    const welded = keep === "a" ? ha : Math.round((ha + hb) / 2);
    a.data[ia] = welded;
    b.data[ib] = welded;
    changed++;
  }
  return changed;
}

/** One tile's entry in a `TileSet`: its selection, what it selects with, and its edge tables. */
interface TileEntry {
  ix: number;
  iz: number;
  frame: number;
  selection: PatchSelection;
  shape: TerrainShape;
  /** A copy of the view it was placed with (the caller's view object is reused across terrains). */
  readonly view: { eye: Float64Array; pixelsPerMetre: number; orthographic: boolean; threshold: number; planes: Float64Array | null };
  readonly planes: Float64Array;
  /** Its own levels along each side, as its neighbours read them (`TileSide` order). */
  own: Uint8Array[];
  /** The neighbours' levels it selects with. */
  readonly edges: { sides: [Uint8Array | null, Uint8Array | null, Uint8Array | null, Uint8Array | null] };
}

/** Rounds `resolve` runs past the first at most, whatever the depth (a guard; selection settles within the depth). */
const MAX_ROUNDS = 16;

/** The tiles drawn this frame and their edge levels (ADR 0786 §1.9's per-frame table). */
export class TileSet {
  private readonly tiles = new Map<number, TileEntry>();
  /** The tiles placed this frame: the first `placed` entries (the array keeps its length, so it never reallocates). */
  private readonly list: TileEntry[] = [];
  private placed = 0;
  private frame = 0;
  /** Tiles placed last frame, rounds the last `resolve` took, and neighbours skipped for another depth. */
  readonly stats = { tiles: 0, rounds: 0, mismatched: 0 };

  /** Start a frame: tiles not placed again before `resolve` are left out of it. */
  begin(): void {
    this.frame++;
    this.placed = 0;
  }

  /**
   * Place a tile drawn this frame: `selection` has already chosen for `view` alone. The view is copied, so the caller
   * may reuse its object for the next terrain.
   */
  place(ix: number, iz: number, selection: PatchSelection, shape: TerrainShape, view: TerrainView): void {
    const packed = packTileKey(ix, iz);
    let e = this.tiles.get(packed);
    const side = 1 << selection.tree.depth;
    if (!e || e.own[0]!.length !== side) {
      const planes = new Float64Array(24);
      e = {
        ix,
        iz,
        frame: 0,
        selection,
        shape,
        view: { eye: new Float64Array(3), pixelsPerMetre: 1, orthographic: false, threshold: 1, planes: null },
        planes,
        own: [0, 1, 2, 3].map(() => new Uint8Array(side).fill(NO_EDGE)),
        edges: { sides: [null, null, null, null] },
      };
      this.tiles.set(packed, e);
    }
    e.frame = this.frame;
    e.selection = selection;
    e.shape = shape;
    const v = e.view;
    v.eye[0] = view.eye[0]!;
    v.eye[1] = view.eye[1]!;
    v.eye[2] = view.eye[2]!;
    v.pixelsPerMetre = view.pixelsPerMetre;
    v.orthographic = view.orthographic;
    v.threshold = view.threshold;
    if (view.planes) {
      for (let k = 0; k < 24; k++) e.planes[k] = view.planes[k]!;
      v.planes = e.planes;
    } else v.planes = null;
    for (let s = 0; s < 4; s++) selection.edgeLevels(s as TileSide, e.own[s]!);
    if (this.placed < this.list.length) this.list[this.placed] = e;
    else this.list.push(e);
    this.placed++;
  }

  /** Match every placed tile's edges to its neighbours' (their selections are chosen again as needed). */
  resolve(): void {
    const list = this.list, placed = this.placed;
    this.stats.tiles = placed;
    this.stats.mismatched = 0;
    // Each tile's neighbours this frame: their own-level tables, or null.
    for (let i = 0; i < placed; i++) {
      const e = list[i]!, sides = e.edges.sides;
      sides[TileSide.NegX] = this.neighbour(e, e.ix - 1, e.iz, TileSide.PosX);
      sides[TileSide.PosX] = this.neighbour(e, e.ix + 1, e.iz, TileSide.NegX);
      sides[TileSide.NegZ] = this.neighbour(e, e.ix, e.iz - 1, TileSide.PosZ);
      sides[TileSide.PosZ] = this.neighbour(e, e.ix, e.iz + 1, TileSide.NegZ);
    }
    let rounds = 0;
    for (let changed = true; changed && rounds < MAX_ROUNDS; rounds++) {
      changed = false;
      for (let i = 0; i < placed; i++) {
        const e = list[i]!;
        const s = e.edges.sides;
        if (!s[0] && !s[1] && !s[2] && !s[3]) continue;
        e.selection.select(e.shape, e.view, e.edges);
        for (let k = 0; k < 4; k++) if (e.selection.edgeLevels(k as TileSide, e.own[k]!)) changed = true;
      }
    }
    this.stats.rounds = rounds;
    // Forget tiles that weren't drawn this frame (no closures: a plain walk over the map).
    if (this.tiles.size > placed) for (const [packed, e] of this.tiles) if (e.frame !== this.frame) this.tiles.delete(packed);
  }

  /** The own-level table of the tile at (ix, iz) on `side`, when it was placed this frame with the same depth as `e`. */
  private neighbour(e: TileEntry, ix: number, iz: number, side: TileSide): Uint8Array | null {
    if (Math.abs(ix) >= TILE_KEY_LIMIT || Math.abs(iz) >= TILE_KEY_LIMIT) return null;
    const n = this.tiles.get(packTileKey(ix, iz));
    if (!n || n.frame !== this.frame) return null;
    if (n.own[side]!.length !== e.own[side]!.length) {
      this.stats.mismatched++;
      return null;
    }
    return n.own[side]!;
  }
}
