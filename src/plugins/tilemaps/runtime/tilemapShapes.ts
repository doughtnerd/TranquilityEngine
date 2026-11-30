/**
 * A Tilemap's 2D collision and shadow shapes (ADR 0105, 0136, 0439, 0441, 0444, 0556): its tiles' shapes merged per
 * chunk and per layer offset, the whole-cell voxels colliders keep, and the signatures that say when either changed,
 * each result cached until its signature moves. Reads the map through `TilemapShapeView`, never the component.
 */
import type { CollisionCellChunk2D, CollisionCellGroup2D, CollisionCells2D, CollisionShapeOptions2D, CollisionShapes2D, ShapeMerge2D } from "../../../engine/physics/shapeSource2D";
import type { ShadowShapes2D } from "../../../engine/render/shadowShapeSource2D";
import type { TileShapes } from "./collision";
import { CHUNK_CELLS, CHUNK_SIZE, cellValue, flagsOf, tileIdOf } from "./format";
import type { TileGrid } from "./grids";
import { tilesetToken } from "./loadedTilesets";
import { layerOffsetOf, offsetKey, type RuntimeLayer } from "./runtimeLayers";
import type { TileCollision, TileDef, Tileset } from "./tileset";
import { TileShapeCache, type ShapeLayer } from "./tileShapeCache";

/** What the shapes read of a Tilemap. */
export interface TilemapShapeView {
  /** The decoded layers as they are now. */
  layers(): readonly RuntimeLayer[];
  /** The cell layout, and what tells two layouts apart. */
  grid(): TileGrid;
  gridKey(): string;
  /** One cell's width and height in local units. */
  cellSize(): { readonly x: number; readonly y: number };
  /** The tileset's asset path, and the tileset (null while missing). */
  tilesetPath(): string;
  tileset(): Tileset | null;
  /** The tileset id a layer's tile number names, 0 if none. */
  tileId(l: RuntimeLayer, n: number): number;
}

type CellEntry = { chunk: CollisionCellChunk2D; solid: boolean };

/** One Tilemap's shape caches. */
export class TilemapShapes {
  /** ADR 0439: tile shapes merged per chunk. */
  private readonly shapeCache = new TileShapeCache();
  /** The last shapes put together per merge mode (and "shadow"), with the key they were made for. */
  private readonly shapeResults = new Map<string, { key: string; shapes: CollisionShapes2D | ShadowShapes2D }>();
  /** ADR 0444: the last whole cells offered, with the key they were made for, and each group's chunks (kept between calls). */
  private cellResult: { key: string; cells: CollisionCells2D } | null = null;
  private cellChunks = new Map<string, Map<string, CellEntry>>();

  constructor(private readonly map: TilemapShapeView) {}

  /** Changes with the grid, the tileset and the colliding layers' cells and offsets. */
  collisionSignature(): string {
    const m = this.map;
    const layers = m.layers().map((l) => `${l.version}:${l.meta.collision}:${offsetKey(l)}`).join(",");
    const size = m.cellSize();
    const shape = m.grid().cellUnits ? [] : [m.gridKey()];
    return [size.x, size.y, ...shape, m.tilesetPath(), m.tileset() ? "ts" : "", layers].join("|");
  }

  /** Changes with the grid, the tileset and every layer's cells and offsets (a layer's collision flag doesn't gate its shadows). */
  shadowSignature(): string {
    const m = this.map;
    const layers = m.layers().map((l) => `${l.version}:${offsetKey(l)}`).join(",");
    return [m.gridKey(), m.tilesetPath(), m.tileset() ? "ts" : "", layers].join("|");
  }

