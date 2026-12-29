import type { PassMs } from "./passTimes";

/**
 * Frame statistics (ADR 0780 §3.3): one public, read-only object the renderer refreshes each frame, read as
 * `Graphics.frameStats` by games, the editor's Stats readout and the night-city benchmark. Reused, never reallocated.
 */
export interface FrameStats {
  /** The renderer's own frame work, frame start to submit, on its thread (ms). */
  readonly cpuMs: number;
  /**
   * GPU time (WebGPU timestamps or a WebGL timer query), or NaN when unavailable (ms). A browser may round WebGPU
   * timestamps (Chrome: to 100 µs, unless its WebGPU developer features are on), so a small pass can read 0 and is
   * still timed.
   */
  readonly gpuMs: number;
  /**
   * The GPU time of each render and compute pass of a frame, by name, in ms (ADR 0825; Unreal's `stat gpu`): a frame
   * graph task's name, with a kernel's or pass's own label after it (`giTrace / gi.trace`), passes of one name summed,
   * a compute pass one entry per kernel. Null where `gpuMs` is NaN: no timestamp queries (WebGL2, an adapter without
   * `timestamp-query`), or no frame measured yet. Like `gpuMs` it is read a few frames late and times the GPU only
   * while it is read; the record is reused (a name keeps its key, at 0 when its pass didn't run), so copy what you keep.
   */
  readonly passMs: PassMs | null;
  /** Time since the previous frame (ms). */
  readonly frameMs: number;
  /**
   * Where `cpuMs` went (ms; ADR 0821, gap 20, as Unreal's `stat unit` splits a frame): mirroring the World into the
   * renderer (`syncMs`); planning the frame, each view's visibility, probe captures and the warm-up's batch
   * (`prepareMs`); the frame's passes, encoding every draw (`passesMs`); and the end of the frame, its submit and
   * present (`submitMs`). A call that waits for the GPU process shows in the part that made it.
   */
  readonly syncMs: number;
  /**
   * The three longest parts of a sync of 8 ms or more, as "meshes 98 · lighting 6 · cameras 3" (ms): a render feature
   * by its name, or one of the renderer's own steps. Empty for a quicker sync.
   */
  readonly syncParts: string;
  readonly prepareMs: number;
  readonly passesMs: number;
  readonly submitMs: number;
  /**
   * Of that time, what went into building the frame's draw lists (ms; ADR 0830): each view's and each shadow pass's
   * instance lists and their buffers, and the virtual shadow maps' caster table. It is counted inside `prepareMs` and
   * `passesMs`, not beside them, and is measured the same way whether the TypeScript renderer or the render core
   * (`Graphics.renderCore`, ADR 0829) built them. 0 on a frame that built none.
   */
  readonly drawListsMs: number;
  /**
   * A developer stat (ms; ADR 0831): the CPU time, on the renderer's thread, of the render core's seams in the frame,
   * summed over them. With `Graphics.renderCore.cascades` (ADR 0829) on, the core draws shadow casters at points in the
   * middle of the frame (a seam: one before the sun's cascaded shadow pass, one after it); a seam's time runs from its
   * decision whether the core draws (which batches the core holds) through ending the renderer's open GPU work, the
   * core's encoding and submit of its passes, to handing the frame back to the shadow pass. Building the core's lists for
   * those passes is not in it (that is in `drawListsMs`). Counted inside `passesMs`, not beside it. 0 in a frame in
   * which no seam ran (the core's seams decided against, or the switch off).
   */
  readonly coreSeamMs: number;
  /** Shader programs created during the frame, and pipelines made in a draw that waited for them (each stalls the frame). */
  readonly shadersMade: number;
  readonly pipelinesMade: number;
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
   * Cluster mesh instances with at least one cluster drawn, summed over the cameras' views (an instance in two
   * views counts twice); the renderer the render core's frame replaces adds the shadow maps' views, the core's frame
   * does not. These three cluster counters (ADR 0788) are read back from the GPU, so they lag the frame by
   * 2–3 frames; they are 0 where clusters don't draw (WebGL2, a headless game, `Graphics.clusters` off).
   */
  readonly clusterInstances: number;
  /** Clusters drawn, over the same views (lags 2–3 frames; see `clusterInstances`). */
  readonly clusters: number;
  /** Triangles drawn through clusters, over the same views (lags 2–3 frames; see `clusterInstances`). */
  readonly clusterTriangles: number;
  /**
   * Local lights sampled per pixel this frame (rows of the many-lights light table, ADR 0783). These six many-lights
   * counters are 0 where the pass doesn't run (WebGL2, `Graphics.manyLights` off, a tier without it, a headless game);
   * all but this one and `lightReferenceFrames` are read back from the GPU and lag the frame by `lightCountersLate`.
   */
  readonly sampledLights: number;
  /** Light indices the many-lights grid stored, summed over the frame's views (lags; see `sampledLights`). */
  readonly lightGridIndices: number;
  /** Virtual shadow map pages the sampled lights' rays requested, summed over the views (lags; see `sampledLights`). */
  readonly lightPagesRequested: number;
  /**
   * The mean luminance of the sampled lights' lighting (pre-exposed, diffuse and specular, over the internal viewport),
   * summed over the views; measured only while read: the first read after a quiet spell gives 0, then the value a few
   * frames on (lags; see `sampledLights`).
   */
  readonly lightEnergy: number;
  /** Frames the many-lights reference mode has accumulated on a still camera (0 out of it; up to 64). */
  readonly lightReferenceFrames: number;
  /** Frames between the frame the many-lights GPU counters describe and this one. */
  readonly lightCountersLate: number;
}

