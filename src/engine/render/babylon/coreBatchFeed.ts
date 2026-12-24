/**
 * The batch feed (ADR 0827, ADR 0829; the proof's task P5): while `Graphics.renderCore.extraction` is on, the thin
 * batches of the mesh feature draw the instances the render core listed, in place of the lists the feature builds
 * itself in `prepareViews`.
 *
 * **What it does.** After `plan` it walks the core's pass ranges once (`CoreHost.batchRanges`: one range for each
 * pass and batch that draws something, sorted by pass and then by batch row). A range names its pass by row
 * (`CoreViewRows.passKey` gives the pass's key) and its batch by row (`CoreMeshRows.batchKey` gives its draw), and
 * `MeshBatches.corePass` gives the source that draws that batch in that pass from the core's lists. A range flagged
 * `changed` has its block of the instance streams copied into the source's buffers (`MeshBatches.fillCore`); one that
 * is not costs three comparisons; a source whose range was there last frame and is not now draws nothing
 * (`MeshBatches.emptyCore`). Nothing here loops over instances, and a frame in which no range changed allocates
 * nothing.
 *
 * **When a range is copied though the core did not flag it.** The flag compares a range with last frame's range of
 * the same pass row and batch row. So a range is copied whatever it says when its pass had another row last frame
 * (or none), when its batch row names another draw than it did, when its source is new or was disposed, when the
 * source asks (`CorePass.stale`), and when last frame's lists were not applied here.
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
 * (`coreFramePlannedAt`). A frame the renderer runs (the first after a host is made, which is how this feed learns
 * of the host; one in which no view was listed) applies nothing here.
 *
 * Loaded with the core (`offerBatchFeed`), never with every switch off. Internal: never part of the public API.
 */
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, RANGE_FLAGS } from "../core/abi";
import type { CoreHost, FrameCapacities, FrameClock, PlanResult } from "../core/CoreHost";
import { coreFramePlanned, coreMeshRowsOf, coreViewRowsOf } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { CorePass, CoreStreams, DrawKey, MeshBatches } from "./meshBatches";
import { Refill } from "./refill";

/** A source this feed fills, and the walk (`CoreBatchFeed.stamp`) that last found a range for it. */
interface Held {
  readonly fed: CorePass;
  at: number;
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
  private readonly streams: CoreStreams = { world: NO_F32, previous: NO_F32, fade: NO_F32, st: NO_F32, rows: new Uint32Array(0), flags: new Uint16Array(0), occludable: DRAWABLE_FLAGS.OCCLUDABLE };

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
    try {
      host.frame(clock);
    } finally {
      this.passes = 0;
    }
    if (!this.applied) this.rest();
    return this.applied;
  }

  /** The feature lists its frames itself from here (the switch went off): every source this feed filled draws nothing. */
  rest(): void {
    const live = this.live.items;
    for (let i = 0; i < live.length; i++) this.batches.emptyCore(live[i]!.fed);
    this.live.begin();
    this.live.end();
    this.stamp++;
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
    // Views of the core's memory: nothing from here to the end of the walk calls the core, so they hold (R42).
    const ranges = host.batchRanges(), instances = host.instanceStreams().columns;
    const streams = this.streams;
    streams.world = instances.instWorld;
    streams.previous = still ? instances.instWorld : instances.instPrev;
    streams.fade = instances.instFade;
    streams.st = instances.instSt;
    streams.rows = instances.instRow;
    streams.flags = host.table(DRAWABLE).flags;
    const fadeOf = host.table(BATCH).fadeBatch;
    const { pass, flags, batch, first, count } = ranges.columns;
    const next = this.next;
    next.begin();
    let row = -1, column: Column | null = null, moved = false;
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
        }
      }
      if (column === null) continue; // not a view's pass or the casters': a cascade's range (task P4c)
      const b = batch[r]!;
      const draw = rows.batchKey(b);
      if (draw === null) continue;
      let h = column.held[b];
      let found = false;
      if (h === undefined || column.draws[b] !== draw || h.fed.gone) {
        const fed = batches.corePass(draw, column.key);
        h = this.helds.get(fed);
        if (h === undefined) this.helds.set(fed, (h = { fed, at: 0 }));
        column.held[b] = h;
        column.draws[b] = draw;
        found = true;
        this.reserveFade(rows, fadeOf[b]!);
      }
      if (found || moved || (flags[r]! & RANGE_FLAGS.CHANGED) !== 0 || h.at !== stamp - 1 || h.fed.stale) batches.fillCore(h.fed, streams, first[r]!, count[r]!);
      h.at = stamp;
      next.push(h);
    }
    next.end();
    // The sources whose range is gone since the last walk.
    const live = this.live.items;
    for (let i = 0; i < live.length; i++) if (live[i]!.at !== stamp) batches.emptyCore(live[i]!.fed);
    this.next = this.live;
    this.live = next;
    if (stamp % FORGET_EVERY === 0) this.columns.forEach(this.forgetOld);
    this.applied = true;
  }

  /** The host is gone (or, with null, the feature is): its rows' numbers mean nothing now. */
  detach(host: CoreHost | null): void {
    if (host !== null && host !== this.host) return;
    this.rest();
    this.forget();
    this.host = null;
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
