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

  constructor(capacity: number) {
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
