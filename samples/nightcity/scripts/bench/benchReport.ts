// The night-city bench's samples and its report (ADR 0780 §3.3). One `ModeSamples` per measured mode holds every
// sampled frame's stats in buffers sized once, before the mode starts, so sampling allocates nothing. At the end the
// report is one console line, `[nightcity-bench] {json}`, which tests/e2e/nightcity-bench.spec.ts and
// tools/nightcity-bench/run.mjs read, and tools/nightcity-bench/compare.mjs compares with a baseline.
import type { Graphics } from "myco";

type FrameStats = (typeof Graphics)["frameStats"];

/** What starts the report's console line. */
export const REPORT_PREFIX = "[nightcity-bench]";
/** The report's format, bumped when a field changes meaning. */
export const REPORT_VERSION = 1;

export interface Percentiles {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
}
export interface CountSummary {
  readonly p50: number;
  readonly max: number;
}
/** A count's spread over the sampled frames: its emptiest, its middle and its densest frame. */
export interface RangeSummary {
  readonly min: number;
  readonly p50: number;
  readonly max: number;
}

/**
 * What the engine may add to `Graphics.frameStats`: the GPU time of each pass by name (ms; absent or NaN where the adapter
 * has no timestamp queries). It is not in the public `FrameStats` (ADR 0788 leaves it to a record of its own), so the
 * bench reads it when a build carries it and records nothing when it doesn't. The cluster counters are public (ADR 0788).
 */
interface ExtraStats {
  readonly passMs?: Readonly<Record<string, number>> | null;
}

/** What the cluster pipeline drew over a station's sampled frames. */
export interface ClusterReport {
  /** Frames that had counters. */
  readonly samples: number;
  readonly instances: RangeSummary;
  readonly visible: RangeSummary;
  readonly triangles: RangeSummary;
}

/**
 * The many-lights counters over a view's sampled frames (`Graphics.frameStats`, ADR 0783 §10): the lights in the table
 * (`sampledLights`), the grid's light indices and the shadow pages the lights' rays requested. The last two lag the frame
 * by `lightCountersLate` frames; at a still view that is the same frame's.
 */
export interface LightsReport {
  /** Frames that had counters. */
  readonly samples: number;
  readonly rows: RangeSummary;
  readonly gridIndices: RangeSummary;
  readonly pagesRequested: RangeSummary;
}

/**
 * How the lighting caught up after the turn (ADR 0783 §11): the lighting's energy (`lightEnergy`) at each frame after the
 * turn's last pose (index 0: that frame; null where no counters described it), and the energy of reference mode at the
 * same pose once it had accumulated `referenceFrames` frames.
 */
export interface ConvergenceReport {
  readonly energy: readonly (number | null)[];
  readonly reference: number;
  readonly referenceFrames: number;
}

/** One mode's numbers in the report. */
export interface ModeReport {
  readonly samples: number;
  readonly cpuMs: Percentiles;
  /** Null when no sampled frame had a GPU time (no timestamp queries: software rendering, or a browser without them). */
  readonly gpuMs: Percentiles | null;
  /** How many sampled frames had a GPU time. */
  readonly gpuSamples: number;
  readonly frameMs: Percentiles;
  readonly drawCalls: CountSummary;
  readonly triangles: CountSummary;
  readonly internal: readonly [number, number];
  readonly output: readonly [number, number];
  readonly scale: number;
  /** The cluster counters (`Graphics.frameStats`, ADR 0788), or null from a build whose frame stats carry none. */
  readonly clusters?: ClusterReport | null;
  /** The many-lights counters (`Graphics.frameStats`, ADR 0783 §10), or null from a build whose frame stats carry none. */
  readonly lights?: LightsReport | null;
  /** The many-lights station's turn, with the lights sampled and a route to reference mode (FeatureStation.ts). */
  readonly convergence?: ConvergenceReport;
  /** GPU time per pass by name, or null when the build or the adapter gives none. */
  readonly passMs?: Readonly<Record<string, Percentiles>> | null;
}

