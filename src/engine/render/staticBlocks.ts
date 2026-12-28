/**
 * Static blocks (ADR 0786 §1.5, §1.6): a streamed cell's static content (draw rows, LOD groups, lights, decals, probes)
 * as one render proxy, so a cell costs one command to show or hide, never one per object. The gather half (this
 * module, renderer-neutral, on the game thread) sends commands; the apply half (`render/babylon/staticBlocks.ts`, wave
 * 2, T14) appends the rows to the batch tables (0740), the cluster instance table (0781), the light table (0783), the
 * decal list (0785) and the distance-field instance table (0784 §2). It runs on the local transport until the render
 * thread (0754) lands; the commands are shaped to be posted, their arrays transferred. Internal: not public API.
 *
 * Contract written by the M8 lead before wave 1.
 *
 * Positions: a block's rows are relative to its cell's origin (`origin`, world space, f64). The apply half places a
 * block at `origin − O` (O the render origin, `core/renderOrigin.ts`) in f32, so a row's own f32 matrix never holds
 * kilometres; on a rebase it moves the block (a `RenderOriginListener`, `render/renderOrigin.ts`).
 */
import { DRAW_FLAGS, DRAW_ROW } from "../scene/partition/cellFile";

/** A block's id on the render side: one per loaded cell (and per HLOD proxy cell, §2.3). */
export type StaticBlockId = number;

/** A static draw row's layout: `scene/partition/cellFile.ts`'s `DRAW_ROW`, as it arrives from the cell file. */
export const STATIC_ROW = DRAW_ROW;
export const STATIC_ROW_FLAGS = DRAW_FLAGS;

/** "Add a block": its rows, uploaded hidden (§1.5 step 3, "prepared hidden"). */
export interface StaticBlockAdd {
  readonly id: StaticBlockId;
  /** The cell's key (`scene/partition/types.ts`'s `CellKey`). */
  readonly cell: number;
  /** The cell's origin, world space, double precision. */
  readonly origin: readonly [number, number, number];
  /** `STATIC_ROW` rows: the u32 view and the f32 view over one buffer (the cell file's `draws` section). */
  readonly words: Uint32Array;
  readonly floats: Float32Array;
  readonly rows: number;
  /** The cell's asset table: model, material and texture paths, by the rows' indices. */
  readonly assets: readonly string[];
  /** The `statics` section (lights, decals, probes, fog volumes) parsed, or null. */
  readonly statics: unknown;
  /**
   * The rows' content layers (`CellHeader.layerRuns`, T12): runs of `draws` rows on manifest layer `layer`, in row
   * order. Absent: every row on layer 0.
   */
  readonly layerRuns?: readonly { readonly layer: number; readonly draws: number }[];
}

/** A command from the gather half to the apply half. */
export type StaticBlockCommand =
  | { readonly kind: "add"; readonly block: StaticBlockAdd }
  | { readonly kind: "show"; readonly id: StaticBlockId; readonly layers: number }
  | { readonly kind: "hide"; readonly id: StaticBlockId }
  | { readonly kind: "remove"; readonly id: StaticBlockId };

/**
 * The apply half. `add` may refuse a block whose rows don't fit the fixed-capacity tables (0781 §3's rule: a table that
 * fills refuses and raises a counter, it never grows mid-frame); the cell then stays loaded, not shown.
 */
export interface StaticBlockSink {
  add(block: StaticBlockAdd): boolean;
  /** Shows the block's rows on the content layers in `layers` (a bit mask; T14), the rest staying hidden. */
  show(id: StaticBlockId, layers: number): void;
  hide(id: StaticBlockId): void;
  remove(id: StaticBlockId): void;
  /** Whether every row of a shown block is drawn and its pipelines warmed (the HLOD crossfade waits for it, §2.1). */
  ready(id: StaticBlockId): boolean;
}

/**
 * Row `row`'s model-to-render matrix (ADR 0786 §1.3, §3.2; T14): the cell file's row-major 3 × 4 relative to the cell's
 * origin, column-major 4 × 4 into `out` from `o`, its translation `row + (origin − O)` summed in doubles, so it holds
 * metres, not kilometres, however far the cell is from the world's origin.
 */
export function staticRowMatrix(floats: Float32Array, row: number, origin: ArrayLike<number>, renderOrigin: ArrayLike<number>, out: { [i: number]: number }, o: number): void {
  const at = row * STATIC_ROW.WORDS + STATIC_ROW.MATRIX;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[o + c * 4 + r] = floats[at + r * 4 + c]!;
    out[o + 12 + r] = floats[at + r * 4 + 3]! + (origin[r]! - renderOrigin[r]!);
    out[o + 3 + r * 4] = 0;
  }
  out[o + 15] = 1;
}

