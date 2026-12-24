import { describe, expect, it } from "vitest";
import { totalFrames, type PassPlan } from "../../../samples/nightcity/scripts/bench/coreSchedule";
import { QUIET_FRAMES, SEAM_WINDOW, isShadowPass, passFrames, passTotals, pathFraction, planSeamFrame, quietRun, sideOf, usableFrame } from "../../../samples/nightcity/scripts/bench/seamPlan";

const block = 30;
const frames = passFrames(900, block);
const plan: PassPlan = { cold: 1, pairs: 4, frames, block, settle: 5 };

describe("the seam station's schedule", () => {
  it("lays a pass out as whole paired units of two blocks, from the window's share of the path", () => {
    expect(frames).toBe(240); // 25 % of 900 = 225, rounded up to units of 60
    expect(frames % (2 * block)).toBe(0);
    expect(passFrames(10, 30)).toBe(60); // at least one unit
    expect(pathFraction(0, frames)).toBe(SEAM_WINDOW.from);
    expect(pathFraction(frames - 1, frames)).toBeCloseTo(SEAM_WINDOW.to, 12);
  });

  it("gives each side the same number of blocks and each order equally often over the measured passes", () => {
    const blocks = { 0: 0, 1: 0 };
    const orders = { "01": 0, "10": 0 };
    const unitSides = new Map<number, number[]>();
    for (let f = plan.cold * frames; f < totalFrames(plan); f++) {
      const p = planSeamFrame(f, plan);
      if (p.i % block === 0) blocks[p.slot]++;
      if (p.i % block === 0) unitSides.set(p.unit, [...(unitSides.get(p.unit) ?? []), p.slot]);
    }
    expect(blocks[0]).toBe(blocks[1]);
    for (const sides of unitSides.values()) {
      expect(sides).toHaveLength(2);
      expect(new Set(sides).size).toBe(2); // one block a side in every unit
      orders[sides.join("") as "01" | "10"]++;
    }
    expect(orders["01"]).toBe(orders["10"]);
  });

  it("numbers the units from 0 in the measured part and gives every path frame to both sides over an even number of passes", () => {
    expect(planSeamFrame(0, plan)).toMatchObject({ measured: false, unit: -1, pair: -1, sampled: false });
    expect(planSeamFrame(frames, plan)).toMatchObject({ measured: true, unit: 0, pair: 0 });
    expect(planSeamFrame(totalFrames(plan) - 1, plan).unit).toBe((plan.pairs * frames) / (2 * block) - 1);
    const seen = Array.from({ length: frames }, () => new Set<number>());
    for (let f = plan.cold * frames; f < totalFrames(plan); f++) {
      const p = planSeamFrame(f, plan);
      seen[p.i]!.add(p.slot);
    }
    expect(seen.every((s) => s.size === 2)).toBe(true);
  });

  it("discards the settle frames after every swap and records nothing in a cold pass", () => {
    for (let f = 0; f < frames; f++) expect(planSeamFrame(f, plan).sampled).toBe(false);
    const sampled = Array.from({ length: 2 * block }, (_, i) => planSeamFrame(frames + i, plan).sampled);
    expect(sampled.slice(0, 7)).toEqual([false, false, false, false, false, true, true]);
    expect(sampled.slice(block, block + 6)).toEqual([false, false, false, false, false, true]);
    expect(sampled.filter(Boolean)).toHaveLength(2 * (block - 5));
  });

  it("names the sides", () => {
    expect(sideOf(0)).toBe("off");
    expect(sideOf(1)).toBe("on");
  });
});

describe("the seam station's frame rules", () => {
  it("keeps a frame only when no shader or pipeline was made in it, and counts the quiet run", () => {
    expect(usableFrame({ shadersMade: 0, pipelinesMade: 0 })).toBe(true);
    expect(usableFrame({ shadersMade: 1, pipelinesMade: 0 })).toBe(false);
    expect(usableFrame({ shadersMade: 0, pipelinesMade: 2 })).toBe(false);
    let run = 0;
    for (let i = 0; i < QUIET_FRAMES; i++) run = quietRun(run, 0);
    expect(run).toBe(QUIET_FRAMES);
    expect(quietRun(run, 3)).toBe(0);
  });

  it("sums the shadow passes and all passes of a frame from passMs by name, and says nothing without GPU time", () => {
    expect(isShadowPass("shadowCascades / depth")).toBe(true);
    expect(isShadowPass("virtualShadows0")).toBe(true);
    expect(isShadowPass("main")).toBe(false);
    expect(passTotals({ "shadow generator": 1.25, "cascade update": 0.25, main: 6, post: Number.NaN })).toEqual({ shadow: 1.5, total: 7.5 });
    expect(passTotals({ main: 6 })).toEqual({ shadow: 0, total: 6 });
    const none = passTotals(null);
    expect(Number.isNaN(none.shadow) && Number.isNaN(none.total)).toBe(true);
  });
});
