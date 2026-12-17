/**
 * Frame statistics (ADR 0780 §3.3): one public, read-only object the renderer refreshes each frame, read as
 * `Graphics.frameStats` by games, the editor's Stats readout and the night-city benchmark. Reused, never reallocated.
 */
export interface FrameStats {
  /** The renderer's own frame work, frame start to submit, on its thread (ms). */
  readonly cpuMs: number;
  /** GPU time (WebGPU timestamps or a WebGL timer query), or NaN when unavailable (ms). */
  readonly gpuMs: number;
  /** Time since the previous frame (ms). */
  readonly frameMs: number;
  /** Draw calls in every pass this frame. */
  readonly drawCalls: number;
  /** Triangles in every pass this frame. */
  readonly triangles: number;
  readonly internalWidth: number;
  readonly internalHeight: number;
  readonly outputWidth: number;
  readonly outputHeight: number;
  /** Internal ÷ output, per axis (1 without upscaling). */
  readonly scale: number;
  readonly backend: "webgpu" | "webgl2" | "none";
  /**
   * Cluster mesh instances with at least one cluster drawn, summed over the frame's views (camera and shadow; an
   * instance in two views counts twice). These three cluster counters (ADR 0788) are read back from the GPU, so they lag
   * the frame by 2–3 frames; they are 0 where clusters don't draw (WebGL2, a headless game, `Graphics.clusters` off).
   */
  readonly clusterInstances: number;
  /** Clusters drawn, over the frame's views (lags 2–3 frames; see `clusterInstances`). */
  readonly clusters: number;
  /** Triangles drawn through clusters, over the frame's views (lags 2–3 frames; see `clusterInstances`). */
  readonly clusterTriangles: number;
}

/** The writable form the renderer fills; everyone else sees `FrameStats`. */
export type MutableFrameStats = { -readonly [K in keyof FrameStats]: FrameStats[K] };

/** Per stats object: whether its `gpuMs` was read since the renderer last asked (`takeGpuMsRead`). */
const gpuReads = new WeakMap<FrameStats, { read: boolean }>();

/**
 * A fresh stats object. Its `gpuMs` notes each read, so the renderer times the GPU only while someone reads it (timing
 * every pass costs a read-back per pass): the first read after a quiet spell gives NaN, then the time a few frames on.
 */
export function createFrameStats(): MutableFrameStats {
  const stats: MutableFrameStats = {
    cpuMs: 0,
    gpuMs: Number.NaN,
    frameMs: 0,
    drawCalls: 0,
    triangles: 0,
    internalWidth: 0,
    internalHeight: 0,
    outputWidth: 0,
    outputHeight: 0,
    scale: 1,
    backend: "none",
    clusterInstances: 0,
    clusters: 0,
    clusterTriangles: 0,
  };
  const state = { read: false };
  let gpuMs = Number.NaN;
  Object.defineProperty(stats, "gpuMs", {
    enumerable: true,
    get: () => {
      state.read = true;
      return gpuMs;
    },
    set: (ms: number) => {
      gpuMs = ms;
    },
  });
  gpuReads.set(stats, state);
  return stats;
}

/** Whether `stats.gpuMs` was read since the last call (the renderer's question each frame); clears it. Allocates nothing. */
export function takeGpuMsRead(stats: FrameStats): boolean {
  const state = gpuReads.get(stats);
  if (!state?.read) return false;
  state.read = false;
  return true;
}