  /** `Tilemap.collisionShapes`. */
  collisionShapes(merge: ShapeMerge2D, options?: CollisionShapeOptions2D): CollisionShapes2D | null {
    const ts = this.map.tileset();
    if (!ts) return null;
    const withoutCells = !!options?.withoutCells && this.map.grid().cellUnits;
    const key = `${this.collisionSignature()}|${tilesetToken(ts)}`;
    const slot = withoutCells ? `${merge}|withoutCells` : merge;
    const cached = this.shapeResults.get(slot);
    if (cached?.key === key) return cached.shapes as CollisionShapes2D;
    const shapes = this.mergedShapes("collision", merge, (l) => l.meta.collision, (id) => ts.tile(id)?.collision, ts, withoutCells);
    this.shapeResults.set(slot, { key, shapes });
    return shapes;
  }

  /** `Tilemap.collisionCells`. */
  collisionCells(): CollisionCells2D | null {
    const m = this.map;
    const ts = m.tileset();
    if (!ts || !m.grid().cellUnits) return null;
    const token = tilesetToken(ts);
    const key = `${this.collisionSignature()}|${token}`;
    if (this.cellResult?.key === key) return this.cellResult.cells;
    const size = m.cellSize();
    const unit = { x: size.x, y: size.y };
    const layerGroups = new Map<string, { offset: [number, number]; layers: [number, RuntimeLayer][] }>();
    m.layers().forEach((l, i) => {
      if (!l.meta.collision) return;
      const ok = offsetKey(l);
      let g = layerGroups.get(ok);
      if (!g) layerGroups.set(ok, (g = { offset: layerOffsetOf(l), layers: [] }));
      g.layers.push([i, l]);
    });
    const kept = new Map<string, Map<string, CellEntry>>();
    const groups: CollisionCellGroup2D[] = [];
    for (const [ok, g] of layerGroups) {
      const prev = this.cellChunks.get(ok);
      const next = new Map<string, CellEntry>();
      const chunks: CollisionCellChunk2D[] = [];
      for (const [, l] of g.layers) {
        for (const [k, c] of l.chunks) {
          if (next.has(k)) continue;
          let version = `${token}`;
          for (const [i, o] of g.layers) {
            const oc = o.chunks.get(k);
            if (oc) version += `|${i}:${oc.version}`;
          }
          let entry = prev?.get(k);
          if (entry?.chunk.version !== version) {
            const solid = new Uint8Array(CHUNK_CELLS);
            let any = false;
            for (const [, o] of g.layers) {
              const cells = o.chunks.get(k)?.cells;
              if (!cells) continue;
              for (let i = 0; i < CHUNK_CELLS; i++) {
                const raw = cells[i];
                if (!raw || solid[i]) continue;
                const id = m.tileId(o, tileIdOf(raw));
                if (id && ts.tile(id)?.collision === "full") solid[i] = 1, any = true;
              }
            }
            entry = { chunk: { cx: c.cx, cy: c.cy, version, solid }, solid: any };
          }
          next.set(k, entry);
          if (entry.solid) chunks.push(entry.chunk);
        }
      }
      kept.set(ok, next);
      // Offsets are in local units; cells are in cell units.
      groups.push({ key: ok, offset: { x: unit.x ? g.offset[0] / unit.x : 0, y: unit.y ? g.offset[1] / unit.y : 0 }, chunks });
    }
    this.cellChunks = kept;
    const cells: CollisionCells2D = { unit, chunkSize: CHUNK_SIZE, groups };
    this.cellResult = { key, cells };
    return cells;
  }

  /** `Tilemap.shadowShapes`. */
  shadowShapes(): ShadowShapes2D | null {
    const ts = this.map.tileset();
    if (!ts) return null;
    const key = `${this.shadowSignature()}|${tilesetToken(ts)}`;
    const cached = this.shapeResults.get("shadow");
    if (cached?.key === key) return cached.shapes as ShadowShapes2D;
    const s = this.mergedShapes("shadow", "outline", () => true, (id) => occluderShapes(ts.tile(id)), ts);
    const ux = s.unit.x, uy = s.unit.y;
    const local = (pts: [number, number][]) => (ux === 1 && uy === 1 ? pts : pts.map(([x, y]): [number, number] => [x * ux, y * uy]));
    const shapes: ShadowShapes2D = { loops: s.loops.map(local), polygons: s.polygons.map(local) };
    this.shapeResults.set("shadow", { key, shapes });
    return shapes;
  }

