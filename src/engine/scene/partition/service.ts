/**
 * The streaming service (ADR 0786 §1.5): a per-World service that keeps the cells near its streaming sources loaded
 * and active, within per-frame budgets. Renderer-free: it drives loading and activation through ports (`CellLoader`,
 * `CellActivator`) that wave 2 implements (the cell loader worker and asset residency, T13; activation of rows,
 * colliders and actors, T14–T15). Internal: not public API (the public facade is `WorldPartition`, T28).
 *
 * Contract (the port) written by the M8 lead before wave 1; the service itself is T5's.
 */
import { cellLevel, cellSpan, cellX, cellY, cellZ, distanceToCell, levelCellSize, parseCellKey } from "./grid";
import { CellStateCode, DEFAULT_LAYER, DEFAULT_SOURCE, type Bounds6, type CellKey, type CellState, type LayerState, type PartitionManifest, type PartitionSettings, type PartitionStats, type SourceState, type StreamingBudgets } from "./types";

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

/** What the service tells an HLOD loader's caller when a proxy finished loading, or failed (§2.3). */
export interface HlodLoadSink {
  loaded(index: number): void;
  failed(index: number, reason: string): void;
}

/**
 * Loads HLOD proxies (§2.3): `index` is the proxy's place in `manifest.hlodCells`. Like `CellLoader`, `load` returns at
 * once and the sink is called later from the game thread; proxy loads share `maxLoadingCells` with cell loads.
 */
export interface HlodLoader {
  bind(sink: HlodLoadSink): void;
  load(index: number): void;
  cancel(index: number): void;
  unload(index: number): void;
}

/** An HLOD layer as streaming reads it (`models/hlod/types.ts`'s `HlodLayer`, the fields that matter here). */
export interface HlodLayerRange {
  /** An HLOD cell covers `cells × cells` partition cells (its unload band is half its edge). */
  readonly cells: number;
  /** Metres from a source within which its proxies load, or "always" (loaded with the scene). */
  readonly loadRange: number | "always";
}

/** HLOD proxies' streaming (§2.3): the description's layers, by `HlodCellRecord.layer`, and their loader. */
export interface HlodStreaming {
  readonly layers: readonly HlodLayerRange[];
  readonly loader: HlodLoader;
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
  /** The state of `manifest.cells[index]` (by index: no key passed, nothing boxed in a per-frame caller). */
  cellState(index: number): CellStateCode;
  /**
   * Whether `manifest.cells[index]` is active but no longer wanted active, kept so while the deactivation gate holds it
   * (`PartitionServiceOptions.deactivation`): the outgoing side of an HLOD crossfade.
   */
  cellLeaving(index: number): boolean;
  /** The state of HLOD proxy `manifest.hlodCells[index]`: `UNLOADED`, `LOADING` or `LOADED` (proxies don't activate). */
  hlodState(index: number): CellStateCode;
  /** HLOD proxies loaded now. */
  readonly hlodLoaded: number;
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
  /** HLOD proxies' streaming; none: `manifest.hlodCells` are not loaded. */
  readonly hlod?: HlodStreaming | null;
  /** When an active cell no longer wanted active may start deactivating (none: at once). */
  readonly deactivation?: CellDeactivationGate | null;
}

/**
 * Holds an active cell the sources no longer want active until what stands in for it is whole (§2.1: the HLOD
 * selection, while the cell's proxy crossfades in over it). Asked once a tick for each such cell, by manifest index.
 */
export interface CellDeactivationGate {
  mayDeactivate(index: number): boolean;
}

/** The service. */
export function createPartitionService(options: PartitionServiceOptions): PartitionService {
  return new StreamingService(options);
}

const S = CellStateCode;

/** A source the service keeps for `prepare` until its cells are active. */
interface Preparation {
  readonly source: SourceState;
  readonly id: number;
  readonly radius: number;
  readonly hold: boolean;
  readonly resolve: () => void;
}

