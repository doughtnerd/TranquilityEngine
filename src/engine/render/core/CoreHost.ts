/**
 * The render core's host (ADR 0827, ADR 0829; seam S4 of the proof's plan): the one object through which a renderer
 * drives the core. It owns the frame's calls, the handles and the records; the tables' memory is `CoreMemory`'s and
 * the scene's rows are `MeshWriter`'s.
 *
 * **One host a page.** The module holds one core, so one renderer has the host: {@link CoreHost.create} rejects
 * while another host lives, and {@link CoreHost.dispose} drops the core so the next one can be made.
 *
 * **A frame** is {@link CoreHost.frame}: each feed offered for the host's owner (`feeds.ts`) prepares, then
 * `frame_begin`, then the feeds write, then `plan`, then the feeds read the lists. The two halves are also public
 * ({@link CoreHost.beginFrame}, {@link CoreHost.plan}) for a caller that writes rows itself.
 *
 * **Handles.** A row of tables 1 to 5 is made with {@link CoreHost.alloc} and given back with {@link CoreHost.free}.
 * `alloc` takes from a pool of {@link POOL_ROWS} handles a table, filled again in `beginFrame` (`table_alloc_batch`),
 * so a frame's creates cost no call into the module; past the pool it asks the core for one (`table_try_alloc`), and
 * when the table is full it returns 0, counts the refusal and warns once. `beginFrame` reserves each row table for
 * the objects the caller says it holds or will make, the pool, and the rows freed in the last two frames, which the
 * core has not returned to its supply yet (ruling R41); it grows by half as much again at least, and never shrinks.
 *
 * **The logs** hold as many rows as the drawable table, so no log overflows (R40) at four bytes a row.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import {
  CAPACITIES,
  CASTER,
  CORE_CONFIG,
  DIAGNOSTICS,
  FRAME_FLAGS,
  FRAME_SETTINGS,
  INSTANCE,
  MOVED,
  PASS_RANGE,
  PLAN_FLAGS,
  PLAN_SUMMARY,
  STATUS_OK,
  WIRE_HEADER,
  type TableViews,
} from "./abi";
import { CoreMemory, type CoreTable, type RowTableId } from "./CoreMemory";
import { FEED_STUBS, feedsOf, type CoreFeed, type CorePart } from "./feeds";
import { renderCoreSwitches } from "./flags";
import { HANDLE_INDEX_MASK, MeshWriter } from "./MeshWriter";

/** Handles each row table's pool holds after `beginFrame`. */
export const POOL_ROWS = 256;

/**
 * What a frame may hold (`Capacities`, `proof-layouts.md` 2.8). For the row tables (`drawables` to `materials`) the
 * number is the **objects** the writers hold or will make this frame; the host adds the rows it needs beside them.
 * For the rest it is rows: `views × visSlots` view inputs, `ranges` pass ranges, `casters` caster rows and moved
 * entries, `instances` instance-stream entries. A capacity never goes down: the host keeps the largest it was given.
 */
export interface FrameCapacities {
  drawables: number;
  batches: number;
  meshes: number;
  submeshes: number;
  materials: number;
  views: number;
  passes: number;
  cascades: number;
  visSlots: number;
  instances: number;
  ranges: number;
  casters: number;
  arenaBytes: number;
  logRows: number;
}

/** What a frame is (`FrameSettings`, `proof-layouts.md` 2.8), but its flags: the host sets those from the switches. */
export interface FrameInputs {
  /** The frame's number. */
  frame: number;
  /** Seconds since the last frame. */
  dt: number;
  /** Seconds. */
  time: number;
  /** Rows of the view, pass and cascade-view tables written this frame. */
  viewCount: number;
  passCount: number;
  cascadeCount: number;
  /** The frame's render origin in world space, which the writers have already subtracted: x, y, z. */
  readonly renderOrigin: Float64Array;
  /** How many frames a moved caster stays "moving". */
  settleFrames: number;
  /** Have the core read every live row as written this frame (`FRAME_FLAGS.FULL_RESYNC`). */
  fullResync: boolean;
}

