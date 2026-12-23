/**
 * Dynamic resolution's controller (ADR 0780 §2.3): from each frame's GPU time (or frame time without it) it chooses the
 * next frame's internal scale, between the tier's `dynamicResolutionMin` and the upscale mode's scale. Pure,
 * renderer-neutral, and allocation-free per frame: its history is a fixed buffer, its median sorts a fixed scratch copy.
 *
 * The heuristic follows Unreal Engine's documented one ("Dynamic Resolution", read as documentation; its source was not):
 * - **Budget.** `1000 / targetFrameRate` ms; the target is the budget less 10 % headroom (`r.DynamicRes.FrameTimeBudget`,
 *   its headroom).
 * - **Model.** GPU cost scales with pixels, the scale squared: the wanted scale is `s · sqrt(target / median)`, the
 *   median of the last 6 timings (the history size), clamped to `[min, max]`.
 * - **Hysteresis.** A change needs at least 0.02 of scale (`ChangePercentageThreshold`) unless it reaches a bound, at
 *   least 8 frames between changes (`MinResolutionChangePeriod`), and upward steps of at most 0.05.
 * - **Latency.** GPU timings come back 1–3 frames late, so the 3 frames after a change aren't taken into the history
 *   (they may still be the old scale's).
 * - **Panic.** 3 consecutive frames over 1.2 × the budget (`MaxConsecutiveOverbudgetGPUFrameCount`) drop the scale by 0.1
 *   at once and clear the history.
 * - **CPU-bound.** Without GPU time, a frame whose renderer CPU time is over 90 % of its frame time is CPU-bound: fewer
 *   pixels can't help, so it holds the scale and its time isn't taken (Unreal's `CPUBoundScreenPercentage` idea).
 * - **Never up into a CPU miss** (decision D23). A frame whose renderer CPU time is over the budget doesn't raise the
 *   scale, whatever its GPU time: the frame is late on the CPU, so more pixels buy nothing. Automatic quality steps the
 *   tier down for such frames instead (`qualityDetect.ts`, `FrameMonitor`), as the scale never reaches its floor.
 * - **Vsync, without GPU time** (ours: Unreal always has GPU timings). A browser frame starts on the display's refresh,
 *   so a frame that met a 60 Hz budget measures the budget whatever it spared: such a frame (between the target and 10 %
 *   over the budget) counts as on target, so the scale holds instead of creeping down to the floor. What a frame spares
 *   can't be seen, so after 120 steady frames below the max the scale tries one step up (0.05); a try that is dropped
 *   again within the next 120 frames doubles the wait before the next, up to 32 times (no stutter every two seconds on
 *   a scene that sits between two steps).
 *
 * The scale is continuous; the internal size rounds it to even pixels (`internalSize`, `babylon/viewportScale.ts`).
 */

/** The controller's settings. Only `targetFrameRate`, `min` and `max` are the project's; the rest are the ADR's defaults. */
export interface DynamicResolutionOptions {
  /** The frame rate to hold (`GraphicsSettings.targetFrameRate`): the budget is 1000 / it ms. */
  readonly targetFrameRate: number;
  /** The lowest scale (the tier's `dynamicResolutionMin`, 0.33–1). */
  readonly min: number;
  /** The highest scale (the upscale mode's, `upscaleScale`). */
  readonly max: number;
}

/** The share of the budget kept free: the target is `budget × (1 − HEADROOM)`. */
const HEADROOM = 0.1;
/** Timings the median is taken over. */
const HISTORY = 6;
/** The smallest change of scale made (unless it reaches `min` or `max`). */
const CHANGE_THRESHOLD = 0.02;
/** Frames between changes, at least. */
const CHANGE_PERIOD = 8;
/** The most the scale rises in one change. */
const MAX_UP_STEP = 0.05;
/** Frames after a change whose timings aren't taken (GPU results arrive late). */
const LATENCY = 3;
/** Consecutive frames over `PANIC_FACTOR × budget` that drop the scale at once. */
const PANIC_FRAMES = 3;
const PANIC_FACTOR = 1.2;
/** How far a panic drops the scale. */
const PANIC_DROP = 0.1;
/** Renderer CPU time over this share of the frame's time: CPU-bound (without GPU time). */
const CPU_BOUND_SHARE = 0.9;
/** Below this the scale counts as at its floor. */
const EPSILON = 1e-6;
/** Without GPU time: a frame time from the target up to this share of the budget met the budget (vsync). */
const VSYNC_SHARE = 1.1;
/** Without GPU time: steady frames below the max before trying a step up, and the most that wait doubles to. */
const PROBE_FRAMES = 120;
const PROBE_MAX_FRAMES = PROBE_FRAMES * 32;