/** Whether row `row` of a block with `runs` is on a layer in `layers` (bit mask); without runs every row is layer 0. */
export function staticRowLayer(runs: StaticBlockAdd["layerRuns"], row: number): number {
  if (!runs) return 0;
  let end = 0;
  for (let i = 0; i < runs.length; i++) {
    end += runs[i]!.draws;
    if (row < end) return runs[i]!.layer;
  }
  return 0;
}

/** What the gather half reads of a loaded cell (`scene/partition/cellLoader.ts`'s `LoadedCell`, structurally). */
export interface StaticBlockCell {
  readonly key: number;
  readonly header: {
    readonly origin: readonly [number, number, number];
    readonly layerRuns?: readonly { readonly layer: number; readonly draws: number }[];
    /** The cell's asset table: indices into the manifest's `assets`. */
    readonly assets?: readonly number[];
  };
  readonly json: { readonly statics: unknown };
  readonly draws: { readonly words: Uint32Array; readonly floats: Float32Array; readonly rows: number } | null;
}

/** The gather half's counters, written in place. */
export interface StaticBlockStats {
  /** Blocks the sink holds, and those shown. */
  blocks: number;
  shown: number;
  /** Blocks the sink refused (a table full): their cells stay loaded, not drawn. */
  refused: number;
}

/**
 * The gather half (T14): activation's `CellRowsPort` (`scene/partition/activation.ts`) over a `StaticBlockSink`. A cell's
 * first `show` adds its block (rows prepared hidden), then shows it on the active layers; `hide` hides it and keeps it
 * prepared; `release` (the cell unloads) removes it. One sink call a cell, never one per row. A block is a small record
 * made once per cell load. A refused block waits: `retry` (once a frame, by the apply half's owner) offers it again
 * until the sink takes it or its cell is hidden or released; its cell's next show tries it too.
 */
export class StaticBlocks {
  readonly stats: StaticBlockStats = { blocks: 0, shown: 0, refused: 0 };
  private readonly ids = new Map<number, StaticBlockId>();
  private readonly shown = new Set<StaticBlockId>();
  /** Each held block's cell and the layers it last showed (one record a block, made when it is added). */
  private readonly held = new Map<StaticBlockId, { readonly cell: StaticBlockCell; layers: number }>();
  private next = 1;
  /** Refused cells waiting to be offered again, and the layers they were to show (parallel lists, no record a cell). */
  private readonly waiting: StaticBlockCell[] = [];
  private readonly waitingLayers: number[] = [];

  constructor(
    private readonly sink: StaticBlockSink,
    /** The cell's asset table as paths (the manifest's `assets` through `header.assets`). */
    private readonly assetsOf: (cell: StaticBlockCell) => readonly string[],
  ) {}

  show(cell: StaticBlockCell, layers: number): void {
    let id = this.ids.get(cell.key);
    if (id === undefined) {
      const draws = cell.draws;
      if (!draws) return;
      id = this.next;
      const added = this.sink.add({ id, cell: cell.key, origin: cell.header.origin, words: draws.words, floats: draws.floats, rows: draws.rows, assets: this.assetsOf(cell), statics: cell.json.statics, layerRuns: cell.header.layerRuns });
      if (!added) {
        this.stats.refused++;
        this.wait(cell, layers);
        return;
      }
      this.unwait(cell.key);
      this.next++;
      this.ids.set(cell.key, id);
      this.held.set(id, { cell, layers });
      this.stats.blocks++;
    }
    this.held.get(id)!.layers = layers;
    this.sink.show(id, layers);
    if (!this.shown.has(id)) {
      this.shown.add(id);
      this.stats.shown++;
    }
  }

