/**
 * The batch feed (ADR 0827, ADR 0829; the proof's task P5): while `Graphics.renderCore.extraction` is on, the thin
 * batches of the mesh feature draw the instances the render core listed, in place of the lists the feature builds
 * itself in `prepareViews`.
 *
 * **What it does.** After `plan` it walks the core's pass ranges once (`CoreHost.batchRanges`: one range for each
 * pass and batch that draws something, sorted by pass and then by batch row). A range names its pass by row
 * (`CoreViewRows.passKey` gives the pass's key) and its batch by row (`CoreMeshRows.batchKey` gives its draw), and
 * `MeshBatches.corePass` gives the source that draws that batch in that pass: the one source the feature's own lists
 * fill with the switch off, so a frame draws the same meshes whoever listed it. A range flagged `changed` has its
 * block of the instance streams copied into the source's buffers (`MeshBatches.fillCore`); one that is not costs
 * three comparisons; a source whose range was there last frame and is not now draws none of it
 * (`MeshBatches.emptyCore`). A frame in which no range changed allocates nothing.
 *
 * **A range nothing sees.** In a pass the GPU culls, the core lists the instances the pass's view does not see too
 * (so that nothing is uploaded when the camera turns to them), and a range may hold only such instances. The feature
 * draws no mesh for those: it makes no source for a batch until the view sees one of its instances, and a source the
 * view sees nothing of is not drawn (`MeshBatches.add`, `upload`). So this feed finds, for each range of such a pass,
 * whether the view sees one of its instances (`sees`), makes no source for a range it sees none of, and tells the
 * source (`MeshBatches.seeCore`). The core does not say this of a range, so `sees` reads the view's `hidden` block
 * by the range's instances until it finds one seen: the one loop over instances here, every frame, which ends at
 * the first instance for a range that is seen where it was last frame and reads a whole range only when nothing of
 * it is seen. A flag on the range would replace it (table 10's `flags`: set while an instance of the range has
 * `hidden` 0, current in every frame, not only in one that sets `changed`).
 *
 * **When a range is copied though the core did not flag it.** The flag compares a range with last frame's range of
 * the same pass row and batch row. So a range is copied whatever it says when its pass had another row last frame
 * (or none), when its batch row names another draw than it did, when its source is new or was disposed, when the
 * source asks (`CorePass.stale`), and when last frame's lists were not applied here.
 *
 * **Only the streams written (task B7).** A range the core flags `changed` whose source holds last frame's range of
 * it, starting at the same entry of the streams, is copied by the streams' written runs (`batch_writes` and
 * `batch_written`, read once a walk): of each entry `from` and `run` say may differ, only the streams the core wrote it
 * in, and Babylon uploads each stream's span alone (`MeshBatches.fillCore`'s `written`). An entry no run holds holds,
 * there in the streams, what it held last frame, which is what the source holds in its place. A range that starts
 * elsewhere (one before it gained or lost instances), and every range of a frame whose module publishes no runs
 * (layout revision 7's stub answers 0), is copied by `from` and `run` alone, as before.
 *
 * **Whole frames only.** A frame's lists are applied only when the mesh feature asked for them (`frame`), every pass
 * it lists has a row, every changed renderer's rows are written (`CoreMeshRows.settled`), and neither list is full.
 * Otherwise every source this feed filled draws nothing and `frame` returns false: the feature then lists the frame
 * itself, as with the switch off. `plan` does not say whether it left something out of a full list, so this feed asks
 * for one range and one instance more than the view rows' bound, and takes a list filled to what was asked as cut
 * short.
 *
 * **Who runs the core's frame.** The feature needs the core's lists before it would build its own, which is before
 * the renderer runs the core's frame. So with the switch on the feature runs that frame itself, through
 * {@link CoreBatchFeed.frame}, while it lists its views, and the renderer leaves that frame alone
 * (`coreFrameTaken`, asked once a drawn frame). A frame the renderer runs (the first after a host is made, which is how this feed learns
 * of the host; one in which no view was listed) applies nothing here.
 *
 * Loaded with the core (`offerBatchFeed`), never with every switch off. Internal: never part of the public API.
 */
