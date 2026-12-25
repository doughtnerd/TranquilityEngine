/**
 * The render core's host (ADR 0827, ADR 0829; seam S4 of the proof's plan): the one object through which a renderer
 * drives the core. It owns the frame's calls, the handles and the records; the tables' memory is `CoreMemory`'s and
 * the scene's rows are `MeshWriter`'s.
 *
 * **One host a page.** The module holds one core, so one renderer has the host: {@link CoreHost.create} rejects with
 * a {@link CoreBusyError} while another host lives, whose `released` promise settles when that host is disposed, so
 * the renderer that was refused asks again then. {@link CoreHost.dispose} drops the core.
 *
 * **A frame** is {@link CoreHost.frame}: each feed of the host's list (`feeds.ts`) prepares, then `frame_begin`, then
 * the feeds write, then `plan`, then the feeds read the lists. The two halves are also public
 * ({@link CoreHost.beginFrame}, {@link CoreHost.plan}) for a caller that writes rows itself.
 *
 * **The write window** (ruling R55) opens at the first row write after a `plan`, which may come before `beginFrame`:
 * the writer asks the host to open it (`frame_open`, once a plan), so a renderer moved while the World is synced is
 * written once, into its row. Rows are still made after `beginFrame`, the call that sizes the tables.
 *
 * **Handles.** A row of tables 1 to 5 is made with {@link CoreHost.alloc} and given back with {@link CoreHost.free}.
 * `alloc` takes from a pool of handles a table, filled again in `beginFrame` (`table_alloc_batch`), so a frame's
 * creates cost no call into the module; past the pool it asks the core for one (`table_try_alloc`), and when the
 * table is full it returns 0 (the core counts the refusal: `diagnostics().createRefused`) and warns once.
 * `beginFrame` reserves each row table for the objects the caller says it holds or will make, the pool, and the rows
 * freed in the last two frames, which the core has not returned to its supply yet (ruling R41); it grows by half as
 * much again at least, and never shrinks. What it asked the core for is in {@link CoreHost.sent}.
 *
 * **The logs** hold as many rows as the drawable table, so no log overflows (R40) at four bytes a row.
 *
 * **The rings.** The error ring is read after every call that can put an error in it, and each kind of error is
 * warned of once. The results ring is the feeds' to read ({@link CoreHost.readResults}); the host acknowledges its
 * records at the next `beginFrame`.
 *
 * **How long a view or a list holds.** Until the next call on the core's may-grow list (`frame_begin` is one,
 * refused or not; so are `alloc` past the pool, `importSeamTexture` and `executeSeam`) or the next growth of the
 * memory. Take it again after any of those; don't keep it across frames.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import {
  CAPACITIES,
  CASTER,
  CORE_CONFIG,
  DIAGNOSTICS,
  ERROR,
  FRAME_FLAGS,
  FRAME_SETTINGS,
  INSTANCE,
  MOVED,
  PASS_RANGE,
  PLAN_FLAGS,
  PLAN_SUMMARY,
  STATUS_BAD_ARGUMENT,
  STATUS_OK,
  WIRE_HEADER,
  type TableViews,
} from "./abi";
import { CoreMemory, type CoreTable, type RowTableId } from "./CoreMemory";
import type { CoreFeed, CorePart } from "./feeds";
import { renderCoreSwitches } from "./flags";
import { HANDLE_INDEX_MASK, MeshWriter } from "./MeshWriter";
import { readRing, type RingVisitor } from "./rings";

/** Handles each row table's pool holds after `beginFrame`. */
const POOL_ROWS = 256;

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
  /**
   * Rows of the view, pass and cascade-view tables written this frame, from row 0. A feed that writes rows takes the
   * count as its first row and adds its own, so feeds that run later write after it.
   */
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
 * column). It holds until the next call on the core's may-grow list (the next `beginFrame` at the latest) or the
 * next growth of the memory; the object is the host's and is filled again by the next call.
 */
export interface CoreList<T extends CoreTable> {
  count: number;
  columns: TableViews<T>;
}

/**
 * Why {@link CoreHost.create} refused: another host has the page's one core. `released` settles when that host is
 * disposed: the one refused asks again then.
 */
export class CoreBusyError extends Error {
  constructor(readonly released: Promise<void>) {
    super("The render core is already in use: its module holds one core, so one renderer a page has it. It is free again when that renderer's host is disposed.");
    this.name = "CoreBusyError";
  }
}

