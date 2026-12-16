/**
 * The cluster pipeline's counters on the CPU (ADR 0781 §3, §7 "Stats"): each view's GPU counters (`layout.ts`'s
 * `COUNTERS`, written by the culling kernels) read back a few frames late through `GpuReadback`, and the frame's sums
 * that `RenderStats` shows (visible cluster instances, visible clusters, cluster triangles). Raw WebGPU, no Babylon.
 * Internal: not public API.
 *
 * - `ClusterCounterReadback` belongs to a `ClusterScene` (`culling.ts`): once a frame, at `upload`, it copies the whole
 *   counters buffer (every view's record, as last frame's culling left it) into a free staging buffer and maps it after
 *   the submit; when the bytes arrive it writes them into one `ClusterViewCounters` object per view, in place. A frame
 *   whose staging buffers are all still mapping skips its copy. Nothing is allocated per frame but what `GpuReadback`
 *   itself does when bytes arrive. Streaming's marks (`layout.ts`'s `MARKS`, wave 4's T18) follow the views' counters in
 *   the same buffer: they are copied with them, cleared right after a copy (so a skipped frame's marks wait for the
 *   next), and kept in `marks`, `marksRead` counting the readbacks.
 * - `ClusterStats` is a renderer's frame total, filled by whoever owns the scene (`gatherClusterStats` over the views it
 *   drew) and read by the renderer's `RenderStats`. `clusterStatsOf(owner)` is that total for one owner (the renderer's
 *   scene object), so the two sides share it without knowing each other.
 */