/**
 * The service (T5). Per tick, with no allocation in the steady state:
 * 1. **Wanted set:** every source's predicted position, each level, the cells within its unload range by grid
 *    arithmetic (`grid.ts`); a cell is wanted active within the activate range, loaded within the load range, and kept
 *    in the state it has inside the hysteresis band (unload at `loadRange + cellSize/2`, deactivate at
 *    `activateRange + cellSize/4`, both times the source's `rangeScale`). Content layers cap it: a cell with no layer
 *    on is unwanted, one whose layers are only `loaded` is wanted loaded at most.
 * 2. **Release:** loads of unwanted cells are cancelled, loaded unwanted cells unloaded, active ones start deactivating
 *    once the deactivation gate lets them (until then they stay active and `cellLeaving`: the HLOD crossfade's
 *    outgoing side, §2.1, so a far cell's content stays drawn until its proxy is whole).
 * 3. **Work, until the budget is spent,** in priority order (`high` sources first, then cells in view, then nearest):
 *    deactivation slices, activation slices, then new loads up to `maxLoadingCells` in flight.
 *
 * **HLOD proxies (§2.3)** stream alongside: a proxy is wanted within its layer's `loadRange` of a source (times the
 * source's `rangeScale`; an "always" layer is always wanted), kept inside a band of half its HLOD cell's edge, and
 * loaded nearest first with the load slots the cells left. They load and unload; whether a loaded proxy draws is the
 * renderer's HLOD selection (`render/hlod/selection.ts`).
 */
class StreamingService implements PartitionService {
  readonly manifest: PartitionManifest;
  readonly stats: PartitionStats;
  private readonly settings: PartitionSettings;
  private readonly budgets: StreamingBudgets;
  private readonly clock: StreamingClock;
  private readonly loader: CellLoader;
  private readonly activator: CellActivator;
  private readonly view: CellViewTest | null;
  private readonly gate: CellDeactivationGate | null;

  /** Per manifest cell. */
  private readonly keys: Float64Array;
  private readonly index = new Map<CellKey, number>();
  private readonly state: Uint8Array;
  private readonly want: Uint8Array;
  /** Lower is sooner. */
  private readonly score: Float64Array;
  private readonly layerMask: Uint32Array;
  private readonly boxes: Bounds6[];
  /** Cells marked wanted this tick (to clear the marks next tick). */
  private readonly marked: Int32Array;
  private markedCount = 0;
  /** Cells not unloaded. */
  private readonly live: Int32Array;
  private liveCount = 0;
  private readonly livePos: Int32Array;
  /** Scratch for ordering work. */
  private readonly order: Int32Array;
  private inFlight = 0;

  private readonly sourceList: SourceState[] = [];
  private readonly sourceIds: number[] = [];
  private readonly preparations: Preparation[] = [];
  private nextPrepareId = -2;

  private readonly layerNames: readonly string[];
  private readonly layerStates: LayerState[];
  /** Bit masks of the layers that are on (not unloaded) and active. */
  private layersOn = 1;
  private layersActive = 1;

  private readonly activated: CellListener[] = [];
  private readonly deactivating: CellListener[] = [];
  private readonly wantedView = new Map<CellKey, CellStateCode>();

  /** HLOD proxies, per `manifest.hlodCells` (§2.3). */
  private readonly hlodLoader: HlodLoader | null;
  private readonly hlodState_: Uint8Array;
  private readonly hlodWant: Uint8Array;
  private readonly hlodScore: Float64Array;
  /** Load range per proxy, metres (Infinity: "always"; -1: its layer isn't in the description). */
  private readonly hlodRange: Float64Array;
  /** Half the proxy's HLOD cell edge: its unload band. */
  private readonly hlodPad: Float64Array;
  private readonly hlodOrder: Int32Array;
  private hlodLoadedCount = 0;

