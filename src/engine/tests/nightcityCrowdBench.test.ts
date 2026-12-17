// The night-city crowd station's samples (ADR 0786 §4.10, samples/nightcity/scripts/bench/crowdReport.ts): a view's
// agents by tier at its end, the simulation's time over its frames, and the hero pool's traffic during the view alone.
import { describe, expect, it } from "vitest";
import type { CrowdHeroStats, CrowdStats } from "../../myco";
import { AGENTS_AT_DENSITY_1, CrowdSamples, densityFor } from "../../../samples/nightcity/scripts/bench/crowdReport";

/** A crowd's stats as the crowd keeps them: one record, written in place each frame. */
const stats = (): CrowdStats & { heroes: CrowdHeroStats } => ({ agents: 0, target: 0, byTier: new Uint32Array(6), simMs: 0, heroes: { inUse: 0, promotions: 0, demotions: 0, refusals: 0 } });

describe("crowd station samples", () => {
  it("reports the agents at the view's end, its simulation times, and only the view's hero traffic", () => {
    const s = stats();
    s.heroes.promotions = 10;
    s.heroes.demotions = 9;
    s.heroes.refusals = 1;
    const view = new CrowdSamples(3);
    view.begin(s);
    for (const ms of [0.5, 2, 1, 4]) {
      s.simMs = ms;
      s.heroes.promotions++;
      view.add(s);
    }
    s.agents = s.target = 1000;
    s.byTier.set([2, 30, 300, 400, 200, 68]);
    s.heroes.demotions += 2;
    const r = view.report()!;
    expect(view.count).toBe(3); // the fourth frame's time is past the capacity
    expect(r).toEqual({ agents: 1000, target: 1000, byTier: [2, 30, 300, 400, 200, 68], visible: 932, simMs: { p50: 1, max: 2 }, promotions: 4, demotions: 2, refusals: 0 });
  });

  it("reports nothing for a crowd that never ran, and asks the lanes' density for a count under any tier", () => {
    const view = new CrowdSamples(4);
    view.begin(null);
    view.add(null);
    expect(view.report()).toBeNull();
    expect(densityFor(5000, 1)).toBe(5000 / AGENTS_AT_DENSITY_1);
    expect(densityFor(1000, 1.5) * 1.5 * AGENTS_AT_DENSITY_1).toBeCloseTo(1000, 9);
  });
});
