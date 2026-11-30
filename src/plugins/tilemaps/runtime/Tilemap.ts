/**
 * The Tilemap component (ADR 0103): a grid of tiles from one tileset asset, in several layers
 * drawn in chunks. On a square grid cell (x, y) covers local x·cellSize.x .. (x+1)·cellSize.x (and the same in y),
 * on the node's XY plane, y up; isometric, staggered and hexagonal grids (ADR 0437) place cells as `grids.ts` says.
 *
 * The `layers` field is the scene data (run-length chunk strings, `format.ts`). At runtime the
 * component decodes it into typed arrays; scripts edit those through `setTile` and friends, and
 * the renderer and colliders rebuild only the chunks that changed. Script edits don't rewrite the
 * `layers` field; `toLayerData()` encodes the current cells when they need saving.
 *
 * Cells hold each layer's own tile numbers, and the layer's palette names the tileset tile behind each
 * number by uuid (ADR 0392). Everything this component offers speaks tileset ids (`TileDef.id`): a read
 * looks the number's uuid up in the tileset (a tile the tileset no longer has reads as empty, with a
 * warning, and is kept as it was), and a write finds or adds the tile's palette number.
 */
import { Component } from "../../../engine/core/Component";
import { defineBuffer } from "../../../engine/core/data";
import { Vector2, Vector3, type Vec2Like, type Vec3Like } from "../../../engine/core/math";
import { AssetRef, PlainObject, component, field } from "../../../engine/core/registry";
import type { CollisionCells2D, CollisionShapeOptions2D, CollisionShapes2D, CollisionShapeSource2D, ShapeMerge2D } from "../../../engine/physics/shapeSource2D";
import type { ShadowShapes2D, ShadowShapeSource2D } from "../../../engine/render/shadowShapeSource2D";
import { paintTerrain, retileTerrain, type CellAccess } from "./autotile";
import { cellRandom, RANDOM_BRUSH_STREAM } from "./cellHash";
import { gridKey, tileGrid, type GridParams, type TileGrid } from "./grids";
import { CHUNK_CELLS, cellToChunk, cellValue, chunkKey, flagsOf, newLayer, tileIdOf, type TilemapLayerData } from "./format";
import { loadTileset, warnOnce } from "./loadedTilesets";
import { decodeLayers, layerData, newVersion, paletteNumber, storedCells, tileIdFor, type RuntimeLayer } from "./runtimeLayers";
import { pickWeighted, type Tileset, type TileDef } from "./tileset";
import { TilemapShapes } from "./tilemapShapes";

/** One changed cell, in `TilemapChanges` and `onTileChanged` listeners. */
export interface TileChange {
  readonly tilemap: Tilemap;
  readonly layer: number;
  readonly x: number;
  readonly y: number;
  /** The cell's previous value (tile id plus flip flags; 0 empty). */
  readonly previous: number;
  readonly value: number;
}

/** Cells changed by scripts this frame, for systems (ADR 0017). Cleared at the end of the frame. */
export const TilemapChanges = defineBuffer<TileChange>("engine.TilemapChanges");


/** ADR 0437: a Tilemap's cell layout. */
export type TileGridShape = "square" | "isometric" | "staggered" | "hexagonal";


