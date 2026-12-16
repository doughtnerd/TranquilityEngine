/**
 * Dynamic resolution's controller (ADR 0780 §2.3): from each frame's GPU time (or frame time without it) it chooses the
 * next frame's internal scale, between the tier's `dynamicResolutionMin` and the upscale mode's scale. Pure,
 * renderer-neutral, and allocation-free per frame (its history is a fixed buffer).
 *
 * Wave 0 contract: the signature; the scale holds at the max. The heuristic is W1-B's.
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

/** One controller per renderer: every upscaling canvas camera draws at its scale. */
export class DynamicResolution {
  private current = 1;
  private min = 0.5;
  private max = 1;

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
    return this.current <= this.min;
  }

  /** New bounds or target frame rate (a tier or mode change). The scale is held inside the new bounds. Allocates nothing. */
  configure(options: DynamicResolutionOptions): void {
    this.max = options.max > 0 ? Math.min(1, options.max) : 1;
    this.min = options.min > 0 ? Math.min(options.min, this.max) : this.max;
    this.current = Math.min(this.max, Math.max(this.min, this.current));
  }

  /**
   * One frame's timings in ms: GPU time (NaN when unavailable: frame time is used), the renderer's CPU time and the
   * frame's time. Returns the next frame's scale. Allocates nothing.
   */
  step(gpuMs: number, cpuMs: number, frameMs: number): number {
    void gpuMs;
    void cpuMs;
    void frameMs;
    return this.current;
  }

  /** Forget the history and start again at the max (a tier or mode change, a cut in a benchmark). */
  reset(): void {
    this.current = this.max;
  }
}
