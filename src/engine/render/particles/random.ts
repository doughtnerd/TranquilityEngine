// Internal (ADR 0057): the random source behind `ParticleSystem.seed`, so a seeded effect plays the same particles
// every time (replays, tests, lockstep). The generator is the engine's one mulberry32 (ADR 0491).
import { mulberry32 } from "../../core/random";

/** A generator for a component's `seed`: seeded when it is not 0, else `Math.random`. */
export function randomForSeed(seed: number): () => number {
  return Number.isFinite(seed) && Math.trunc(seed) !== 0 ? mulberry32(seed) : Math.random;
}
