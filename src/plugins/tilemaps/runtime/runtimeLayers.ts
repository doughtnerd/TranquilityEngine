/**
 * A Tilemap's decoded layers (ADR 0103, 0392, 0556): the `layers` scene data turned into typed chunk arrays and palette
 * maps, and back, with the version numbers the renderer and colliders rebuild by. Knows nothing of nodes or Worlds;
 * the Tilemap component owns one list of these.
 */
import { CHUNK_CELLS, chunkCellX, chunkCellY, chunkIsEmpty, decodeChunk, encodeLayerCells, migrateLayer, newLayer, parseChunkKey, type TilemapLayerData } from "./format";
import { warnOnce } from "./loadedTilesets";
import type { Tileset } from "./tileset";

/** @internal A decoded chunk. `version` goes up on every change, so the renderer and colliders know what to rebuild. */
export interface RuntimeChunk {
  cx: number;
  cy: number;
  cells: Int32Array;
  version: number;
}

/** @internal A decoded layer. */
export interface RuntimeLayer {
  meta: TilemapLayerData;
  /** The cells' tile numbers (`RuntimeChunk.cells`), not tileset ids: `palette` names each one's tile (ADR 0392). */
  chunks: Map<string, RuntimeChunk>;
  /** Goes up whenever any chunk is added, removed or changed. */
  version: number;
  /** Tile number → tile uuid. */
  palette: Map<number, string>;
  /** Tile uuid → tile number. */
  numbers: Map<string, number>;
  /** The number the next new palette entry gets. */
  nextNumber: number;
  /** Tile number → tileset id (0: no such tile), for the tileset `resolvedFor`. */
  resolved: Map<number, number>;
  resolvedFor: Tileset | null | undefined;
}

let nextVersion = 1;

/** A version number no chunk, layer or Tilemap has had yet (one counter for all, so any two compare). */
export function newVersion(): number {
  return nextVersion++;
}

function runtimeLayer(meta: TilemapLayerData, version: number): RuntimeLayer {
  const palette = new Map<number, string>();
  const numbers = new Map<string, number>();
  let nextNumber = 1;
  for (const [k, uuid] of Object.entries(meta.palette)) {
    const n = Number(k);
    palette.set(n, uuid);
    if (!numbers.has(uuid)) numbers.set(uuid, n);
    nextNumber = Math.max(nextNumber, n + 1);
  }
  return { meta, chunks: new Map(), version, palette, numbers, nextNumber, resolved: new Map(), resolvedFor: undefined };
}

/**
 * Decode `raw` (a `layers` field) against the layers decoded before (`old`, matched by index): a chunk whose cells are
 * unchanged keeps its object and version, a layer keeps its version unless its cells or offset changed. `where(i)`
 * names layer i in warnings. `changed` is whether the list differs from `old` at all.
 */
export function decodeLayers(raw: unknown, old: readonly RuntimeLayer[], where: (i: number) => string): { layers: RuntimeLayer[]; changed: boolean } {
  const list = Array.isArray(raw) ? raw : [];
  const layers: RuntimeLayer[] = [];
  list.forEach((r, i) => {
    let meta: TilemapLayerData;
    try {
      meta = migrateLayer(r, where(i));
    } catch (err) {
      warnOnce(`layer|${(err as Error).message}`, (err as Error).message);
      meta = newLayer(`Layer ${i}`);
    }
    const prev = old[i];
    const layer = runtimeLayer(meta, prev?.version ?? newVersion());
    // The same numbers may name other tiles under another palette, so no chunk is kept then.
    const keep = !!prev && paletteAgrees(prev.palette, layer.palette);
    let changed = !keep;
    for (const [key, text] of Object.entries(meta.chunks)) {
      const [cx, cy] = parseChunkKey(key)!;
      const cells = decodeChunk(text);
      if (chunkIsEmpty(cells)) continue;
      const p = keep ? prev.chunks.get(key) : undefined;
      if (p && sameCells(p.cells, cells)) layer.chunks.set(key, p);
      else {
        layer.chunks.set(key, { cx, cy, cells, version: newVersion() });
        changed = true;
      }
    }
    if (prev) for (const key of prev.chunks.keys()) if (!layer.chunks.has(key)) changed = true;
    if (prev && !samePair(prev.meta.offset, meta.offset, 0)) changed = true; // collision follows the offset (ADR 0441)
    if (changed) layer.version = newVersion();
    meta.chunks = {}; // the runtime arrays hold the cells now
    meta.palette = {}; // and the runtime maps the palette
    layers.push(layer);
  });
  return { layers, changed: old.length !== layers.length || layers.some((l, i) => l !== old[i]) };
}