@component("engine.Tilemap")
export class Tilemap extends Component implements CollisionShapeSource2D, ShadowShapeSource2D {
  /** The tileset asset (`*.tileset.json`) the cells' tile ids refer to. */
  @field(AssetRef, { kind: "tileset" }) tileset = "";
  /** One cell's width and height in local units. */
  @field(Vector2) cellSize = new Vector2(1, 1);
  /** A sprite material asset for every layer (ADR 0399: Sprite Lit or Sprite Unlit). Empty: Sprite Lit, lit by 2D lights when the World has any. */
  @field(AssetRef, { kind: "material", description: "A Sprite Lit or Sprite Unlit material asset for every layer. Empty: Sprite Lit." }) material = "";
  /** The layers, back to front within the same sorting layer and order. Scene data; see `format.ts`. */
  @field(PlainObject, { hidden: true }) layers: TilemapLayerData[] = [newLayer("Ground")];
  /**
   * Chooses among equally fitting variants (ADR 0400): auto-tiling's pick between terrain tiles that fit a cell alike,
   * and `fillRect`'s pick among several tiles, are a hash of the cell and this seed, so the same strokes always paint
   * the same map. Changing it affects later painting; `retileTerrain()` re-picks the terrain cells already painted.
   * The editor's Re-roll button does both. Shown under the Tilemap's fields rather than as one.
   */
  @field(Number, { hidden: true }) variantSeed = 0;
  /** ADR 0437: the cell layout. `cellSize` is one cell's bounding box (a diamond's or hexagon's width and height). */
  @field(String, { choices: ["square", "isometric", "staggered", "hexagonal"], animatable: false }) gridShape: TileGridShape = "square";
  /** ADR 0437: staggered and hexagonal grids: which rows ("y") or columns ("x") shift by half a cell. */
  @field(String, { choices: ["y", "x"], animatable: false, shownWhen: (t) => t.gridShape === "staggered" || t.gridShape === "hexagonal" }) staggerAxis: "x" | "y" = "y";
  /** ADR 0437: staggered and hexagonal grids: whether the odd or the even rows (columns) shift. */
  @field(String, { choices: ["odd", "even"], animatable: false, shownWhen: (t) => t.gridShape === "staggered" || t.gridShape === "hexagonal" }) staggerIndex: "odd" | "even" = "odd";
  /** ADR 0437: hexagonal grids: the flat sides' length along the stagger axis, as a fraction of `cellSize` on that axis. */
  @field(Number, { animatable: false, shownWhen: (t) => t.gridShape === "hexagonal" }) hexSide = 0.5;
  /** ADR 0437: how fast tile animations play (0 stops them). */
  @field(Number) animationSpeed = 1;

  private source: unknown = null;
  private runtime: RuntimeLayer[] = [];
  private listeners: ((change: TileChange) => void)[] = [];
  private grid: { key: string; grid: TileGrid } | null = null;
  /** ADR 0441: view-only opacity factors by layer index (`_setViewOpacity`). */
  private readonly viewOpacity = new Map<number, number>();
  /** ADR 0105, 0439, 0444: the 2D collision and shadow shapes, cached. */
  private readonly shapes = new TilemapShapes({
    layers: () => this._layers(),
    grid: () => this._grid(),
    gridKey: () => this._gridKey(),
    cellSize: () => this.cellSize,
    tilesetPath: () => this.tileset,
    tileset: () => this.tilesetAsset,
    tileId: (l, n) => this.resolve(l, n),
  });
  /** @internal Goes up when anything about the cells or layers changes. */
  _version = 0;

  // --- runtime model (runtimeLayers.ts) --------------------------------------------------------

  /** @internal The decoded layers, refreshed from `layers` when that field was replaced (scene load, editor edits). */
  _layers(): RuntimeLayer[] {
    if (this.source !== this.layers) {
      const { layers, changed } = decodeLayers(this.layers, this.runtime, (i) => `${this.node.name}: Tilemap layer ${i}`);
      if (changed) this._version = newVersion();
      this.runtime = layers;
      this.source = this.layers;
    }
    return this.runtime;
  }

  /**
   * The layers' current cells as scene data (what the `layers` field would hold to reproduce them): each layer's
   * cells as its tile numbers, and its palette with the numbers its cells use (unused entries pruned).
   */
  toLayerData(): TilemapLayerData[] {
    return this._layers().map(layerData);
  }

  /** The tileset id tile number `n` of a layer names now: through the palette to a uuid, then the tileset (0 if none). */
  private resolve(l: RuntimeLayer, n: number): number {
    return tileIdFor(l, n, this.tilesetAsset, (uuid) => {
      const what = uuid !== undefined ? `tile ${uuid}, which the tileset ${this.tileset} no longer has` : `tile number ${n}, which isn't in the layer's palette`;
      warnOnce(`gone|${this.tileset}|${l.meta.name}|${uuid ?? n}`, `${this.node.name}: Tilemap layer "${l.meta.name}" has cells of ${what}; they draw nothing.`);
    });
  }

