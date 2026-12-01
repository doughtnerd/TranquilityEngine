/**
 * The native writer's shared part (ADR 0438, 0632): what the Tiled and LDtk writers (`tiledWriter.ts`, `ldtkWriter.ts`)
 * both write with. The import options and result, the `Writer` (files, image sidecars and their slices, tilesets matched
 * to a previous import's), a Tilemap layer from cells, the Tilemap and map object components, and property values as
 * JSON. Pure, as the writers are.
 *
 * Positions: source pixels are y down, Myco's local units y up, `pixelsPerUnit` source pixels to a unit.
 */

import { formatSceneJSON } from "../../../../editor/sdk";
import { fnv1aUtf16 } from "../../../../engine/core/hash";
import { formatHex, parseHex } from "../../../../engine/core/colorSpace";
import { formatImportSettings, parseImportSettings, defaultImportSettings, sidecarPath, type ImportSettings } from "../../../../engine/scene/importSettings";
import { CURRENT_FORMAT_VERSION, SCENE_FORMAT, type ComponentEntry, type NodeEntry, type SceneFile } from "../../../../engine/scene/SceneLoader";
import { CHUNK_CELLS, FLIP_DIAGONAL, FLIP_X, FLIP_Y, TILEMAP_LAYER_VERSION, cellToChunk, cellValue, chunkKey, encodeLayerCells, type TilemapLayerData } from "../../runtime/format";
import type { GridParams, GridPoint } from "../../runtime/grids";
import { TILESET_FORMAT, TILESET_SUFFIX, parseTileset, type TileCollision, type TileDef, type TilePolygon, type TilesetData, type TilesetPreviewGrid } from "../../runtime/tileset";
import type { ImportImage, ImportLdtkProject, ImportProperties, ImportRect, ImportTiledMap, ImportTiledTilesetFile, ImportTileset, ImportValue } from "./model";
import { tilesetFormat } from "../tilesetFormat";
import { HYPHENATED, UNDERSCORED, uniqueName } from "../../../../engine/core/uniqueName";

// ---------------------------------------------------------------------------------------------------------------
// Options and results

/** How an IntGrid value collides (ADR 0438: chosen in the import dialog, default none). */
export type IntGridCollision = "none" | "full" | "oneWay";

export interface NativeImportOptions {
  /** The project folder the files go in ("" for the project root). */
  folder: string;
  /** Source pixels per Myco unit. Default: the map's tile width (LDtk: the project's default grid size). */
  pixelsPerUnit?: number;
  /** Tiled objects and LDtk entities become nodes with a `MapObject`. Default true. */
  objectsAsNodes?: boolean;
  /** Their shapes become trigger colliders. Default false. */
  shapesAsTriggers?: boolean;
  /** LDtk: each IntGrid value's collision, keyed by `intGridKey(layer, value)`. Absent: none. */
  intGridCollision?: Record<string, IntGridCollision>;
}

/** The key of one IntGrid layer's value in `NativeImportOptions.intGridCollision`. */
export const intGridKey = (layer: string, value: number): string => `${layer}:${value}`;

/** One file to write: its project path and text. */
export interface NativeFile {
  path: string;
  text: string;
}

export interface NativeImportResult {
  /** Tilesets, then changed image sidecars, then prefabs. */
  files: NativeFile[];
  warnings: string[];
}

/** A project file's current text (a previous import's tileset, an image's sidecar), or null when there's none. */
export type ExistingText = (path: string) => string | null;

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

