/**
 * Automatic graphics quality (ADR 0055): a first guess at the quality tier from what the
 * platform says about the machine, and a frame-time monitor that steps down when the game runs
 * slowly. Pure (no DOM or WebGL access here; callers pass the data in), so the rules are
 * unit-tested without a browser. `autoQuality.ts` applies them (ADR 0322).
 */

/** What the platform tells us about the machine (any may be missing). */
export interface DeviceInfo {
  /** The GPU renderer string (`WEBGL_debug_renderer_info`), where the browser exposes it. */
  gpu?: string;
  /** `navigator.hardwareConcurrency`. */
  cores?: number;
  /** `navigator.deviceMemory` (Chromium), in GB. */
  memoryGB?: number;
  /** Screen width times height in device pixels. Not used by the current rules. */
  screenPixels?: number;
}

/** A position among the project's tiers: lowest, the one above it, the project's default, or highest. */
export type TierGuess = "lowest" | "low" | "default" | "highest";

const SOFTWARE = ["swiftshader", "llvmpipe", "softpipe", "microsoft basic render", "software"];
const INTEGRATED = ["intel", "uhd", "iris", "hd graphics", "mali", "adreno", "powervr"];
const DISCRETE = ["nvidia", "geforce", "rtx", "gtx", "radeon rx", "radeon pro"];
/** `Apple M1` through `Apple M4` (and later): `apple m` plus a digit. */
const APPLE_M = /apple m\d/;
const APPLE_BIG = /\b(pro|max|ultra)\b/;

function hasAny(s: string, words: readonly string[]): boolean {
  return words.some((w) => s.includes(w));
}

/** Guess a tier from the device: software renderers lowest, integrated low, discrete default (highest when strong). */
export function guessTier(info: DeviceInfo): { guess: TierGuess; reason: string } {
  const gpu = (info.gpu ?? "").trim().toLowerCase();
  const { cores, memoryGB } = info;
  if (gpu === "") {
    if (cores !== undefined && cores <= 2) return { guess: "lowest", reason: `GPU unknown and only ${cores} cores` };
    return { guess: "default", reason: "GPU unknown" };
  }
  if (hasAny(gpu, SOFTWARE)) return { guess: "lowest", reason: "software renderer" };
  const apple = gpu.includes("apple");
  const appleBig = apple && APPLE_M.test(gpu) && APPLE_BIG.test(gpu);
  if (!appleBig && (hasAny(gpu, INTEGRATED) || gpu.includes("apple gpu") || (apple && APPLE_M.test(gpu)))) {
    if (memoryGB !== undefined && memoryGB < 4) return { guess: "lowest", reason: `integrated or mobile GPU with ${memoryGB} GB memory` };
    return { guess: "low", reason: "integrated or mobile GPU" };
  }
  if (appleBig || hasAny(gpu, DISCRETE)) {
    const strong = memoryGB !== undefined ? (cores ?? 0) >= 8 && memoryGB >= 8 : (cores ?? 0) >= 12;
    if (strong) return { guess: "highest", reason: "high-end GPU with plenty of cores and memory" };
    return { guess: "default", reason: "discrete or high-end GPU" };
  }
  if (cores !== undefined && cores <= 2) return { guess: "lowest", reason: `GPU not recognised and only ${cores} cores` };
  return { guess: "default", reason: "GPU not recognised" };
}

/**
 * Map a guess onto the project's tier names (lowest first) and its default tier name. With few
 * tiers the positions collapse: "low" is the second tier (or the lowest if there is one tier).
 */
export function tierForGuess(guess: TierGuess, tiers: readonly string[], defaultTier: string): string {
  if (tiers.length === 0) return defaultTier;
  switch (guess) {
    case "lowest":
      return tiers[0];
    case "low":
      return tiers[Math.min(1, tiers.length - 1)];
    case "highest":
      return tiers[tiers.length - 1];
    default:
      return defaultTier;
  }
}

