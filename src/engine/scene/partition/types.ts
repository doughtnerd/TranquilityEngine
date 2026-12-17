/**
 * World partition's shared types (ADR 0786 §1): the scene's `partition` settings, cell keys and states, content
 * layers, streaming sources, the built manifest (`partition.json`) and the streaming budgets. Renderer-free: nothing
 * here, nor anywhere in `scene/partition/`, imports Babylon, Rapier or the renderer. Internal: not public API (the
 * public facade, `WorldPartition`, is wave 3, T28).
 *
 * Contract written by the M8 lead before wave 1.
 */

/** A scene's `partition` settings (§1.1; read leniently, 0279, by `settings.ts`). Distances in metres. */
export interface PartitionSettings {
  readonly enabled: boolean;
  /** Level-0 cell edge (Unreal's default 12,800 cm). */
  readonly cellSize: number;
  /** Cells within this distance of a source load (decode, prepare). */
  readonly loadRange: number;
  /** Cells within this distance activate (drawn, colliding, behaviours running). */
  readonly activateRange: number;
  /** Levels of the loose hierarchical grid: level k's cells are `cellSize × 2^k`. 1 to `MAX_LEVELS`. */
  readonly levels: number;
  /** Cells span the world's height (Unreal's "Is 2D"); otherwise they are cubes. */
  readonly is2D: boolean;
  /** The fixed physics origin `P` (§3.4): Rapier works in `world − P`. */
  readonly physicsOrigin: readonly [number, number, number];
  /** The HLOD description (`*.hlod.json`, §2), or null. */
  readonly hlod: string | null;
}

/** The settings a scene gets for a field it leaves out (§1.1's example). */
export const DEFAULT_PARTITION: PartitionSettings = {
  enabled: false,
  cellSize: 128,
  loadRange: 320,
  activateRange: 256,
  levels: 4,
  is2D: true,
  physicsOrigin: [0, 0, 0],
  hlod: null,
};

/** The most levels a partition can have (a cell key holds the level in 4 bits). */
export const MAX_LEVELS = 8;

/**
 * A cell: its level and integer grid coordinates packed in one number (`grid.ts`'s `cellKey`), so sets of cells are
 * typed arrays and maps keyed by number, never strings, on the game thread. `partition.json` writes keys as text
 * (`"L,x,z"`, `grid.ts`'s `cellKeyText`).
 */
export type CellKey = number;

/**
 * A cell's state on the service (§1.5). The public `stateAt` folds the transitional states: `loading` → "loading",
 * `activating` and `deactivating` → "loaded".
 */
export const CellStateCode = {
  UNLOADED: 0,
  LOADING: 1,
  LOADED: 2,
  ACTIVATING: 3,
  ACTIVE: 4,
  DEACTIVATING: 5,
} as const;
export type CellStateCode = (typeof CellStateCode)[keyof typeof CellStateCode];

/** A cell's state as the public API reports it (§1.7). */
export type CellState = "unloaded" | "loading" | "loaded" | "active";

/** A content layer's state (§1.1, §1.7: `WorldPartition.setLayer`). The default layer is always `active`. */
export type LayerState = "active" | "loaded" | "unloaded";

/** The name of the layer every node without `Streaming.layers` is on. */
export const DEFAULT_LAYER = "";

/** How a node is streamed (`Streaming.mode`, §1.2). */
export type StreamingMode = "auto" | "static" | "actor" | "always";

/** A streaming source's priority (§1.4): `high` sources (a teleport target, a cutscene's next shot) load first. */
export type SourcePriority = "normal" | "high";

/**
 * What the service knows of one streaming source each frame (§1.4): the `StreamingSource` component's fields and its
 * node's world position and velocity, written in place by `sources.ts` (no object per frame).
 */
export interface SourceState {
  x: number;
  y: number;
  z: number;
  /** World velocity, metres a second (for `predict`). */
  vx: number;
  vy: number;
  vz: number;
  rangeScale: number;
  priority: SourcePriority;
  /** Seconds of velocity to look ahead. */
  predict: number;
}