const isAbsoluteOrOutside = (path: string) => path.startsWith("/") || path.startsWith("../") || path === ".." || /^[A-Za-z]:\//.test(path);
export const join = (folder: string, name: string) => (folder ? `${folder.replace(/\/+$/, "")}/${name}` : name);
/** A number without float noise or a negative zero, for stable files. */
export const r = (n: number) => Math.round(n * 1e6) / 1e6 + 0;
/** A name usable in a file name and a slice name. */
export const fileSafe = (name: string) => name.replace(/[#/\\"':*?<>|]+/g, "_").trim() || "unnamed";
/** A name usable in a node id. */
export const idSafe = (name: string) => name.replace(/[^A-Za-z0-9_-]+/g, "_") || "_";

/** A short stable hash (FNV-1a, base 36) of a path, to keep node ids of different maps apart. UTF-16 units: the ids are in saved scenes (ADR 0475). */
export const shortHash = (text: string): string => fnv1aUtf16(text).toString(36);

/** A node id not yet used in `nodes` (`id`, else `id-2`…). */
export function uniqueId(id: string, nodes: readonly NodeEntry[]): string {
  return uniqueName(id, nodes.map((n) => n.id), HYPHENATED);
}

/** `name` made unique among `taken` in any letter case (adds " 2", " 3"…), and taken. */
function unique(name: string, taken: Set<string>): string {
  const out = uniqueName(name, (n) => taken.has(n.toLowerCase()));
  taken.add(out.toLowerCase());
  return out;
}

/** Split a hex colour (ADR 0461) into its `#rrggbb` and its alpha 0..1; anything else is opaque white. */
export function splitColor(c: string | undefined): { rgb: string; alpha: number } {
  const p = c ? parseHex(c) : null;
  return p ? { rgb: formatHex(p), alpha: p[3] } : { rgb: "#ffffff", alpha: 1 };
}

export function transform(position: GridPoint, angle = 0): ComponentEntry {
  const data: Record<string, unknown> = { position: [r(position[0]), r(position[1]), 0] };
  if (Math.abs(angle) > 1e-9) data.rotation = [0, 0, r(Math.sin(angle / 2)), r(Math.cos(angle / 2))];
  return { type: "engine.Transform", data };
}

/** A prefab's text, laid out as the editor writes scenes, so opening and saving it doesn't rewrite it (ADR 0500). */
export function prefabText(nodes: NodeEntry[]): string {
  const file: SceneFile = { format: `${SCENE_FORMAT}@${CURRENT_FORMAT_VERSION}`, nodes };
  return formatSceneJSON(file);
}

/** Points of an ellipse inscribed in a box, counter-clockwise from the right, in the box's own frame. */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, n = 16): GridPoint[] {
  const out: GridPoint[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Neighbour patterns (Wang sets → the grid's neighbour order)

/**
 * A Tiled Wang pattern (8 characters in Tiled's Wang id order: top, top-right, right, bottom-right, bottom,
 * bottom-left, left, top-left) in the neighbour order of the grid it paints on (`grids.ts` `neighbours`):
 *
 * - square: the same (Tiled's top is the cell above, Myco's N).
 * - isometric and staggered: Tiled's top is the neighbour up-right on screen, which is Myco's E (`tiledCellToCell`
 *   swaps and negates the axes), so the order turns by two. Tiled's staggered maps take its Wang neighbours from the
 *   hexagonal renderer (top up-right, top-right the cell to the right, …), the same screen directions as isometric
 *   maps, on either stagger axis.
 * - hexagonal: Tiled's edge indices name the diagonal neighbours (up-right, down-right, down-left, up-left) and two of
 *   its corner indices the cells straight across the remaining sides (right and left on pointy-top maps, below and
 *   above on flat-top ones); Myco's 6 neighbours are clockwise from the first side at or after north. The other two
 *   corner indices name cells two rows (columns) away, which aren't neighbours, so corner sets lose those corners.
 *
 * Checked against maps painted by Tiled (ADR 0444): its isometric and staggered grass-and-water examples and its
 * orthogonal desert, where every tile shares its corners with its neighbours in this order and no other. No Tiled map
 * with a hexagonal Wang set was at hand; that order follows Tiled's `WangFiller`.
 */
function patternForGrid(pattern: string, grid: Pick<GridParams, "shape" | "staggerAxis">): string {
  if (pattern.length !== 8) return pattern;
  const pick = (order: number[]) => order.map((i) => pattern[i]).join("");
  switch (grid.shape) {
    case "isometric":
    case "staggered":
      return pick([6, 7, 0, 1, 2, 3, 4, 5]);
    case "hexagonal":
      return (grid.staggerAxis ?? "y") === "x" ? pick([7, 0, 2, 3, 4, 6]) : pick([0, 1, 2, 4, 5, 6]);
    default:
      return pattern;
  }
}

export const previewGridOf = (shape: GridParams["shape"]): TilesetPreviewGrid => (shape === "hexagonal" ? "hexagonal" : shape === "square" ? "square" : "isometric");

// ---------------------------------------------------------------------------------------------------------------
// The shared writer: sidecars, tilesets, files

/** A tileset as written: where, and each source tile's uuid and sprite. */
export interface WrittenTileset {
  path: string;
  source: ImportTileset;
  uuidOf: Map<number, string>;
  spriteOf: Map<number, string>;
  collides: Set<number>;
}

export class Writer {
  readonly warnings: string[];
  private readonly files = new Map<string, string>();
  /** Each image's settings as this import leaves them; `broken` when its sidecar can't be read (left alone). */
  private readonly sidecars = new Map<string, { settings: ImportSettings; changed: boolean; broken: boolean }>();
  private readonly tilesetNames = new Set<string>();
  readonly folder: string;

  constructor(
    readonly options: NativeImportOptions,
    readonly existing: ExistingText,
    readonly newUuid: () => string,
    warnings: readonly string[],
  ) {
    this.warnings = [...warnings];
    this.folder = options.folder.replace(/^\/+|\/+$/g, "");
  }

  warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  add(path: string, text: string): void {
    this.files.set(path, text);
  }

  /** An image's import settings: as this import left them, else its sidecar's, else the defaults. */
  private sidecar(image: string): { settings: ImportSettings; changed: boolean; broken: boolean } {
    let s = this.sidecars.get(image);
    if (s) return s;
    const text = this.existing(sidecarPath(image));
    s = { settings: defaultImportSettings(), changed: false, broken: false };
    if (text !== null) {
      try {
        s.settings = parseImportSettings(JSON.parse(text), sidecarPath(image)).settings;
      } catch (err) {
        this.warn(`${sidecarPath(image)} couldn't be read (${(err as Error).message}); it isn't changed, so the tiles of ${image} have no sprites.`);
        s.broken = true;
      }
    }
    this.sidecars.set(image, s);
    return s;
  }

  /**
   * The slice of `image` covering `rect` (ADR 0040): an existing slice with the same rectangle, else a new one named
   * `name` (made unique). Null when the image is outside the project or its sidecar can't be read.
   */
  slice(image: string, rect: ImportRect, name: string): string | null {
    const s = this.sidecar(image);
    if (s.broken) return null;
    const same = s.settings.sprites.find((sp) => sp.rect[0] === rect.x && sp.rect[1] === rect.y && sp.rect[2] === rect.w && sp.rect[3] === rect.h);
    if (same) return same.name;
    const n = uniqueName(name, s.settings.sprites.map((sp) => sp.name), UNDERSCORED);
    s.settings.sprites.push({ name: n, rect: [rect.x, rect.y, rect.w, rect.h], pivot: [0.5, 0.5] });
    s.changed = true;
    return n;
  }

  /** The sprite reference of a tile's rectangle of `image`: the whole image when it covers it, else a slice. */
  sprite(image: ImportImage, rect: ImportRect, sliceName: string, whole: boolean): string | null {
    if (isAbsoluteOrOutside(image.path)) {
      this.warn(`${image.path} is outside the project; copy it into the project and import again to use its tiles.`);
      return null;
    }
    const covers = rect.x === 0 && rect.y === 0 && (!image.width || rect.w === image.width) && (!image.height || rect.h === image.height);
    if (whole && covers) return `asset:${image.path}`;
    const slice = this.slice(image.path, rect, sliceName);
    return slice === null ? null : `asset:${image.path}#${slice}`;
  }

  /** A free tileset path in the output folder for a tileset named `name`. */
  tilesetPath(name: string): string {
    return join(this.folder, `${unique(fileSafe(name), this.tilesetNames)}${TILESET_SUFFIX}`);
  }

  /** The tiles of the tileset a previous import wrote at `path`, by sprite (ADR 0392: their uuids and ids are kept). */
  private previous(path: string): Map<string, TileDef> {
    const out = new Map<string, TileDef>();
    const text = this.existing(path);
    if (text === null) return out;
    try {
      for (const t of parseTileset(JSON.parse(text), path).tileset.tiles) if (t.sprite && !out.has(t.sprite)) out.set(t.sprite, t);
    } catch (err) {
      this.warn(`${path} couldn't be read (${(err as Error).message}); its tiles get new uuids, so maps painted with it lose their cells.`);
    }
    return out;
  }

  /**
   * Write `ts` as a Myco tileset at `path`: `cell` is one cell's size in pixels (the map's tile size, else the
   * tileset's), `grid` the grid its Wang patterns are for.
   */
  tileset(ts: ImportTileset, path: string, cell: [number, number], grid: Pick<GridParams, "shape" | "staggerAxis">, previewGrid: TilesetPreviewGrid | undefined): WrittenTileset {
    const where = `Tileset "${ts.name}"`;
    const sliceBase = fileSafe(ts.name);
    const spriteOf = new Map<number, string>();
    for (const tile of ts.tiles) {
      const image = tile.image ?? ts.image;
      if (!image) continue;
      const sprite = this.sprite(image, tile.rect, `${sliceBase}_${tile.index}`, !!tile.image);
      if (sprite) spriteOf.set(tile.index, sprite);
    }
    const prev = this.previous(path);
    // Kept tiles keep their ids; new ones take index + 1 where free, else the next free id.
    const kept = new Map<number, TileDef>();
    const used = new Set<number>();
    for (const tile of ts.tiles) {
      const old = prev.get(spriteOf.get(tile.index) ?? "");
      if (old && !used.has(old.id)) {
        kept.set(tile.index, old);
        used.add(old.id);
      }
    }
    let next = 1;
    for (const id of used) next = Math.max(next, id + 1);
    for (const t of ts.tiles) next = Math.max(next, t.index + 2);
    const uuidOf = new Map<number, string>();
    const collides = new Set<number>();
    const tiles: TileDef[] = [];
    for (const tile of ts.tiles) {
      const sprite = spriteOf.get(tile.index) ?? "";
      const old = kept.get(tile.index);
      let id = old?.id ?? tile.index + 1;
      if (!old && used.has(id)) id = next++;
      used.add(id);
      const uuid = old?.uuid ?? this.newUuid();
      uuidOf.set(tile.index, uuid);
      const def: TileDef = { id, uuid, sprite, collision: collisionOf(tile.shapes) };
      if (tile.shapes.length) collides.add(tile.index);
      if (tile.terrain) {
        def.terrain = tile.terrain;
        if (tile.pattern) def.pattern = patternForGrid(tile.pattern, grid);
      }
      if (tile.weight !== undefined) def.weight = tile.weight;
      if (tile.data) def.data = structuredClone(tile.data);
      if (tile.animation?.length) {
        const frames = tile.animation.flatMap((f) => {
          const s = spriteOf.get(f.tileIndex);
          return s && f.durationSeconds > 0 ? [{ sprite: s, duration: r(f.durationSeconds) }] : [];
        });
        if (frames.length === tile.animation.length) def.animation = { frames };
        else this.warn(`${where}: tile ${tile.index}'s animation names a tile it doesn't have or a zero duration; it isn't animated.`);
      }
      tiles.push(def);
    }
    const data: TilesetData = { format: TILESET_FORMAT, tileSize: [cell[0], cell[1]], terrains: ts.terrains.map((t) => (t.color ? { name: t.name, color: t.color } : { name: t.name })), tiles };
    const anchor = anchorOf(ts, cell);
    if (anchor === null) this.warn(`${where}: its tile offset (${ts.offset[0]}, ${ts.offset[1]}) can't be expressed as an anchor; tiles sit at the cell's corner.`);
    else if (anchor[0] !== 0 || anchor[1] !== 0) data.anchor = anchor;
    if (previewGrid) data.previewGrid = previewGrid;
    this.add(path, tilesetText(data));
    return { path, source: ts, uuidOf, spriteOf, collides };
  }

  /** The files: tilesets and prefabs as added, with the sidecars this import changed after the tilesets. */
  result(): NativeImportResult {
    const files: NativeFile[] = [];
    const sidecars: NativeFile[] = [];
    for (const [image, s] of this.sidecars) if (s.changed) sidecars.push({ path: sidecarPath(image), text: formatImportSettings(s.settings) });
    const entries = [...this.files].map(([path, text]) => ({ path, text }));
    files.push(...entries.filter((f) => f.path.endsWith(TILESET_SUFFIX)), ...sidecars, ...entries.filter((f) => !f.path.endsWith(TILESET_SUFFIX)));
    return { files, warnings: this.warnings };
  }
}

/** Tileset text as the tileset format writes it. */
export const tilesetText = (data: TilesetData) => tilesetFormat.format(data);

/** A tile's collision from its polygons (ADR 0439): none, one polygon, or several. */
function collisionOf(shapes: readonly TilePolygon[]): TileCollision {
  if (!shapes.length) return "none";
  const copy = shapes.map((s) => (s.oneWay ? { polygon: s.polygon.map(([x, y]) => [r(x), r(y)] as [number, number]), oneWay: true } : { polygon: s.polygon.map(([x, y]) => [r(x), r(y)] as [number, number]) }));
  return copy.length === 1 ? copy[0]! : { shapes: copy };
}

/**
 * The anchor (ADR 0119) that draws a tile where Tiled's `tileoffset` puts it: the sprite's point (a·w, a·h) lands on the
 * cell's (a·cw, a·ch), so the sprite moves a·(cw − w) right and a·(ch − h) up. Null when no anchor in 0..1 does it.
 */
function anchorOf(ts: ImportTileset, cell: [number, number]): [number, number] | null {
  const axis = (offset: number, cellSize: number, tileSize: number): number | null => {
    if (Math.abs(offset) < 1e-9) return 0;
    const room = cellSize - tileSize;
    if (Math.abs(room) < 1e-9) return null;
    const a = offset / room;
    return a >= -1e-9 && a <= 1 + 1e-9 ? r(Math.max(0, Math.min(1, a))) : null;
  };
  const ax = axis(ts.offset[0], cell[0], ts.tileWidth);
  const ay = axis(-ts.offset[1], cell[1], ts.tileHeight);
  return ax === null || ay === null ? null : [ax, ay];
}

// ---------------------------------------------------------------------------------------------------------------
// Layers

/** A Tilemap layer of `cells` (Myco cells and flip flags → tile uuids), with its meta from `layer`. */
export function encodeLayer(
  name: string,
  meta: { visible: boolean; opacity: number; tint?: string; offset: GridPoint; parallax: [number, number]; locked: boolean },
  order: number,
  cells: { x: number; y: number; uuid: string; flags: number }[],
): TilemapLayerData {
  const numbers = new Map<string, number>();
  const uuids: string[] = [];
  const chunks = new Map<string, Int32Array>();
  for (const c of cells) {
    let n = numbers.get(c.uuid);
    if (n === undefined) {
      n = uuids.push(c.uuid);
      numbers.set(c.uuid, n);
    }
    const { cx, cy, index } = cellToChunk(c.x, c.y);
    const key = chunkKey(cx, cy);
    let chunk = chunks.get(key);
    if (!chunk) chunks.set(key, (chunk = new Int32Array(CHUNK_CELLS)));
    chunk[index] = cellValue(n, c.flags);
  }
  const { rgb, alpha } = splitColor(meta.tint);
  const layer: TilemapLayerData = {
    v: TILEMAP_LAYER_VERSION,
    name,
    sortingLayer: "Default",
    orderInLayer: order,
    visible: meta.visible,
    collision: true,
    tint: rgb,
    opacity: r(meta.opacity * alpha),
    ...encodeLayerCells(chunks, (n) => uuids[n - 1]),
  };
  if (Math.abs(meta.offset[0]) > 1e-9 || Math.abs(meta.offset[1]) > 1e-9) layer.offset = [r(meta.offset[0]), r(meta.offset[1])];
  if (meta.parallax[0] !== 1 || meta.parallax[1] !== 1) layer.parallax = [meta.parallax[0], meta.parallax[1]];
  if (meta.locked) layer.locked = true;
  return layer;
}

export const flagsOfCell = (c: { flipX: boolean; flipY: boolean; flipDiagonal: boolean }) => (c.flipX ? FLIP_X : 0) | (c.flipY ? FLIP_Y : 0) | (c.flipDiagonal ? FLIP_DIAGONAL : 0);

/** The Tilemap component's data for a grid, its tileset and layers. */
export function tilemapComponent(tileset: string, grid: GridParams, layers: TilemapLayerData[]): ComponentEntry {
  const data: Record<string, unknown> = { tileset: `asset:${tileset}`, cellSize: [r(grid.cellSize.x), r(grid.cellSize.y)], gridShape: grid.shape };
  if (grid.shape === "staggered" || grid.shape === "hexagonal") {
    data.staggerAxis = grid.staggerAxis ?? "y";
    data.staggerIndex = grid.staggerIndex ?? "odd";
  }
  if (grid.shape === "hexagonal") data.hexSide = r(grid.hexSide ?? 0.5);
  data.layers = layers;
  return { type: "engine.Tilemap", data };
}

/** ADR 0439: the tile collider every Tilemap whose tiles collide gets. */
export const SHAPE_COLLIDER: ComponentEntry = { type: "engine.ShapeCollider2D", data: {} };

export const mapObject = (type: string, properties: Record<string, unknown>): ComponentEntry => ({ type: "engine.MapObject", data: { type, properties } });

// ---------------------------------------------------------------------------------------------------------------
// Values

export interface ValueContext {
  /** A Tiled object reference's node id (null for no object). */
  object(id: string): string | null;
  /** An LDtk point (layer cell) in local units. */
  point(cx: number, cy: number): GridPoint;
  /** An LDtk tile rectangle as a sprite reference, or its plain description. */
  tile(tilesetIndex: number, rect: ImportRect): unknown;
}

function jsonValue(v: ImportValue, ctx: ValueContext): unknown {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => jsonValue(x, ctx));
  switch (v.kind) {
    case "object":
      return ctx.object(v.id);
    case "file":
      return v.path;
    case "class":
      return jsonProps(v.fields, ctx);
    case "point": {
      const [x, y] = ctx.point(v.cx, v.cy);
      return [r(x), r(y)];
    }
    case "entity":
      return v.entityIid;
    case "tile":
      return ctx.tile(v.tilesetIndex, v);
  }
}

export function jsonProps(props: ImportProperties, ctx: ValueContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) out[k] = jsonValue(v, ctx);
  return out;
}

/** The pixels per unit an import uses by default: the map's tile width, or the LDtk project's default grid size. */
export function defaultPixelsPerUnit(source: ImportTiledMap | ImportTiledTilesetFile | ImportLdtkProject): number {
  if (source.format === "tiled") return source.grid.tileWidth;
  if (source.format === "tiledTileset") return source.tileset.tileWidth;
  return source.worlds.flatMap((w) => w.levels)[0]?.grid.tileWidth ?? 16;
}