  /** Offers every refused block to the sink again (a table may have room now); those it takes are shown. */
  retry(): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      if (i >= this.waiting.length) continue;
      this.show(this.waiting[i]!, this.waitingLayers[i]!);
    }
  }

  /** Refused blocks waiting for room. */
  get waitingBlocks(): number {
    return this.waiting.length;
  }

  hide(key: number): void {
    this.unwait(key);
    const id = this.ids.get(key);
    if (id === undefined || !this.shown.delete(id)) return;
    this.sink.hide(id);
    this.stats.shown--;
  }

  /** The cell unloaded: its block goes (its rows' views are about to go back to the pool). */
  release(key: number): void {
    this.unwait(key);
    const id = this.ids.get(key);
    if (id === undefined) return;
    this.hide(key);
    this.sink.remove(id);
    this.ids.delete(key);
    this.held.delete(id);
    this.stats.blocks--;
  }

  /**
   * The sink was replaced (another renderer took the World): it holds none of the blocks, so every block is forgotten
   * without a call, and the shown ones wait to be added to the new sink (`retry`).
   */
  forgetSink(): void {
    for (const [id, h] of this.held) if (this.shown.has(id)) this.wait(h.cell, h.layers);
    this.ids.clear();
    this.shown.clear();
    this.held.clear();
    this.stats.blocks = this.stats.shown = 0;
  }

  private wait(cell: StaticBlockCell, layers: number): void {
    for (let i = 0; i < this.waiting.length; i++)
      if (this.waiting[i]!.key === cell.key) {
        this.waiting[i] = cell;
        this.waitingLayers[i] = layers;
        return;
      }
    this.waiting.push(cell);
    this.waitingLayers.push(layers);
  }

  private unwait(key: number): void {
    for (let i = 0; i < this.waiting.length; i++)
      if (this.waiting[i]!.key === key) {
        const last = this.waiting.length - 1;
        this.waiting[i] = this.waiting[last]!;
        this.waitingLayers[i] = this.waitingLayers[last]!;
        this.waiting.pop();
        this.waitingLayers.pop();
        return;
      }
  }

  /** Whether the cell's block is shown and the sink says it is drawn whole (the HLOD crossfade waits for it, §2.1). */
  ready(key: number): boolean {
    const id = this.ids.get(key);
    return id !== undefined && this.shown.has(id) && this.sink.ready(id);
  }

  /** Whether nothing the cell shows is still to be drawn: {@link ready}, or it has no block, or shows no layer of it. */
  drawn(key: number): boolean {
    const id = this.ids.get(key);
    if (id !== undefined) return !this.shown.has(id) || this.held.get(id)!.layers === 0 || this.sink.ready(id);
    for (let i = 0; i < this.waiting.length; i++) if (this.waiting[i]!.key === key) return this.waitingLayers[i] === 0;
    return true;
  }
}

/**
 * A World's static blocks (T14): the gather half that the rows port hands activation (`render/partitionPorts.ts`), over
 * whichever apply half the World's renderer attaches (`attach`, the mesh feature's `babylon/staticBlocks.ts`). With none
 * attached (no renderer yet, a dedicated server) every block is refused and waits; the apply half's owner calls `frame`
 * once a frame, which offers waiting blocks again. One a World (`staticBlockRoute`); renderer-neutral.
 */
export class StaticBlockRoute implements StaticBlockSink {
  readonly blocks: StaticBlocks;
  private sink: StaticBlockSink | null = null;
  private assets: readonly string[] = [];

  constructor() {
    this.blocks = new StaticBlocks(this, (cell) => {
      const table = cell.header.assets ?? [];
      const out = new Array<string>(table.length);
      for (let i = 0; i < table.length; i++) out[i] = this.assets[table[i]!] ?? "";
      return out;
    });
  }

  /** The streamed partition's asset table (`PartitionManifest.assets`), which each cell's table indexes. */
  bind(assets: readonly string[]): void {
    this.assets = assets;
  }

  /** The apply half that draws the blocks now (null: none). Replacing it makes every shown block wait for the new one. */
  attach(sink: StaticBlockSink | null): void {
    if (sink === this.sink) return;
    this.sink = sink;
    this.blocks.forgetSink();
  }

  get attached(): StaticBlockSink | null {
    return this.sink;
  }

  /** Once a frame, by the apply half's owner: refused blocks are offered again. Allocates nothing while none waits. */
  frame(): void {
    if (this.blocks.waitingBlocks > 0 && this.sink) this.blocks.retry();
  }

  /** {@link StaticBlocks.drawn} for the attached apply half; true with none (no renderer: nothing waits to be drawn). */
  drawn(key: number): boolean {
    return this.sink === null || this.blocks.drawn(key);
  }

  add(block: StaticBlockAdd): boolean {
    return this.sink ? this.sink.add(block) : false;
  }
  show(id: StaticBlockId, layers: number): void {
    this.sink?.show(id, layers);
  }
  hide(id: StaticBlockId): void {
    this.sink?.hide(id);
  }
  remove(id: StaticBlockId): void {
    this.sink?.remove(id);
  }
  ready(id: StaticBlockId): boolean {
    return !!this.sink && this.sink.ready(id);
  }
}

const routes = new WeakMap<object, StaticBlockRoute>();

/** World `world`'s static blocks (made on first use). */
export function staticBlockRoute(world: object): StaticBlockRoute {
  let r = routes.get(world);
  if (!r) routes.set(world, (r = new StaticBlockRoute()));
  return r;
}
