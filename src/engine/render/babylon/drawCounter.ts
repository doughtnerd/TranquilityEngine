// What every pass of a frame drew and what it cost the GPU (RenderStats.triangles, ADR 0780 §3.3's frame stats).
//
// Triangles: `scene.getActiveIndices()` only covers the scene's own active meshes of one render: it misses shadow passes
// and any other view, so the counter wraps the engine's two draw entry points once and adds up every draw of the
// frame, whichever pass issued it: indices (or vertices) / 3 x instances. A draw played back without Babylon (ADR 0737,
// `replayedDraws.ts`) never reaches those entry points: it hands the pass the render bundle its last full draw recorded
// (`_bundleList.addBundle`), so the counter remembers each bundle's triangles when it is recorded and adds them when a
// bundle is played back outside a draw. A frame starts with `beginFrame`, like Babylon's own draw-call counter, so
// between frames the total is the last frame's.
//
// GPU time (`GpuPassTimer`): WebGPU timestamp queries where the adapter has `timestamp-query`, else WebGL2's timer query
// where the browser exposes it, else NaN. Babylon's whole-frame WebGPU measurement writes timestamps on the command
// encoder (`GPUCommandEncoder.writeTimestamp`), which browsers no longer expose (it then reports 0), so the frame's time
// here is the sum of its render passes' own timestamps (`timestampWrites`, which Babylon writes into every pass once
// `enableGPUTimingMeasurements` is on). Compute passes aren't timed. Results arrive a few frames late. Timing runs only
// while the renderer sets the timer `active` (someone reads `Graphics.frameStats.gpuMs`): each timed pass costs a read-back.
import "@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery.js"; // getGPUFrameTimeCounter (WebGL2's timer query)

/** The draw entry points of a Babylon engine the counter wraps (WebGL2, WebGPU and the null engine all have them). */
export interface DrawingEngine {
  drawElementsType(fillMode: number, indexStart: number, indexCount: number, instancesCount?: number): void;
  drawArraysType(fillMode: number, verticesStart: number, verticesCount: number, instancesCount?: number): void;
  /** WebGPU: the pass's bundle list, which a played-back draw (ADR 0737) adds its recorded bundle to. */
  _bundleList?: { addBundle(bundle: object): void };
  /** WebGPU: the draw context of the draw being made; `fastBundle` is the bundle it recorded. */
  _currentDrawContext?: object | null;
}

// Babylon's Constants.MATERIAL_*: the fill / draw modes that make triangles.
const TRIANGLES = 0;
const TRIANGLE_STRIP = 7;
const TRIANGLE_FAN = 8;

/** Triangles in one draw of `count` indices (or vertices) in `fillMode`, `instances` times (0 or undefined: one). */
function trianglesOf(fillMode: number, count: number, instances: number | undefined): number {
  let tris: number;
  if (fillMode === TRIANGLES) tris = Math.floor(count / 3);
  else if (fillMode === TRIANGLE_STRIP || fillMode === TRIANGLE_FAN) tris = Math.max(0, count - 2);
  else return 0; // lines and points
  return tris * (instances || 1);
}

/** Triangles drawn since the last `beginFrame`. */
export class DrawCounter {
  /** This frame's triangles so far. */
  private total = 0;
  /** The last finished frame's (the frame before the latest `beginFrame`). */
  private last = 0;
  /** True inside a wrapped draw: a bundle the draw adds is that draw's, already counted. */
  private drawing = false;
  /** The triangles of the draw that recorded each render bundle (ADR 0737's played-back draws). */
  private readonly bundles = new WeakMap<object, number>();

  /**
   * Triangles the last finished frame drew. Not the frame in progress: a slow frame can yield partway (pipelines
   * compiling), and a reading taken then would see a partial count, while Babylon's draw-call counter reports the last
   * whole frame too.
   */
  get triangles(): number {
    return this.last;
  }

  /** Triangles the frame in progress has drawn so far: the whole frame's once it has been drawn (before the next `beginFrame`). */
  get frameTriangles(): number {
    return this.total;
  }

  /** Start a frame: the frame before it is finished, and the running total restarts at 0. */
  beginFrame(): void {
    this.last = this.total;
    this.total = 0;
  }

  /** Add one draw of `count` indices (or vertices) in `fillMode`, `instances` times (0 or undefined: not instanced, one). */
  add(fillMode: number, count: number, instances: number | undefined): void {
    this.total += trianglesOf(fillMode, count, instances);
  }

  /** Count every draw `engine` makes from now on (once per engine), played-back ones included, and still make it. */
  attach(engine: DrawingEngine): void {
    const elements = engine.drawElementsType.bind(engine);
    const arrays = engine.drawArraysType.bind(engine);
    engine.drawElementsType = (fillMode, indexStart, indexCount, instancesCount) => {
      const tris = trianglesOf(fillMode, indexCount, instancesCount);
      this.total += tris;
      this.drawing = true;
      try {
        elements(fillMode, indexStart, indexCount, instancesCount);
      } finally {
        this.drawing = false;
      }
      this.remember(engine, tris);
    };
    engine.drawArraysType = (fillMode, verticesStart, verticesCount, instancesCount) => {
      const tris = trianglesOf(fillMode, verticesCount, instancesCount);
      this.total += tris;
      this.drawing = true;
      try {
        arrays(fillMode, verticesStart, verticesCount, instancesCount);
      } finally {
        this.drawing = false;
      }
      this.remember(engine, tris);
    };
    const list = engine._bundleList;
    if (list) {
      const addBundle = list.addBundle.bind(list);
      list.addBundle = (bundle) => {
        if (!this.drawing) this.total += this.bundles.get(bundle) ?? 0; // played back (ADR 0737): its recorded draw's
        addBundle(bundle);
      };
    }
  }