const ROW_TABLES = 5;
/** The `FrameCapacities` field of each row table, by id. */
const ROW_FIELDS = [null, "drawables", "batches", "meshes", "submeshes", "materials"] as const;
const LIST_FIELDS = ["views", "passes", "cascades", "visSlots", "instances", "ranges", "casters", "arenaBytes"] as const;
const PARTS: readonly CorePart[] = ["extraction", "casterFeed", "cascades"];

/** What a part's task is called in the proof's plan, and what happens while its feed is not built. */
const TASK: Record<CorePart, string> = { extraction: "P5", casterFeed: "P4c", cascades: "P7b" };
const WHAT: Record<CorePart, string> = {
  extraction: "the core plans the frame's lists and nothing draws from them",
  casterFeed: "the virtual shadow maps keep their own caster table",
  cascades: "the renderer draws the cascades itself",
};

/** The page's host, and what settles when it goes. */
let current: CoreHost | null = null;
let released: Promise<void> | null = null;
let release: (() => void) | null = null;

/** See the file's header. */
export class CoreHost {
  /**
   * Loads the module if nothing has yet, and makes the core. `feeds` is the list the host runs every frame, in
   * order, as it then is: it is not copied, so a feed may join or leave between frames. The feeds in it by now are
   * asked to load their own code first (`CoreFeed.load`), so they run from the host's first frame. Rejects when a
   * feed's load does, with a {@link CoreBusyError} while another host lives, when the module does not match this
   * engine's layout, and when the core refuses to start.
   */
  static async create(feeds: readonly CoreFeed[]): Promise<CoreHost> {
    // The module and the feeds' code load side by side; once loaded, each is a settled promise, so a host made again
    // waits for no task.
    const loads: Promise<void>[] = [];
    for (let i = 0; i < feeds.length; i++) {
      const load = feeds[i]!.load?.();
      if (load) loads.push(load);
    }
    const [memory] = await Promise.all([CoreMemory.load(), ...loads]);
    if (current) throw new CoreBusyError(released!);
    const config = memory.call.args_ptr() >>> 0;
    memory.sync();
    memory.u32.fill(0, config >>> 2, (config + CORE_CONFIG.stride + 3) >>> 2); // every field 0: the defaults
    writeHeader(memory.data, config, CORE_CONFIG);
    const status = memory.call.core_init(config, CORE_CONFIG.stride);
    if (status !== STATUS_OK) throw new Error(`The render core did not start: core_init returned status ${status}.`);
    released = new Promise((done) => (release = done));
    return (current = new CoreHost(feeds, memory));
  }

  /** The scene's rows: tables 1 to 5. */
  readonly meshes: MeshWriter;
  /** The capacities `frame` hands the feeds: zero at the start of each frame. */
  readonly capacities: FrameCapacities = noCapacities();
  /** The settings `frame` hands the feeds. */
  readonly settings: FrameInputs = { frame: 0, dt: 0, time: 0, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
  /**
   * What the last `beginFrame` asked the core for, which is what the tables hold from then on (a refused frame
   * aside): the **rows** of each row table (the objects asked, the pool, the rows the core has yet to take back, and
   * row 0), and each list's capacity as asked, which is the largest any frame gave. A feed that places rows by a
   * capacity reads it here: view `v`'s inputs start at row `v × sent.visSlots`.
   */
  readonly sent: Readonly<FrameCapacities> = noCapacities();

  private disposed = false;
  private refused = false;
  /** The write window was opened since the last `plan` (ruling R55): by `frame_open`, or by a `frame_begin` that returned Ok. */
  private opened = false;
  private warned = false;
  /** The kinds of error (their codes) already warned of. */
  private readonly errorsSaid = new Set<number>();
  /** The parts whose missing feed was already said. */
  private readonly partsSaid = new Set<CorePart>();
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
    /** The feeds this host runs, in order: the list it was made with, as it now is. */
    readonly feeds: readonly CoreFeed[],
    /** The module and the tables' views. */
    readonly memory: CoreMemory,
  ) {
    this.meshes = new MeshWriter(memory, this.open);
    for (let t = 0; t <= ROW_TABLES; t++) this.pools.push(new Uint32Array(t ? POOL_ROWS : 0));
    this.ranges = { count: 0, columns: memory.views(PASS_RANGE) };
    this.instances = { count: 0, columns: memory.views(INSTANCE) };
    this.casters = { count: 0, columns: memory.views(CASTER) };
    this.moved = { count: 0, columns: memory.views(MOVED) };
  }