/** What `frame` is told of the frame: the rest of `FrameInputs` is the feeds'. */
export interface FrameClock {
  readonly frame: number;
  readonly dt: number;
  readonly time: number;
  /** The frame's render origin in world space: x, y, z. */
  readonly origin: ArrayLike<number>;
}

/** What `plan` returned (`PlanSummary`). One object, filled again by every `plan`. */
export interface PlanResult {
  frame: number;
  /** `frame_begin` was refused: the frame was skipped, no stage ran and the lists are empty (R35). */
  refused: boolean;
  /** The plan read every live row as written. */
  fullResync: boolean;
  viewCount: number;
  passCount: number;
  rangeCount: number;
  instanceCount: number;
  casterCount: number;
  movedCount: number;
  drawCalls: number;
  triangles: number;
  /** Microseconds of each stage: log, bounds, cull, lists, streams, casters. */
  readonly stageUs: Uint32Array;
}

/** The core's `Diagnostics` record. One object, filled again by every `diagnostics`. */
export interface CoreDiagnostics {
  staleWrites: number;
  createRefused: number;
  logOverflows: number;
  memoryBytes: number;
  growCount: number;
  /** Live rows of each table, by the table's id. */
  readonly rowsLive: Uint32Array;
  pipelinesPending: number;
  pipelinesDone: number;
  pipelinesFailed: number;
  resultsLost: number;
  errorsLost: number;
}

/**
 * One of the core's lists after `plan`: its first `count` rows are this frame's, in `columns` (one typed array a
 * column). Valid until the next `beginFrame`; the object is the host's and is filled again by the next call.
 */
export interface CoreList<T extends CoreTable> {
  count: number;
  columns: TableViews<T>;
}

const ROW_TABLES = 5;
/** The `FrameCapacities` field of each row table, by id. */
const ROW_FIELDS = [null, "drawables", "batches", "meshes", "submeshes", "materials"] as const;
const LIST_FIELDS = ["views", "passes", "cascades", "visSlots", "instances", "ranges", "casters", "arenaBytes"] as const;
const PARTS: readonly CorePart[] = ["extraction", "casterFeed", "cascades"];

let current: CoreHost | null = null;

/** See the file's header. */
export class CoreHost {
  /** The page's host, or null. */
  static get current(): CoreHost | null {
    return current;
  }

  /**
   * Loads the module if nothing has yet, and makes the core for `owner`: the object its feeds are offered for
   * (`offerFeed`). The feeds offered by now are asked to load their own code first (`CoreFeed.load`), so they run
   * from the host's first frame. Rejects when a feed's load does, while another host lives, when the module does not
   * match this engine's layout, and when the core refuses to start.
   */
  static async create(owner: object): Promise<CoreHost> {
    const memory = await CoreMemory.load();
    const feeds = feedsOf(owner), loads: Promise<void>[] = [];
    for (let i = 0; i < feeds.length; i++) {
      const load = feeds[i]!.load?.();
      if (load) loads.push(load);
    }
    await Promise.all(loads);
    if (current) throw new Error("The render core is already in use: its module holds one core, so one renderer a page has it. Dispose that host first.");
    const config = memory.call.args_ptr() >>> 0;
    memory.u32.fill(0, config >>> 2, (config + CORE_CONFIG.stride + 3) >>> 2); // every field 0: the defaults
    writeHeader(memory.data, config, CORE_CONFIG);
    const status = memory.call.core_init(config, CORE_CONFIG.stride);
    if (status !== STATUS_OK) throw new Error(`The render core did not start: core_init returned status ${status}.`);
    return (current = new CoreHost(owner, memory));
  }