/** The whole report: the run, then each mode. */
export interface BenchReport {
  readonly version: number;
  readonly bench: "path" | "poses";
  /** Where the camera went: the scene's `BenchPath` node, or the fixed orbit when the scene has none. */
  readonly path: "BenchPath" | "orbit";
  readonly scene: string | null;
  readonly frames: number;
  readonly warmup: number;
  readonly tier: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
  readonly modes: Readonly<Record<string, ModeReport>>;
  /** Modes asked for that this build can't run (no upscaler yet), left out of `modes`. */
  readonly skippedModes: readonly string[];
  /** `shadows=` (ADR 0782 §10): absent when the run followed the tier. */
  readonly shadows?: "vsm" | "cascades";
  /** `lights=` (ADR 0783 §11): absent when the run followed the tier. */
  readonly lights?: "sampled" | "clustered";
  /** `gi=` (ADR 0784 §12): the level measured (the tier's, or "off"); absent when the run followed the tier. */
  readonly gi?: string;
  /** `reflections=` (ADR 0784 §12): the traced reflections' level measured; absent when the run followed the tier. */
  readonly reflections?: string;
  /** ADR 0785 §8: `planar=`, `cookies=`, `tubes=`, `decals=`; each absent when the run kept the city as built. */
  readonly planar?: "on" | "off";
  readonly cookies?: "on" | "off";
  readonly tubes?: "on" | "off";
  readonly decals?: "on" | "off";
}

/** The adapter the page got (`GPUAdapterInfo` for WebGPU; the WebGL2 renderer string otherwise). */
export interface AdapterReport {
  readonly vendor: string;
  readonly architecture: string;
  readonly description: string;
  readonly webgl: string;
  readonly fallback: boolean;
}

/** Percentile `q` (0..1) of the first `n` values of `sorted` (ascending), nearest rank. */
function percentile(sorted: Float64Array, n: number, q: number): number {
  return sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))]!;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** p50, p95 and p99 of `values[0..n)`, sorted in place. */
function percentiles(values: Float64Array, n: number): Percentiles {
  if (n === 0) return { p50: 0, p95: 0, p99: 0 };
  const s = values.subarray(0, n).sort();
  return { p50: round(percentile(s, n, 0.5)), p95: round(percentile(s, n, 0.95)), p99: round(percentile(s, n, 0.99)) };
}

/** p50 and max of `values[0..n)`, sorted in place. */
function counts(values: Float64Array, n: number): CountSummary {
  if (n === 0) return { p50: 0, max: 0 };
  const s = values.subarray(0, n).sort();
  return { p50: percentile(s, n, 0.5), max: s[n - 1]! };
}

/** min, p50 and max of `values[0..n)`, sorted in place. */
function range(values: Float64Array, n: number): RangeSummary {
  if (n === 0) return { min: 0, p50: 0, max: 0 };
  const s = values.subarray(0, n).sort();
  return { min: s[0]!, p50: percentile(s, n, 0.5), max: s[n - 1]! };
}

/** One mode's sampled frames. */
export class ModeSamples {
  private n = 0;
  private gpuN = 0;
  private readonly cpu: Float64Array;
  private readonly gpu: Float64Array;
  private readonly frame: Float64Array;
  private readonly draws: Float64Array;
  private readonly tris: Float64Array;
  private internal: [number, number] = [0, 0];
  private output: [number, number] = [0, 0];
  private scale = 1;
  /** The cluster counters per frame that had them (`clusterN` of them). */
  private clusterN = 0;
  private readonly clusterInst: Float64Array;
  private readonly clusterVis: Float64Array;
  private readonly clusterTris: Float64Array;
  /** The many-lights counters per frame that had them (`lightN` of them). */
  private lightN = 0;
  private readonly lightRows: Float64Array;
  private readonly lightGrid: Float64Array;
  private readonly lightPages: Float64Array;
  /** GPU time per pass: a buffer per pass name, made the first time the pass is seen (the only allocation while sampling). */
  private readonly passes = new Map<string, { values: Float64Array; n: number }>();

  constructor(private readonly capacity: number) {
    this.clusterInst = new Float64Array(capacity);
    this.clusterVis = new Float64Array(capacity);
    this.clusterTris = new Float64Array(capacity);
    this.lightRows = new Float64Array(capacity);
    this.lightGrid = new Float64Array(capacity);
    this.lightPages = new Float64Array(capacity);
    this.cpu = new Float64Array(capacity);
    this.gpu = new Float64Array(capacity);
    this.frame = new Float64Array(capacity);
    this.draws = new Float64Array(capacity);
    this.tris = new Float64Array(capacity);
  }

