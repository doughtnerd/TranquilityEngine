// ADR 0158 §3; ADR 0525: how an event parameter moves toward its target, the core's `PARAM` seek (`automation.rs`):
// linearly at `seekPerSecond` units a second, never past the target; a seek of 0 (or not finite and positive) jumps.
// The fallback's `ParamState` steps it frame by frame and the core backend's `CoreAutomation` evaluates it in closed
// form (main's estimate of where the core's smoothing is); both read this one law.

/**
 * @internal Where a parameter seeking from `from` to `target` at `seekPerSecond` is `dt` seconds later: `target` once
 * within `seekPerSecond × dt` of it (or at once without a positive seek), else that far from `from` toward it. No time
 * (`dt` 0, negative or NaN) moves nothing.
 */
export function seekToward(from: number, target: number, seekPerSecond: number, dt: number): number {
  if (!(seekPerSecond > 0)) return target;
  const step = dt > 0 ? seekPerSecond * dt : 0;
  if (Math.abs(target - from) <= step) return target;
  return target > from ? from + step : from - step;
}
