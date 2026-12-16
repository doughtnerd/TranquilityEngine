/**
 * The city's own clock, which the animated signs and the crowd read instead of `Time`. `CityClock` (a behaviour on the
 * scene's City node) advances it once a frame: by the frame's delta time, or by `fixedStep` seconds when that is above
 * 0. The benchmark sets `fixedStep` to 1/60, so every run, at any frame rate, shows the same signs and walkers on the
 * same frame (ADR 0780 §3.2).
 */
export const cityClock = {
  /** Seconds since the scene started, as the city sees them. */
  time: 0,
  /** Frames since the scene started. */
  frame: 0,
  /** Seconds a frame advances the clock by; 0 uses the frame's delta time. */
  fixedStep: 0,
};
