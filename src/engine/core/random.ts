// The engine's one seeded random generator (ADR 0491): mulberry32. Particles (`ParticleSystem.seed`), the audio
// generators, the playlist runtime's per-World streams and the test harnesses all draw from it, so a seed gives the
// same numbers everywhere (replays, goldens, lockstep, the native core's impulse). Pure; no DOM.

/** A draw in [0, 1). */
export type Draw = () => number;

/** mulberry32: uniform draws in [0, 1), the same sequence for the same seed (truncated to a u32). */
export function mulberry32(seed: number): Draw {
  let state = Math.trunc(seed) >>> 0;
  return () => {
    state = mulberry32Step(state);
    return mulberry32Value(state);
  };
}

/** mulberry32's u32 state after one draw, for a caller that keeps (saves, restores) the state itself. */
export const mulberry32Step = (state: number): number => (state + 0x6d2b79f5) >>> 0;

/** The draw in [0, 1) for a state just stepped by `mulberry32Step`: an exact u32 over 2^32. */
export function mulberry32Value(state: number): number {
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
