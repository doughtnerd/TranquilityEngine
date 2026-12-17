/**
 * The pool-pressure rule of the virtual shadow maps (ADR 0782 §3 step 4, wave-3 task T20; dynamic resolution's rule,
 * 0780 §2.3, applied to pages): when allocation failures pass `PRESSURE_SHARE` of requests for `PRESSURE_FRAMES` frames
 * in a row, the sun's and local lights' `lodBias` rises by `PRESSURE_STEP`; after `RELIEF_FRAMES` frames in a row
 * without a failure it falls by `RELIEF_STEP`, never below 0. So resolution drops before anything reads unshadowed, and
 * comes back once the pool holds the frame. Unreal's docs give the same advice by hand ("lower shadow resolution",
 * `r.Shadow.Virtual.ResolutionLodBias*`).
 *
 * Fed on the CPU (`shadows.ts`), once for each frame whose counters arrive (`counters.ts`, two or three frames late;
 * the streaks are longer than the lag, so one raise isn't counted twice). The offset is a uniform: marking, the
 * projection and the receivers read the same bias, and `manage.ts`'s `FINISH` stores it in the frame's counters.
 * Renderer-neutral; allocates nothing. Internal: not public API.
 */

/** A frame is pressed when its allocation failures pass this share of its requests (ADR 0782 §3 step 4: 1 %). */
export const PRESSURE_SHARE = 0.01;
/** Pressed frames in a row that raise the `lodBias` offset, and by how much. */
export const PRESSURE_FRAMES = 8;
export const PRESSURE_STEP = 0.5;
/** Frames in a row without a failure that lower it, and by how much. */
export const RELIEF_FRAMES = 120;
export const RELIEF_STEP = 0.25;
/** The most the rule adds (each +1 halves the shadow's resolution): past it the pool is too small for the tier. */
export const PRESSURE_MOST = 2;

export class VsmPoolPressure {
  /** The offset added to the tier's `lodBias` and `localLodBias`. */
  offset = 0;
  private pressed = 0;
  private clean = 0;

  /** One frame's counters: its requests and allocation failures. Returns the offset from now on. */
  step(requested: number, failures: number): number {
    if (failures > 0 && failures > requested * PRESSURE_SHARE) {
      this.clean = 0;
      if (++this.pressed >= PRESSURE_FRAMES) {
        this.pressed = 0;
        this.offset = Math.min(this.offset + PRESSURE_STEP, PRESSURE_MOST);
      }
    } else if (failures === 0) {
      this.pressed = 0;
      if (++this.clean >= RELIEF_FRAMES) {
        this.clean = 0;
        this.offset = Math.max(this.offset - RELIEF_STEP, 0);
      }
    } else {
      // A few failures: neither pressed nor clean.
      this.pressed = 0;
      this.clean = 0;
    }
    return this.offset;
  }
}
