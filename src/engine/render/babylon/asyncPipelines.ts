/**
 * ADR 0080 on WebGPU: compile the warm-up's render pipelines asynchronously, so warming a scene never
 * stalls a frame.
 *
 * A pipeline Babylon makes with `createRenderPipeline` blocks the first frame that draws with it while
 * the GPU process compiles it (40–85 ms each in the pirates sample). WebGPU's `createRenderPipelineAsync`
 * compiles it without blocking. Babylon 9.32 has the async path (`WebGPUCacheRenderPipeline.preWarmPipeline`),
 * but it needs each pass's exact state, which the warmer gets right only by drawing its meshes for real.
 * So while `active()` says so (the warmer is busy), a draw whose pipeline isn't cached yet starts an
 * async compile with the state Babylon has just set up for it, and that one draw is skipped; once the
 * pipeline is in Babylon's cache, draws with that state find it there.
 *
 * Every draw of a World's engine takes this path (ADR 0698 §5, as Unreal's `r.PSOPrecache.ProxyCreationWhenPSOReady` and
 * Unity's asynchronous shader compilation): a mesh whose pipeline isn't made yet appears a few frames late instead of
 * stopping the frame. A capture whose result must be complete (a probe's faces) draws `blocking`.
 *
 * A World's first frames (`FirstFrames` below, run by `pipelineReadiness.ts`, ADR 0120, 0240) use the same path for every draw of the frame graph,
 * Babylon's own post-process passes and the screen UI layer included, and are held on the clear colour
 * while any was skipped.
 *
 * Relies on Babylon internals (`_cacheRenderPipeline`, `_lookupRenderPipeline`, `_buildRenderPipelineDescriptor`,
 * `_setRenderPipeline`, `_parameter.token`, `WebGPUEngine._draw`): re-check on each Babylon upgrade.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";

// The WebGPU shapes used here (the project builds without WebGPU's type declarations).
type GPURenderPipeline = object;
type GPURenderPipelineDescriptor = object;
type GPUPrimitiveTopology = string;
interface GPUDevice {
  createRenderPipelineAsync(descriptor: GPURenderPipelineDescriptor): Promise<GPURenderPipeline>;
  createRenderPipeline(descriptor: GPURenderPipelineDescriptor): GPURenderPipeline;
}

/** Each engine's hook, for `blocking`. */
const installed = new WeakMap<AbstractEngine, AsyncPipelines>();

/** Thrown from the pipeline lookup to skip a draw whose pipeline is compiling. */
const SKIP = Symbol("myco.skipDraw");

interface PipelineCache {
  _lookupRenderPipeline(fillMode: number, effect: Effect, sampleCount: number, textureState: number): GPURenderPipeline | null;
  _buildRenderPipelineDescriptor(effect: Effect, topology: GPUPrimitiveTopology, sampleCount: number): GPURenderPipelineDescriptor;
  _setRenderPipeline(param: { token: unknown; pipeline: GPURenderPipeline | null }): void;
  _parameter: { token: unknown; pipeline: GPURenderPipeline | null };
  getRenderPipeline(fillMode: number, effect: Effect, sampleCount: number, textureState?: number): GPURenderPipeline;
  disabled: boolean;
  constructor: { _GetTopology(fillMode: number): GPUPrimitiveTopology };
}

interface WebGPUInternals {
  _cacheRenderPipeline?: PipelineCache;
  _device?: GPUDevice;
  _draw?: (...args: unknown[]) => void;
}