/** A layer's current cells as scene data: its meta, its cells as tile numbers and the palette entries they use. */
export function layerData(l: RuntimeLayer): TilemapLayerData {
  const chunks = new Map<string, Int32Array>();
  for (const [k, c] of l.chunks) chunks.set(k, c.cells);
  return { ...l.meta, ...encodeLayerCells(chunks, (n) => l.palette.get(n)) };
}

/**
 * The tileset id tile number `n` of a layer names in `ts`: through the palette to a uuid, then the tileset (0 if none),
 * cached per tileset. `gone(uuid)` hears of each number that names no tile of `ts` (uuid undefined: not in the palette).
 */
export function tileIdFor(l: RuntimeLayer, n: number, ts: Tileset | null, gone: (uuid: string | undefined) => void): number {
  if (l.resolvedFor !== ts) {
    l.resolved.clear();
    l.resolvedFor = ts;
  }
  let id = l.resolved.get(n);
  if (id === undefined) {
    const uuid = l.palette.get(n);
    const tile = uuid !== undefined ? ts?.tileByUuid(uuid) : undefined;
    id = tile?.id ?? 0;
    if (!tile && ts) gone(uuid);
    l.resolved.set(n, id);
  }
  return id;
}

/** The layer's tile number for the tile `uuid`, a new palette entry if it has none. */
export function paletteNumber(l: RuntimeLayer, uuid: string): number {
  let n = l.numbers.get(uuid);
  if (n === undefined) {
    n = l.nextNumber++;
    l.palette.set(n, uuid);
    l.numbers.set(uuid, n);
    l.resolved.delete(n);
  }
  return n;
}

/** Every cell of a layer holding something, as stored (tile numbers plus flip flags). */
export function* storedCells(l: RuntimeLayer): Generator<{ x: number; y: number; stored: number }> {
  for (const c of [...l.chunks.values()]) {
    for (let i = 0; i < CHUNK_CELLS; i++) {
      const v = c.cells[i];
      if (v) yield { x: chunkCellX(c.cx, i), y: chunkCellY(c.cy, i), stored: v };
    }
  }
}

/** ADR 0441: a layer's offset in local units ((0, 0) when unset or not finite). */
export function layerOffsetOf(l: RuntimeLayer): [number, number] {
  const o = l.meta.offset;
  return o && Number.isFinite(o[0]) && Number.isFinite(o[1]) ? [o[0], o[1]] : [0, 0];
}

/** A layer's offset as a key: layers with the same offset merge their shapes together. */
export function offsetKey(l: RuntimeLayer): string {
  const [x, y] = layerOffsetOf(l);
  return `${x},${y}`;
}

/** True if `prev` names every number of `next` the same tile (a saved palette is the runtime's, pruned to the used numbers). */
function paletteAgrees(prev: ReadonlyMap<number, string>, next: ReadonlyMap<number, string>): boolean {
  for (const [n, uuid] of next) if (prev.get(n) !== uuid) return false;
  return true;
}

function sameCells(a: Int32Array, b: Int32Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether two optional pairs are the same, an absent one reading as (`missing`, `missing`). */
function samePair(a: readonly [number, number] | undefined, b: readonly [number, number] | undefined, missing: number): boolean {
  return (a?.[0] ?? missing) === (b?.[0] ?? missing) && (a?.[1] ?? missing) === (b?.[1] ?? missing);
}
