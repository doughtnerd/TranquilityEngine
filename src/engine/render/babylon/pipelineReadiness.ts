/**
 * Pipeline readiness (ADR 0240): the rules of ADR 0080 (warm up the shader pipelines content will need,
 * warm them again when the tier's passes change or probes capture, report variants that weren't warmed)
 * and ADR 0120 (hold a World's first frames while their pipelines compile asynchronously), behind the few
 * calls the renderer makes around each frame. A World's renderer has one; a thumbnail renderer has none
 * (it never draws through `render`, and its engine is shared, so it's never hooked).
 *
 * ADR 0616 §1: it also says when a load is ready (`ready`): the warm-up has drained, the lighting has settled and a
 * frame drew that compiled and skipped nothing, each phase with its units and deadlines (`core/phaseRun.ts`).
 */
import type { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { pipelineTierKey } from "../../core/graphics";
import { Graphics } from "../Graphics";
import { PhaseRun, PhaseRuns, type PhaseState, type PhaseStep } from "../../core/phaseRun";
import type { ReadinessReport } from "../RenderSurface";
import { AsyncPipelines, FirstFrames } from "./asyncPipelines";
import { effectClock, PipelineWarmer, VariantReport, type DescribedDraw, type EffectClock, type WarmItem, type WarmMaterials, type WarmRecordSink } from "./warmUp";

/** A warm-up only waits for its draws while frames are being drawn (one within this long). */
const DRAWING_MS = 500;

/** @internal ADR 0616's lighting phase as the renderer sees it. */
export interface LightingReadiness {
  /** Units done and in all: probe captures and readbacks, the environment map, the render features' settling (a sky's bake). */
  readonly done: number;
  readonly total: number;
  /** How many probes have captured (`probesCaptured`'s count): their copies are warmed before the phase ends. */
  readonly captured: number;
  /** What's left, for a deadline's warning. */
  readonly waitingOn: string;
}

/** @internal What the renderer gives readiness for its scene. */
export interface ReadinessDeps {
  /** The scene's material library, so warm draws use the materials the scene's draws use. */
  readonly materials: WarmMaterials;
  /** The renderer's probe copies of a built-in material (`WarmDeps.probeVariants`). */
  probeVariants(base: PBRMaterial): PBRMaterial[];
  /** Whether the World applies levels per view (`WarmDeps.levelsApplied`). */
  levelsApplied?(): boolean;
  /** What a drawn object is, for the variant report. */
  describe(drawn: AbstractMesh): DescribedDraw | null;
  /** ADR 0616's lighting phase, as of the last sync; absent: nothing to wait for. */
  lighting?(): LightingReadiness;
  /** Where the variant report records what the warm-up missed (ADR 0616 §3), or null. */
  recorder?(): WarmRecordSink | null;
}

/** @internal How a load or an activation waits for readiness (`PipelineReadiness.ready`). */
export interface ReadyOptions {
  /** What is getting ready, for the deadlines' warnings. */
  readonly what: string;
  /** It's ready by then (`Date.now()` time) whatever its phases do. */
  readonly deadlineAt: number;
  /** Each phase's units as they change. */
  readonly report?: ReadinessReport;
  /** Wait for the lighting phase (a load; an activation draws in the lighting its load waited for). */
  readonly lighting: boolean;
  /** Whether nobody sees the World's frames: once it's ready, ADR 0120's first-frame hold has nothing left to hide. */
  readonly hidden?: () => boolean;
}

/** @internal ADR 0080 and 0120 for one World's renderer (ADR 0240), and ADR 0616's readiness. */
export class PipelineReadiness {
  /** ADR 0080: draws queued meshes once, hidden, so their shader pipelines exist before they're shown. */
  private readonly warmer: PipelineWarmer;
  /** WebGPU: missing pipelines compile asynchronously and their draws wait (ADR 0698 §5); null elsewhere. */
  private readonly asyncPipelines: AsyncPipelines | null;
  /** Time spent creating effects, which sizes the warm-up's batches, and the effects made (a frame that made one compiled). */
  private readonly effects: EffectClock;
  /** A World's first frames, held while their pipelines compile asynchronously (ADR 0120). */
  private readonly firstFrames = new FirstFrames();
  /** True while the frame graph runs (`drawFrame`): its draws wait for their pipelines (ADR 0698 §5). */
  private frameDrawing = false;
  /** ADR 0080: editor play mode's log of shader variants compiled after loading; null when off. */
  private report: VariantReport | null = null;
  /** The tier settings the warmed pipelines were made for (`pipelineTierKey`). */
  private warmedTier = pipelineTierKey(Graphics.tier);
  /** How many probes had captured when the warm-up last covered their copies. */
  private warmedProbes = 0;
  /** The tier (`pipelineTierKey`) whose pipelines were last warmed again for the subsurface pass's render pass (ADR 0691). */
  private warmedSubsurface: string | null = null;
  /** The tier (`pipelineTierKey`) whose pipelines were last warmed again for hair's depth prepass (ADR 0691 §3). */
  private warmedHairPrepass: string | null = null;
  /** The tier (`pipelineTierKey`) whose pipelines were last warmed again with the planar receivers on (ADR 0785 §1.3). */
  private warmedPlanar: string | null = null;
  /** When a frame was last drawn. */
  private lastFrameAt = -Infinity;
  private disposed = false;
  /** ADR 0616: the readiness runs in progress, looked at after each drawn frame. */
  private readonly runs = new PhaseRuns();
  /** Warm-ups reporting their units (`warm`'s `onProgress`), told after each drawn frame. */
  private readonly progress = new Set<() => void>();
  /** Frames drawn so far, and the last that compiled and skipped nothing (ADR 0616's frame phase). */
  private framesDrawn = 0;
  private cleanFrame = -1;
  /** Why the last frame wasn't clean, for a deadline's warning. */
  private dirty = "a frame to draw";
  /** The effect, blocking-pipeline and skipped-draw counts after the last drawn frame. */
  private counts = { effects: 0, blocking: 0, skipped: 0 };
  /** Whether the last frame's content had loaded and whether it was held (`drawFrame`). */
  private lastLoaded = true;
  private lastHeld = false;

  /** Readiness for `scene` on `engine`, which it hooks (the WebGPU pipeline cache, effect creation) until disposed. */
  constructor(
    private readonly engine: AbstractEngine,
    private readonly scene: Scene,
    private readonly deps: ReadinessDeps,
  ) {
    // Before the warmer, which asks whether compiles are async. Every draw of a frame (ADR 0698 §5, as Unreal's
    // `ProxyCreationWhenPSOReady` and Unity's asynchronous shader compilation): a missing pipeline compiles in the GPU
    // process while its draw is skipped, so a mesh appears a few frames late instead of stopping the frame. A tier
    // change (ADR 0697 §5) made blocking stalled one frame 9–15 s in the tech demo; a variant the background warm-up
    // hasn't reached yet stalled too. Only the frame's draws, which run again next frame: a draw made once outside it
    // (Babylon's environment and BRDF lookup textures, a filter pass) skipped would stay missing, and lit surfaces drew
    // black. Captures that must be complete draw `AsyncPipelines.blocking`. The warmer's own skipped draws aren't "shown".
    this.asyncPipelines = AsyncPipelines.install(engine, () => this.frameDrawing || (this.warmer?.drawing ?? false), () => !(this.warmer?.drawing ?? false));
    this.effects = effectClock(engine);
    const pipelines = this.asyncPipelines;
    this.warmer = new PipelineWarmer({
      scene,
      materials: deps.materials,
      ...(pipelines ? { compiling: () => pipelines.settled(), pendingCompiles: () => pipelines.compiling } : {}),
      effectMs: () => this.effects.ms(),
      loading: () => this.runs.active,
      probeVariants: (base) => deps.probeVariants(base),
      levelsApplied: () => deps.levelsApplied?.() ?? false,
    });
    this.warmer.onDrained = () => this.report?.quiet();
  }

  /**
   * Draw `items`, and what `later` gives (lazy features' items once loaded), once each, hidden, so their
   * pipelines exist before they're shown. Resolves when they've drawn, or at once while no frames are
   * being drawn (a World's first scene, loaded before the engine starts): they're drawn over the first frames.
   * `onProgress` gets the units done and in all since the call (warm items, and on WebGPU asynchronous
   * pipeline compiles) after each drawn frame until they've drawn (ADR 0616's shaders phase).
   */
  warm(items: readonly WarmItem[], later: readonly Promise<readonly WarmItem[] | null>[] = [], onProgress?: (done: number, total: number) => void): Promise<void> {
    const base = this.shaderUnits();
    // A load's warm-up: its readiness (`ready`) goes on counting from here, so the shaders phase's units carry across the swap.
    if (onProgress) this.loadBase = base;
    const done = Promise.all([this.warmer.add(items), ...later.map((p) => p.then((more) => (more && !this.disposed ? this.warmer.add(more) : undefined)))]).then(() => undefined);
    if (onProgress) {
      const tell = () => {
        const u = unitsSince(this.shaderUnits(), base);
        onProgress(u.done, u.total);
      };
      this.progress.add(tell);
      tell();
      void done.then(() => {
        tell();
        this.progress.delete(tell);
      });
    }
    return performance.now() - this.lastFrameAt < DRAWING_MS ? done : Promise.resolve();
  }

  /**
   * Warm what `items` and `later` hold that no warm-up has drawn yet: content made after its load warmed (what
   * activation's `start()` calls build, ADR 0615). Resolves when they've drawn; `ready` waits for them too.
   */
  warmUnwarmed(items: readonly WarmItem[], later: readonly Promise<readonly WarmItem[] | null>[] = []): Promise<void> {
    return Promise.all([this.warmer.addUnwarmed(items), ...later.map((p) => p.then((more) => (more && !this.disposed ? this.warmer.addUnwarmed(more) : undefined)))]).then(() => undefined);
  }

  /**
   * ADR 0616 §1: resolves once the World is ready: the warm-up has drained (shaders), then, for a load, the lighting
   * has settled and the warm-up has covered the probes' copies (lighting), then a frame drew that compiled and skipped
   * nothing (frame). A phase without progress for 5 s counts as done, and it resolves by `deadlineAt`, with warnings.
   * Never rejects. Phases are looked at after each drawn frame and when a deadline falls due.
   */
  ready(options: ReadyOptions): Promise<void> {
    if (this.disposed) return Promise.resolve();
    // After a load's warm-up, count from where it began (one shaders phase across the swap); else from now.
    const base = (options.lighting && this.loadBase) || this.shaderUnits();
    this.loadBase = null;
    const start = this.framesDrawn;
    const steps: PhaseStep[] = [
      {
        phase: "shaders",
        check: () => {
          const u = unitsSince(this.shaderUnits(), base);
          const busy = this.shadersBusy();
          return { done: u.done, total: u.total, complete: !busy, waitingOn: busy ? this.shadersWaitingOn() : "" };
        },
      },
    ];
    if (options.lighting) steps.push({ phase: "lighting", check: () => this.lightingState(start) });
    let mark = -1;
    steps.push({
      phase: "frame",
      check: () => {
        if (mark < 0) mark = this.framesDrawn; // a frame drawn from now on
        const clean = this.cleanFrame > mark;
        return { done: clean ? 1 : 0, total: 1, complete: clean, waitingOn: `a drawn frame that compiles and skips nothing (${this.framesDrawn > mark ? `the last one had ${this.dirty}` : "none drawn yet"})` };
      },
    });
    const run = new PhaseRun(steps, { what: options.what, deadlineAt: options.deadlineAt, ...(options.report ? { report: options.report } : {}) });
    return this.runs.start(run).then(() => {
      // Ready behind the screen (ADR 0616 §2): its first frames have nothing left to hide when it's shown.
      if (!this.disposed && options.hidden?.()) this.firstFrames.finish();
    });
  }

  /** Editor play mode: log shader variants compiled after loading (ADR 0080). */
  setVariantReport(on: boolean): void {
    if (on === !!this.report || this.disposed) return;
    this.report?.dispose();
    this.report = on ? new VariantReport(this.engine, this.scene, (m) => this.deps.describe(m), () => this.deps.recorder?.() ?? null) : null;
  }

  /** Probes capture after the scene loads, after its warm-up: warm their material copies once more of them exist. */
  probesCaptured(count: number): void {
    if (count > this.warmedProbes) void this.warmer.rewarm();
    this.warmedProbes = count;
  }

  /** Whether the warm-up has meshes queued or drawing. */
  get warming(): boolean {
    return this.warmer.busy;
  }

  /**
   * ADR 0691 §2: the frame runs the subsurface pass, whose render pass draws opaque surfaces into two targets (another
   * variant of every PBR material). The first time per tier, everything warmed so far is warmed again under it; the
   * renderer keeps the pass on while the warm-up draws and the scene has skin, so those draws compile that variant.
   */
  subsurfaceRuns(): void {
    if (this.warmedSubsurface === this.warmedTier) return;
    this.warmedSubsurface = this.warmedTier;
    void this.warmer.rewarm();
  }

  /**
   * ADR 0691 §3: the frame runs hair's depth prepass, which draws hair materials as Babylon's depth-only variant and then
   * draws them in the render pass without writing depth (another pipeline state). The first time per tier, everything
   * warmed so far is warmed again; the renderer runs the prepass while the warm-up draws and the scene has hair, so
   * those draws compile both.
   */
  hairPrepassRuns(): void {
    if (this.warmedHairPrepass === this.warmedTier) return;
    this.warmedHairPrepass = this.warmedTier;
    void this.warmer.rewarm();
  }

  /**
   * ADR 0785 §1.3, ADR 0698: the planar receivers are on (every lit material's `MYCO_PLANAR` variant). The first time per
   * tier, everything warmed so far is warmed again; the renderer keeps the receivers on while the warm-up draws content
   * with a planar probe, so those draws compile the variant before the probe's first frame needs it.
   */
  planarReceiversRun(): void {
    if (this.warmedPlanar === this.warmedTier) return;
    this.warmedPlanar = this.warmedTier;
    void this.warmer.rewarm();
  }

  /** Before the frame graph runs: a tier change warms everything again in the new passes; the warmer places this frame's batch. */
  beforeFrame(camera: BabylonCamera | null, casters: AbstractMesh[]): void {
    const key = pipelineTierKey(Graphics.tier);
    if (key !== this.warmedTier) {
      this.warmedTier = key;
      void this.warmer.rewarm();
    }
    this.warmer.beforeRender(camera, casters);
  }

  /**
   * Run the frame graph (`draw`, which returns whether the graph is ready after running: a layout change
   * rebuilds it instead, and that frame doesn't count). `graphReady`: it was ready before. `loaded`: the
   * World's textures, models and UI have loaded. Returns whether to cover the frame with the clear colour:
   * a World's first frames (ADR 0120) are held while a draw that would show was skipped or content loads.
   * Where pipelines can't compile asynchronously (WebGL2) nothing is ever held.
   */
  drawFrame(graphReady: boolean, draw: () => boolean, loaded: () => boolean): boolean {
    const pipelines = this.asyncPipelines;
    const first = !!pipelines && this.firstFrames.begin(graphReady, performance.now());
    const skipped = pipelines?.skippedShown ?? 0;
    this.frameDrawing = true;
    let ready: boolean;
    try {
      ready = draw();
    } finally {
      this.frameDrawing = false;
    }
    this.lastLoaded = loaded();
    this.lastHeld = first && ready ? this.firstFrames.end(pipelines!.skippedShown > skipped, this.lastLoaded, performance.now()) : false;
    return this.lastHeld;
  }

  /** After a frame the graph drew: the warmer's batch and the report move on, and readiness looks at the frame. */
  afterFrame(): void {
    this.warmer.afterRender();
    // Variants the background warm-up hasn't reached yet aren't misses (ADR 0698 §4).
    if (this.warmer.variantsPending) this.report?.quiet();
    this.report?.afterRender();
    this.lastFrameAt = performance.now();
    this.framesDrawn++;
    const p = this.asyncPipelines;
    const was = this.counts;
    const now = { effects: this.effects.created(), blocking: p?.blocking ?? 0, skipped: p?.skippedShown ?? 0 };
    this.counts = now;
    for (const tell of this.progress) tell();
    if (!this.runs.active) return;
    const why: string[] = [];
    if (now.effects > was.effects) why.push(`${now.effects - was.effects} shader(s) compiled`);
    if (now.blocking > was.blocking) why.push(`${now.blocking - was.blocking} pipeline(s) made while it waited`);
    if (now.skipped > was.skipped || this.lastHeld) why.push("draws skipped while their pipelines compiled");
    const compiling = this.effects.compiling() + (p?.compiling ?? 0);
    if (compiling) why.push(`${compiling} shader(s) or pipeline(s) still compiling`);
    if (this.warmer.busy) why.push("the warm-up still drawing");
    if (!this.lastLoaded) why.push("content still loading");
    if (why.length) this.dirty = why.join(", ");
    else this.cleanFrame = this.framesDrawn;
    this.runs.tick();
  }

  /** Unhook the engine and drop what's queued; readiness runs in progress end. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.runs.cancel();
    this.progress.clear();
    this.warmer.dispose();
    this.report?.dispose();
    this.report = null;
    this.asyncPipelines?.dispose();
    this.effects.dispose();
  }

  /** The warm-up's units so far: its items, and on WebGPU its asynchronous pipeline compiles. */
  /** The shader units when the current load's warm-up began (`warm` with progress), for its readiness to count on from. */
  private loadBase: { done: number; total: number } | null = null;

  private shaderUnits(): { done: number; total: number } {
    const w = this.warmer.units;
    const p = this.asyncPipelines;
    return { done: w.done + (p?.finished ?? 0), total: w.total + (p?.started ?? 0) };
  }

  private shadersBusy(): boolean {
    return this.warmer.busy || (this.asyncPipelines?.compiling ?? 0) > 0;
  }

  private shadersWaitingOn(): string {
    const w = this.warmer.units;
    const parts: string[] = [];
    if (this.warmer.busy) parts.push(`${Math.max(1, w.total - w.done)} warm-up draw(s)`);
    const compiling = this.asyncPipelines?.compiling ?? 0;
    if (compiling) parts.push(`${compiling} pipeline compile(s)`);
    return parts.join(" and ");
  }

  /** The lighting phase: looked at once a frame has drawn since readiness began, so the renderer has seen the new scene's probes. */
  private lightingState(start: number): PhaseState {
    const l = this.deps.lighting?.();
    if (!l) return { done: 0, total: 0, complete: true, waitingOn: "" };
    const drawn = this.framesDrawn > start;
    const copies = l.captured <= this.warmedProbes && !this.shadersBusy();
    const complete = drawn && l.done >= l.total && copies;
    const waiting = [l.waitingOn, copies ? "" : "the warm-up of the probes' material copies", drawn ? "" : "a frame to draw"].filter(Boolean).join(", ");
    return { done: l.done, total: l.total, complete, waitingOn: waiting };
  }
}

/**
 * The shader units of the work outstanding at `base` plus everything queued since: done counts from `base.done`, and so
 * does the total, so work queued before `base` and finished after it counts on both sides (never "29 of 3").
 */
function unitsSince(now: { done: number; total: number }, base: { done: number; total: number }): { done: number; total: number } {
  const total = Math.max(0, now.total - base.done);
  return { done: Math.min(total, Math.max(0, now.done - base.done)), total };
}
