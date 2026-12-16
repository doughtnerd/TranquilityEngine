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
    const gpu = Number.isFinite(gpuMs) && gpuMs > 0;
    const ms = gpu ? gpuMs : frameMs;
    if (!(ms > 0) || !Number.isFinite(ms)) return this.current;
    if (!gpu && cpuMs > CPU_BOUND_SHARE * ms) {
      this.overBudget = 0;
      return this.current; // CPU-bound: fewer pixels can't help
    }
    if (ms > PANIC_FACTOR * this.budget) {
      if (++this.overBudget >= PANIC_FRAMES) {
        this.change(Math.max(this.min, this.current - PANIC_DROP));
        return this.current;
      }
    } else this.overBudget = 0;
    if (this.sinceChange > LATENCY) this.push(ms);
    if (this.sinceChange < CHANGE_PERIOD || this.count < HISTORY) return this.current;
    const target = this.budget * (1 - HEADROOM);
    let wanted = this.current * Math.sqrt(target / this.median());
    wanted = Math.min(this.max, Math.max(this.min, wanted));
    if (wanted > this.current) wanted = Math.min(wanted, this.current + MAX_UP_STEP);
    const toBound = (wanted === this.min || wanted === this.max) && wanted !== this.current;
    if (Math.abs(wanted - this.current) >= CHANGE_THRESHOLD || toBound) this.change(wanted);
    return this.current;
  }

  /** Forget the history and start again at the max (a tier or mode change, a cut in a benchmark). */
  reset(): void {
    this.current = this.max;
    this.clear();
  }

  private change(scale: number): void {
    this.current = scale;
    this.clear();
  }

  private clear(): void {
    this.count = 0;
    this.next = 0;
    this.sinceChange = 0;
    this.overBudget = 0;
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