/** One controller per renderer: every upscaling canvas camera draws at its scale. */
export class DynamicResolution {
  private current = 1;
  private min = 0.5;
  private max = 1;
  private budget = 1000 / 60;
  /** The last `HISTORY` timings (ms), a ring. */
  private readonly history = new Float64Array(HISTORY);
  /** The median's scratch copy. */
  private readonly sorted = new Float64Array(HISTORY);
  private count = 0;
  private next = 0;
  /** Frames since the last change (or reset). */
  private sinceChange = 0;
  private overBudget = 0;
  /** Without GPU time: steady frames since the last change, the wait before a try up, and frames since the last try. */
  private steady = 0;
  private probeWait = PROBE_FRAMES;
  private sinceProbe = Number.POSITIVE_INFINITY;

  constructor(options: DynamicResolutionOptions) {
    this.configure(options);
    this.current = this.max;
  }

  /** The scale chosen for the next frame. */
  get scale(): number {
    return this.current;
  }

  /** Whether the scale sits at its floor (`min`): automatic quality (ADR 0322) may step a tier down only then. */
  get atFloor(): boolean {
    return this.current <= this.min + EPSILON;
  }

  /**
   * New bounds or target frame rate (a tier or mode change, a project setting). The scale is held inside the new bounds;
   * the history is kept. Allocates nothing.
   */
  configure(options: DynamicResolutionOptions): void {
    const max = options.max > 0 ? Math.min(1, options.max) : 1;
    this.max = max;
    this.min = options.min > 0 ? Math.min(options.min, max) : max;
    this.budget = 1000 / (options.targetFrameRate > 0 ? options.targetFrameRate : 60);
    this.current = Math.min(this.max, Math.max(this.min, this.current));
  }

  /**
   * One frame's timings in ms: GPU time (NaN when unavailable: frame time is used), the renderer's CPU time and the
   * frame's time. Returns the next frame's scale. Allocates nothing.
   */
  step(gpuMs: number, cpuMs: number, frameMs: number): number {
    this.sinceChange++;
    this.sinceProbe++;
    const gpu = Number.isFinite(gpuMs) && gpuMs > 0;
    let ms = gpu ? gpuMs : frameMs;
    if (!(ms > 0) || !Number.isFinite(ms)) return this.current;
    const target = this.budget * (1 - HEADROOM);
    if (!gpu) {
      if (cpuMs > CPU_BOUND_SHARE * ms) {
        this.overBudget = 0;
        return this.current; // CPU-bound: fewer pixels can't help
      }
      // Vsync: a frame that met the budget measures it, whatever it spared.
      if (ms >= target && ms <= VSYNC_SHARE * this.budget) {
        ms = target;
        if (++this.steady >= this.probeWait && this.current < this.max - EPSILON && this.sinceChange >= CHANGE_PERIOD) {
          this.change(Math.min(this.max, this.current + MAX_UP_STEP));
          this.sinceProbe = 0;
          return this.current;
        }
      } else if (ms > target) this.steady = 0;
    }
    if (ms > PANIC_FACTOR * this.budget) {
      if (++this.overBudget >= PANIC_FRAMES) {
        this.change(Math.max(this.min, this.current - PANIC_DROP));
        return this.current;
      }
    } else this.overBudget = 0;
    if (this.sinceChange > LATENCY) this.push(ms);
    if (this.sinceChange < CHANGE_PERIOD || this.count < HISTORY) return this.current;
    let wanted = this.current * Math.sqrt(target / this.median());
    wanted = Math.min(this.max, Math.max(this.min, wanted));
    // Never up into a CPU miss (decision D23): a frame whose CPU work alone is over the budget is late whatever the GPU
    // spares, so its GPU headroom isn't a reason to add pixels; automatic quality steps the tier for it instead.
    if (wanted > this.current) wanted = cpuMs > this.budget ? this.current : Math.min(wanted, this.current + MAX_UP_STEP);
    const toBound = (wanted === this.min || wanted === this.max) && wanted !== this.current;
    if (Math.abs(wanted - this.current) >= CHANGE_THRESHOLD || toBound) this.change(wanted);
    return this.current;
  }

