// ADR 0786 §4.9 (T30): the crowd's Profiler rows: agents by tier, simulation time, heroes and promotions a second.
import { describe, expect, it } from "vitest";
import type { CrowdStats } from "./api";
import { CrowdProfiler } from "./profiler";

describe("the crowd's Profiler rows (ADR 0786 §4.9)", () => {
  it("shows agents per tier, the simulation's time, heroes, and promotions a second between reads", () => {
    const heroes = { inUse: 3, promotions: 10, demotions: 7, refusals: 2 };
    const stats: CrowdStats = { agents: 120, target: 150, byTier: Uint32Array.from([3, 40, 50, 20, 7, 0]), simMs: 0.4567, heroes };
    const p = new CrowdProfiler();
    const first = p.rows(stats, 1000);
    expect(first).toEqual([
      { label: "agents", value: "120", detail: "150 wanted" },
      { label: "tier 0 heroes", value: "3" },
      { label: "tier 1 skinned", value: "40" },
      { label: "tier 2 skinned far", value: "50" },
      { label: "tier 3 vertex-animated", value: "20" },
      { label: "tier 4 impostor", value: "7" },
      { label: "tier - not drawn", value: "0" },
      { label: "simulation", value: "0.46 ms" },
      { label: "heroes", value: "3", detail: "2 refused" },
      { label: "promotions", value: "0.0 /s" },
    ]);
    heroes.promotions = 16;
    expect(p.rows(stats, 3000).at(-1)).toEqual({ label: "promotions", value: "3.0 /s" });
  });
});
