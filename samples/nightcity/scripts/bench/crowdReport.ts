// The crowd station's switch, samples and report (ADR 0786 §4.10). The city has its 250 walkers twice: as entities (the
// "Crowd" group, SidewalkWalker scripts, the city as it always was) and as a `Crowd` on the inactive "Crowd Agents" node
// (typed-array agents on the sidewalk lanes, generate.mjs). `setCrowdMode` turns one on and the other off, and sets the
// crowd's density for an agent count. `CrowdSamples` holds a view's crowd counters in buffers sized once, before the
// view starts, so sampling allocates nothing. tools/nightcity-bench/compare.mjs (`compareCrowdStation`) reads the report.
import { Crowd, type CrowdStats, type GameObject } from "myco";
import type { AdapterReport, CountSummary, ModeReport } from "./benchReport";

/** The scene's walkers (entities) and its crowd (agents). */
export const WALKERS_NODE = "Crowd", CROWD_NODE = "Crowd Agents";
/** Agents the sidewalk lanes hold at density 1 and a tier crowd density of 1 (lanes.mjs sets their agents per metre so). */
export const AGENTS_AT_DENSITY_1 = 250;

/** Which of the two the city shows. */
export type CrowdMode = "crowd" | "walkers";

/** The scene's two crowds, either missing (another scene, or a city generated before the crowd). */
export interface CrowdSwitch {
  readonly walkers: GameObject | null;
  readonly crowd: Crowd | null;
}

/** The scene's walkers and crowd, found among `roots` and their children. */
export function findCrowdSwitch(roots: readonly GameObject[]): CrowdSwitch {
  const find = (nodes: readonly GameObject[], name: string): GameObject | null => {
    for (const n of nodes) {
      if (n.name === name) return n;
      const inner = find(n.children, name);
      if (inner) return inner;
    }
    return null;
  };
  return { walkers: find(roots, WALKERS_NODE), crowd: find(roots, CROWD_NODE)?.getComponent(Crowd) ?? null };
}

/** The crowd's density for `agents` agents under a tier whose crowd density is `tierDensity` (`Graphics.tier.crowdDensity`). */
export function densityFor(agents: number, tierDensity: number): number {
  return agents / AGENTS_AT_DENSITY_1 / Math.max(tierDensity, 1e-6);
}

/**
 * Show the walkers or the crowd, the other turned off; the crowd at `agents` agents under the tier's crowd density
 * (a density change restarts it). False when the scene lacks the one asked for.
 */
export function setCrowdMode(s: CrowdSwitch, mode: CrowdMode, agents: number, tierDensity: number): boolean {
  if (mode === "crowd") {
    if (!s.crowd) return false;
    s.walkers?.setActive(false);
    const density = densityFor(agents, tierDensity);
    if (s.crowd.density !== density) s.crowd.density = density;
    s.crowd.node.setActive(true);
    return true;
  }
  if (!s.walkers) return false;
  s.crowd?.node.setActive(false);
  s.walkers.setActive(true);
  return true;
}

/** A crowd view's counters: the agents at its end, by tier, and over its frames the simulation's time and the hero pool's traffic. */
export interface CrowdCounts {
  /** Live agents and the population the lanes in range asked for, at the view's end. */
  readonly agents: number;
  readonly target: number;
  /** Agents by tier 0–4 and past the draw range (5), at the view's end. */
  readonly byTier: readonly number[];
  /** Agents within the draw range (tiers 0–4), at the view's end. */
  readonly visible: number;
  /** The simulation's time a frame, ms. */
  readonly simMs: CountSummary;
  /** The hero pool's promotions, demotions and refusals over the view. */
  readonly promotions: number;
  readonly demotions: number;
  readonly refusals: number;
}

/** One view of the crowd station: its frame stats, the mode, the agents asked for, and the crowd's counters (null for the walkers). */
export interface CrowdViewReport extends ModeReport {
  readonly mode: CrowdMode;
  readonly asked: number;
  readonly crowd: CrowdCounts | null;
}

/** The 60 s run after warm-up (§4.10's zero-allocation gate): frames the crowd's pool was full, and the hero pool's refusals. */
export interface CrowdAllocations {
  readonly seconds: number;
  /** Frames the lanes asked for the pool's whole capacity or more (a spawn the pool couldn't hold). */
  readonly poolMisses: number;
  readonly heroRefusals: number;
  readonly agents: number;
}

/** The crowd station's whole report (`bench: "crowds"`). */
export interface CrowdStationReport {
  readonly version: number;
  readonly bench: "crowds";
  readonly path: "BenchStations";
  readonly scene: string | null;
  /** Whether the crowd ran (its set and lanes loaded): false, and only the walkers' numbers mean anything. */
  readonly crowdRan: boolean;
  /** Not a world: the sample's city (compare.mjs compares reports of the same world only). */
  readonly world: null;
  /** The street walk's speed, m/s. */
  readonly speed: number;
  /** crowd1000, crowd2500 and crowd5000 at 0780's pose 3; overhead, the plaza from above; walk, the street walk. */
  readonly views: Readonly<Record<string, CrowdViewReport>>;
  /** The 250 agents against the 250 walker entities, at pose 3. */
  readonly ab: { readonly crowd: CrowdViewReport | null; readonly walkers: CrowdViewReport | null };
  readonly allocations: CrowdAllocations | null;
  readonly warmup: number;
  readonly settle: number;
  readonly tier: string;
  /** The tier's crowd density the station divided the densities by. */
  readonly tierDensity: number;
  readonly upscaling: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** One view's crowd counters. */
export class CrowdSamples {
  private n = 0;
  private readonly sim: Float64Array;
  private promotions = 0;
  private demotions = 0;
  private refusals = 0;
  private last: Readonly<CrowdStats> | null = null;

  constructor(capacity: number) {
    this.sim = new Float64Array(capacity);
  }

  /** Start the view: the hero pool's counters are read from here. */
  begin(stats: Readonly<CrowdStats> | null): void {
    this.promotions = stats?.heroes.promotions ?? 0;
    this.demotions = stats?.heroes.demotions ?? 0;
    this.refusals = stats?.heroes.refusals ?? 0;
  }

  /** Add a frame (beyond the capacity its time is dropped; its counters still count). */
  add(stats: Readonly<CrowdStats> | null): void {
    if (!stats) return;
    this.last = stats;
    if (this.n < this.sim.length) this.sim[this.n++] = stats.simMs;
  }

  get count(): number {
    return this.n;
  }

  /** The view's counters, or null when the crowd never ran (sorts its buffer: call once, at the end). */
  report(): CrowdCounts | null {
    const s = this.last;
    if (!s) return null;
    const n = this.n;
    const sorted = this.sim.subarray(0, n).sort();
    const byTier = Array.from(s.byTier);
    return {
      agents: s.agents,
      target: s.target,
      byTier,
      visible: byTier.slice(0, 5).reduce((a, b) => a + b, 0),
      simMs: n ? { p50: round(sorted[Math.max(0, Math.ceil(0.5 * n) - 1)]!), max: round(sorted[n - 1]!) } : { p50: 0, max: 0 },
      promotions: s.heroes.promotions - this.promotions,
      demotions: s.heroes.demotions - this.demotions,
      refusals: s.heroes.refusals - this.refusals,
    };
  }
}
