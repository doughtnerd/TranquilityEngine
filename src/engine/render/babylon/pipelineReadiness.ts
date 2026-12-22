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
import { onceWarner } from "../../core/onceWarnings";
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
import { keptShaderCounts } from "./keptShaderCode";
import { effectClock, isCustom, PipelineWarmer, VariantReport, type DescribedDraw, type EffectClock, type WarmItem, type WarmMaterials, type WarmRecordSink } from "./warmUp";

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
  /** ADR 0821 (gap 19): the device's listed pipelines, made ahead of their draws; absent where there is no list. */
  readonly listed?: ListedPipelines | null;
  /** What names the scene on screen for the list, the same in the next run (the tier is added here); null: no list is used. */
  sceneKey?(): string | null;
}

/** @internal What readiness asks of the device's pipeline list (`GpuPipelineList`). */
export interface ListedPipelines {
  use(group: string): void;
  ready(descriptor: object): object | null;
  readonly listed: number;
  readonly finished: number;
  readonly asked: number;
  readonly pending: number;
  /** What the list did for the group in use (`GpuPipelineList.counts`). */
  readonly counts: { readonly opened: boolean; readonly listed: number; readonly made: number; readonly dropped: number; readonly asked: number };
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
  /**
   * A quality change, which is no load (ADR 0821, gap 17): the shaders phase counts from now, whatever a load's
   * warm-up began, and also waits for the frame graph to be built in the new tier's passes (nothing draws, so nothing
   * warms, before it is); how long it took is said once it's ready.
   */
  readonly settings?: boolean;
}

/** The longest a World's first frame waits for lazy features to load before it's drawn without them (ADR 0818). */
const FEATURE_WAIT_MS = 3000;