import { BATCH, BATCH_RUNS_MOST, DRAWABLE, DRAWABLE_FLAGS, INST_NEW, INST_WRITTEN, INSTANCE, PASS, RANGE_FLAGS, VIEW_INPUTS } from "../core/abi";
import type { CoreHost, FrameCapacities, FrameClock, PlanResult } from "../core/CoreHost";
import { HANDLE_INDEX_MASK } from "../core/MeshWriter";
import { coreFramePlanned, coreListsApplied, coreMeshRowsOf, coreViewRowsOf } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { CorePass, CoreStreams, CoreWritten, DrawKey, MeshBatches } from "./meshBatches";
import { Refill } from "./refill";

/** A source this feed fills, and the walk (`CoreBatchFeed.stamp`) that last found a range for it. */
interface Held {
  readonly fed: CorePass;
  at: number;
  /** In a pass the GPU culls: which of its range's instances the view was last found to see (`CoreBatchFeed.sees`). */
  seenAt: number;
  /** The entry of the streams its range started at when it was last filled (task B7). */
  first: number;
}

/** One pass's sources, by batch row. */
interface Column {
  readonly key: string;
  /** The pass's row when its ranges were last applied, and the walk that was. */
  row: number;
  at: number;
  readonly held: (Held | undefined)[];
  /** The draw each batch row named when its source was found. */
  readonly draws: (DrawKey | undefined)[];
}

/** Walks between two looks for passes that are gone (their sources are the batches' to dispose; this drops what points at them). */
const FORGET_EVERY = 600;

const NO_F32 = new Float32Array(0);
/** `batch_writes`' bits of the streams (table 13's columns). */
const WROTE_WORLD = 1 << INSTANCE.column.instWorld;
const WROTE_FADE = 1 << INSTANCE.column.instFade;
const WROTE_ST = 1 << INSTANCE.column.instSt;
const NO_U32 = new Uint32Array(0);

/** See the file's header. */
export class CoreBatchFeed {
  private host: CoreHost | null = null;
  /** The passes the feature lists in the frame `frame` is running; 0 outside it. */
  private passes = 0;
  private applied = false;
  /** Counts the walks, and the frames whose lists were not applied: a source filled at walk `stamp - 1` holds last frame's range. */
  private stamp = 1;
  /** The number of the last frame the core planned with this feed running (NaN: none of this host's). */
  private plannedAt = NaN;
  private readonly columns = new Map<string, Column>();
  private readonly helds = new WeakMap<CorePass, Held>();
  /** The sources that drew something after the last walk, and the list the next walk fills. */
  private live = new Refill<Held>();
  private next = new Refill<Held>();
  /** The fade batches reserved, by batch row: made before the first crossfade draws in them, as the feature's are. */
  private readonly fades: (DrawKey | undefined)[] = [];
  private readonly streams: CoreStreams = { world: NO_F32, previous: NO_F32, fade: NO_F32, st: NO_F32, rows: NO_U32, flags: new Uint16Array(0), occludable: DRAWABLE_FLAGS.OCCLUDABLE, from: NO_U32, run: NO_U32, fresh: INST_NEW, written: INST_WRITTEN };

  /** The streams' written runs of the walk's frame (task B7), and whether the module published them. */
  private readonly written: CoreWritten = { matrices: new Uint32Array(BATCH_RUNS_MOST * 2), matrixRuns: 0, fade: new Uint32Array(BATCH_RUNS_MOST * 2), fadeRuns: 0, st: new Uint32Array(BATCH_RUNS_MOST * 2), stRuns: 0 };
  private runs = false;

