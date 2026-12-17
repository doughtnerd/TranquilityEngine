// The Crowds plugin's public runtime surface: every name `myco` exports for it (`src/myco.ts` re-exports this module
// whole, ADR 0447). Public names only: the plugin's RuntimePlugin object and its internals stay in `index.ts`.
export { Crowd } from "./Crowd";
export type { CrowdRaycastHit, CrowdReaction, CrowdStats, CrowdVector } from "./api";
export type { HeroStats as CrowdHeroStats } from "./heroes";