export interface FrameMonitorOptions {
  /** The frame rate the game aims for (60 by default in the project's `targetFrameRate`). */
  targetFps: number;
  /** Seconds of watching after the initial settle (default 10). */
  watchSeconds?: number;
  /** Seconds to wait before judging, at the start and after each step down (default 3). */
  settleSeconds?: number;
  /** Median frame time above this many times the target's frame time means too slow (default 1.4). */
  slowFactor?: number;
  /** Frames longer than this many seconds are load hitches and ignored (default 0.25). */
  hitchSeconds?: number;
}

/**
 * A frame's verdict:
 * - `"stepDown"`: frames are slow, and the GPU may be what holds them back (or nothing says otherwise). Dynamic
 *   resolution goes first (ADR 0780 §2.3), so the caller steps the tier only once the scale sits at its floor.
 * - `"stepDownCpu"`: frames are slow because the CPU alone misses the budget. Fewer pixels can't help, so the caller
 *   steps the tier at once (a lower tier's draw distance and LOD bias cut CPU work; decision D23).
 * - `"done"`: watching is over. `"watching"`: nothing to do.
 */
export type FrameVerdict = "watching" | "stepDown" | "stepDownCpu" | "done";

/** How much recent frame time the median is taken over, and the least data needed to judge. */
const WINDOW_SECONDS = 1;
const MIN_WINDOW_SECONDS = 0.5;
/** The most frames the window holds (1 s at 256 fps). Past it the oldest go, and the window may judge before 0.5 s. */
const WINDOW_FRAMES = 256;
/**
 * Without GPU time: renderer CPU time over this share of the frame's time means the CPU sets the frame's length. The
 * same share makes dynamic resolution hold its scale (`dynamicResolution.ts`), so a frame it won't lower the scale for
 * is one the tier steps for.
 */
const CPU_BOUND_SHARE = 0.9;

/** What a frame in the window showed, as bits (counted on the way in and out, so judging allocates and sorts nothing). */
const SLOW = 1;
const CPU_OVER = 2;
const CPU_SHARE = 4;
const GPU_KNOWN = 8;
const GPU_UNDER = 16;

/**
 * Watches frame times after the first scene loads; says when to step down a tier (never up), and whether the CPU alone
 * is what misses the budget. Allocation-free per frame: the window is a fixed ring, and its medians are counts (the
 * median is over a bound exactly when more than half the frames are).
 *
 * The CPU rule (decision D23) uses the same window and settle as the slow-frame rule. Frames are slow (median frame
 * time over `slowFactor` × the budget) and the median renderer CPU time is over the budget, and then:
 * - with GPU time on most frames: the median GPU time is under the budget (when both miss, resolution goes first);
 * - without it: the median frame's CPU time is over 90 % of its frame time (the frames dynamic resolution holds on).
 */
export class FrameMonitor {
  private threshold = 0;
  private budgetMs = 0;
  private readonly slowFactor: number;
  private readonly watchSeconds: number;
  private readonly settleSeconds: number;
  private readonly hitchSeconds: number;
  private settleLeft: number;
  private budgetLeft: number;
  /** The window's frame times (s) and their bits, a ring from `first` holding `count`. */
  private readonly times = new Float64Array(WINDOW_FRAMES);
  private readonly bits = new Uint8Array(WINDOW_FRAMES);
  private first = 0;
  private count = 0;
  private windowSum = 0;
  /** Frames in the window with each bit. */
  private slow = 0;
  private cpuOver = 0;
  private cpuShare = 0;
  private gpuKnown = 0;
  private gpuUnder = 0;
  private atLowest = false;
  private finished = false;

  constructor(options: FrameMonitorOptions) {
    this.watchSeconds = options.watchSeconds ?? 10;
    this.settleSeconds = options.settleSeconds ?? 3;
    this.hitchSeconds = options.hitchSeconds ?? 0.25;
    this.slowFactor = options.slowFactor ?? 1.4;
    this.aim(options.targetFps);
    this.settleLeft = this.settleSeconds;
    this.budgetLeft = this.watchSeconds;
  }