/** The shaders phase's running measures at one moment. */
interface ShaderMark {
  readonly at: number;
  readonly frames: number;
  readonly shaders: number;
  readonly shaderMs: number;
  readonly pipelines: number;
  /** Shaders taken from the kept shader code (gap 12), on this page. */
  readonly kept: number;
  /** Listed pipelines made ahead, and those of them drawn with. */
  readonly listed: number;
  readonly asked: number;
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
  /** The graphics settings' version `followTier` last looked at: the tier's key is only worked out when it changed. */
  private tierVersion = Graphics._version;
  /** A tier change began warming everything again and nobody has waited for it yet (`settingsReadiness`). */
  private tierUnwaited = false;
  /** The group the pipeline list was last told (`followGroup`); null: none (a World built in code); undefined: not asked yet. */
  private listGroup: string | null | undefined;
  /** How many probes had captured when the warm-up last covered their copies. */
  private warmedProbes = 0;
  /** The tier (`pipelineTierKey`) whose pipelines were last warmed again with the planar receivers on (ADR 0785 §1.3). */
  private warmedPlanar: string | null = null;
  /** The passes that draw meshes (`meshPassesKey`) the warmed pipelines were made under; null until a frame says (ADR 0816 §6). */
  private warmedPasses: string | null = null;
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
  /** Whether the frame graph ran in the last frame (`drawFrame`): false while it's built again for another layout. */
  private graphBuilt = true;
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
    const listed = deps.listed ?? null;
    this.asyncPipelines = AsyncPipelines.install(engine, () => this.frameDrawing || (this.warmer?.drawing ?? false), () => !(this.warmer?.drawing ?? false), listed ? (d) => listed.ready(d) : null);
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
    if (onProgress) this.followGroup(); // a load's content: its listed pipelines are made from now, and count
    const base = this.shaderUnits();
    // A load's warm-up: its readiness (`ready`) goes on counting from here, so the shaders phase's units carry across the swap.
    if (onProgress) {
      this.loadBase = base;
      this.loadMark = this.shaderMark();
    }
    const done = this.queueSettled(items, later);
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
   * ADR 0817: queue `items` with what `later` gives, once every lazy feature has loaded, features' own items first.
   * A feature that loads brings passes with it (the decals feature, the decal buffer and the geometry pass's normal
   * target), and its items can too (a warm decal batch): drawn before that, a mesh compiles for passes the scene never
   * has, and again for the ones it has. Held, the warm-up counts as busy (`shadersBusy`).
   */
  private queueSettled(items: readonly WarmItem[], later: readonly Promise<readonly WarmItem[] | null>[]): Promise<void> {
    const queue = (all: readonly WarmItem[]) => this.warmer.add([...all.filter(isCustom), ...all.filter((w) => !isCustom(w))]);
    if (!later.length) return queue(items);
    this.held++;
    // A feature that failed to load gives nothing: the rest is drawn all the same.
    return Promise.all(later.map((p) => p.catch(() => null))).then((more) => {
      this.held--;
      if (this.disposed) return;
      return queue([...items, ...more.flatMap((m) => m ?? [])]);
    });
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
    this.followGroup();
    // After a load's warm-up, count from where it began (one shaders phase across the swap); else from now.
    const settings = !!options.settings;
    const fromLoad = options.lighting && !settings;
    const base = (fromLoad && this.loadBase) || this.shaderUnits();
    const mark0 = (fromLoad && this.loadMark) || this.shaderMark();
    if (!settings) this.loadBase = this.loadMark = null;
    const start = this.framesDrawn;
    const steps: PhaseStep[] = [
      {
        phase: "shaders",
        check: () => {
          const u = unitsSince(this.shaderUnits(), base);
          const building = settings && !this.graphBuilt;
          const busy = this.shadersBusy() || building;
          const waitingOn = busy ? `${[building ? "the frame graph's build in the new tier's passes" : "", this.shadersWaitingOn()].filter(Boolean).join(" and ")} (${this.shadersDone(mark0)})` : "";
          // Shaders made count as work whether or not a unit finished: a graph's build, or one batch, can make them
          // for longer than a stall's time on a slow machine (the owner's run: the wait was cut twice at 5 s).
          return { done: u.done, total: u.total, complete: !busy, waitingOn, work: this.effects.created() + u.done };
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
      // A load and a quality change say how long they took and what the kept shader code and the pipeline list gave
      // them (Unreal logs a level's load time and its PSO precompile counts): a run's log then shows whether an
      // earlier run's work was used. The owner's runs of gap 19 couldn't tell a list that made nothing from one never read.
      if (!this.disposed && (settings || fromLoad)) console.info(`[myco] ${options.what} was ready ${this.shadersDone(mark0, true)}.`);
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

  /** Shader programs created and pipelines made blocking so far (ADR 0821, gap 20: the frame stats count each frame's). */
  get made(): { shaders: number; pipelines: number } {
    return { shaders: this.effects.created(), pipelines: this.asyncPipelines?.blocking ?? 0 };
  }

  /** Whether the warm-up has meshes queued or drawing. */
  get warming(): boolean {
    return this.warmer.busy;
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

  /**
   * ADR 0816 §6: the passes that draw meshes, with their targets, as the frame is built now (`meshPassesKey` of its
   * first view). When they change (the decal buffer's first decal gives the geometry pass a normal target, a subsurface
   * surface gives the render pass a second one), everything warmed so far is warmed again under them: one rule for every
   * pass, where each feature used to need a call of its own. The first key and a tier's first are only kept: nothing
   * was drawn under other passes yet, or the tier's change is already warming everything again.
   */
  meshPasses(key: string): void {
    if (key === this.warmedPasses || !key) return;
    const was = this.warmedPasses;
    this.warmedPasses = key;
    if (was === null) return;
    // ADR 0820: in play this is a hitch somebody sees, and by ADR 0699 passes follow the scene and the tier: say which
    // passes changed, so its cause can be found (once per change).
    if (this.framesDrawn > 0 && this.held === 0 && !this.runs.active) {
      this.warnOnce(`${was}>${key}`, `[myco] A camera's mesh passes changed after its first frames, so materials compile new shaders or pipelines as they draw, and the warm-up draws its items again (was: ${was}; now: ${key}).`);
    }
    void this.warmer.rewarm();
  }

  /** Before the frame graph runs: a tier change warms everything again in the new passes; the warmer places this frame's batch. */
  beforeFrame(camera: BabylonCamera | null, casters: AbstractMesh[]): void {
    this.followTier();
    if (this.listGroup === undefined) this.followGroup(); // a first frame nobody waited for
    this.warmer.beforeRender(camera, casters);
  }

  /** A tier whose pipelines differ from the warmed ones: everything warmed so far is warmed again in its passes. */
  private followTier(): void {
    if (Graphics._version === this.tierVersion) return;
    this.tierVersion = Graphics._version;
    const key = pipelineTierKey(Graphics.tier);
    if (key === this.warmedTier) return;
    this.warmedTier = key;
    this.warmedPasses = null; // the tier's passes are warmed by this
    this.tierUnwaited = this.framesDrawn > 0; // before the first frame nothing was made for the old tier
    this.followGroup();
    void this.warmer.rewarm();
  }

  /**
   * ADR 0821 (gap 19): tell the pipeline list what is on screen now, the scene in the tier whose pipelines are warmed
   * (`warmedTier`). It makes the pipelines an earlier run listed under that, and lists what is asked for from now on.
   */
  private followGroup(): void {
    const list = this.deps.listed;
    if (!list || this.disposed) return;
    const scene = this.deps.sceneKey?.() ?? null;
    const group = scene === null ? null : `${scene}|${this.warmedTier}`;
    if (group === this.listGroup) return;
    this.listGroup = group;
    if (group !== null) list.use(group);
  }

  /**
   * ADR 0821 (gap 17): before a frame, whether it is the first under a tier with other pipelines than the warmed ones
   * (set by a script in the step before it). Its draws would be skipped while those compile, so the renderer keeps it
   * off the canvas: whoever waits for the change (`settingsReadiness`) asks before the next frame, and the picture
   * kept meanwhile is the last whole one.
   */
  get tierChanging(): boolean {
    return this.framesDrawn > 0 && Graphics._version !== this.tierVersion && pipelineTierKey(Graphics.tier) !== this.warmedTier;
  }

  /**
   * ADR 0821 (gap 17): a quality tier changed after frames were drawn, so its shaders and pipelines are made now, as a
   * load makes them: resolves once the warm-up has drawn everything again under the new tier, its lighting has
   * settled and a frame drew that compiled and skipped nothing, with a load's deadlines (`ready`). Null when no tier
   * change is waiting, or this one was already asked for: the caller holds the World's step (and the renderer the
   * picture) only while there is work.
   */
  settingsReadiness(what: string, deadlineAt: number): Promise<void> | null {
    if (this.disposed) return null;
    this.followTier(); // a tier set between frames
    if (!this.tierUnwaited) return null;
    this.tierUnwaited = false;
    return this.ready({ what, deadlineAt, lighting: true, settings: true });
  }

  /**
   * Run the frame graph (`draw`, which returns whether the graph is ready after running: a layout change
   * rebuilds it instead, and that frame doesn't count). `graphReady`: it was ready before. `loaded`: the
   * World's textures, models and UI have loaded. Returns whether to cover the frame with the clear colour:
   * a World's first frames (ADR 0120) are held while a draw that would show was skipped or content loads.
   * Where pipelines can't compile asynchronously (WebGL2) nothing is ever held.
   *
   * ADR 0818: before the first drawn frame the graph isn't run at all (covered, `draw` not called) while
   * `featuresLoading` says a lazy feature the World's content needs is loading, for `FEATURE_WAIT_MS` at most. A
   * feature brings passes with it (the decals feature, the decal buffer and the geometry pass's normal target): run
   * before it, the frame compiles every material it draws for passes the scene never has. Once a frame has drawn
   * there's a picture on screen to keep, and nothing waits.
   */
  drawFrame(graphReady: boolean, draw: () => boolean, loaded: () => boolean, featuresLoading: () => boolean = () => false): boolean {
    if (this.framesDrawn === 0 && featuresLoading()) {
      const now = performance.now();
      if (this.waitingSince < 0) this.waitingSince = now;
      if (now - this.waitingSince < FEATURE_WAIT_MS) return true;
    }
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
    this.graphBuilt = ready;
    this.lastLoaded = loaded();
    this.lastHeld = first && ready ? this.firstFrames.end(pipelines!.skippedShown > skipped, this.lastLoaded, performance.now()) : false;
    return this.lastHeld;
  }

  /** After a frame the graph drew: the warmer's batch and the report move on, and readiness looks at the frame. */
  afterFrame(): void {
    this.warmer.afterRender();
    // Variants the background warm-up hasn't reached yet aren't misses (ADR 0698 §4); nor is what draws while a
    // warm-up waits for its features, has draws queued, or a load is getting ready behind its screen (ADR 0818).
    // ADR 0820: the last two only behind a loading screen or a held frame. In play the scene is on screen, so what it
    // draws with a new variant meanwhile is counted and said in one line after.
    if (this.held > 0 || this.runs.active) this.report?.quiet();
    else if (this.warmer.variantsPending || this.warmer.busy) this.report?.quiet(undefined, true);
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
  /** When the first frame began to wait for lazy features (`drawFrame`), or −1. */
  private waitingSince = -1;
  private readonly warnOnce = onceWarner();
  /** Warm-ups whose draws wait for lazy features to load (`queueSettled`). */
  private held = 0;
  /** The shaders phase's measures as a load's warm-up began (`shaderMark`); null outside one. */
  private loadMark: ShaderMark | null = null;

  private shaderUnits(): { done: number; total: number } {
    const w = this.warmer.units;
    const p = this.asyncPipelines;
    const l = this.deps.listed;
    return { done: w.done + (p?.finished ?? 0) + (l?.finished ?? 0), total: w.total + (p?.started ?? 0) + (l?.listed ?? 0) };
  }

  /** Where the shaders phase's measures stand: a mark to count from (`shadersDone`). */
  private shaderMark(): ShaderMark {
    return { at: performance.now(), frames: this.framesDrawn, shaders: this.effects.created(), shaderMs: this.effects.ms(), pipelines: this.asyncPipelines?.finished ?? 0, kept: keptShaderCounts().taken, listed: this.deps.listed?.finished ?? 0, asked: this.deps.listed?.asked ?? 0 };
  }

  /**
   * What the shaders phase got done since `mark`, for the warning when a deadline ends it: which of its costs took the
   * time (frames drawn, Babylon's shader preprocessing on this thread, the GPU process's pipeline compiles).
   */
  private shadersDone(mark: ShaderMark, final = false): string {
    const now = this.shaderMark();
    const made = `${now.shaders - mark.shaders} shader(s) made in ${Math.round(now.shaderMs - mark.shaderMs)} ms (${now.kept - mark.kept} from code kept by an earlier run)`;
    const listed = final ? this.listNote() : now.listed > mark.listed ? `, ${now.listed - mark.listed} listed pipeline(s) made ahead (${now.asked - mark.asked} drawn with)` : "";
    return `in ${((now.at - mark.at) / 1000).toFixed(1)} s${final ? "" : " so far"}: ${now.frames - mark.frames} frame(s) drawn, ${made}, ${now.pipelines - mark.pipelines} pipeline(s) compiled${listed}`;
  }

  /** What the pipeline list did for the scene and tier on screen (gap 19), for a wait's last line. */
  private listNote(): string {
    const c = this.deps.listed?.counts;
    if (!c || this.listGroup == null) return "";
    if (!c.opened) return "; the pipeline list wasn't read yet";
    if (!c.listed) return "; no pipelines were listed for this scene and quality by an earlier run";
    return `; ${c.made} of ${c.listed} listed pipeline(s) made ahead (${c.asked} drawn with${c.dropped ? `, ${c.dropped} dropped: their kept code is gone or they didn't compile` : ""})`;
  }

  /** ADR 0821 (gap 18): the materials' extra variants count: a wait that left them to play left their compiles to it. */
  private shadersBusy(): boolean {
    return this.held > 0 || this.warmer.busy || this.warmer.variantsPending || (this.asyncPipelines?.compiling ?? 0) > 0 || (this.deps.listed?.pending ?? 0) > 0;
  }

  private shadersWaitingOn(): string {
    const w = this.warmer.units;
    const parts: string[] = [];
    if (this.held) parts.push("render features still loading");
    if (this.warmer.busy) parts.push(`${Math.max(1, w.total - w.done)} warm-up draw(s)`);
    else if (this.warmer.variantsPending) parts.push("the materials' extra variants to draw");
    const compiling = this.asyncPipelines?.compiling ?? 0;
    if (compiling) parts.push(`${compiling} pipeline compile(s)`);
    const listed = this.deps.listed?.pending ?? 0;
    if (listed) parts.push(`${listed} listed pipeline(s) to make`);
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