/** A source's fields before a node supplies its position (`StreamingSource`'s defaults, §1.4). */
export const DEFAULT_SOURCE = { rangeScale: 1, priority: "normal" as SourcePriority, predict: 1.5 } as const;

/** Axis-aligned bounds: min x, y, z then max x, y, z. */
export type Bounds6 = readonly [number, number, number, number, number, number];

/** One cell as `partition.json` lists it (§1.3; about 100 bytes a cell). */
export interface CellRecord {
  /** `"L,x,z"`. */
  readonly key: string;
  /** Its content's bounds (may extend half a cell past the grid square, §1.1). */
  readonly bounds: Bounds6;
  /** Its entry in `cells.mycocells`: byte offset and length (compressed). */
  readonly offset: number;
  readonly length: number;
  /** Indices into `PartitionManifest.assets`. */
  readonly assets: readonly number[];
  /** Indices into `PartitionManifest.layers` of the layers it has content on (the default layer is index 0). */
  readonly layers: readonly number[];
}

/** One HLOD cell as `partition.json` lists it (§2.3). */
export interface HlodCellRecord {
  /** Index into the HLOD description's layers. */
  readonly layer: number;
  /** `"L,x,z"` in the HLOD layer's own grid (`cells × cellSize` squares). */
  readonly key: string;
  readonly bounds: Bounds6;
  /** Its entry in `hlod.mycocells`. */
  readonly offset: number;
  readonly length: number;
}

/** `partition.json` (§1.3), read at scene load. */
export interface PartitionManifest {
  readonly format: typeof PARTITION_FORMAT;
  readonly settings: PartitionSettings;
  /** Layer names; index 0 is the default layer (`DEFAULT_LAYER`). */
  readonly layers: readonly string[];
  /** Asset paths the cells need (models, materials, textures, packages). */
  readonly assets: readonly string[];
  readonly cells: readonly CellRecord[];
  readonly hlodCells: readonly HlodCellRecord[];
  /** The scene hash the build is of (§1.3: the cache is rebuilt when it changes). */
  readonly sceneHash: string;
}

/** `partition.json`'s format tag. */
export const PARTITION_FORMAT = "myco.partition@1";

/**
 * The streaming budgets (§1.5, §1.11; tier fields, estimates until spike S1). The service stops starting new work
 * when a frame's streaming time passes `streamingBudgetMs`.
 */
export interface StreamingBudgets {
  /** Game-thread streaming time a frame, milliseconds. */
  readonly streamingBudgetMs: number;
  /** Cells loading at once (Unreal's `wp.Runtime.MaxLoadingStreamingCells`). */
  readonly maxLoadingCells: number;
  /** Fixed colliders inserted or removed a frame. */
  readonly collidersPerFrame: number;
  /** Actor nodes instantiated a frame. */
  readonly actorNodesPerFrame: number;
  /** Static rows uploaded a frame. */
  readonly rowsPerFrame: number;
  /** Bytes of streamed cells and assets before residency evicts. */
  readonly streamingMemory: number;
}

/** High's budgets (§1.11). */
export const DEFAULT_BUDGETS: StreamingBudgets = {
  streamingBudgetMs: 2,
  maxLoadingCells: 4,
  collidersPerFrame: 256,
  actorNodesPerFrame: 64,
  rowsPerFrame: 8000,
  streamingMemory: 1 << 30,
};

/** The service's counters (§1.7 `stats`; Profiler rows are wave 3, T30). Written in place. */
export interface PartitionStats {
  /** Cells per `CellStateCode`. */
  readonly cellsByState: Uint32Array;
  /** Frames whose streaming work passed the budget. */
  framesOverBudget: number;
  /** Cells waiting to start loading (over `maxLoadingCells`). */
  cellsPending: number;
  /** Buffer pool misses (`bufferPool.ts`). */
  poolMisses: number;
  /** Bytes resident (cells' buffers and assets). */
  bytesResident: number;
  /** Cell loads that failed (the loader's `failed`). */
  loadFailures: number;
}