/** The writable form the renderer fills; everyone else sees `FrameStats`. */
export type MutableFrameStats = { -readonly [K in keyof FrameStats]: FrameStats[K] };

/** Per stats object: whether its `gpuMs` (or `passMs`) and its `lightEnergy` were read since the renderer last asked. */
const gpuReads = new WeakMap<FrameStats, { read: boolean; energyRead: boolean }>();

/** What an observed member keeps, on the stats object under a symbol (not enumerable): its numbers are in a typed array, which stores without boxing. */
interface Observed {
  readonly state: { read: boolean; energyRead: boolean };
  readonly numbers: Float64Array; // gpuMs, lightEnergy
  passMs: PassMs | null;
}
const OBSERVED = Symbol("observed");
type WithObserved = { readonly [OBSERVED]: Observed };

// One accessor pair per member for every stats object (a pair made for each object is a function V8 does not inline into
// the renderer's stores, and each of its calls boxes the number it is given).
const GPU_MS: PropertyDescriptor = {
  enumerable: true,
  configurable: true,
  get(this: WithObserved): number {
    const o = this[OBSERVED];
    o.state.read = true;
    return o.numbers[0]!;
  },
  set(this: WithObserved, ms: number) {
    this[OBSERVED].numbers[0] = ms;
  },
};
const PASS_MS: PropertyDescriptor = {
  enumerable: true,
  configurable: true,
  get(this: WithObserved): PassMs | null {
    const o = this[OBSERVED];
    o.state.read = true; // the passes are timed with the GPU: reading them is reading `gpuMs`
    return o.passMs;
  },
  set(this: WithObserved, v: PassMs | null) {
    this[OBSERVED].passMs = v;
  },
};
const LIGHT_ENERGY: PropertyDescriptor = {
  enumerable: true,
  configurable: true,
  get(this: WithObserved): number {
    const o = this[OBSERVED];
    o.state.energyRead = true;
    return o.numbers[1]!;
  },
  set(this: WithObserved, v: number) {
    this[OBSERVED].numbers[1] = v;
  },
};

/**
 * A fresh stats object. Its `gpuMs` notes each read, so the renderer times the GPU only while someone reads it (timing
 * every pass costs a read-back per pass): the first read after a quiet spell gives NaN, then the time a few frames on.
 */
export function createFrameStats(): MutableFrameStats {
  // The object stays in V8's fast mode, so a number stored into it is written in place and allocates nothing (a
  // dictionary-mode object boxes every number it is given, `writeFrameStats`' stores included). Three things keep it
  // so: the three observed members are *added* by `defineProperty` after the plain ones (defining an accessor over a
  // member the literal already has, or putting one in the literal, makes the object a dictionary), so their keys come
  // last; one accessor pair serves every object (a pair made for each object is not inlined into the renderer's
  // stores, and each call boxes its number); and their numbers live in a typed array, not in a closure variable.
  const stats = {
    cpuMs: 0,
    frameMs: 0,
    syncMs: 0,
    syncParts: "",
    prepareMs: 0,
    passesMs: 0,
    submitMs: 0,
    drawListsMs: 0,
    coreSeamMs: 0,
    shadersMade: 0,
    pipelinesMade: 0,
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
    sampledLights: 0,
    lightGridIndices: 0,
    lightPagesRequested: 0,
    lightReferenceFrames: 0,
    lightCountersLate: 0,
  } as unknown as MutableFrameStats;
  const state = { read: false, energyRead: false };
  Object.defineProperty(stats, OBSERVED, { value: { state, numbers: new Float64Array([Number.NaN, 0]), passMs: null } satisfies Observed });
  Object.defineProperty(stats, "gpuMs", GPU_MS);
  Object.defineProperty(stats, "passMs", PASS_MS);
  Object.defineProperty(stats, "lightEnergy", LIGHT_ENERGY);
  gpuReads.set(stats, state);
  return stats;
}

/** Whether `stats.lightEnergy` was read since the last call (the renderer's question each frame); clears it. */
export function takeLightEnergyRead(stats: FrameStats): boolean {
  const state = gpuReads.get(stats);
  if (!state?.energyRead) return false;
  state.energyRead = false;
  return true;
}

/** Whether `stats.gpuMs` or `stats.passMs` was read since the last call (the renderer's question each frame); clears it. Allocates nothing. */
export function takeGpuMsRead(stats: FrameStats): boolean {
  const state = gpuReads.get(stats);
  if (!state?.read) return false;
  state.read = false;
  return true;
}

/** The many-lights counters the frame stats carry (`manyLights/index.ts`' `ManyLightsCounters`, structurally). */
export interface FrameLightCounters {
  readonly lights: number;
  readonly gridIndices: number;
  readonly pagesRequested: number;
  readonly energy: number;
  readonly referenceFrames: number;
  readonly late: number;
}

/** Copy the frame's many-lights counters (null where no view ran the pass: zeros) into `stats`. Allocates nothing. */
export function writeLightStats(stats: MutableFrameStats, c: FrameLightCounters | null): void {
  stats.sampledLights = c ? c.lights : 0;
  stats.lightGridIndices = c ? c.gridIndices : 0;
  stats.lightPagesRequested = c ? c.pagesRequested : 0;
  stats.lightEnergy = c ? c.energy : 0;
  stats.lightReferenceFrames = c ? c.referenceFrames : 0;
  stats.lightCountersLate = c ? c.late : 0;
}