  /** A stored cell as a tileset cell value (tileset id plus flip flags), 0 when empty or its tile is gone. */
  private valueOf(l: RuntimeLayer, raw: number): number {
    if (!raw) return 0;
    const id = this.resolve(l, tileIdOf(raw));
    return id ? cellValue(id, flagsOf(raw)) : 0;
  }

  /** A tileset cell value as the layer stores it: the tile's palette number (added if new) plus the flip flags. */
  private storedValue(l: RuntimeLayer, value: number): number {
    const id = tileIdOf(value);
    if (!id) return 0;
    const ts = this.tilesetAsset;
    const tile = ts?.tile(id);
    if (!tile) throw new Error(ts ? `Tilemap "${this.node.name}": the tileset ${this.tileset} has no tile ${id}.` : `Tilemap "${this.node.name}": can't paint tile ${id} without its tileset (${this.tileset ? `"${this.tileset}" isn't loaded` : "none is set"}).`);
    return cellValue(paletteNumber(l, tile.uuid), flagsOf(value));
  }


  /** @internal The tileset id a layer's stored tile number names (the renderer's lookup), 0 if none. */
  _tileIdAt(layer: number, n: number): number {
    const l = this._layers()[layer];
    return l ? this.resolve(l, n) : 0;
  }

  /** The tileset asset, or null while it's missing. */
  get tilesetAsset(): Tileset | null {
    return loadTileset(this.tileset);
  }

  // --- grid (ADR 0437) ------------------------------------------------------------------------

  private gridParams(): GridParams {
    return { shape: this.gridShape, cellSize: this.cellSize, staggerAxis: this.staggerAxis, staggerIndex: this.staggerIndex, hexSide: this.hexSide };
  }

  /** @internal The cell layout of the grid fields as they are now (one `TileGrid` per set of values). */
  _grid(): TileGrid {
    const params = this.gridParams();
    const key = gridKey(params);
    if (this.grid?.key !== key) this.grid = { key, grid: tileGrid(params) };
    return this.grid.grid;
  }

  /** @internal What tells two grids apart: changes with the cell size and any grid field. */
  _gridKey(): string {
    return gridKey(this.gridParams());
  }

  // --- 2D collision and shadow shapes (tilemapShapes.ts; ADR 0105, 0136, 0439, 0441, 0444) -----------

  /** @internal The 2D shape source signature: changes with the grid, the tileset and the colliding layers' cells and offsets. */
  collisionSignature(): string {
    return this.shapes.collisionSignature();
  }

  /**
   * @internal The tiles' collision shapes (each tile's from the tileset; layers with `collision: false`
   * skipped), for whatever 2D collider sits on this node. Null while the tileset is missing. On a square grid they are
   * in cell units (`unit` is the cell size); on other grids in local units (`unit` 1 × 1, ADR 0437). A layer's
   * `offset` (ADR 0441) moves its shapes. Merged per chunk and cached (ADR 0439): an edit re-merges the chunks it touched.
   * With `withoutCells` on a square grid, the whole-cell ("full") tiles `collisionCells` offers are left out (ADR 0444).
   */
  collisionShapes(merge: ShapeMerge2D, options?: CollisionShapeOptions2D): CollisionShapes2D | null {
    return this.shapes.collisionShapes(merge, options);
  }

  /**
   * @internal ADR 0444: on a square grid, the colliding layers' whole-cell ("full") tiles per chunk, layers with the
   * same offset together (a cell solid in several counts once), for colliders that keep cells as voxels. A chunk's
   * version changes only when its cells there or the tileset change. Null on other grids or while the tileset is missing.
   */
  collisionCells(): CollisionCells2D | null {
    return this.shapes.collisionCells();
  }

  /**
   * @internal The 2D shadow shape source signature (ADR 0439): changes with the grid, the tileset and every layer's
   * cells and offsets (a layer's collision flag doesn't gate its shadows).
   */
  shadowSignature(): string {
    return this.shapes.shadowSignature();
  }

  /**
   * @internal What the tiles cast 2D shadows with (ADR 0439), in local units: each tile's `occluder` ("collision", the
   * default, is its collision shapes without the one-way ones; "full" the cell's outline; "none" nothing; or its own
   * shapes in box units), whole cells merged into outlines per chunk as collision is, layer offsets applied. Every
   * layer casts, whatever its collision flag. Null while the tileset is missing.
   */
  shadowShapes(): ShadowShapes2D | null {
    return this.shapes.shadowShapes();
  }

  // --- layers --------------------------------------------------------------------------------

  /** How many layers there are. */
  get layerCount(): number {
    return this._layers().length;
  }

  /** A layer's index by name, or -1. */
  layerIndex(name: string): number {
    return this._layers().findIndex((l) => l.meta.name === name);
  }

  private layerAt(layer: number | string): RuntimeLayer | null {
    const layers = this._layers();
    const i = typeof layer === "string" ? this.layerIndex(layer) : layer;
    return layers[i] ?? null;
  }

  private indexOf(layer: number | string): number {
    return typeof layer === "string" ? this.layerIndex(layer) : layer;
  }

  private requireLayer(layer: number | string): RuntimeLayer {
    const l = this.layerAt(layer);
    if (!l) throw new Error(`Tilemap "${this.node.name}" has no layer ${JSON.stringify(layer)}.`);
    return l;
  }

  /** ADR 0441: how far a layer's drawing and collision are shifted, in local units ((0, 0) for a missing layer). */
  layerOffset(layer: number | string): Vector2 {
    const o = this.layerAt(layer)?.meta.offset;
    return new Vector2(o?.[0] ?? 0, o?.[1] ?? 0);
  }

  /**
   * ADR 0441: shift a layer's drawing and collision by (x, y) local units. Cells keep their coordinates (`worldToCell`
   * with the layer reads them under the offset). Changes the runtime layer only, like other script edits
   * (`toLayerData()` writes it). Throws for a missing layer or a value that isn't finite.
   */
  setLayerOffset(layer: number | string, x: number, y: number): void {
    const l = this.requireLayer(layer);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError(`Tilemap "${this.node.name}": a layer offset is two finite numbers, not (${x}, ${y}).`);
    const was = l.meta.offset ?? [0, 0];
    if (was[0] === x && was[1] === y) return;
    if (x === 0 && y === 0) delete l.meta.offset;
    else l.meta.offset = [x, y];
    l.version = newVersion(); // collision follows the offset (ADR 0441)
    this._version = newVersion();
  }

  /** ADR 0441: how much a layer moves with the view camera, per axis ((1, 1) moves with the map; for a missing layer too). */
  layerParallax(layer: number | string): Vector2 {
    const p = this.layerAt(layer)?.meta.parallax;
    return new Vector2(p?.[0] ?? 1, p?.[1] ?? 1);
  }

  /**
   * ADR 0441: a layer's parallax factor (Tiled's): 1 moves with the map, 0 stays with the view camera, 0.5 scrolls at
   * half speed. Visual only: collision and `worldToCell` ignore it. Changes the runtime layer only, like other script
   * edits. Throws for a missing layer or a value that isn't finite.
   */
  setLayerParallax(layer: number | string, x: number, y: number): void {
    const l = this.requireLayer(layer);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError(`Tilemap "${this.node.name}": a layer parallax is two finite numbers, not (${x}, ${y}).`);
    const was = l.meta.parallax ?? [1, 1];
    if (was[0] === x && was[1] === y) return;
    if (x === 1 && y === 1) delete l.meta.parallax;
    else l.meta.parallax = [x, y];
    this._version = newVersion();
  }

  /**
   * @internal ADR 0441: the editor's Dim inactive layers: draw layer `layer` at `factor` × its opacity in this World's
   * view, or as it is (null). View state only: never touches `layers`, isn't saved or copied.
   */
  _setViewOpacity(layer: number, factor: number | null): void {
    if (factor === null || !Number.isFinite(factor)) this.viewOpacity.delete(layer);
    else this.viewOpacity.set(layer, Math.max(0, factor));
  }

  /** @internal ADR 0441: what the renderer multiplies a layer's opacity by (`_setViewOpacity`; 1 when unset). */
  _viewOpacity(layer: number): number {
    return this.viewOpacity.get(layer) ?? 1;
  }

  // --- cells ---------------------------------------------------------------------------------

  /** The tile id at a cell (0 when empty or the layer doesn't exist). */
  getTile(x: number, y: number, layer: number | string = 0): number {
    return tileIdOf(this.getCell(x, y, layer));
  }

  /** The cell's raw value: tile id plus flip flags (`FLIP_X`, `FLIP_Y`, `FLIP_DIAGONAL`). */
  getCell(x: number, y: number, layer: number | string = 0): number {
    const l = this.layerAt(layer);
    if (!l) return 0;
    const { cx, cy, index } = cellToChunk(Math.floor(x), Math.floor(y));
    return this.valueOf(l, l.chunks.get(chunkKey(cx, cy))?.cells[index] ?? 0);
  }

  /** The tileset's definition of the tile at a cell. */
  getTileDef(x: number, y: number, layer: number | string = 0): Readonly<TileDef> | undefined {
    const id = this.getTile(x, y, layer);
    return id ? this.tilesetAsset?.tile(id) : undefined;
  }

  /** The custom data of the tile at a cell (from the tileset), or undefined. */
  getTileData<T = Record<string, unknown>>(x: number, y: number, layer: number | string = 0): T | undefined {
    return this.getTileDef(x, y, layer)?.data as T | undefined;
  }

  /** True if the cell has a tile. */
  hasTile(x: number, y: number, layer: number | string = 0): boolean {
    return this.getCell(x, y, layer) !== 0;
  }

  /** Put tile `id` (0 clears) in a cell, with optional flip flags. Returns whether the cell changed. */
  setTile(x: number, y: number, id: number, layer: number | string = 0, flags = 0): boolean {
    return this.setCell(x, y, id ? cellValue(id, flags) : 0, layer);
  }

  /** Empty a cell. */
  clearTile(x: number, y: number, layer: number | string = 0): boolean {
    return this.setCell(x, y, 0, layer);
  }

  /** Set a cell's raw value (tile id plus flip flags). Returns whether the cell changed. Throws for a missing layer, a
   * coordinate that isn't a finite number, or a tile id the tileset doesn't have. */
  setCell(x: number, y: number, value: number, layer: number | string = 0): boolean {
    const li = this.indexOf(layer);
    const l = this._layers()[li];
    if (!l) throw new Error(`Tilemap "${this.node.name}" has no layer ${JSON.stringify(layer)}.`);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError(`Tilemap "${this.node.name}": (${x}, ${y}) isn't a cell; cell coordinates are finite numbers.`);
    x = Math.floor(x);
    y = Math.floor(y);
    const stored = this.storedValue(l, value);
    const { cx, cy, index } = cellToChunk(x, y);
    const key = chunkKey(cx, cy);
    let chunk = l.chunks.get(key);
    const before = chunk?.cells[index] ?? 0;
    if (before === stored) return false;
    const previous = this.valueOf(l, before);
    value = this.valueOf(l, stored);
    if (!chunk) l.chunks.set(key, (chunk = { cx, cy, cells: new Int32Array(CHUNK_CELLS), version: 0 }));
    chunk.cells[index] = stored;
    chunk.version = newVersion();
    l.version = newVersion();
    this._version = newVersion();
    const change: TileChange = { tilemap: this, layer: li, x, y, previous, value };
    this._world._buffer(TilemapChanges).push(change);
    for (const f of [...this.listeners]) {
      try {
        f(change);
      } catch (err) {
        console.error(`[myco] Tilemap onTileChanged listener threw:`, err);
      }
    }
    return true;
  }

  /**
   * Fill a rectangle of cells with tile `id` (0 clears). With several ids, each cell picks one by the tiles' weights,
   * the pick drawn from the cell and `variantSeed` (ADR 0400), so the same call fills the same way; change the seed
   * for another arrangement.
   */
  fillRect(x: number, y: number, width: number, height: number, id: number | readonly number[], layer: number | string = 0): void {
    const ids = typeof id === "number" ? [id] : id;
    const defs: { id: number; weight?: number }[] = ids.map((i) => this.tilesetAsset?.tile(i) ?? { id: i });
    x = Math.floor(x);
    y = Math.floor(y);
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const cx = x + i, cy = y + j;
        this.setTile(cx, cy, pickWeighted(defs, () => cellRandom(this.variantSeed, cx, cy, RANDOM_BRUSH_STREAM))?.id ?? 0, layer);
      }
    }
  }

  /**
   * Replace every cell of tile `fromId` with tile `toId` (0 clears them), keeping each cell's flip flags, in one layer
   * or every layer (ADR 0442). Returns how many cells changed. Changes are reported like other script edits
   * (`TilemapChanges`, `onTileChanged`). Throws for a missing layer or a `toId` the tileset doesn't have.
   */
  replaceTile(fromId: number, toId: number, layer?: number | string): number {
    if (layer !== undefined && !this.layerAt(layer)) throw new Error(`Tilemap "${this.node.name}" has no layer ${JSON.stringify(layer)}.`);
    if (!fromId || fromId === toId) return 0;
    const layers = layer === undefined ? this._layers().map((_, i) => i) : [this.indexOf(layer)];
    let changed = 0;
    for (const li of layers) {
      for (const { x, y, id, flags } of [...this.tiles(li)]) {
        if (id === fromId && this.setCell(x, y, toId ? cellValue(toId, flags) : 0, li)) changed++;
      }
    }
    return changed;
  }

  /** Remove every tile from a layer (or every layer). */
  clearAll(layer?: number | string): void {
    const layers = layer === undefined ? this._layers().map((_, i) => i) : [this.indexOf(layer)];
    // Every stored cell, those whose tile the tileset no longer has included.
    for (const li of layers) {
      const l = this._layers()[li];
      if (l) for (const { x, y } of storedCells(l)) this.setCell(x, y, 0, li);
    }
  }

  /**
   * Paint a terrain into cells and re-pick the terrain tiles around them to fit (auto-tiling), or
   * erase the terrain with `terrain` null. Returns the cells that changed.
   */
  paintTerrain(cells: readonly (readonly [number, number])[], terrain: string | null, layer: number | string = 0): [number, number][] {
    const ts = this.tilesetAsset;
    if (!ts) return [];
    return paintTerrain(ts, this.cellAccess(layer), cells, terrain, this.variantSeed);
  }

  /**
   * Re-pick every terrain cell of a layer (or every layer) for its neighbours, with `variantSeed` choosing among
   * equally fitting variants (ADR 0400): after changing the seed, to re-roll the variants, or after the tileset's
   * terrain tiles changed. Cells of tiles without a terrain are left alone. Returns the cells that changed (of every
   * layer re-tiled).
   */
  retileTerrain(layer?: number | string): [number, number][] {
    const ts = this.tilesetAsset;
    if (!ts) return [];
    const layers = layer === undefined ? this._layers().map((_, i) => i) : [this.indexOf(layer)];
    const changed: [number, number][] = [];
    for (const li of layers) {
      const cells = [...this.tiles(li)].map(({ x, y }) => [x, y] as const);
      changed.push(...retileTerrain(ts, this.cellAccess(li), cells, this.variantSeed));
    }
    return changed;
  }

  /** A layer's cells as auto-tiling reads and writes them. */
  private cellAccess(layer: number | string): CellAccess {
    const grid = this._grid();
    return { get: (x, y) => this.getCell(x, y, layer), set: (x, y, id) => void this.setTile(x, y, id, layer), neighbours: (x, y) => grid.neighbours(x, y), neighbourCount: grid.neighbourCount };
  }

  /** Every non-empty cell of a layer (a cell whose tile the tileset no longer has reads as empty). */
  *tiles(layer: number | string = 0): Generator<{ x: number; y: number; value: number; id: number; flags: number }> {
    const l = this.layerAt(layer);
    if (!l) return;
    for (const { x, y, stored } of storedCells(l)) {
      const v = this.valueOf(l, stored);
      if (v) yield { x, y, value: v, id: tileIdOf(v), flags: flagsOf(v) };
    }
  }

  /** The smallest rectangle of cells holding every tile of a layer (or all layers), or null if empty. */
  cellBounds(layer?: number | string): { minX: number; minY: number; maxX: number; maxY: number } | null {
    let b: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    const layers = layer === undefined ? this._layers().map((_, i) => i) : [this.indexOf(layer)];
    for (const li of layers) {
      for (const { x, y } of this.tiles(li)) {
        if (!b) b = { minX: x, minY: y, maxX: x, maxY: y };
        else {
          b.minX = Math.min(b.minX, x);
          b.minY = Math.min(b.minY, y);
          b.maxX = Math.max(b.maxX, x);
          b.maxY = Math.max(b.maxY, y);
        }
      }
    }
    return b;
  }

  /** Call `listener` for every changed cell (script edits); returns a function that stops it. */
  onTileChanged(listener: (change: TileChange) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  // --- coordinates ---------------------------------------------------------------------------

  /**
   * The cell holding a point in the node's local space (on any grid shape). With `layer`, the cell of that layer drawn
   * there: its offset (ADR 0441) is taken off first (parallax is visual only and ignored).
   */
  localToCell(p: Vec2Like, layer?: number | string): Vector2 {
    const o = layer === undefined ? undefined : this.layerAt(layer)?.meta.offset;
    const [x, y] = this._grid().localToCell(p.x - (o?.[0] ?? 0), p.y - (o?.[1] ?? 0));
    return new Vector2(x, y);
  }

  /** A cell's centre in the node's local space. */
  cellToLocal(x: number, y: number): Vector2 {
    const [lx, ly] = this._grid().cellToLocal(Math.floor(x), Math.floor(y));
    return new Vector2(lx, ly);
  }

  /**
   * A cell's neighbours (ADR 0437): 8 on square, isometric and staggered grids (N NE E SE S SW W NW of the grid's own
   * axes, so an isometric "N" is up-left on screen), 6 on hexagonal ones (clockwise from the first side at or clockwise
   * of north). Auto-tiling patterns name them in this order.
   */
  cellNeighbours(x: number, y: number): Vector2[] {
    return this._grid().neighbours(Math.floor(x), Math.floor(y)).map(([nx, ny]) => new Vector2(nx, ny));
  }

  /** A cell's corners in the node's local space, counter-clockwise (a square, a diamond or a hexagon). */
  cellOutline(x: number, y: number): Vector2[] {
    return this._grid().cellOutline(Math.floor(x), Math.floor(y)).map(([px, py]) => new Vector2(px, py));
  }

  /** The cell holding a world point. With `layer`, the cell of that layer drawn there, under its offset (ADR 0441). */
  worldToCell(p: Vec2Like | Vec3Like, layer?: number | string): Vector2 {
    const t = this.node.transform;
    const local = t ? t.localToWorld.inverseTransformPoint({ x: p.x, y: p.y, z: (p as Vec3Like).z ?? 0 }) : p;
    return this.localToCell(local, layer);
  }

  /** A cell's centre in world space. */
  cellToWorld(x: number, y: number): Vector3 {
    const l = this.cellToLocal(x, y);
    const t = this.node.transform;
    return t ? t.localToWorld.transformPoint({ x: l.x, y: l.y, z: 0 }) : new Vector3(l.x, l.y, 0);
  }

  override _onDetach(): void {
    this._world.render?.release(this);
    this.listeners.length = 0;
  }
}
