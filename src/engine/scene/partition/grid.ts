/**
 * The partition grid's maths (ADR 0786 §1.1, §1.5): cell keys, the loose hierarchical grid's levels, which cell a
 * node's bounds go to, the cells within a range of a source (by grid arithmetic, no search) and the hysteresis
 * distances. Pure and allocation-free (range queries visit through a caller's visitor object). Renderer-free.
 * Internal: not public API.
 *
 * Loose hierarchical grid (Unreal's World Partition, read from its documentation, not its source): level k's cells are
 * `cellSize × 2^k`; a node goes to the cell holding its bounds' centre at the lowest level where its bounds fit the
 * cell's loose box (the cell's square grown by half a cell on each side), so content may extend half a cell past its
 * square. A cell's loose box is what range queries measure to.
 *
 * Keys pack the level (3 bits), x and z (18 bits each, offset) and y (14 bits; 0 in 2D partitions) into one integer
 * below 2^53.
 */
import { MAX_LEVELS, type Bounds6, type CellKey, type PartitionSettings } from "./types";

const XZ_BITS = 2 ** 18;
const XZ_HALF = 2 ** 17;
const Y_BITS = 2 ** 14;
const Y_HALF = 2 ** 13;

/** The packed key of cell `(x, y, z)` at `level` (y is 0 in a 2D partition). Throws outside the grid's reach. */
export function cellKey(level: number, x: number, y: number, z: number): CellKey {
  if (level < 0 || level >= MAX_LEVELS || x < -XZ_HALF || x >= XZ_HALF || z < -XZ_HALF || z >= XZ_HALF || y < -Y_HALF || y >= Y_HALF) {
    throw new RangeError(`partition grid: cell ${level},${x},${y},${z} is outside the grid`);
  }
  return ((level * XZ_BITS + (x + XZ_HALF)) * Y_BITS + (y + Y_HALF)) * XZ_BITS + (z + XZ_HALF);
}

/** A key's level. */
export const cellLevel = (key: CellKey): number => Math.floor(key / (XZ_BITS * Y_BITS * XZ_BITS));
/** A key's x. */
export const cellX = (key: CellKey): number => (Math.floor(key / (Y_BITS * XZ_BITS)) % XZ_BITS) - XZ_HALF;
/** A key's y. */
export const cellY = (key: CellKey): number => (Math.floor(key / XZ_BITS) % Y_BITS) - Y_HALF;
/** A key's z. */
export const cellZ = (key: CellKey): number => (key % XZ_BITS) - XZ_HALF;

/** `"L,x,z"` (2D) or `"L,x,y,z"` (3D), as `partition.json` writes keys. */
export function cellKeyText(key: CellKey, is2D: boolean): string {
  return is2D ? `${cellLevel(key)},${cellX(key)},${cellZ(key)}` : `${cellLevel(key)},${cellX(key)},${cellY(key)},${cellZ(key)}`;
}

/** The key of `"L,x,z"` or `"L,x,y,z"`. Throws on anything else. */
export function parseCellKey(text: string): CellKey {
  const parts = text.split(",");
  if ((parts.length !== 3 && parts.length !== 4) || parts.some((p) => !/^-?\d+$/.test(p))) throw new Error(`partition grid: "${text}" is not a cell key`);
  const n = parts.map(Number);
  return parts.length === 3 ? cellKey(n[0]!, n[1]!, 0, n[2]!) : cellKey(n[0]!, n[1]!, n[2]!, n[3]!);
}

/** The edge of a cell at `level`, metres. */
export const levelCellSize = (settings: PartitionSettings, level: number): number => settings.cellSize * 2 ** level;

/** The key of the cell holding point `(x, y, z)` at `level`. */
export function cellAt(settings: PartitionSettings, level: number, x: number, y: number, z: number): CellKey {
  const size = levelCellSize(settings, level);
  return cellKey(level, Math.floor(x / size), settings.is2D ? 0 : Math.floor(y / size), Math.floor(z / size));
}

/** A cell's square (cube in 3D; in 2D its y spans everything), written as min x, y, z, max x, y, z into `out`. */
export function cellSquare(settings: PartitionSettings, key: CellKey, out: Float64Array): Float64Array {
  const size = levelCellSize(settings, cellLevel(key));
  const x = cellX(key) * size, z = cellZ(key) * size;
  out[0] = x;
  out[2] = z;
  out[3] = x + size;
  out[5] = z + size;
  if (settings.is2D) {
    out[1] = -Infinity;
    out[4] = Infinity;
  } else {
    out[1] = cellY(key) * size;
    out[4] = out[1] + size;
  }
  return out;
}

/** A cell's loose box: its square grown by half a cell on every side (y unbounded in 2D). */
export function cellLooseBox(settings: PartitionSettings, key: CellKey, out: Float64Array): Float64Array {
  cellSquare(settings, key, out);
  const half = levelCellSize(settings, cellLevel(key)) / 2;
  out[0] -= half;
  out[2] -= half;
  out[3] += half;
  out[5] += half;
  if (!settings.is2D) {
    out[1] -= half;
    out[4] += half;
  }
  return out;
}

