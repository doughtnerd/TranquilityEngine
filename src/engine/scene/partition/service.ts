/**
 * The streaming service (ADR 0786 §1.5): a per-World service that keeps the cells near its streaming sources loaded
 * and active, within per-frame budgets. Renderer-free: it drives loading and activation through ports (`CellLoader`,
 * `CellActivator`) that wave 2 implements (the cell loader worker and asset residency, T13; activation of rows,
 * colliders and actors, T14–T15). Internal: not public API (the public facade is `WorldPartition`, T28).
 *
 * Contract (the port) written by the M8 lead before wave 1; the service itself is T5.
 */
import type { CellKey, CellState, CellStateCode, LayerState, PartitionManifest, PartitionStats, SourceState, StreamingBudgets, Bounds6 } from "./types";

/** The clock streaming measures its budget with (0547's clock port; milliseconds). */
export interface StreamingClock {
  now(): number;
}

/** What the service tells a loader when a cell finished loading, or failed. */
export interface CellLoadSink {
  loaded(key: CellKey): void;
  failed(key: CellKey, reason: string): void;
}

/**
 * Loads cells off the game thread (T13: the worker, asset residency, rows prepared hidden). `load` starts a load and
 * returns at once; the loader calls the sink it was bound with later, from the game thread. At most `maxLoadingCells`
 * loads are in flight at once.
 */
export interface CellLoader {
  bind(sink: CellLoadSink): void;
  /** Starts loading `key` (its record is `manifest.cells[index]`); `layers` is a bit mask of the content layers to load. */
  load(key: CellKey, index: number, layers: number): void;
  /** Abandons a load in flight; the sink isn't called for it. */
  cancel(key: CellKey): void;
  /** Releases a loaded cell's buffers and asset references. */
  unload(key: CellKey): void;
}

/**
 * Activates and deactivates loaded cells in slices (T14, T15): rows shown, colliders inserted, actors instantiated and
 * started. Each call does work until it is done (returns true) or the clock passes `deadline` (returns false, and is
 * called again next frame).
 */
export interface CellActivator {
  activate(key: CellKey, deadline: number): boolean;
  deactivate(key: CellKey, deadline: number): boolean;
}

/** Answers whether a cell's bounds are in the main view, so cells in view load first (§1.5). */
export interface CellViewTest {
  inView(bounds: Bounds6): boolean;
}

/** A cell event's listener: the cell's key and its bounds. */
export type CellListener = (key: CellKey, bounds: Bounds6) => void;

/** `prepare`'s options (§1.7). */
export interface PrepareOptions {
  /** Metres around the point to activate (default the partition's `activateRange`). */
  readonly radius?: number;
  /** Hold the World (0615) until ready, with no budget. The facade (T28) applies the hold; the service only unbudgets. */
  readonly hold?: boolean;
}

/** The service's port (§1.5, §1.7). */
export interface PartitionService {
  readonly manifest: PartitionManifest;
  readonly stats: PartitionStats;
  /** A source's state slot (created on first use), written in place each frame by `sources.ts`. */
  source(id: number): SourceState;
  removeSource(id: number): void;
  /** One frame's streaming work, stopping when `budgetMs` of the clock has passed. */
  tick(budgetMs: number): void;
  /** The cells the sources want this frame, each with the state they want it in (`LOADED` or `ACTIVE`). Reused each tick. */
  wanted(): ReadonlyMap<CellKey, CellStateCode>;
  stateOf(key: CellKey): CellStateCode;
  /** The least advanced state of the cells covering a point, at any level; "active" where no cell has content. */
  stateAt(x: number, y: number, z: number): CellState;
  /** Loads and activates the cells around a point; resolves when they are active. */
  prepare(x: number, y: number, z: number, options?: PrepareOptions): Promise<void>;
  setLayer(name: string, state: LayerState): void;
  layer(name: string): LayerState;
  onCellActivated(listener: CellListener): () => void;
  onCellDeactivating(listener: CellListener): () => void;
}

/** What `createPartitionService` needs. */
export interface PartitionServiceOptions {
  readonly manifest: PartitionManifest;
  readonly budgets: StreamingBudgets;
  readonly clock: StreamingClock;
  readonly loader: CellLoader;
  readonly activator: CellActivator;
  readonly view?: CellViewTest | null;
}

/** The service. */
export function createPartitionService(options: PartitionServiceOptions): PartitionService {
  void options;
  throw new Error("partition service: not built yet (ADR 0786 T5)");
}