  /**
   * One frame of the core: the feeds prepare, `frame_begin`, the feeds write, `plan`, the feeds read. A part whose
   * switch is on and has no feed says once that it is not built. Returns the plan's summary.
   *
   * **A feed that throws.** The frame is taken as one the core refused: no feed applies it (one that already did is
   * told by the summary, `refused`, which its caller reads), so the renderer draws it whole without the core, and the
   * next frame tries again. What threw is said once a feed, never swallowed. A throw while the feeds write still
   * closes the write window with `plan`, as a refused `frame_begin` does, so the next frame starts from a planned one.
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
    const feeds = this.feeds;
    let i = 0;
    try {
      for (i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.prepare(this, c, s);
    } catch (err) {
      this.feedThrew(feeds[i]!, "prepare", err);
      this.summary.refused = true;
      return this.summary;
    }
    for (let p = 0; p < PARTS.length; p++) if (renderCoreSwitches[PARTS[p]!] && !has(feeds, PARTS[p]!)) this.notBuilt(PARTS[p]!);
    let threw = false;
    if (this.beginFrame(c, s)) {
      try {
        for (i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.write(this);
      } catch (err) {
        this.feedThrew(feeds[i]!, "write", err);
        threw = true;
      }
    }
    const summary = this.plan();
    if (threw) summary.refused = true;
    else if (!summary.refused) {
      try {
        for (i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.apply(this, summary);
      } catch (err) {
        this.feedThrew(feeds[i]!, "apply", err);
        summary.refused = true;
      }
    }
    return summary;
  }

  /** The feeds whose throw was already said ({@link frame}). */
  private readonly feedsSaid = new Set<CoreFeed>();

  /** Says once for `feed` that it threw `err` in `step`, and that the frame is drawn without the core. */
  private feedThrew(feed: CoreFeed, step: string, err: unknown): void {
    if (this.feedsSaid.has(feed)) return;
    this.feedsSaid.add(feed);
    const what = feed.part === null ? "feed of the scene's rows" : `${feed.part} feed`;
    console.error(`[myco] the render core's ${what} threw in its ${step} step: the frame is drawn without the core, which tries again the next frame. Said once for this feed:`, err);
  }

  /**
   * `frame_begin`: reserves the tables for `capacities` and starts the frame `settings` describes. Rows are made from
   * here until `plan`; rows that exist may have been written since the last `plan` (the write window), and what was
   * written is kept. False when the core refused the frame, for its memory (R35) or for any other reason (the
   * error ring says which, and it is warned of): the frame is skipped, nothing was touched, and no row should be
   * written until a later `beginFrame` returns true. Either way the tables may have moved: views taken before this
   * call are not the tables' any more.
   */
  beginFrame(capacities: FrameCapacities, settings: FrameInputs): boolean {
    const memory = this.memory;
    // What the feeds read of the last frame's results is done with.
    const results = memory.call.results_ptr() >>> 0;
    memory.sync();
    const read = readRing(memory.data, results, null);
    if (read) memory.call.results_ack(read);

    const at = memory.call.args_ptr() >>> 0;
    // `FrameSettings` holds f64 fields: it starts on an 8-byte boundary.
    const settingsAt = at + Math.ceil(CAPACITIES.stride / 8) * 8;
    memory.u32.fill(0, at >>> 2, (settingsAt + FRAME_SETTINGS.stride + 3) >>> 2);
    const data = memory.data;
    const sent = this.sent as FrameCapacities;
    writeHeader(data, at, CAPACITIES);
    const fields = CAPACITIES.fields;
    for (let t = 1; t <= ROW_TABLES; t++) {
      const objects = Math.max(capacities[ROW_FIELDS[t]!], this.live[t]!);
      const rows = 1 + objects + POOL_ROWS + this.freedNow[t]! + this.freedBefore[t]!;
      if (rows > this.reserved[t]!) this.reserved[t] = Math.max(rows, this.reserved[t]! + (this.reserved[t]! >>> 1));
      data.setUint32(at + fields[ROW_FIELDS[t]!].offset, this.reserved[t]!, true);
      sent[ROW_FIELDS[t]!] = this.reserved[t]!;
    }
    for (let i = 0; i < LIST_FIELDS.length; i++) {
      const name = LIST_FIELDS[i]!;
      if (capacities[name] > this.asked[i]!) this.asked[i] = capacities[name];
      data.setUint32(at + fields[name].offset, this.asked[i]!, true);
      sent[name] = this.asked[i]!;
    }
    this.logRows = Math.max(this.logRows, capacities.logRows, this.reserved[1]!);
    data.setUint32(at + fields.logRows.offset, this.logRows, true);
    sent.logRows = this.logRows;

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

    // Every status but Ok is a frame the core skipped, not only a refusal of memory.
    this.refused = memory.call.frame_begin(at, settingsAt) !== STATUS_OK;
    if (!this.refused) {
      // What was freed two frames ago is back in the core's supply by now (R41).
      this.freedBefore.set(this.freedNow);
      this.freedNow.fill(0);
      for (let t = 1; t <= ROW_TABLES; t++) this.refill(t as RowTableId, at);
    }
    this.readErrors();
    // A frame_begin that returned Ok opened the window if nothing had (R55). After a refused one the window is open
    // only if the host opened it: if not, the writer opens it at its next write.
    if (!this.refused) this.opened = true;
    if (this.opened) this.meshes.bind();
    else this.meshes.close();
    return !this.refused;
  }