/** Distance from a point to a cell's loose box (0 inside); horizontal only in 2D. */
export function distanceToCell(settings: PartitionSettings, key: CellKey, x: number, y: number, z: number): number {
  const size = levelCellSize(settings, cellLevel(key));
  const half = size / 2;
  const dx = axisGap(x, cellX(key) * size - half, (cellX(key) + 1) * size + half);
  const dz = axisGap(z, cellZ(key) * size - half, (cellZ(key) + 1) * size + half);
  const dy = settings.is2D ? 0 : axisGap(y, cellY(key) * size - half, (cellY(key) + 1) * size + half);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

const axisGap = (v: number, lo: number, hi: number): number => (v < lo ? lo - v : v > hi ? v - hi : 0);

/** Where a node's bounds go (§1.1): the cell's key, and whether they are too large even for the top level. */
export interface CellAssignment {
  key: CellKey;
  tooLarge: boolean;
}

/**
 * The cell for bounds `b`: the cell holding their centre at the lowest level whose loose box holds them (their extent
 * at most the level's cell size on each axis; x and z only in 2D). Bounds too large for the top level go to it and
 * are reported (`tooLarge`, a build problem).
 */
export function assignCell(settings: PartitionSettings, b: Bounds6, out: CellAssignment): CellAssignment {
  const extent = Math.max(b[3] - b[0], b[5] - b[2], settings.is2D ? 0 : b[4] - b[1]);
  const top = Math.max(1, Math.min(settings.levels, MAX_LEVELS)) - 1;
  let level = 0;
  while (level < top && extent > levelCellSize(settings, level)) level++;
  out.tooLarge = extent > levelCellSize(settings, level);
  out.key = cellAt(settings, level, (b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
  return out;
}

/** Bounds that cover several nodes (a group goes as one, §1.1): the union of `a` and `b`. */
export function unionBounds(a: Bounds6, b: Bounds6): Bounds6 {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])];
}

/**
 * What a range query calls for each cell in range: its level and grid coordinates (small integers, so no number is
 * boxed on the way; `cellKey` packs them when a caller needs the key) and its distance to the loose box.
 */
export interface CellVisitor {
  visit(level: number, x: number, y: number, z: number, distance: number): void;
}

/**
 * Visits every cell at `level` whose loose box is within `range` of point `(x, y, z)` (§1.5 step 1), by grid
 * arithmetic: the cells whose squares overlap the range's square, then the true distance. Allocates nothing.
 */
export function cellsInRange(settings: PartitionSettings, level: number, x: number, y: number, z: number, range: number, visitor: CellVisitor): void {
  const size = levelCellSize(settings, level);
  const reach = range + size / 2;
  const x0 = Math.floor((x - reach) / size), x1 = Math.floor((x + reach) / size);
  const z0 = Math.floor((z - reach) / size), z1 = Math.floor((z + reach) / size);
  const y0 = settings.is2D ? 0 : Math.floor((y - reach) / size), y1 = settings.is2D ? 0 : Math.floor((y + reach) / size);
  for (let cx = x0; cx <= x1; cx++) {
    for (let cy = y0; cy <= y1; cy++) {
      for (let cz = z0; cz <= z1; cz++) {
        const dx = axisGap(x, cx * size - size / 2, (cx + 1) * size + size / 2);
        const dz = axisGap(z, cz * size - size / 2, (cz + 1) * size + size / 2);
        const dy = settings.is2D ? 0 : axisGap(y, cy * size - size / 2, (cy + 1) * size + size / 2);
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d <= range) visitor.visit(level, cx, cy, cz, d);
      }
    }
  }
}

/**
 * The cells at `level` whose squares a range query's square overlaps (`cellsInRange`'s candidates): their x, y and z
 * spans, inclusive, as `[x0, x1, y0, y1, z0, z1]` in `out`. For a hot loop that must not pass a distance through a call
 * (a double argument is boxed when the call isn't inlined): it walks the span and measures each cell itself.
 */
export function cellSpan(settings: PartitionSettings, level: number, x: number, y: number, z: number, range: number, out: Int32Array): Int32Array {
  const size = levelCellSize(settings, level);
  const reach = range + size / 2;
  out[0] = Math.floor((x - reach) / size);
  out[1] = Math.floor((x + reach) / size);
  out[2] = settings.is2D ? 0 : Math.floor((y - reach) / size);
  out[3] = settings.is2D ? 0 : Math.floor((y + reach) / size);
  out[4] = Math.floor((z - reach) / size);
  out[5] = Math.floor((z + reach) / size);
  return out;
}

/** The hysteresis distances (§1.5 step 2): a cell unloads past `unload` and deactivates past `deactivate`. */
export interface Hysteresis {
  readonly unload: number;
  readonly deactivate: number;
}

/** `loadRange + cellSize / 2` and `activateRange + cellSize / 4` (level-0 cell size). */
export function hysteresis(settings: PartitionSettings): Hysteresis {
  return { unload: settings.loadRange + settings.cellSize / 2, deactivate: settings.activateRange + settings.cellSize / 4 };
}