/** @internal Async pipeline compiles while `active()`; null where the engine can't (WebGL2, NullEngine, a Babylon without the internals). */
export class AsyncPipelines {
  /** Compiles started and not finished, by cache token (one per distinct state). */
  private readonly pending = new Map<unknown, Promise<void>>();
  /**
   * States whose compile failed (an invalid pipeline: the device rejected the shader, its layout or its vertex state).
   * Their draws stay skipped, as an invalid pipeline would have failed the whole pass, and never compile again: retried
   * every frame, the tech demo started over a hundred failing compiles a second.
   */
  private readonly failed = new Set<unknown>();
  /** Failure messages already warned about (one warning per distinct failure, not per state). */
  private readonly warned = new Set<string>();
  private readonly restore: () => void;
  /** Draws skipped while their pipeline compiled that weren't the warmer's own (`shown()`): content a held first frame (`FirstFrames`) would have shown. */
  skippedShown = 0;
  /** Every draw skipped. */
  skipped = 0;
  /** Asynchronous compiles started and finished so far (ADR 0616's shaders phase counts a finished one as a unit). */
  started = 0;
  finished = 0;
  /** Pipelines made blocking (`createRenderPipeline`) so far: a frame that made one stalled while it compiled (ADR 0616's frame phase). */
  blocking = 0;
  /** `blocking` scopes open: draws make their pipelines as Babylon makes them. */
  private holds = 0;

  private constructor(
    private readonly owner: AbstractEngine,
    cache: PipelineCache,
    device: GPUDevice,
    engine: WebGPUInternals,
    active: () => boolean,
    shown: () => boolean,
    made: ((descriptor: GPURenderPipelineDescriptor) => GPURenderPipeline | null) | null,
  ) {
    const lookupOriginal = cache.getRenderPipeline;
    const drawOriginal = engine._draw!;
    const createOriginal = device.createRenderPipeline;
    if (typeof createOriginal === "function") {
      device.createRenderPipeline = (descriptor) => {
        this.blocking++;
        return createOriginal.call(device, descriptor);
      };
    }
    // Only a mesh draw (`_draw`) can be skipped. Babylon asks the cache from elsewhere too (the clear
    // quad that clears a viewport inside a pass): a skip thrown there escaped mid-clear and broke the
    // frame graph for good (the view stayed black).
    let inDraw = false;
    cache.getRenderPipeline = (fillMode, effect, sampleCount, textureState = 0) => {
      if (!inDraw || this.holds || !active() || cache.disabled) return lookupOriginal.call(cache, fillMode, effect, sampleCount, textureState);
      const samples = sampleCount > 1 ? 4 : 1; // WebGPU takes 1 or 4 (`WebGPUTextureHelper.GetSample`)
      const cached = cache._lookupRenderPipeline(fillMode, effect, samples, textureState);
      if (cached) return cached;
      const token = cache._parameter.token;
      if (!this.pending.has(token) && !this.failed.has(token)) {
        // Built now, while the cache holds this draw's state.
        const descriptor = cache._buildRenderPipelineDescriptor(effect, cache.constructor._GetTopology(fillMode), samples);
        const param = { token, pipeline: null as GPURenderPipeline | null };
        // ADR 0821 (gap 19): a pipeline the device already made for this description (made ahead from the kept list):
        // the draw goes on with it, nothing compiles and nothing is skipped.
        const have = made?.(descriptor) ?? null;
        if (have) {
          param.pipeline = have;
          cache._setRenderPipeline(param);
          return have;
        }
        this.started++;
        const done = device
          .createRenderPipelineAsync(descriptor)
          .then((pipeline) => {
            param.pipeline = pipeline;
            cache._setRenderPipeline(param);
          })
          .catch((err: Error) => {
            this.failed.add(token);
            const message = String(err?.message ?? err).split("\n")[0]!;
            if (this.warned.has(message)) return;
            this.warned.add(message);
            console.warn(`[myco] a render pipeline didn't compile, so its draws are skipped: ${message}`);
          })
          .finally(() => {
            this.pending.delete(token);
            this.finished++;
          });
        this.pending.set(token, done);
      }
      this.skipped++;
      if (shown()) this.skippedShown++;
      throw SKIP;
    };
    engine._draw = (...args: unknown[]) => {
      inDraw = true;
      try {
        drawOriginal.apply(engine, args);
      } catch (err) {
        if (err !== SKIP) throw err;
      } finally {
        inDraw = false;
      }
    };
    this.restore = () => {
      cache.getRenderPipeline = lookupOriginal;
      engine._draw = drawOriginal;
      if (typeof createOriginal === "function") device.createRenderPipeline = createOriginal;
    };
  }