  constructor(private readonly scene: object, private readonly batches: MeshBatches) {}

  /**
   * The mesh feature's, while it lists its views with the switch on: runs the core's frame now, for a frame that
   * lists `passes` passes (0: a frame the core cannot list whole, which only keeps its rows current). True when the
   * frame's lists were applied: the thin renderers' instances are then in the batches' core sources, and the feature
   * lists none of them. False (no host yet, a refused frame, a list cut short, a renderer whose rows are not written,
   * a pass without a row): every source this feed filled draws nothing, and the feature lists the frame itself.
   */
  frame(clock: FrameClock, passes: number): boolean {
    const host = this.host;
    if (host === null) return false;
    this.passes = passes;
    this.applied = false;
    coreFramePlanned(this.scene, clock.frame);
    let refused = true;
    try {
      refused = host.frame(clock).refused;
    } finally {
      this.passes = 0;
      // A frame in which a feed threw is refused (`CoreHost.frame`), even if this feed applied it before the throw:
      // the feature lists it whole, and no source keeps what was filled (nor does one if the throw came out of the host).
      if (refused) this.applied = false;
      if (!this.applied) this.rest();
    }
    return this.applied;
  }

  /**
   * The feature lists its frames itself from here (the switch went off, or this frame is its own to list): every
   * source this feed filled draws nothing, those of a walk a throw cut short too.
   */
  rest(): void {
    coreListsApplied(this.scene, false);
    const live = this.live.items, next = this.next.items;
    for (let i = 0; i < live.length; i++) this.batches.emptyCore(live[i]!.fed);
    // The walk's list: a walk cut short holds the sources it filled before the throw; otherwise last frame's, which
    // are in `live` or were emptied already (`emptyCore` of an empty source does nothing).
    for (let i = 0; i < next.length; i++) this.batches.emptyCore(next[i]!.fed);
    this.live.begin();
    this.live.end();
    this.stamp++;
  }

  /**
   * The mesh feature's, after a frame whose lists were applied: the instance whose drawable row has handle `handle`
   * casts through clusters into the sun's cascades in this frame (`MeshBatches.castThroughClusters`).
   */
  castsThroughClusters(handle: number): void {
    this.batches.castThroughClusters(handle & HANDLE_INDEX_MASK);
  }

  prepare(host: CoreHost, capacities: FrameCapacities): void {
    if (host !== this.host) {
      this.forget();
      this.host = host;
    }
    // One past the view rows' bound: a list filled to what was asked for was cut short (the file's header).
    capacities.instances += 1;
    capacities.ranges += 1;
  }

