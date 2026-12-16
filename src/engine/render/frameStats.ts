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
}

/** The writable form the renderer fills; everyone else sees `FrameStats`. */
export type MutableFrameStats = { -readonly [K in keyof FrameStats]: FrameStats[K] };

export function createFrameStats(): MutableFrameStats {
  return {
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
  };
}
