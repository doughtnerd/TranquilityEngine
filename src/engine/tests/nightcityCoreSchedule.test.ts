import { describe, expect, it } from "vitest";
import { armOf, planFrame, totalFrames, type PassPlan } from "../../../samples/nightcity/scripts/bench/coreSchedule";
import { readBenchFlags } from "../../../samples/nightcity/scripts/bench/benchFlags";

const plan: PassPlan = { cold: 1, pairs: 4, frames: 120, block: 30, settle: 5 };

describe("the core station's cold passes", () => {
  it("are read from `cold=`, one by default, and 0 turns them off", () => {
    expect(readBenchFlags("?bench=path&station=core")?.cold).toBe(1);
    expect(readBenchFlags("?bench=path&station=core&cold=3")?.cold).toBe(3);
    expect(readBenchFlags("?bench=path&station=core&cold=0")?.cold).toBe(0);
  });
});

describe("the core station's schedule", () => {
  it("counts the cold passes in the run's frames", () => {
    expect(totalFrames(plan)).toBe(600);
    expect(totalFrames({ ...plan, cold: 0 })).toBe(480);
  });

  it("samples nothing in a cold pass and numbers the measured passes from 0", () => {
    for (let f = 0; f < plan.frames; f++) expect(planFrame(f, plan)).toMatchObject({ measured: false, pair: -1, sampled: false });
    expect(planFrame(plan.frames, plan)).toMatchObject({ measured: true, pair: 0, i: 0 });
    expect(planFrame(totalFrames(plan) - 1, plan)).toMatchObject({ measured: true, pair: 3, i: plan.frames - 1 });
  });

  it("starts measured pass 0 on ts and alternates the starting arm from pass to pass, whatever the cold count", () => {
    for (const cold of [0, 1, 2, 3]) {
      const p = { ...plan, cold };
      for (let k = 0; k < p.pairs; k++) expect(planFrame((cold + k) * p.frames, p).slot).toBe(k % 2 === 0 ? 0 : 1);
    }
  });

  it("runs a cold pass with the arm order the measured pass after it would have", () => {
    // The last cold pass starts on core (the odd pass before pass 0), so it ends on the arm pass 0 starts on.
    expect(planFrame((plan.cold - 1) * plan.frames, plan).slot).toBe(1);
    const sameAsMeasured = (cold: number) => Array.from({ length: plan.frames }, (_, i) => planFrame(cold * plan.frames + i, { ...plan, cold }).slot);
    expect(sameAsMeasured(1)).toEqual(Array.from({ length: plan.frames }, (_, i) => armOf(i, 0, plan.block)));
  });

  it("gives each arm every path frame over an even number of measured passes, in any cold count", () => {
    for (const cold of [0, 1, 2]) {
      const p = { ...plan, cold };
      const seen = Array.from({ length: p.frames }, () => new Set<number>());
      for (let f = cold * p.frames; f < totalFrames(p); f++) {
        const s = planFrame(f, p);
        seen[s.i]!.add(s.slot);
      }
      expect(seen.every((s) => s.size === 2)).toBe(true);
    }
  });

  it("drops the settle frames after every swap of a measured pass", () => {
    const sampled = Array.from({ length: plan.frames }, (_, i) => planFrame(plan.frames + i, plan).sampled);
    expect(sampled.slice(0, 10)).toEqual([false, false, false, false, false, true, true, true, true, true]);
    expect(sampled.slice(30, 36)).toEqual([false, false, false, false, false, true]);
  });
});