  /** Hook `engine`'s pipeline cache; null where it can't be (the warmer then compiles as Babylon does, stalling). */
  static install(
    engine: AbstractEngine,
    active: () => boolean,
    shown: () => boolean = () => false,
    /** The pipeline the device already made for a descriptor, if any (`GpuPipelineList.ready`). */
    made: ((descriptor: object) => object | null) | null = null,
  ): AsyncPipelines | null {
    const e = engine as unknown as WebGPUInternals;
    const cache = e._cacheRenderPipeline;
    if (!engine.isWebGPU || !cache || !e._device || typeof e._draw !== "function") return null;
    if (typeof cache._lookupRenderPipeline !== "function" || typeof cache._buildRenderPipelineDescriptor !== "function" || typeof cache._setRenderPipeline !== "function") return null;
    const hook = new AsyncPipelines(engine, cache, e._device, e, active, shown, made);
    installed.set(engine, hook);
    return hook;
  }

  /**
   * Run `draw` with every pipeline it needs made before it draws, as Babylon makes them (the frame waits for the GPU
   * process): for a capture that must show everything, such as a probe's faces. Just runs it where nothing is hooked.
   */
  static blocking<T>(engine: AbstractEngine, draw: () => T): T {
    const hook = installed.get(engine);
    if (!hook) return draw();
    hook.holds++;
    try {
      return draw();
    } finally {
      hook.holds--;
    }
  }

  /** Compiles started and not finished. */
  get compiling(): number {
    return this.pending.size;
  }

  /** Resolves once every compile started so far has finished. */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending.values()]);
  }

  dispose(): void {
    this.restore();
    if (installed.get(this.owner) === this) installed.delete(this.owner);
  }
}

/** How many draws of `engine` were skipped so far while their pipelines compiled. */
export function skippedDraws(engine: AbstractEngine): number {
  return installed.get(engine)?.skipped ?? 0;
}

/** How long, at most, a World's first frames are held while their pipelines compile. */
const HOLD_MS = 3000;

/**
 * @internal ADR 0120: a World's first frames. Its frame graph's first runs compile every pipeline they
 * need at once (the scene's meshes in each pass, Babylon's post-process passes, the screen UI layer):
 * blocking, that was a frame of several hundred milliseconds as a new World appeared, and more as its
 * textures, models and UI arrived. Instead, until the World's content has loaded and a frame draws
 * complete, every draw whose pipeline is missing compiles asynchronously and is skipped
 * (`AsyncPipelines`), and every frame is covered with the clear colour, as the frames before its graph
 * was ready were. A time limit ends it too, after which pipelines compile as Babylon makes them.
 * Rebuilding the graph later (a resize, a camera's effects changing) doesn't hold: there's a picture on
 * screen to keep. Pipeline readiness (`pipelineReadiness.ts`, ADR 0240) runs it around each frame.
 */
export class FirstFrames {
  private started = -1;
  private over = false;

  /** Before a frame: whether its graph runs with missing pipelines compiled asynchronously (`graphReady`: the frame graph will run this frame). */
  begin(graphReady: boolean, now: number): boolean {
    if (this.over) return false;
    if (this.started < 0) this.started = now;
    return graphReady;
  }

  /**
   * End the hold now: the World got ready behind the screen (ADR 0616 §2), so its frames have nothing left to hide when
   * it's shown.
   */
  finish(): void {
    this.over = true;
  }

  /**
   * After a frame `begin` said to run so: whether to cover it with the clear colour. `skipped`: a draw
   * that would have shown was skipped; `loaded`: the World's textures, models and UI have loaded.
   */
  end(skipped: boolean, loaded: boolean, now: number): boolean {
    if (this.over) return false;
    if (!skipped && loaded) {
      this.over = true; // complete: show it
      return false;
    }
    if (now - this.started < HOLD_MS) return true;
    this.over = true; // give up holding: later frames compile as they draw
    return skipped;
  }
}