  apply(host: CoreHost, summary: PlanResult): void {
    // A row's previous matrix is the one it had when the core last planned. After a frame the core did not plan
    // (refused, or the switch was off), that is older than last frame's: the instances are given no motion for this
    // frame instead, as the feature gives none to an instance it lists anew.
    const since = summary.frame - this.plannedAt;
    const still = since !== 1 && since !== 0;
    this.plannedAt = summary.frame;
    const rows = coreMeshRowsOf(this.scene), views = coreViewRowsOf(this.scene);
    const whole = this.passes > 0 && host === this.host && rows !== null && views !== null && views.passCount === this.passes && rows.settled && summary.rangeCount < host.sent.ranges && summary.instanceCount < host.sent.instances;
    if (!whole) {
      this.stamp++; // what the next frame's flags compare with was not applied here
      return;
    }
    const batches = this.batches;
    const stamp = ++this.stamp;
    batches.beginCore();
    this.readRuns(host);
    // Views of the core's memory: nothing from here to the end of the walk calls the core, so they hold (R42).
    const ranges = host.batchRanges(), instances = host.instanceStreams().columns;
    const streams = this.streams;
    streams.world = instances.instWorld;
    streams.previous = still ? instances.instWorld : instances.instPrev;
    streams.fade = instances.instFade;
    streams.st = instances.instSt;
    streams.rows = instances.instRow;
    streams.from = instances.instFrom;
    streams.run = instances.instRun;
    streams.flags = host.table(DRAWABLE).flags;
    const fadeOf = host.table(BATCH).fadeBatch;
    const { pass, flags, batch, first, count } = ranges.columns;
    // What `sees` reads: a view's block of `hidden` is `visSlots` entries from its row's.
    this.visSlot = host.table(DRAWABLE).visSlot;
    this.hidden = host.table(VIEW_INPUTS).hidden;
    const viewOf = host.table(PASS).view, slots = (this.slots = host.sent.visSlots);
    const next = this.next;
    next.begin();
    let row = -1, column: Column | null = null, moved = false, culled = false, block = 0;
    for (let r = 0; r < ranges.count; r++) {
      const p = pass[r]!;
      if (p !== row) {
        row = p;
        const key = views.passKey(p);
        column = key === null ? null : this.column(key);
        if (column !== null) {
          moved = column.row !== p || column.at !== stamp - 1;
          column.row = p;
          column.at = stamp;
          // A pass the GPU culls lists what its view does not see too; a view with no block sees every row.
          block = viewOf[p]! * slots;
          culled = batches.culledOnGpu(column.key) && block + slots <= this.hidden.length;
        }
      }
      if (column === null) continue; // not a view's pass or the casters': a cascade's range (task P4c)
      const b = batch[r]!;
      const draw = rows.batchKey(b);
      if (draw === null) continue;
      let h = column.held[b];
      const fresh = h === undefined || column.draws[b] !== draw || h.fed.gone;
      const seenAt = culled ? this.sees(first[r]!, count[r]!, block, fresh ? 0 : h!.seenAt) : 0;
      let found = false;
      if (fresh) {
        if (seenAt < 0) {
          // Nothing of it is seen: no source is made for it, as the feature makes none (the file's header).
          column.held[b] = undefined;
          continue;
        }
        const fed = batches.corePass(draw, column.key);
        h = this.helds.get(fed);
        if (h === undefined) this.helds.set(fed, (h = { fed, at: 0, seenAt: 0, first: -1 }));
        column.held[b] = h;
        column.draws[b] = draw;
        found = true;
        this.reserveFade(rows, fadeOf[b]!);
      }
      const held = h!;
      next.push(held); // before it is filled: a fill a throw cuts short is emptied with the rest (`rest`)
      // The source holds last frame's range of this pass and batch row, which `from` and `run` are counted against.
      const kept = !found && !moved && held.at === stamp - 1 && !held.fed.stale;
      const from = first[r]!;
      if (!kept || (flags[r]! & RANGE_FLAGS.CHANGED) !== 0) batches.fillCore(held.fed, streams, from, count[r]!, kept && !still, this.runs && held.first === from ? this.written : null);
      held.first = from;
      if (culled) {
        if (seenAt >= 0) held.seenAt = seenAt;
        batches.seeCore(held.fed, seenAt >= 0);
      }
      held.at = stamp;
    }
    next.end();
    // The sources whose range is gone since the last walk.
    const live = this.live.items;
    for (let i = 0; i < live.length; i++) if (live[i]!.at !== stamp) batches.emptyCore(live[i]!.fed);
    this.next = this.live;
    this.live = next;
    if (stamp % FORGET_EVERY === 0) this.columns.forEach(this.forgetOld);
    this.applied = true;
    coreListsApplied(this.scene, true);
  }

  /** The host is gone (or, with null, the feature is): its rows' numbers mean nothing now. */
  detach(host: CoreHost | null): void {
    if (host !== null && host !== this.host) return;
    this.rest();
    this.forget();
    this.host = null;
  }