  /**
   * Opens the write window (ruling R55): `frame_open`, once a plan, which returns the rows the last `plan` freed and
   * copies `world` to `prev_world` for the rows it read, then binds the writers' views. The writer calls it before its
   * first write after a `plan`, which may come before `beginFrame`: a renderer the engine moves while the World is
   * synced is written once, into its row. `frame_open` cannot grow memory, so views taken before it stay good; but a
   * call on the may-grow list since the last frame (`execute`, `executeSeam`, ...) may have moved the tables, which
   * is why the writers are bound here, and why every write compares the memory's epoch with its views' (a may-grow
   * call inside the window is noticed by the next write).
   */
  private readonly open = (): void => {
    if (this.opened) return;
    this.opened = true;
    this.memory.call.frame_open();
    this.meshes.bind();
  };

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
    // The window closes: the next write opens it again (R55).
    this.opened = false;
    this.meshes.close();
    memory.sync();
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
    this.readErrors();
    return out;
  }

  /**
   * A new row of `table`: its handle, or 0 when the table is full (the core counts it, and it is warned of once; the
   * next `beginFrame` reserves more when its capacities say more objects are wanted). The row is not live in the core
   * until it is first written. Past the pool this is a call on the may-grow list: views taken before it may be stale.
   */
  alloc(table: RowTableId): number {
    let handle: number;
    if (this.next[table]! < this.filled[table]!) handle = this.pools[table]![this.next[table]++]!;
    else handle = this.memory.call.table_try_alloc(table) >>> 0;
    if (handle === 0) {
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
   * `count` new rows of `table` one after another (a mesh's submeshes, a multi-material's materials): the handles,
   * in row order, in an array that is the host's and is overwritten by the next call; empty when the table has no
   * such run left.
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

  /**
   * The views of a table as they now are, to write the frame's rows of the tables the feeds own (views, passes,
   * cascade views, view inputs) in `write`. They hold until the next call on the may-grow list.
   */
  table<T extends CoreTable>(table: T): TableViews<T> {
    this.memory.sync();
    return this.memory.views(table);
  }

  /**
   * Task P5: this frame's pass ranges, sorted by pass and then by batch row; a range's entries are in
   * {@link instanceStreams}. Like every list, it holds until the next call on the may-grow list.
   */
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
   * The results ring's records the core produced and the host has not acknowledged, oldest first: pass times,
   * pipelines done, frames done, counters (`rings.ts` says what `visit` is given). Returns how many there are. For a
   * feed's `apply`; several feeds may read the same records, since the host acknowledges them only at the next
   * `beginFrame`. `diagnostics().resultsLost` counts the records the ring dropped to make room.
   */
  readResults(visit: RingVisitor): number {
    const ring = this.memory.call.results_ptr() >>> 0;
    this.memory.sync();
    return readRing(this.memory.data, ring, visit);
  }

  /**
   * Task P7b: gives the core the renderer's `GPUDevice` and its queue (`device_attach_web`; the renderer presents, so
   * the core gets no canvas). Resolves to the core's status code (0: attached). Asked again after the device is lost
   * and replaced: the core forgets everything of the device before (its geometry, its imported textures, its
   * pipelines), which the caller hands over again. A call on the may-grow list, when it resolves.
   */
  async attachDevice(device: unknown, queue: unknown): Promise<number> {
    const status = (await this.memory.call.device_attach_web(device, queue, undefined)) >>> 0;
    if (!this.disposed) this.readErrors();
    return status;
  }

  /**
   * Task P7b: room for mesh row `mesh`'s vertex and index bytes in vertex layout `layout` (`mesh_alloc`). Returns the
   * address the bytes go at in the core's memory (the indices from the next 4-byte boundary), or 0 when refused. A
   * call on the may-grow list: take the memory's buffer after it.
   */
  meshAlloc(mesh: number, vertexBytes: number, indexBytes: number, layout: number): number {
    return this.memory.call.mesh_alloc(mesh, vertexBytes, indexBytes, layout) >>> 0;
  }

  /** Task P7b: mesh row `mesh`'s bytes to the device, and their room given back (`mesh_commit`). */
  meshCommit(mesh: number): void {
    this.memory.call.mesh_commit(mesh);
    this.readErrors();
  }

  /** The core's memory as it is now: what `meshAlloc`'s address is in. */
  buffer(): ArrayBufferLike {
    return this.memory.memory.buffer;
  }

  /**
   * Task P7b: makes texture slot `slot` hold `texture`, a `GPUTexture` the renderer made on the device it shares
   * with the core (`seam_texture_import`). Returns the core's status code (0: done). A call on the may-grow list.
   */
  importSeamTexture(slot: number, texture: unknown): number {
    const status = this.memory.call.seam_texture_import(slot, texture, 0) >>> 0;
    this.readErrors();
    return status;
  }

  /**
   * Task P7b: the core draws its passes of seam `seam` (`execute_seam`), but those of the cascade layers in the mask
   * `leave` (bit `n`: layer `n`; ruling R59), which the host draws whole this frame. Returns the core's status code
   * (0: done). A call on the may-grow list.
   */
  executeSeam(seam: number, leave = 0): number {
    const status = this.memory.call.execute_seam(seam, leave >>> 0) >>> 0;
    this.readErrors();
    return status;
  }

  /** The core's counters, as of now. The object is the host's and is filled again by the next call. */
  diagnostics(): CoreDiagnostics {
    const memory = this.memory;
    const at = memory.call.args_ptr() >>> 0;
    memory.call.diagnostics(at, DIAGNOSTICS.stride);
    memory.sync();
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

  /** Drops the core and tells the feeds. Every handle and view taken from this host is dead. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const feeds = this.feeds;
    for (let i = 0; i < feeds.length; i++) feeds[i]!.detach(this);
    this.memory.call.core_dispose();
    if (current === this) {
      current = null;
      released = null;
      const done = release;
      release = null;
      done?.();
    }
  }

  /** Fills `table`'s pool again from the core; `scratch` is an address the core may write the handles at. */
  private refill(table: RowTableId, scratch: number): void {
    const pool = this.pools[table]!;
    const kept = this.filled[table]! - this.next[table]!;
    if (kept === POOL_ROWS) return;
    pool.copyWithin(0, this.next[table]!, this.filled[table]!);
    const given = this.memory.call.table_alloc_batch(table, POOL_ROWS - kept, scratch) >>> 0;
    this.memory.sync();
    const words = this.memory.u32;
    for (let i = 0; i < given; i++) pool[kept + i] = words[(scratch >>> 2) + i]!;
    this.next[table] = 0;
    this.filled[table] = kept + given;
  }

  private list<T extends CoreTable>(out: CoreList<T>, table: T, count: number): CoreList<T> {
    this.memory.sync();
    out.columns = this.memory.views(table);
    out.count = this.refused ? 0 : count;
    return out;
  }

  /**
   * Reads the error ring to its head and acknowledges what it read, so the ring never fills with errors already
   * seen. Each kind of error (its code) is warned of once for this host; `diagnostics().errorsLost` counts those the
   * ring could not hold.
   */
  private readErrors(): void {
    const memory = this.memory;
    const ring = memory.call.errors_ptr() >>> 0;
    memory.sync();
    const read = readRing(memory.data, ring, this.sayError);
    if (read) memory.call.errors_ack(read);
  }

  private readonly sayError: RingVisitor = (opcode, data, at) => {
    if (opcode !== ERROR.opcode) return;
    const f = ERROR.fields;
    const code = data.getUint16(at + f.code.offset, true);
    if (this.errorsSaid.has(code)) return;
    this.errorsSaid.add(code);
    const arg = data.getUint32(at + f.arg.offset, true);
    const what =
      code === STATUS_BAD_ARGUMENT
        ? `frame ${arg} was skipped: its settings count more view, pass or cascade rows than its capacities hold (a feed raised a count and not the capacity)`
        : `code ${code}, severity ${data.getUint8(at + f.severity.offset)}, text ${data.getUint32(at + f.textId.offset, true)}, argument ${arg}`;
    console.warn(`[myco] the render core reported an error: ${what}. An error of this kind is reported once.`);
  };

  /** Says once that `part`'s switch is on and its feed is not built. */
  private notBuilt(part: CorePart): void {
    if (this.partsSaid.has(part)) return;
    this.partsSaid.add(part);
    console.warn(`[myco] Graphics.renderCore.${part} is on and its feed is not built (task ${TASK[part]}): ${WHAT[part]}.`);
  }
}

function noCapacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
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