  /**
   * Feed one frame: its duration in seconds, and where known the renderer's CPU time and the GPU time in ms (NaN when
   * unknown, as `Graphics.frameStats` gives them). Allocates nothing.
   */
  frame(dt: number, cpuMs = Number.NaN, gpuMs = Number.NaN): FrameVerdict {
    if (this.finished) return "done";
    if (!(dt > 0) || dt > this.hitchSeconds) return "watching"; // a load hitch (or a bad value): not counted
    if (this.settleLeft > 0) {
      this.settleLeft -= dt;
      return "watching";
    }
    this.budgetLeft -= dt;
    if (this.budgetLeft <= 0) {
      this.finished = true;
      return "done";
    }
    let bits = dt > this.threshold ? SLOW : 0;
    if (cpuMs > this.budgetMs) bits |= CPU_OVER;
    if (cpuMs > CPU_BOUND_SHARE * dt * 1000) bits |= CPU_SHARE;
    if (Number.isFinite(gpuMs) && gpuMs > 0) bits |= gpuMs < this.budgetMs ? GPU_KNOWN | GPU_UNDER : GPU_KNOWN;
    if (this.count === WINDOW_FRAMES) this.evict();
    this.push(dt, bits);
    while (this.count > 1 && this.windowSum - this.times[this.first]! >= WINDOW_SECONDS) this.evict();
    if (this.atLowest || (this.windowSum < MIN_WINDOW_SECONDS && this.count < WINDOW_FRAMES)) return "watching";
    if (!this.most(this.slow, this.count)) return "watching";
    return this.cpuBound() ? "stepDownCpu" : "stepDown";
  }

  private aim(targetFps: number): void {
    const fps = Math.max(targetFps, 1);
    this.threshold = this.slowFactor / fps;
    this.budgetMs = 1000 / fps;
  }

  /**
   * Call after stepping down: restarts a settle period, then watches again (the total watching budget continues,
   * extended by the settle). `targetFps` is the frame rate the tier stepped to aims for, when it differs (ADR 0824).
   */
  steppedDown(targetFps?: number): void {
    if (targetFps !== undefined) this.aim(targetFps);
    this.settleLeft = this.settleSeconds;
    this.budgetLeft += this.settleSeconds;
    this.first = 0;
    this.count = 0;
    this.windowSum = 0;
    this.slow = this.cpuOver = this.cpuShare = this.gpuKnown = this.gpuUnder = 0;
  }

  /** True when there's nowhere lower to go: `frame()` then never asks to step down, and just runs out the budget. */
  setAtLowest(atLowest: boolean): void {
    this.atLowest = atLowest;
  }

  /** The CPU alone misses the budget over the window (D23). */
  private cpuBound(): boolean {
    const n = this.count;
    if (!this.most(this.cpuOver, n)) return false;
    if (this.most(this.gpuKnown, n)) return this.most(this.gpuUnder, this.gpuKnown);
    return this.most(this.cpuShare, n);
  }

  /** More than half: the median of `of` values is on the counted side. */
  private most(counted: number, of: number): boolean {
    return of > 0 && counted * 2 > of;
  }

  private push(dt: number, bits: number): void {
    const i = (this.first + this.count) % WINDOW_FRAMES;
    this.times[i] = dt;
    this.bits[i] = bits;
    this.count++;
    this.windowSum += dt;
    this.tally(bits, 1);
  }

  private evict(): void {
    const i = this.first;
    this.windowSum -= this.times[i]!;
    this.tally(this.bits[i]!, -1);
    this.first = (i + 1) % WINDOW_FRAMES;
    this.count--;
  }

  private tally(bits: number, by: number): void {
    if (bits & SLOW) this.slow += by;
    if (bits & CPU_OVER) this.cpuOver += by;
    if (bits & CPU_SHARE) this.cpuShare += by;
    if (bits & GPU_KNOWN) this.gpuKnown += by;
    if (bits & GPU_UNDER) this.gpuUnder += by;
  }
}