  /** Add the frame `stats` describes (beyond the capacity it is dropped). */
  add(stats: FrameStats): void {
    const i = this.n;
    if (i >= this.cpu.length) return;
    this.cpu[i] = stats.cpuMs;
    this.frame[i] = stats.frameMs;
    this.draws[i] = stats.drawCalls;
    this.tris[i] = stats.triangles;
    if (Number.isFinite(stats.gpuMs)) this.gpu[this.gpuN++] = stats.gpuMs;
    const extra = stats as FrameStats & ExtraStats;
    // ADR 0788: 0 where clusters don't draw (WebGL2, `Graphics.clusters` off); a build from before it has none.
    if (typeof stats.clusterTriangles === "number") {
      const c = this.clusterN++;
      this.clusterInst[c] = stats.clusterInstances;
      this.clusterVis[c] = stats.clusters;
      this.clusterTris[c] = stats.clusterTriangles;
    }
    // ADR 0783 §10: 0 where the lights aren't sampled; a build from before it has none. Never `lightEnergy`: reading it
    // turns the energy pass on (FeatureStation.ts reads it at the turn alone).
    if (typeof stats.lightGridIndices === "number") {
      const l = this.lightN++;
      this.lightRows[l] = stats.sampledLights;
      this.lightGrid[l] = stats.lightGridIndices;
      this.lightPages[l] = stats.lightPagesRequested;
    }
    const passes = extra.passMs;
    if (passes) {
      for (const name in passes) {
        const ms = passes[name]!;
        if (!Number.isFinite(ms)) continue;
        let p = this.passes.get(name);
        if (!p) this.passes.set(name, (p = { values: new Float64Array(this.capacity), n: 0 }));
        if (p.n < p.values.length) p.values[p.n++] = ms;
      }
    }
    this.n = i + 1;
    if (i === 0) {
      this.internal = [stats.internalWidth, stats.internalHeight];
      this.output = [stats.outputWidth, stats.outputHeight];
      this.scale = stats.scale;
    }
  }

  get count(): number {
    return this.n;
  }

  /** The mode's report (sorts the buffers: call once, at the end). */
  report(): ModeReport {
    return {
      samples: this.n,
      cpuMs: percentiles(this.cpu, this.n),
      gpuMs: this.gpuN > 0 ? percentiles(this.gpu, this.gpuN) : null,
      gpuSamples: this.gpuN,
      frameMs: percentiles(this.frame, this.n),
      drawCalls: counts(this.draws, this.n),
      triangles: counts(this.tris, this.n),
      internal: this.internal,
      output: this.output,
      scale: round(this.scale),
      clusters: this.clusterN > 0 ? { samples: this.clusterN, instances: range(this.clusterInst, this.clusterN), visible: range(this.clusterVis, this.clusterN), triangles: range(this.clusterTris, this.clusterN) } : null,
      lights: this.lightN > 0 ? { samples: this.lightN, rows: range(this.lightRows, this.lightN), gridIndices: range(this.lightGrid, this.lightN), pagesRequested: range(this.lightPages, this.lightN) } : null,
      passMs: this.passes.size > 0 ? Object.fromEntries([...this.passes].map(([name, p]) => [name, percentiles(p.values, p.n)])) : null,
    };
  }
}

const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|microsoft basic/i;

/** The adapter the page gets, read through the browser's own APIs (a second adapter request, made once). */
export async function readAdapter(): Promise<AdapterReport> {
  let webgl = "";
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    webgl = gl ? String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : "";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl = "";
  }
  let vendor = "", architecture = "", description = "", fallback = false;
  try {
    const gpu = (navigator as { gpu?: { requestAdapter(): Promise<GpuAdapterLike | null> } }).gpu;
    const adapter = gpu ? await gpu.requestAdapter() : null;
    if (adapter) {
      const i = adapter.info ?? {};
      vendor = i.vendor ?? "";
      architecture = i.architecture ?? "";
      description = i.description ?? "";
      fallback = adapter.isFallbackAdapter === true || i.isFallbackAdapter === true;
    }
  } catch {
    // No WebGPU: the WebGL2 renderer string is all there is.
  }
  return { vendor, architecture, description, webgl, fallback };
}

