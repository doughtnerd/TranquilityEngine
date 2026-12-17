/**
 * The crowd's Profiler rows (ADR 0786 §4.9, T30): agents per tier, the simulation's time, heroes in use and
 * promotions a second. Read at the Profiler panel's rate (the Play Stats table), not each frame, so making rows may
 * allocate. The GPU rows (palette, cull and draw ms) come from the crowd draws (T19) when they land. Internal to the
 * crowds plugin.
 */
import type { CrowdStats } from "./api";

/** One Profiler row, as Play Stats tables take them. */
export interface CrowdProfilerRow {
  readonly label: string;
  readonly value: string;
  readonly detail?: string;
}

const TIER_NAMES = ["heroes", "skinned", "skinned far", "vertex-animated", "impostor", "not drawn"] as const;

/** Rows for one crowd; keeps the last reading to give promotions a second. */
export class CrowdProfiler {
  private lastPromotions = -1;
  private lastAt = 0;
  private rate = 0;

  /** The rows for `stats` read at `nowMs` (the rate is over the time since the previous read). */
  rows(stats: Readonly<CrowdStats>, nowMs: number): CrowdProfilerRow[] {
    const promotions = stats.heroes.promotions;
    if (this.lastPromotions >= 0 && nowMs > this.lastAt) this.rate = ((promotions - this.lastPromotions) * 1000) / (nowMs - this.lastAt);
    this.lastPromotions = promotions;
    this.lastAt = nowMs;
    return [
      { label: "agents", value: String(stats.agents), detail: `${stats.target} wanted` },
      ...TIER_NAMES.map((name, t) => ({ label: `tier ${t < 5 ? t : "-"} ${name}`, value: String(stats.byTier[t] ?? 0) })),
      { label: "simulation", value: `${stats.simMs.toFixed(2)} ms` },
      { label: "heroes", value: String(stats.heroes.inUse), detail: `${stats.heroes.refusals} refused` },
      { label: "promotions", value: `${this.rate.toFixed(1)} /s` },
    ];
  }
}