  /**
   * The frame's written runs of the matrices, the fades and the rectangles (`batch_written`), into `written`, through
   * the host's argument block (free after `plan`; A0 calls, which never grow the memory). `runs` says whether the
   * module published any. None is either a frame whose batching wrote nothing (a range it flags `changed` then holds
   * its values, and `from` and `run` copy nothing that differs) or a module whose exports answer 0 (layout revision
   * 7's stub): either way the walk copies by `from` and `run` alone.
   */
  private readRuns(host: CoreHost): void {
    const call = host.memory.call, w = this.written;
    const bits = call.batch_writes() >>> 0;
    this.runs = bits !== 0;
    w.matrixRuns = w.fadeRuns = w.stRuns = 0;
    if (!this.runs) return;
    const at = call.args_ptr() >>> 0;
    if ((bits & WROTE_WORLD) !== 0) w.matrixRuns = this.runsOf(host, INSTANCE.column.instWorld, at, w.matrices);
    if ((bits & WROTE_FADE) !== 0) w.fadeRuns = this.runsOf(host, INSTANCE.column.instFade, at, w.fade);
    if ((bits & WROTE_ST) !== 0) w.stRuns = this.runsOf(host, INSTANCE.column.instSt, at, w.st);
  }

  private runsOf(host: CoreHost, stream: number, at: number, into: Uint32Array): number {
    const n = Math.min(host.memory.call.batch_written(stream, at) >>> 0, BATCH_RUNS_MOST);
    host.memory.sync();
    const words = host.memory.u32, from = at >>> 2;
    for (let i = 0; i < n * 2; i++) into[i] = words[from + i]!;
    return n;
  }

  /** `sees` reads these: views of the core's memory, taken in `apply` and good until it ends. */
  private visSlot: Uint32Array = new Uint32Array(0);
  private hidden: Uint8Array = new Uint8Array(0);
  private slots = 0;

  /**
   * Which instance of the range (`count` entries of the streams from `first`) the view whose block of `hidden` starts
   * at `block` sees: its place in the range, or -1 when it sees none. `hint` is tried first. A row with no slot, or
   * one past the block, is seen (the core's rule for the same inputs).
   */
  private sees(first: number, count: number, block: number, hint: number): number {
    const rows = this.streams.rows, visSlot = this.visSlot, hidden = this.hidden, slots = this.slots;
    if (hint < count) {
      const s = visSlot[rows[first + hint]!]!;
      if (s >= slots || hidden[block + s] === 0) return hint;
    }
    for (let i = 0; i < count; i++) {
      const s = visSlot[rows[first + i]!]!;
      if (s >= slots || hidden[block + s] === 0) return i;
    }
    return -1;
  }

  private column(key: string): Column {
    let c = this.columns.get(key);
    if (c === undefined) this.columns.set(key, (c = { key, row: -1, at: 0, held: [], draws: [] }));
    return c;
  }

  private readonly forgetOld = (c: Column, key: string, columns: Map<string, Column>): void => {
    if (this.stamp - c.at >= FORGET_EVERY) columns.delete(key);
  };

  /** Every pass and batch row is another host's: nothing found for one is kept. */
  private forget(): void {
    this.columns.clear();
    const fades = this.fades;
    for (let i = 0; i < fades.length; i++) if (fades[i]) this.batches.unreserve(fades[i]!);
    fades.length = 0;
    this.stamp += 2;
    this.plannedAt = NaN;
  }

  /**
   * A batch that draws has the batch its instances crossfade in (`fade_batch`, row `row`; 0: none) made now, so the
   * first crossfade does not make a Babylon mesh or give the material its crossfade variant mid-fade (ADR 0542 §3:
   * the feature reserves its fade batches the same way).
   */
  private reserveFade(rows: CoreMeshRows, row: number): void {
    if (row === 0) return;
    const key = rows.batchKey(row) ?? undefined, had = this.fades[row];
    if (had === key) return;
    if (had) this.batches.unreserve(had);
    this.fades[row] = key;
    if (key) this.batches.reserve(key);
  }
}