  /** Every `include`d layer's tiles merged (layers with the same offset together, through the per-chunk cache), each offset group moved by its offset. */
  private mergedShapes(purpose: string, mode: ShapeMerge2D, include: (l: RuntimeLayer) => boolean, collisionOf: (id: number) => TileCollision | undefined, ts: Tileset, withoutWholeCells = false): CollisionShapes2D {
    const m = this.map;
    const grid = m.grid();
    const size = m.cellSize();
    const unit = grid.cellUnits ? { x: size.x, y: size.y } : { x: 1, y: 1 };
    const groups = new Map<string, { offset: [number, number]; layers: ShapeLayer[] }>();
    m.layers().forEach((l, i) => {
      if (!include(l)) return;
      const ok = offsetKey(l);
      let g = groups.get(ok);
      if (!g) groups.set(ok, (g = { offset: layerOffsetOf(l), layers: [] }));
      g.layers.push({ id: i, chunks: l.chunks, value: (stored) => this.valueOf(l, stored) });
    });
    const context = `${tilesetToken(ts)}|${m.gridKey()}`;
    const prefix = `${purpose}|${mode}|`;
    const used = new Set<string>();
    const out: CollisionShapes2D = { unit, boxes: [], loops: [], polygons: [], oneWay: [], oneWayPolygons: [] };
    for (const [ok, g] of groups) {
      const slot = prefix + ok;
      used.add(slot);
      const s = this.shapeCache.shapes(slot, g.layers, collisionOf, mode, grid, context, withoutWholeCells);
      // Offsets are in local units; square-grid shapes are in cell units.
      const dx = unit.x ? g.offset[0] / unit.x : 0, dy = unit.y ? g.offset[1] / unit.y : 0;
      appendShapes(out, dx || dy ? movedShapes(s, dx, dy) : s);
    }
    this.shapeCache.retain(prefix, used);
    return out;
  }

  /** A stored cell as a tileset cell value (tileset id plus flip flags), 0 when empty or its tile is gone. */
  private valueOf(l: RuntimeLayer, raw: number): number {
    if (!raw) return 0;
    const id = this.map.tileId(l, tileIdOf(raw));
    return id ? cellValue(id, flagsOf(raw)) : 0;
  }
}

/**
 * ADR 0439: what a tile casts shadows with, as a collision the shape merge reads (`TileCollision`): its occluder, or its
 * collision for `"collision"` (one-way parts land among the one-way shapes, which cast nothing). Occluder shapes are
 * never one-way.
 */
const solidOccluders = new WeakMap<object, TileCollision>();
function occluderShapes(tile: Readonly<TileDef> | undefined): TileCollision | undefined {
  if (!tile) return undefined;
  const o = tile.occluder ?? "collision";
  if (o === "collision") return tile.collision;
  if (typeof o === "string") return o;
  let solid = solidOccluders.get(o);
  if (!solid) solidOccluders.set(o, (solid = { shapes: o.shapes.map((s) => ({ polygon: s.polygon })) }));
  return solid;
}

/** Shapes moved by (dx, dy) shape units. */
function movedShapes(s: TileShapes, dx: number, dy: number): TileShapes {
  const move = (pts: [number, number][]) => pts.map(([x, y]): [number, number] => [x + dx, y + dy]);
  const rect = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x + dx, y: r.y + dy, w: r.w, h: r.h });
  return { boxes: s.boxes.map(rect), loops: s.loops.map(move), polygons: s.polygons.map(move), oneWay: s.oneWay.map(rect), oneWayPolygons: s.oneWayPolygons.map(move) };
}

function appendShapes(out: TileShapes, s: TileShapes): void {
  for (const b of s.boxes) out.boxes.push(b);
  for (const l of s.loops) out.loops.push(l);
  for (const p of s.polygons) out.polygons.push(p);
  for (const r of s.oneWay) out.oneWay.push(r);
  for (const p of s.oneWayPolygons) out.oneWayPolygons.push(p);
}