  // The source being walked (fields updated in place each frame; no closure, no boxed argument).
  private vSource: SourceState | null = null;
  private vActivate = 0;
  private vLoad = 0;
  private vDeactivate = 0;
  private vReach = 0;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private readonly span = new Int32Array(6);
  /** Per level, a dense table of cell indices over the cells' extent (-1 where no cell): lookups with no boxed key. */
  private readonly tables: { x0: number; y0: number; z0: number; w: number; h: number; d: number; cells: Int32Array }[] = [];

  constructor(options: PartitionServiceOptions) {
    this.manifest = options.manifest;
    this.settings = options.manifest.settings;
    this.budgets = options.budgets;
    this.clock = options.clock;
    this.loader = options.loader;
    this.activator = options.activator;
    this.view = options.view ?? null;
    this.gate = options.deactivation ?? null;
    const n = this.manifest.cells.length;
    this.keys = new Float64Array(n);
    this.state = new Uint8Array(n);
    this.want = new Uint8Array(n);
    this.score = new Float64Array(n);
    this.layerMask = new Uint32Array(n);
    this.marked = new Int32Array(n);
    this.live = new Int32Array(n);
    this.livePos = new Int32Array(n).fill(-1);
    this.order = new Int32Array(n);
    this.boxes = this.manifest.cells.map((c) => c.bounds);
    this.manifest.cells.forEach((c, i) => {
      const key = parseCellKey(c.key);
      if (this.index.has(key)) throw new Error(`partition service: cell ${c.key} is listed twice`);
      this.keys[i] = key;
      this.index.set(key, i);
      let mask = 0;
      for (const l of c.layers.length ? c.layers : [0]) if (l < 32) mask |= 1 << l;
      this.layerMask[i] = mask >>> 0;
    });
    this.buildTables();
    this.layerNames = this.manifest.layers.length ? this.manifest.layers : [DEFAULT_LAYER];
    this.layerStates = this.layerNames.map(() => "active" as LayerState);
    this.layerMasks(); // every layer starts active, not only the default one
    const byState = new Uint32Array(6);
    byState[S.UNLOADED] = n;
    this.stats = { cellsByState: byState, framesOverBudget: 0, cellsPending: 0, poolMisses: 0, bytesResident: 0, loadFailures: 0 };
    this.loader.bind({ loaded: (key) => this.loaded(key), failed: (key, reason) => this.failed(key, reason) });
    const hlod = options.hlod ?? null;
    const hlodCells = hlod ? this.manifest.hlodCells : [];
    const m = hlodCells.length;
    this.hlodLoader = hlod?.loader ?? null;
    this.hlodState_ = new Uint8Array(m);
    this.hlodWant = new Uint8Array(m);
    this.hlodScore = new Float64Array(m);
    this.hlodRange = new Float64Array(m);
    this.hlodPad = new Float64Array(m);
    this.hlodOrder = new Int32Array(m);
    hlodCells.forEach((c, h) => {
      const layer = hlod!.layers[c.layer];
      this.hlodRange[h] = !layer ? -1 : layer.loadRange === "always" ? Infinity : Math.max(0, layer.loadRange);
      this.hlodPad[h] = layer ? (Math.max(1, layer.cells) * this.settings.cellSize) / 2 : 0;
    });
    this.hlodLoader?.bind({ loaded: (h) => this.hlodLoadedNow(h), failed: (h, reason) => this.hlodFailed(h, reason) });
  }