import type { GpuEncoder, GpuCommands } from "../gpuKernels/commands";
import { GpuReadback, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { ClusterScene, ClusterViewCounters, ClusterViewId } from "./index";
import { COUNTERS } from "./layout";

/** One view's counters as the readback keeps them (the port's `ClusterViewCounters`, written in place). */
type MutableCounters = { -readonly [K in keyof ClusterViewCounters]: ClusterViewCounters[K] };

const zero = (): MutableCounters => ({ visibleInstances: 0, visibleClusters: 0, triangles: 0, testedClusters: 0, droppedNodes: 0, droppedClusters: 0, droppedVisible: 0 });
const ZERO: ClusterViewCounters = Object.freeze(zero());

/** Staging buffers in flight: a copy a frame, each mapped a frame or two after its submit. */
const SLOTS = 3;

/** A scene's per-view counters, read back from its counters buffer (`views × COUNTERS.WORDS` u32 words, then the marks). */
export class ClusterCounterReadback {
  private readonly readback: GpuReadback;
  private readonly views: MutableCounters[];
  /** Each staging slot's `resolve` callback and its submitted step, made once. */
  private readonly done: ((data: ArrayBuffer) => void)[];
  private readonly resolveSlot: (() => void)[];
  /** The slot recorded this frame, for `submitted`. */
  private pending = -1;
  /** The buffer `request` copies. */
  private source: GpuBuffer | null = null;
  /** The latest marks read back (`layout.ts`'s `MARKS` words), written in place. */
  readonly marks: Uint32Array;
  /** Readbacks of `marks` so far: a new value means new marks. */
  marksRead = 0;
  private readonly countersBytes: number;
  /** `commands.record`'s step, made once. */
  private readonly copy = (encoder: GpuEncoder): void => {
    this.pending = this.source ? this.readback.record(encoder, this.source) : -1;
    // Marks copied are cleared; a skipped copy leaves them to gather another frame's.
    if (this.pending >= 0 && this.marks.length > 0) encoder.clearBuffer(this.source!, this.countersBytes, this.marks.length * 4);
  };

  /** `marksWords`: the marks' words after the views' counters (`layout.ts`'s `marksWords`; 0 for none). */
  constructor(device: GpuDevice, views: number, marksWords = 0) {
    this.countersBytes = views * COUNTERS.WORDS * 4;
    this.marks = new Uint32Array(marksWords);
    this.readback = new GpuReadback(device, Math.max(16, this.countersBytes + marksWords * 4), "cluster counters", SLOTS);
    this.views = Array.from({ length: views }, zero);
    this.done = [];
    this.resolveSlot = [];
    for (let s = 0; s < SLOTS; s++) {
      this.done.push((data) => this.read(data));
      this.resolveSlot.push(() => this.readback.resolve(s, this.done[s]!));
    }
  }

  /** `view`'s latest counters (zeros until the first readback arrives); one object per view, updated in place. */
  counters(view: ClusterViewId): ClusterViewCounters {
    return this.views[view]!;
  }

  /** A view (re)used for something new: its counters read zero until its own arrive. */
  reset(view: ClusterViewId): void {
    const c = this.views[view];
    if (c) Object.assign(c, ZERO);
  }

  /**
   * Copies `source` (the scene's counters buffer) on `commands` and maps it once submitted. Once a frame, before the
   * frame's culling clears the counters: what is copied is the previous frame's.
   */
  request(commands: GpuCommands, source: GpuBuffer): void {
    this.source = source;
    commands.record(this.copy);
    if (this.pending >= 0) commands.submitted(this.resolveSlot[this.pending]!);
  }

  dispose(): void {
    this.readback.dispose();
  }

  private read(data: ArrayBuffer): void {
    const words = new Uint32Array(data);
    for (let v = 0; v < this.views.length; v++) {
      const c = this.views[v]!, at = v * COUNTERS.WORDS;
      if (at + COUNTERS.WORDS > words.length) break;
      c.visibleInstances = words[at + COUNTERS.VISIBLE_INSTANCES]!;
      c.visibleClusters = words[at + COUNTERS.VISIBLE_CLUSTERS]!;
      c.triangles = words[at + COUNTERS.TRIANGLES]!;
      c.testedClusters = words[at + COUNTERS.TESTED_CLUSTERS]!;
      c.droppedNodes = words[at + COUNTERS.DROPPED_NODES]!;
      c.droppedClusters = words[at + COUNTERS.DROPPED_CLUSTERS]!;
      c.droppedVisible = words[at + COUNTERS.DROPPED_VISIBLE]!;
    }
    const marks = this.countersBytes / 4;
    if (this.marks.length > 0 && marks + this.marks.length <= words.length) {
      this.marks.set(words.subarray(marks, marks + this.marks.length));
      this.marksRead++;
    }
  }
}

/** A renderer's cluster totals for the frame, as `RenderStats` shows them (ADR 0781 §7). */
export class ClusterStats {
  /** Cluster instances some view drew (an instance in two views counts twice). */
  visibleInstances = 0;
  /** Clusters drawn. */
  visibleClusters = 0;
  /** Triangles the clusters drew. */
  triangles = 0;

  reset(): void {
    this.visibleInstances = 0;
    this.visibleClusters = 0;
    this.triangles = 0;
  }

  add(c: ClusterViewCounters): void {
    this.visibleInstances += c.visibleInstances;
    this.visibleClusters += c.visibleClusters;
    this.triangles += c.triangles;
  }
}

/**
 * `out` set to the sums of `scene`'s counters over `views` (the views the frame drew: camera and shadow, as
 * `RenderStats.triangles` counts every pass). Read back a few frames late.
 */
export function gatherClusterStats(scene: Pick<ClusterScene, "counters">, views: ArrayLike<ClusterViewId>, out: ClusterStats): void {
  out.reset();
  for (let i = 0; i < views.length; i++) out.add(scene.counters(views[i]!));
}

const byOwner = new WeakMap<object, ClusterStats>();

/** The cluster totals of `owner` (a renderer's scene): the one object the scene's owner fills and `RenderStats` reads. */
export function clusterStatsOf(owner: object): ClusterStats {
  let stats = byOwner.get(owner);
  if (!stats) byOwner.set(owner, (stats = new ClusterStats()));
  return stats;
}