  /** Note the triangles of the bundle the draw just made recorded (or reused), for when it is played back. */
  private remember(engine: DrawingEngine, tris: number): void {
    const bundle = (engine._currentDrawContext as { fastBundle?: object } | null | undefined)?.fastBundle;
    if (bundle && this.bundles.get(bundle) !== tris) this.bundles.set(bundle, tris);
  }
}

/** A Babylon performance counter, as the engine's WebGL2 GPU frame time keeps it (nanoseconds). */
interface PerfCounterLike {
  readonly current: number;
  readonly count: number;
}

/** What `GpuPassTimer` uses of a Babylon engine (WebGPU, WebGL2 or the null engine). */
export interface TimedEngine {
  readonly isWebGPU: boolean;
  /** The frame being recorded (Babylon's `frameId`). */
  readonly frameId?: number;
  /** WebGPU: the device's features. */
  readonly enabledExtensions?: readonly string[];
  /** WebGPU: Babylon writes timestamps into every pass while it is on. */
  enableGPUTimingMeasurements?: boolean;
  /** WebGPU: where each pass's duration goes (`endPass(index, counter)` resolves it later into `counter`). */
  _timestampQuery?: { endPass(index: number, counter: unknown): void };
  /** WebGL2: the timer query's capability, when the browser exposes it. */
  getCaps(): { timerQuery?: unknown };
  /** WebGL2: Babylon's whole-frame timer query. */
  captureGPUFrameTime?(on: boolean): void;
  getGPUFrameTimeCounter?(): PerfCounterLike;
}

/**
 * The GPU time of a renderer's frames: see the head of this file. It measures only while `active`: WebGPU's pass timing
 * costs a query read-back (a command encoder, a submit and a buffer map, each a promise) for every pass of every frame,
 * so the renderer turns it on only while someone reads the GPU time (the Stats view, a benchmark, dynamic resolution).
 */
export class GpuPassTimer {
  private source: "none" | "passes" | "frame" = "none";
  private engine: TimedEngine | null = null;
  private counter: PerfCounterLike | null = null;
  private on = false;
  /** WebGL2: the counter's sample count when timing last started (only later samples are this run's). */
  private countAtStart = 0;
  /** WebGPU: the first frame of this run (passes of earlier frames, resolved late, are dropped). */
  private firstFrame = 0;
  /** The frame whose passes are being summed, and their sum so far (ns). */
  private frame = -1;
  private sum = 0;
  /** The last frame whose passes all came back (ns), or NaN before one has. */
  private lastNs = Number.NaN;
  /** What Babylon resolves each timed pass into (it calls `_addDuration(frameId, ns)`): one object, made once. */
  private readonly sink = { _addDuration: (frameId: number, ns: number) => this.addPass(frameId, ns) };

  /**
   * Make `engine`'s frames timeable (once per engine); timing starts when `active` is set. False when it can't: no
   * `timestamp-query` on the WebGPU device, no timer query in WebGL2, or the null engine; `ms` then stays NaN.
   */
  attach(engine: TimedEngine): boolean {
    if (engine.isWebGPU) {
      const query = engine._timestampQuery;
      if (!query || !engine.enabledExtensions?.includes("timestamp-query")) return false;
      const endPass = query.endPass.bind(query);
      // Every pass is timed into the sink: render targets without a counter of their own (Babylon would skip them) too.
      query.endPass = (index) => endPass(index, this.sink);
      this.source = "passes";
      this.engine = engine;
      return true;
    }
    if (!engine.getCaps().timerQuery || !engine.captureGPUFrameTime || !engine.getGPUFrameTimeCounter) return false;
    this.counter = engine.getGPUFrameTimeCounter();
    this.source = "frame";
    this.engine = engine;
    return true;
  }

  /** Whether frames are being timed. Set it between frames; turning it on, `ms` is NaN until a frame of this run is back. */
  get active(): boolean {
    return this.on;
  }

  set active(on: boolean) {
    const engine = this.engine;
    if (on === this.on || !engine) return;
    if (this.source === "passes") {
      engine.enableGPUTimingMeasurements = on;
      if (on && !engine.enableGPUTimingMeasurements) return; // Babylon couldn't make its query set
      this.firstFrame = engine.frameId ?? 0;
    } else {
      engine.captureGPUFrameTime!(on);
      this.countAtStart = this.counter?.count ?? 0;
    }
    this.on = on;
    this.lastNs = Number.NaN;
  }

  /** The GPU time of the latest frame measured (a few frames back), in ms; NaN while none has been, or while inactive. */
  get ms(): number {
    if (!this.on) return Number.NaN;
    if (this.source === "passes") return this.lastNs / 1e6;
    const c = this.counter;
    return c && c.count > this.countAtStart ? c.current / 1e6 : Number.NaN;
  }

  /** One pass of frame `frameId` took `ns`. Passes of a frame come back in order, and before the next frame's. */
  private addPass(frameId: number, ns: number): void {
    if (frameId < this.frame || frameId < this.firstFrame) return; // an older frame's pass (or a previous run's): dropped
    if (frameId !== this.frame) {
      if (this.frame >= 0) this.lastNs = this.sum; // the previous frame is complete
      this.frame = frameId;
      this.sum = 0;
    }
    if (ns > 0) this.sum += ns;
  }
}