  private buildTables(): void {
    for (let level = 0; level < this.settings.levels; level++) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < this.keys.length; i++) {
        const k = this.keys[i]!;
        if (cellLevel(k) !== level) continue;
        x0 = Math.min(x0, cellX(k));
        x1 = Math.max(x1, cellX(k));
        y0 = Math.min(y0, cellY(k));
        y1 = Math.max(y1, cellY(k));
        z0 = Math.min(z0, cellZ(k));
        z1 = Math.max(z1, cellZ(k));
      }
      if (x0 > x1) {
        this.tables.push({ x0: 0, y0: 0, z0: 0, w: 0, h: 0, d: 0, cells: new Int32Array(0) });
        continue;
      }
      const w = x1 - x0 + 1, h = y1 - y0 + 1, d = z1 - z0 + 1;
      const cells = new Int32Array(w * h * d).fill(-1);
      for (let i = 0; i < this.keys.length; i++) {
        const k = this.keys[i]!;
        if (cellLevel(k) === level) cells[((cellX(k) - x0) * h + (cellY(k) - y0)) * d + (cellZ(k) - z0)] = i;
      }
      this.tables.push({ x0, y0, z0, w, h, d, cells });
    }
  }

  /** The manifest index of cell `(x, y, z)` at `level`, or -1. */
  private lookup(level: number, x: number, y: number, z: number): number {
    const t = this.tables[level];
    if (!t) return -1;
    const ix = x - t.x0, iy = y - t.y0, iz = z - t.z0;
    if (ix < 0 || ix >= t.w || iy < 0 || iy >= t.h || iz < 0 || iz >= t.d) return -1;
    return t.cells[(ix * t.h + iy) * t.d + iz]!;
  }

  // --- sources ------------------------------------------------------------------------------------------------------

  source(id: number): SourceState {
    const at = this.sourceIds.indexOf(id);
    if (at >= 0) return this.sourceList[at]!;
    const s: SourceState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rangeScale: DEFAULT_SOURCE.rangeScale, priority: DEFAULT_SOURCE.priority, predict: DEFAULT_SOURCE.predict };
    this.sourceIds.push(id);
    this.sourceList.push(s);
    return s;
  }

  removeSource(id: number): void {
    const at = this.sourceIds.indexOf(id);
    if (at < 0) return;
    this.sourceIds.splice(at, 1);
    this.sourceList.splice(at, 1);
  }

  // --- layers -------------------------------------------------------------------------------------------------------

  setLayer(name: string, state: LayerState): void {
    const i = this.layerNames.indexOf(name);
    if (i < 0) throw new Error(`partition service: no content layer "${name}" (layers: ${this.layerNames.filter((l) => l).join(", ") || "none"})`);
    if (i === 0 && name === DEFAULT_LAYER && state !== "active") throw new Error("partition service: the default layer is always active");
    this.layerStates[i] = state;
    this.layerMasks();
  }

  /** The bit masks of the layers on and active, from their states. */
  private layerMasks(): void {
    let on = 0, active = 0;
    this.layerStates.forEach((s, k) => {
      if (k >= 32) return;
      if (s !== "unloaded") on |= 1 << k;
      if (s === "active") active |= 1 << k;
    });
    this.layersOn = on >>> 0;
    this.layersActive = active >>> 0;
  }

  layer(name: string): LayerState {
    const i = this.layerNames.indexOf(name);
    if (i < 0) throw new Error(`partition service: no content layer "${name}"`);
    return this.layerStates[i]!;
  }

  // --- queries ------------------------------------------------------------------------------------------------------

  wanted(): ReadonlyMap<CellKey, CellStateCode> {
    this.wantedView.clear();
    for (let k = 0; k < this.markedCount; k++) {
      const i = this.marked[k]!;
      this.wantedView.set(this.keys[i]!, this.want[i] as CellStateCode);
    }
    return this.wantedView;
  }

  stateOf(key: CellKey): CellStateCode {
    const i = this.index.get(key);
    return i === undefined ? S.UNLOADED : (this.state[i] as CellStateCode);
  }

  cellState(index: number): CellStateCode {
    return (this.state[index] ?? S.UNLOADED) as CellStateCode;
  }

  cellLeaving(index: number): boolean {
    return this.state[index] === S.ACTIVE && this.want[index] !== S.ACTIVE;
  }

  hlodState(index: number): CellStateCode {
    return (this.hlodState_[index] ?? S.UNLOADED) as CellStateCode;
  }

  get hlodLoaded(): number {
    return this.hlodLoadedCount;
  }

  stateAt(x: number, y: number, z: number): CellState {
    let least = 3; // 0 unloaded, 1 loading, 2 loaded, 3 active
    const st0 = this.settings;
    for (let level = 0; level < st0.levels; level++) {
      const size = levelCellSize(st0, level);
      const i = this.lookup(level, Math.floor(x / size), st0.is2D ? 0 : Math.floor(y / size), Math.floor(z / size));
      if (i < 0) continue;
      const st = this.state[i]!;
      const rank = st === S.UNLOADED ? 0 : st === S.LOADING ? 1 : st === S.ACTIVE ? 3 : 2;
      if (rank < least) least = rank;
    }
    return least === 0 ? "unloaded" : least === 1 ? "loading" : least === 2 ? "loaded" : "active";
  }

  onCellActivated(listener: CellListener): () => void {
    return listen(this.activated, listener);
  }

  onCellDeactivating(listener: CellListener): () => void {
    return listen(this.deactivating, listener);
  }

  prepare(x: number, y: number, z: number, options: PrepareOptions = {}): Promise<void> {
    const radius = options.radius ?? this.settings.activateRange;
    return new Promise<void>((resolve) => {
      const id = this.nextPrepareId--;
      const s = this.source(id);
      s.x = x;
      s.y = y;
      s.z = z;
      s.priority = "high";
      s.predict = 0;
      // The source's ranges are the partition's: scale them so `radius` is the activate range.
      s.rangeScale = this.settings.activateRange > 0 ? radius / this.settings.activateRange : 1;
      this.preparations.push({ source: s, id, radius, hold: options.hold ?? false, resolve });
    });
  }

  // --- the tick -----------------------------------------------------------------------------------------------------

  tick(budgetMs: number): void {
    const start = this.clock.now();
    const hold = this.preparations.some(isHeld);
    const deadline = hold ? Infinity : start + budgetMs;
    this.mark();
    this.markHlod();
    this.release();
    this.releaseHlod();
    this.work(deadline);
    this.loadHlod(deadline);
    this.settlePreparations();
    if (this.clock.now() - start > budgetMs && !hold) this.stats.framesOverBudget++;
  }

  /** Step 1: the wanted set. */
  private mark(): void {
    for (let k = 0; k < this.markedCount; k++) {
      const i = this.marked[k]!;
      this.want[i] = 0;
      this.score[i] = Infinity;
    }
    this.markedCount = 0;
    const st = this.settings;
    const unloadPad = st.cellSize / 2, deactivatePad = st.cellSize / 4;
    for (let s = 0; s < this.sourceList.length; s++) {
      const src = this.sourceList[s]!;
      const scale = src.rangeScale;
      this.vSource = src;
      this.vActivate = st.activateRange * scale;
      this.vLoad = st.loadRange * scale;
      this.vDeactivate = (st.activateRange + deactivatePad) * scale;
      const reach = (this.vReach = (st.loadRange + unloadPad) * scale);
      this.vx = src.x + src.vx * src.predict;
      this.vy = src.y + src.vy * src.predict;
      this.vz = src.z + src.vz * src.predict;
      for (let level = 0; level < st.levels; level++) {
        const span = cellSpan(st, level, this.vx, this.vy, this.vz, reach, this.span);
        for (let x = span[0]!; x <= span[1]!; x++) for (let y = span[2]!; y <= span[3]!; y++) for (let z = span[4]!; z <= span[5]!; z++) this.visit(level, x, y, z);
      }
    }
    this.vSource = null;
  }

  /** Cell `(x, y, z)` at `level` for the source being walked: marks it wanted when it's within the source's reach. */
  private visit(level: number, x: number, y: number, z: number): void {
    const i = this.lookup(level, x, y, z);
    if (i < 0) return;
    // Distance from the source to the cell's loose box (`grid.ts`'s `distanceToCell`, inline).
    const size = levelCellSize(this.settings, level), half = size / 2;
    const gx = gap(this.vx, x * size - half, (x + 1) * size + half);
    const gz = gap(this.vz, z * size - half, (z + 1) * size + half);
    const gy = this.settings.is2D ? 0 : gap(this.vy, y * size - half, (y + 1) * size + half);
    const d = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (d > this.vReach) return;
    const mask = this.layerMask[i]!;
    if ((mask & this.layersOn) === 0) return;
    const current = this.state[i]!;
    let w: number;
    if (d <= this.vActivate) w = S.ACTIVE;
    else if (d <= this.vDeactivate && (current === S.ACTIVE || current === S.ACTIVATING)) w = S.ACTIVE; // the deactivate band
    else if (d <= this.vLoad) w = S.LOADED;
    else if (current !== S.UNLOADED) w = S.LOADED; // inside the unload band: keep what is there
    else return;
    if (w === S.ACTIVE && (mask & this.layersActive) === 0) w = S.LOADED;
    if (this.want[i] === 0) {
      this.marked[this.markedCount++] = i;
      this.score[i] = Infinity;
    }
    if (w > this.want[i]!) this.want[i] = w;
    const src = this.vSource!;
    // Ties (loose boxes overlap, so several cells are at distance 0) go to the cell whose centre is nearest.
    const cx = (x + 0.5) * size - src.x, cz = (z + 0.5) * size - src.z, cy = this.settings.is2D ? 0 : (y + 0.5) * size - src.y;
    const sc = (src.priority === "high" ? 0 : 2e9) + (this.view && !this.view.inView(this.boxes[i]!) ? 1e9 : 0) + d + 1e-3 * Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (sc < this.score[i]!) this.score[i] = sc;
  }

  /** Step 2: release what isn't wanted. */
  private release(): void {
    for (let k = this.liveCount - 1; k >= 0; k--) {
      const i = this.live[k]!;
      const w = this.want[i]!, st = this.state[i]!;
      if (st === S.LOADING && w === 0) {
        this.loader.cancel(this.keys[i]!);
        this.inFlight--;
        this.setState(i, S.UNLOADED);
      } else if (st === S.LOADED && w === 0) {
        this.loader.unload(this.keys[i]!);
        this.setState(i, S.UNLOADED);
      } else if ((st === S.ACTIVE || st === S.ACTIVATING) && w !== S.ACTIVE) {
        if (st === S.ACTIVE && this.gate && !this.gate.mayDeactivate(i)) continue; // leaving: held while its proxy fades in
        if (st === S.ACTIVE) this.emit(this.deactivating, i);
        this.setState(i, S.DEACTIVATING);
      }
    }
  }

  /** Step 3: slices of work in priority order until the deadline. */
  private work(deadline: number): void {
    // Deactivations (they free memory and colliders), nearest first is irrelevant: in live order.
    for (let k = 0; k < this.liveCount; k++) {
      const i = this.live[k]!;
      if (this.state[i] !== S.DEACTIVATING) continue;
      if (this.clock.now() >= deadline) return this.countPending();
      if (this.activator.deactivate(this.keys[i]!, deadline)) {
        if (this.want[i] === 0) {
          this.loader.unload(this.keys[i]!);
          this.setState(i, S.UNLOADED);
          k--; // setState swapped another cell into slot k
        } else this.setState(i, S.LOADED);
      }
    }
    // Activations: cells activating or loaded and wanted active, by score.
    let n = 0;
    for (let k = 0; k < this.liveCount; k++) {
      const i = this.live[k]!;
      const st = this.state[i]!;
      if (st === S.ACTIVATING || (st === S.LOADED && this.want[i] === S.ACTIVE)) this.order[n++] = i;
    }
    this.sortByScore(n);
    for (let k = 0; k < n; k++) {
      const i = this.order[k]!;
      if (this.clock.now() >= deadline) return this.countPending();
      if (this.state[i] === S.LOADED) this.setState(i, S.ACTIVATING);
      if (this.activator.activate(this.keys[i]!, deadline)) {
        this.setState(i, S.ACTIVE);
        this.emit(this.activated, i);
      }
    }
    // Loads: unloaded wanted cells, by score, while slots are free.
    n = 0;
    for (let k = 0; k < this.markedCount; k++) {
      const i = this.marked[k]!;
      if (this.state[i] === S.UNLOADED) this.order[n++] = i;
    }
    this.sortByScore(n);
    let started = 0;
    for (; started < n && this.inFlight < this.budgets.maxLoadingCells; started++) {
      if (this.clock.now() >= deadline) break;
      const i = this.order[started]!;
      this.setState(i, S.LOADING);
      this.inFlight++;
      this.loader.load(this.keys[i]!, i, this.layerMask[i]! & this.layersOn);
    }
    this.stats.cellsPending = n - started;
  }

  private countPending(): void {
    let n = 0;
    for (let k = 0; k < this.markedCount; k++) if (this.state[this.marked[k]!] === S.UNLOADED) n++;
    this.stats.cellsPending = n;
  }

  private sortByScore(n: number): void {
    sortIndices(this.order, this.score, n);
  }

  // --- HLOD proxies (§2.3) ------------------------------------------------------------------------------------------

  /** The proxies the sources want: within their layer's load range, or inside the band and loaded already. */
  private markHlod(): void {
    const n = this.hlodRange.length;
    if (n === 0) return;
    this.hlodWant.fill(0);
    this.hlodScore.fill(Infinity);
    const is2D = this.settings.is2D;
    for (let h = 0; h < n; h++) {
      const range = this.hlodRange[h]!;
      if (range < 0) continue;
      if (range === Infinity) {
        this.hlodWant[h] = 1;
        this.hlodScore[h] = 0;
        continue;
      }
      const b = this.manifest.hlodCells[h]!.bounds;
      const loaded = this.hlodState_[h] !== S.UNLOADED;
      for (let s = 0; s < this.sourceList.length; s++) {
        const src = this.sourceList[s]!;
        const px = src.x + src.vx * src.predict, py = src.y + src.vy * src.predict, pz = src.z + src.vz * src.predict;
        const gx = gap(px, b[0], b[3]), gz = gap(pz, b[2], b[5]), gy = is2D ? 0 : gap(py, b[1], b[4]);
        const d = Math.sqrt(gx * gx + gy * gy + gz * gz);
        const scale = src.rangeScale;
        if (d > range * scale && !(loaded && d <= (range + this.hlodPad[h]!) * scale)) continue;
        this.hlodWant[h] = 1;
        const sc = (src.priority === "high" ? 0 : 2e9) + d;
        if (sc < this.hlodScore[h]!) this.hlodScore[h] = sc;
      }
    }
  }

  /** Proxies no longer wanted: loads cancelled, loaded ones unloaded. */
  private releaseHlod(): void {
    const loader = this.hlodLoader;
    if (!loader) return;
    for (let h = 0; h < this.hlodState_.length; h++) {
      if (this.hlodWant[h] === 1) continue;
      const st = this.hlodState_[h]!;
      if (st === S.LOADING) {
        loader.cancel(h);
        this.inFlight--;
        this.hlodState_[h] = S.UNLOADED;
      } else if (st === S.LOADED) {
        loader.unload(h);
        this.hlodState_[h] = S.UNLOADED;
        this.hlodLoadedCount--;
      }
    }
  }

  /** New proxy loads, nearest first, in the slots the cells left. */
  private loadHlod(deadline: number): void {
    const loader = this.hlodLoader;
    if (!loader || this.inFlight >= this.budgets.maxLoadingCells) return;
    let n = 0;
    for (let h = 0; h < this.hlodState_.length; h++) if (this.hlodWant[h] === 1 && this.hlodState_[h] === S.UNLOADED) this.hlodOrder[n++] = h;
    sortIndices(this.hlodOrder, this.hlodScore, n);
    for (let k = 0; k < n && this.inFlight < this.budgets.maxLoadingCells; k++) {
      if (this.clock.now() >= deadline) return;
      const h = this.hlodOrder[k]!;
      this.hlodState_[h] = S.LOADING;
      this.inFlight++;
      loader.load(h);
    }
  }

  private hlodLoadedNow(h: number): void {
    if (this.hlodState_[h] !== S.LOADING) return;
    this.inFlight--;
    this.hlodState_[h] = S.LOADED;
    this.hlodLoadedCount++;
  }

  private hlodFailed(h: number, reason: string): void {
    if (this.hlodState_[h] !== S.LOADING) return;
    this.inFlight--;
    this.stats.loadFailures++;
    this.hlodState_[h] = S.UNLOADED;
    console.warn(`[myco] partition: HLOD proxy ${this.manifest.hlodCells[h]!.key} failed to load: ${reason}`);
  }

  private settlePreparations(): void {
    for (let p = this.preparations.length - 1; p >= 0; p--) {
      const prep = this.preparations[p]!;
      if (!this.preparedAround(prep)) continue;
      this.preparations.splice(p, 1);
      this.removeSource(prep.id);
      prep.resolve();
    }
  }

  /** Whether every cell within `radius` of the preparation's point that has content on an active layer is active. */
  private preparedAround(prep: Preparation): boolean {
    for (let i = 0; i < this.keys.length; i++) {
      if ((this.layerMask[i]! & this.layersActive) === 0) continue;
      if (distanceToCell(this.settings, this.keys[i]!, prep.source.x, prep.source.y, prep.source.z) > prep.radius) continue;
      if (this.state[i] !== S.ACTIVE) return false;
    }
    return true;
  }

  // --- loader callbacks ---------------------------------------------------------------------------------------------

  private loaded(key: CellKey): void {
    const i = this.index.get(key);
    if (i === undefined || this.state[i] !== S.LOADING) return;
    this.inFlight--;
    this.setState(i, S.LOADED);
  }

  private failed(key: CellKey, reason: string): void {
    const i = this.index.get(key);
    if (i === undefined || this.state[i] !== S.LOADING) return;
    this.inFlight--;
    this.stats.loadFailures++;
    this.setState(i, S.UNLOADED);
    console.warn(`[myco] partition: cell ${this.manifest.cells[i]!.key} failed to load: ${reason}`);
  }

  // --- bookkeeping --------------------------------------------------------------------------------------------------

  private setState(i: number, to: number): void {
    const from = this.state[i]!;
    if (from === to) return;
    this.state[i] = to;
    this.stats.cellsByState[from]!--;
    this.stats.cellsByState[to]!++;
    if (from === S.UNLOADED) {
      this.livePos[i] = this.liveCount;
      this.live[this.liveCount++] = i;
    } else if (to === S.UNLOADED) {
      const at = this.livePos[i]!;
      const last = this.live[--this.liveCount]!;
      this.live[at] = last;
      this.livePos[last] = at;
      this.livePos[i] = -1;
    }
  }

  private emit(listeners: CellListener[], i: number): void {
    for (let k = 0; k < listeners.length; k++) listeners[k]!(this.keys[i]!, this.boxes[i]!);
  }
}

/** Insertion sort of `order[0..n)` by `score` (n is a few dozen cells; no comparator closure, no copy). */
function sortIndices(order: Int32Array, score: Float64Array, n: number): void {
  for (let a = 1; a < n; a++) {
    const v = order[a]!, sv = score[v]!;
    let b = a - 1;
    while (b >= 0 && score[order[b]!]! > sv) {
      order[b + 1] = order[b]!;
      b--;
    }
    order[b + 1] = v;
  }
}

const gap = (v: number, lo: number, hi: number): number => (v < lo ? lo - v : v > hi ? v - hi : 0);

const isHeld = (p: Preparation): boolean => p.hold;

function listen(list: CellListener[], listener: CellListener): () => void {
  list.push(listener);
  return () => {
    const i = list.indexOf(listener);
    if (i >= 0) list.splice(i, 1);
  };
}
