// The partition station's samples and report (ADR 0786 §1.10). `StreamSamples` holds a view's frames in buffers sized
// once, before the view starts, so sampling allocates nothing: the frame time, the streaming service's own time, the
// cells pending, and whether the service counted the frame over its streaming budget. A spike is a frame over twice the
// view's median frame time that the service counted over budget: one attributable to streaming (§1.10's gate).
// tools/nightcity-bench/compare.mjs (`comparePartitionStation`) reads the report.
import type { AdapterReport, CountSummary, ModeReport } from "./benchReport";

/** The world's content at a moment: cells by state, HLOD proxies drawn, and the frame's draws and triangles. */
export interface PartitionCounts {
  readonly active: number;
  readonly loaded: number;
  readonly loading: number;
  readonly hlodDrawn: number;
  readonly assetsInUse: number;
  readonly drawCalls: number;
  readonly triangles: number;
}

/** What `StreamSamples` adds to a view's frame stats. */
export interface StreamSummary {
  /** The slowest sampled frame, ms. */
  readonly frameMax: number;
  /** The streaming service's time a frame (`WorldPartition.stats.frameMs`). */
  readonly streamingMs: CountSummary;
  readonly cellsPending: CountSummary;
  /** Frames the service counted over its budget (`framesOverBudget`'s rise over the view). */
  readonly overBudget: number;
  /** Frames over `SPIKE` × the median frame time that the service counted over budget. */
  readonly spikes: number;
}

/** One view of the partition station: its frame stats, the streaming summary, the pool's misses over it and its counts at the end. */
export interface PartitionViewReport extends StreamSummary {
  readonly frames: ModeReport;
  readonly poolMisses: number;
  readonly counts: PartitionCounts;
}

/** A teleport (`WorldPartition.prepare` at the far corner): time and frames until it resolved, and the counts then. */
export interface TeleportReport {
  readonly ms: number;
  readonly frames: number;
  readonly counts: PartitionCounts;
}

/** The partition station's whole report (`bench: "partition"`). */
export interface PartitionStationReport {
  readonly version: number;
  readonly bench: "partition";
  readonly path: "BenchStations";
  readonly scene: string | null;
  /** Whether the World streamed the scene from its partition build (false: it loaded whole, and nothing here means much). */
  readonly streams: boolean;
  /** The drive's length, metres (one lap; the world's size sets it): reports of other worlds aren't compared. */
  readonly world: number | null;
  /** The drive's speed, m/s. */
  readonly speed: number;
  readonly laps: readonly PartitionViewReport[];
  readonly teleport: { readonly free: TeleportReport | null; readonly hold: TeleportReport | null };
  readonly rooftop: PartitionViewReport | null;
  readonly corner: PartitionViewReport | null;
  readonly warmup: number;
  readonly settle: number;
  readonly tier: string;
  readonly upscaling: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
}

/** A spike is a frame over this many times the view's median. */
export const SPIKE = 2;

function summary(values: Float64Array, n: number): CountSummary {
  if (n === 0) return { p50: 0, max: 0 };
  const s = values.subarray(0, n).sort();
  return { p50: Math.round(s[Math.max(0, Math.ceil(0.5 * n) - 1)]! * 1000) / 1000, max: Math.round(s[n - 1]! * 1000) / 1000 };
}

/** One view's streaming samples. */
export class StreamSamples {
  private n = 0;
  private readonly frame: Float64Array;
  private readonly sorted: Float64Array;
  private readonly streaming: Float64Array;
  private readonly pending: Float64Array;
  private readonly over: Uint8Array;

  constructor(capacity: number) {
    this.frame = new Float64Array(capacity);
    this.sorted = new Float64Array(capacity);
    this.streaming = new Float64Array(capacity);
    this.pending = new Float64Array(capacity);
    this.over = new Uint8Array(capacity);
  }

  /** Add a frame (beyond the capacity it is dropped). */
  add(frameMs: number, streamingMs: number, cellsPending: number, overBudget: boolean): void {
    const i = this.n;
    if (i >= this.frame.length) return;
    this.frame[i] = frameMs;
    this.streaming[i] = streamingMs;
    this.pending[i] = cellsPending;
    this.over[i] = overBudget ? 1 : 0;
    this.n = i + 1;
  }

  get count(): number {
    return this.n;
  }

  /** The summary (sorts its buffers: call once, at the end). */
  report(): StreamSummary {
    const n = this.n;
    let overBudget = 0, spikes = 0, frameMax = 0;
    for (let i = 0; i < n; i++) {
      this.sorted[i] = this.frame[i]!;
      frameMax = Math.max(frameMax, this.frame[i]!);
      overBudget += this.over[i]!;
    }
    const median = n ? this.sorted.subarray(0, n).sort()[Math.max(0, Math.ceil(0.5 * n) - 1)]! : 0;
    for (let i = 0; i < n; i++) if (this.over[i] && this.frame[i]! > SPIKE * median) spikes++;
    return { frameMax: Math.round(frameMax * 1000) / 1000, streamingMs: summary(this.streaming, n), cellsPending: summary(this.pending, n), overBudget, spikes };
  }
}