  /** The scene's rows: tables 1 to 5. */
  readonly meshes: MeshWriter;
  /** The capacities `frame` hands the feeds: zero at the start of each frame. */
  readonly capacities: FrameCapacities = { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
  /** The settings `frame` hands the feeds. */
  readonly settings: FrameInputs = { frame: 0, dt: 0, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };

  private disposed = false;
  private refused = false;
  private warned = false;
  private refusals = 0;
  /** By table id: the pool's handles, of which `[next, filled)` are not yet handed out. */
  private readonly pools: Uint32Array[] = [];
  private readonly next = new Uint32Array(ROW_TABLES + 1);
  private readonly filled = new Uint32Array(ROW_TABLES + 1);
  /** By table id: handles the writers hold; rows freed since the last `beginFrame` and in the frame before; rows asked for. */
  private readonly live = new Uint32Array(ROW_TABLES + 1);
  private readonly freedNow = new Uint32Array(ROW_TABLES + 1);
  private readonly freedBefore = new Uint32Array(ROW_TABLES + 1);
  private readonly reserved = new Uint32Array(ROW_TABLES + 1);
  /** The largest capacity asked so far of each of `LIST_FIELDS`, and of the logs. */
  private readonly asked = new Uint32Array(LIST_FIELDS.length);
  private logRows = 0;
  private readonly run: number[] = [];
  private readonly aside: number[] = [];

  private readonly summary: PlanResult = { frame: 0, refused: false, fullResync: false, viewCount: 0, passCount: 0, rangeCount: 0, instanceCount: 0, casterCount: 0, movedCount: 0, drawCalls: 0, triangles: 0, stageUs: new Uint32Array(6) };
  private readonly report: CoreDiagnostics = { staleWrites: 0, createRefused: 0, logOverflows: 0, memoryBytes: 0, growCount: 0, rowsLive: new Uint32Array(16), pipelinesPending: 0, pipelinesDone: 0, pipelinesFailed: 0, resultsLost: 0, errorsLost: 0 };
  private readonly ranges: CoreList<typeof PASS_RANGE>;
  private readonly instances: CoreList<typeof INSTANCE>;
  private readonly casters: CoreList<typeof CASTER>;
  private readonly moved: CoreList<typeof MOVED>;

  private constructor(
    /** What this host's feeds are offered for. */
    readonly owner: object,
    /** The module and the tables' views. */
    readonly memory: CoreMemory,
  ) {
    this.meshes = new MeshWriter(memory);
    for (let t = 0; t <= ROW_TABLES; t++) this.pools.push(new Uint32Array(t ? POOL_ROWS : 0));
    this.ranges = { count: 0, columns: memory.views(PASS_RANGE) };
    this.instances = { count: 0, columns: memory.views(INSTANCE) };
    this.casters = { count: 0, columns: memory.views(CASTER) };
    this.moved = { count: 0, columns: memory.views(MOVED) };
  }

  /**
   * One frame of the core: the feeds of this host's owner prepare, `frame_begin`, the feeds write, `plan`, the feeds
   * read. A part whose switch is on and has no feed says once that it is not built. Returns the plan's summary.
   */
  frame(clock: FrameClock): PlanResult {
    const c = this.capacities, s = this.settings;
    c.drawables = c.batches = c.meshes = c.submeshes = c.materials = 0;
    c.views = c.passes = c.cascades = c.visSlots = c.instances = c.ranges = c.casters = c.arenaBytes = c.logRows = 0;
    s.frame = clock.frame;
    s.dt = clock.dt;
    s.time = clock.time;
    s.viewCount = s.passCount = s.cascadeCount = s.settleFrames = 0;
    s.fullResync = false;
    for (let i = 0; i < 3; i++) s.renderOrigin[i] = clock.origin[i]!;
    const feeds = feedsOf(this.owner);
    for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.prepare(this, c, s);
    for (let p = 0; p < PARTS.length; p++) if (renderCoreSwitches[PARTS[p]!] && !has(feeds, PARTS[p]!)) FEED_STUBS[PARTS[p]!].prepare(this, c, s);
    if (this.beginFrame(c, s)) for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.write(this);
    const summary = this.plan();
    if (!summary.refused) for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.apply(this, summary);
    return summary;
  }

  /**
   * `frame_begin`: reserves the tables for `capacities` and starts the frame `settings` describes. Rows are written
   * from here until `plan`. False when the core refused the memory (R35): the frame is skipped, nothing was touched,
   * and no row should be written until a later `beginFrame` returns true. Either way the tables may have moved; the
   * host's own writer has its views again, and whoever else keeps views takes them again (`CoreMemory.epoch`).
   */
  beginFrame(capacities: FrameCapacities, settings: FrameInputs): boolean {
    const memory = this.memory;
    const at = memory.call.args_ptr() >>> 0;
    // `FrameSettings` holds f64 fields: it starts on an 8-byte boundary.
    const settingsAt = at + Math.ceil(CAPACITIES.stride / 8) * 8;
    memory.u32.fill(0, at >>> 2, (settingsAt + FRAME_SETTINGS.stride + 3) >>> 2);
    const data = memory.data;
    writeHeader(data, at, CAPACITIES);
    const fields = CAPACITIES.fields;
    for (let t = 1; t <= ROW_TABLES; t++) {
      const objects = Math.max(capacities[ROW_FIELDS[t]!], this.live[t]!);
      const rows = 1 + objects + POOL_ROWS + this.freedNow[t]! + this.freedBefore[t]!;
      if (rows > this.reserved[t]!) this.reserved[t] = Math.max(rows, this.reserved[t]! + (this.reserved[t]! >>> 1));
      data.setUint32(at + fields[ROW_FIELDS[t]!].offset, this.reserved[t]!, true);
    }
    for (let i = 0; i < LIST_FIELDS.length; i++) {
      const name = LIST_FIELDS[i]!;
      if (capacities[name] > this.asked[i]!) this.asked[i] = capacities[name];
      data.setUint32(at + fields[name].offset, this.asked[i]!, true);
    }
    this.logRows = Math.max(this.logRows, capacities.logRows, this.reserved[1]!);
    data.setUint32(at + fields.logRows.offset, this.logRows, true);

    writeHeader(data, settingsAt, FRAME_SETTINGS);
    const f = FRAME_SETTINGS.fields;
    let flags = settings.fullResync ? FRAME_FLAGS.FULL_RESYNC : 0;
    if (renderCoreSwitches.extraction) flags |= FRAME_FLAGS.EXTRACTION;
    if (renderCoreSwitches.casterFeed) flags |= FRAME_FLAGS.CASTER_FEED;
    if (renderCoreSwitches.cascades) flags |= FRAME_FLAGS.CASCADES;
    data.setUint32(settingsAt + f.frame.offset, settings.frame, true);
    data.setUint32(settingsAt + f.flags.offset, flags, true);
    data.setFloat32(settingsAt + f.dt.offset, settings.dt, true);
    data.setUint16(settingsAt + f.viewCount.offset, settings.viewCount, true);
    data.setUint16(settingsAt + f.passCount.offset, settings.passCount, true);
    data.setUint16(settingsAt + f.cascadeCount.offset, settings.cascadeCount, true);
    data.setFloat64(settingsAt + f.time.offset, settings.time, true);
    for (let i = 0; i < 3; i++) data.setFloat64(settingsAt + f.renderOrigin.offset + i * 8, settings.renderOrigin[i]!, true);
    data.setUint16(settingsAt + f.settleFrames.offset, settings.settleFrames, true);

    this.refused = memory.call.frame_begin(at, settingsAt) !== STATUS_OK;
    if (!this.refused) {
      // What was freed two frames ago is back in the core's supply by now (R41).
      this.freedBefore.set(this.freedNow);
      this.freedNow.fill(0);
      for (let t = 1; t <= ROW_TABLES; t++) this.refill(t as RowTableId, at);
    }
    this.meshes.bind();
    return !this.refused;
  }

  /**
   * `plan`: the core applies the frees, reads the logs and runs its stages. Returns the summary, which the next
   * `plan` overwrites. The lists ({@link batchRanges} and the others) are this frame's from here.
   */
  plan(): PlanResult {
    const memory = this.memory;
    for (let t = 1; t <= ROW_TABLES; t++) {
      const stale = this.meshes.takeStale(t as RowTableId);
      if (stale) memory.call.table_stale(t, stale);
    }
    const at = memory.call.plan() >>> 0;
    const data = memory.data;
    const f = PLAN_SUMMARY.fields;
    const out = this.summary;
    const flags = data.getUint32(at + f.flags.offset, true);
    out.frame = data.getUint32(at + f.frame.offset, true);
    out.refused = (flags & PLAN_FLAGS.MEMORY_REFUSED) !== 0;
    out.fullResync = (flags & PLAN_FLAGS.FULL_RESYNC_DONE) !== 0;
    out.viewCount = data.getUint32(at + f.viewCount.offset, true);
    out.passCount = data.getUint32(at + f.passCount.offset, true);
    out.rangeCount = data.getUint32(at + f.rangeCount.offset, true);
    out.instanceCount = data.getUint32(at + f.instanceCount.offset, true);
    out.casterCount = data.getUint32(at + f.casterCount.offset, true);
    out.movedCount = data.getUint32(at + f.movedCount.offset, true);
    out.drawCalls = data.getUint32(at + f.drawCalls.offset, true);
    out.triangles = data.getUint32(at + f.triangles.offset, true);
    for (let i = 0; i < out.stageUs.length; i++) out.stageUs[i] = data.getUint32(at + f.stageUs.offset + i * 4, true);
    return out;
  }

  /**
   * A new row of `table`: its handle, or 0 when the table is full (counted, and warned of once; the next
   * `beginFrame` reserves more when its capacities say more objects are wanted). The row is not live in the core
   * until it is first written.
   */
  alloc(table: RowTableId): number {
    let handle: number;
    if (this.next[table]! < this.filled[table]!) handle = this.pools[table]![this.next[table]++]!;
    else {
      handle = this.memory.call.table_try_alloc(table) >>> 0;
      this.meshes.bind();
    }
    if (handle === 0) {
      this.refusals++;
      if (!this.warned) {
        this.warned = true;
        console.warn(`[myco] the render core's table ${table} is full: a row was not made. The next frame reserves more; until then what it stood for is missing from the core.`);
      }
      return 0;
    }
    this.live[table]++;
    return handle;
  }

  /**
   * `count` new rows of `table` one after another (a mesh's submeshes): the handles, in row order, in an array that
   * is the host's and is overwritten by the next call; empty when the table has no such run left.
   */
  allocRun(table: RowTableId, count: number): readonly number[] {
    const run = this.run, aside = this.aside;
    run.length = aside.length = 0;
    while (run.length < count) {
      const handle = this.alloc(table);
      if (handle === 0) break;
      // A row the core reuses is not next to the one before: what was gathered so far is given back.
      if (run.length && (handle & HANDLE_INDEX_MASK) !== (run[run.length - 1]! & HANDLE_INDEX_MASK) + 1) {
        for (let i = 0; i < run.length; i++) aside.push(run[i]!);
        run.length = 0;
      }
      run.push(handle);
    }
    if (run.length < count) {
      for (let i = 0; i < run.length; i++) aside.push(run[i]!);
      run.length = 0;
    }
    for (let i = 0; i < aside.length; i++) this.free(table, aside[i]!);
    return run;
  }

  /** Gives a row back. The core frees it at the next `plan` and reuses it from the `frame_begin` after that (R41). */
  free(table: RowTableId, handle: number): void {
    if (handle === 0) return;
    this.memory.call.table_free(table, handle);
    if (this.live[table]! > 0) this.live[table]--;
    this.freedNow[table]++;
  }

  /** Rows `alloc` could not make, so far. */
  get createRefused(): number {
    return this.refusals;
  }

  /** The current views of a table, to write the frame's rows of the tables the feeds own (views, passes, cascade views, view inputs). */
  table<T extends CoreTable>(table: T): TableViews<T> {
    return this.memory.views(table);
  }

  /** Task P5: this frame's pass ranges, sorted by pass and then by batch row; a range's entries are in {@link instanceStreams}. */
  batchRanges(): CoreList<typeof PASS_RANGE> {
    return this.list(this.ranges, PASS_RANGE, this.summary.rangeCount);
  }

  /** Task P5: this frame's instance streams, every range back to back. */
  instanceStreams(): CoreList<typeof INSTANCE> {
    return this.list(this.instances, INSTANCE, this.summary.instanceCount);
  }

  /** Task P4c: this frame's caster rows, one a casting instance and submesh. */
  casterRows(): CoreList<typeof CASTER> {
    return this.list(this.casters, CASTER, this.summary.casterCount);
  }

  /** Task P4c: the indices of the caster rows that moved this frame. */
  movedCasters(): CoreList<typeof MOVED> {
    return this.list(this.moved, MOVED, this.summary.movedCount);
  }

  /**
   * Task P7b: makes texture slot `slot` hold `texture`, a `GPUTexture` the renderer made on the device it shares
   * with the core (`seam_texture_import`). Returns the core's status code (0: done).
   */
  importSeamTexture(slot: number, texture: unknown): number {
    const status = this.memory.call.seam_texture_import(slot, texture, 0) >>> 0;
    this.meshes.bind();
    return status;
  }

  /** Task P7b: the core draws its passes of seam `seam` (`execute_seam`). Returns the core's status code (0: done). */
  executeSeam(seam: number): number {
    const status = this.memory.call.execute_seam(seam) >>> 0;
    this.meshes.bind();
    return status;
  }

  /** The core's counters, as of now. The object is the host's and is filled again by the next call. */
  diagnostics(): CoreDiagnostics {
    const memory = this.memory;
    const at = memory.call.args_ptr() >>> 0;
    memory.call.diagnostics(at, DIAGNOSTICS.stride);
    const data = memory.data;
    const f = DIAGNOSTICS.fields;
    const out = this.report;
    out.staleWrites = data.getUint32(at + f.staleWrites.offset, true);
    out.createRefused = data.getUint32(at + f.createRefused.offset, true);
    out.logOverflows = data.getUint32(at + f.logOverflows.offset, true);
    out.memoryBytes = data.getUint32(at + f.memoryBytes.offset, true);
    out.growCount = data.getUint32(at + f.growCount.offset, true);
    for (let i = 0; i < out.rowsLive.length; i++) out.rowsLive[i] = data.getUint32(at + f.rowsLive.offset + i * 4, true);
    out.pipelinesPending = data.getUint32(at + f.pipelinesPending.offset, true);
    out.pipelinesDone = data.getUint32(at + f.pipelinesDone.offset, true);
    out.pipelinesFailed = data.getUint32(at + f.pipelinesFailed.offset, true);
    out.resultsLost = data.getUint32(at + f.resultsLost.offset, true);
    out.errorsLost = data.getUint32(at + f.errorsLost.offset, true);
    return out;
  }

  /** Drops the core and tells the owner's feeds. Every handle and view taken from this host is dead. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const feeds = feedsOf(this.owner);
    for (let i = 0; i < feeds.length; i++) feeds[i]!.detach(this);
    this.memory.call.core_dispose();
    if (current === this) current = null;
  }

  /** Fills `table`'s pool again from the core; `scratch` is an address the core may write the handles at. */
  private refill(table: RowTableId, scratch: number): void {
    const pool = this.pools[table]!;
    const kept = this.filled[table]! - this.next[table]!;
    if (kept === POOL_ROWS) return;
    pool.copyWithin(0, this.next[table]!, this.filled[table]!);
    const given = this.memory.call.table_alloc_batch(table, POOL_ROWS - kept, scratch) >>> 0;
    const words = this.memory.u32;
    for (let i = 0; i < given; i++) pool[kept + i] = words[(scratch >>> 2) + i]!;
    this.next[table] = 0;
    this.filled[table] = kept + given;
  }

  private list<T extends CoreTable>(out: CoreList<T>, table: T, count: number): CoreList<T> {
    out.columns = this.memory.views(table);
    out.count = this.refused ? 0 : count;
    return out;
  }
}

function writeHeader(data: DataView, at: number, record: { readonly opcode: number; readonly version: number }): void {
  data.setUint16(at + WIRE_HEADER.opcode, record.opcode, true);
  data.setUint16(at + WIRE_HEADER.version, record.version, true);
}

/** Whether a feed runs this frame: its part's switch is on, or it has no part. */
function runs(feed: CoreFeed): boolean {
  return feed.part === null || renderCoreSwitches[feed.part];
}

function has(feeds: readonly CoreFeed[], part: CorePart): boolean {
  for (let i = 0; i < feeds.length; i++) if (feeds[i]!.part === part) return true;
  return false;
}