  /** Forget the history and start again at the max (a tier or mode change, a cut in a benchmark). */
  reset(): void {
    this.current = this.max;
    this.probeWait = PROBE_FRAMES;
    this.sinceProbe = Number.POSITIVE_INFINITY;
    this.clear();
  }

  private change(scale: number): void {
    // A try up that didn't hold: wait longer before the next.
    if (scale < this.current && this.sinceProbe <= this.probeWait) this.probeWait = Math.min(PROBE_MAX_FRAMES, this.probeWait * 2);
    this.current = scale;
    this.clear();
  }

  private clear(): void {
    this.count = 0;
    this.next = 0;
    this.sinceChange = 0;
    this.overBudget = 0;
    this.steady = 0;
  }

  private push(ms: number): void {
    this.history[this.next] = ms;
    this.next = (this.next + 1) % HISTORY;
    if (this.count < HISTORY) this.count++;
  }

  /** The median of the history (insertion sort of a fixed copy). */
  private median(): number {
    const n = this.count;
    const s = this.sorted;
    for (let i = 0; i < n; i++) {
      const v = this.history[i]!;
      let j = i - 1;
      for (; j >= 0 && s[j]! > v; j--) s[j + 1] = s[j]!;
      s[j + 1] = v;
    }
    const mid = n >> 1;
    return n % 2 === 1 ? s[mid]! : 0.5 * (s[mid - 1]! + s[mid]!);
  }
}

/** The bounds the feed hands its controller, rewritten in place each frame. */
interface Bounds {
  targetFrameRate: number;
  min: number;
  max: number;
}

/**
 * Dynamic resolution as a renderer runs it (ADR 0780 §2.3, wave 3): one per renderer, fed once a frame after the frame
 * is submitted, with what the frame drew and how long it took. Renderer-neutral and allocation-free.
 *
 * - **On while a camera resolves dynamically.** The frame says the largest max scale among its cameras whose plan moves
 *   the scale (`upscale.dynamic`: a canvas camera that upscales on a tier with `dynamicResolution`); 0 for none. The
 *   controller starts at that max when it turns on, and again when the max changes (a mode or tier change); `min` is the
 *   tier's `dynamicResolutionMin`.
 * - **Off:** the scale is 1 (each camera clamps it to its own max) and GPU time isn't wanted.
 * - `atFloor` feeds automatic quality (ADR 0322): resolution goes first, tiers second. With nothing resolving dynamically
 *   it is true, so automatic quality steps tiers as it always did.
 */
export class DynamicResolutionFeed {
  private readonly bounds: Bounds = { targetFrameRate: 60, min: 1, max: 1 };
  private readonly controller = new DynamicResolution(this.bounds);
  private on = false;

  /** The scale the cameras that resolve dynamically draw at next frame (internal ÷ output per axis; 1 while off). */
  get scale(): number {
    return this.on ? this.controller.scale : 1;
  }

  /** Whether a camera resolved dynamically last frame: the renderer times the GPU while it does. */
  get active(): boolean {
    return this.on;
  }

  /** Whether automatic quality may step a tier down: the scale sits at its floor, or nothing resolves dynamically. */
  get atFloor(): boolean {
    return !this.on || this.controller.atFloor;
  }

  /**
   * One submitted frame: the largest max scale among its dynamic cameras (0 for none), the tier's
   * `dynamicResolutionMin`, the tier's target frame rate (its own or the project's, ADR 0824), and the frame's GPU time (NaN when unavailable: the frame
   * time is used), renderer CPU time and frame time, in ms. Returns the next frame's scale.
   */
  frame(maxScale: number, min: number, targetFrameRate: number, gpuMs: number, cpuMs: number, frameMs: number): number {
    if (!(maxScale > 0)) {
      this.on = false;
      return 1;
    }
    const b = this.bounds;
    const restart = !this.on || b.max !== maxScale;
    b.max = maxScale;
    b.min = min;
    b.targetFrameRate = targetFrameRate;
    this.controller.configure(b);
    if (restart) this.controller.reset();
    this.on = true;
    return this.controller.step(gpuMs, cpuMs, frameMs);
  }
}