interface GpuAdapterLike {
  readonly info?: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
  readonly isFallbackAdapter?: boolean;
}

/** Whether the frames were drawn in software (SwiftShader, llvmpipe…), on the backend the renderer used. */
export function isSoftware(adapter: AdapterReport, backend: string): boolean {
  if (backend === "webgpu") return adapter.fallback || SOFTWARE.test(`${adapter.vendor} ${adapter.architecture} ${adapter.description}`);
  return adapter.webgl === "" || SOFTWARE.test(adapter.webgl);
}

// --- The cluster station's report (ADR 0781 §9) ------------------------------------------------------------------------

/** One run of the cluster station: the same three views, measured with clusters on or off. */
export interface StationRun {
  /** The camera path through the dense blocks. */
  readonly path: ModeReport;
  /** The still camera: nothing moves, so what the GPU does each frame is the same. */
  readonly still: ModeReport;
  /** The fast turn: one full turn, the worst case for occlusion culling. */
  readonly turn: ModeReport;
}

/** A pair: the same station with clusters on and with them off, in the order they ran (which alternates between pairs). */
export interface StationPair {
  readonly order: readonly ("on" | "off")[];
  readonly on: StationRun | null;
  readonly off: StationRun | null;
}

/**
 * The cluster station's whole report. `clusters` is the sides asked for ("ab" runs both, in pairs); `backend` tells whether
 * cluster meshes could draw at all (WebGPU only, ADR 0781): on WebGL2 both sides draw the classic levels.
 */
export interface StationReport {
  readonly version: number;
  readonly bench: "clusters";
  readonly path: "ClusterPath";
  readonly scene: string | null;
  /** The path's sampled frames. */
  readonly frames: number;
  readonly stillFrames: number;
  readonly turnFrames: number;
  readonly warmup: number;
  readonly tier: string;
  readonly upscaling: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
  readonly clusters: "ab" | "on" | "off";
  readonly pairs: readonly StationPair[];
}

// --- The shadow, many-lights and GI stations (ADR 0782 §10, 0783 §11, 0784 §12) ----------------------------------------

/** How a station's view moves the camera (FeatureStation.ts). */
export type ViewMotion = "still" | "move" | "turn" | "cut" | "moon" | "avenue" | "signs" | "neon" | "garage";

/** One view of a feature station: its name (the BenchStations child it reads), its motion, and its sampled frames. */
export interface FeatureView {
  readonly name: string;
  readonly motion: ViewMotion;
  readonly frames: number;
}

/** One run of a feature station: a `ModeReport` per view, by name. */
export type FeatureRun = Readonly<Record<string, ModeReport>>;

/** A pair: the station with the feature on and off, in the order they ran (which alternates between pairs). */
export interface FeaturePair {
  readonly order: readonly ("on" | "off")[];
  readonly on: FeatureRun | null;
  readonly off: FeatureRun | null;
}

/**
 * The shadow station's (`bench: "shadows"`: on is virtual shadow maps, off cascades) or the many-lights station's
 * (`bench: "lights"`: on is the lights sampled, off clustered) or the GI station's (`bench: "gi"`: on is GI traced at the
 * tier's level, off is GI off; `reflections` the traced reflections' level measured) whole report. `sides` is what was asked for ("ab" runs
 * both, in pairs); `labels` names the two sides. Both features are WebGPU's: on WebGL2 the two sides draw alike.
 */
export interface FeatureStationReport {
  readonly version: number;
  readonly bench: "shadows" | "lights" | "gi";
  readonly path: "BenchStations";
  readonly scene: string | null;
  readonly views: readonly FeatureView[];
  readonly warmup: number;
  readonly settle: number;
  readonly tier: string;
  readonly upscaling: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
  readonly sides: "ab" | "on" | "off";
  readonly labels: { readonly on: string; readonly off: string };
  readonly pairs: readonly FeaturePair[];
  /** The GI station's traced reflections (`reflections=`, the level measured), absent when it followed the tier. */
  readonly reflections?: string;
}
