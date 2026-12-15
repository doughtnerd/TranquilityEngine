// ADR 0663: the per-World buffer of water footprints; ADR 0758: a WaterDisturber's tuning of them.
import { describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { enableWaterDisturbances, pushWaterFootprint, takeWaterFootprints, tuneWaterFootprint, waterDisturbancesEnabled, type WaterFootprint } from "./disturbances";

function footprint(key: object, x: number): WaterFootprint {
  return { key, x, z: 0, hx: 1, hz: 0, halfLength: 1, halfWidth: 1, depth: 0.5, profile: "round", vx: 0, vy: 0, vz: 0, strength: 1, foam: 0.5 };
}

describe("water disturbances (ADR 0663)", () => {
  it("drops pushes until the water turns the buffer on", () => {
    const world = new World();
    const key = {};
    pushWaterFootprint(world, footprint(key, 1));
    expect(waterDisturbancesEnabled(world)).toBe(false);
    expect(takeWaterFootprints(world)).toEqual([]);
    enableWaterDisturbances(world);
    expect(waterDisturbancesEnabled(world)).toBe(true);
    expect(takeWaterFootprints(world)).toEqual([]);
    pushWaterFootprint(world, footprint(key, 2));
    expect(takeWaterFootprints(world).map((f) => f.x)).toEqual([2]);
  });

  it("keeps one footprint per key a frame, the last pushed, and clears on take", () => {
    const world = new World();
    enableWaterDisturbances(world);
    const a = {}, b = {};
    pushWaterFootprint(world, footprint(a, 1));
    pushWaterFootprint(world, footprint(b, 5));
    pushWaterFootprint(world, footprint(a, 2));
    const frame = takeWaterFootprints(world);
    expect(frame.map((f) => [f.key, f.x])).toEqual([[a, 2], [b, 5]]);
    expect(takeWaterFootprints(world)).toEqual([]);
    pushWaterFootprint(world, footprint(a, 3));
    expect(takeWaterFootprints(world).map((f) => f.x)).toEqual([3]);
  });

  it("copies each push, so a caller may reuse one object", () => {
    const world = new World();
    enableWaterDisturbances(world);
    const f = footprint({}, 1);
    pushWaterFootprint(world, f);
    f.key = {};
    f.x = 7;
    pushWaterFootprint(world, f);
    f.x = 9;
    expect(takeWaterFootprints(world).map((g) => g.x)).toEqual([1, 7]);
  });

  it("keeps Worlds apart", () => {
    const one = new World(), two = new World();
    enableWaterDisturbances(one);
    pushWaterFootprint(one, footprint({}, 1));
    pushWaterFootprint(two, footprint({}, 2));
    expect(takeWaterFootprints(two)).toEqual([]);
    expect(takeWaterFootprints(one)).toHaveLength(1);
  });
});

describe("a WaterDisturber's tuning (ADR 0758)", () => {
  const tuning = { strength: 0.6, radius: 3, depth: 2, foam: 0.3 };

  it("caps the depth worked out instead of replacing it: a point 1 cm under presses 1 cm, not the tuned 2 m", () => {
    const f = { ...footprint({}, 0), depth: 0.01 };
    expect(tuneWaterFootprint(f, tuning)).toBe(true);
    expect(f.depth).toBeLessThanOrEqual(0.01);
    expect([f.halfLength, f.halfWidth, f.profile, f.strength, f.foam]).toEqual([3, 3, "round", 0.6, 0.3]);
    const deep = { ...footprint({}, 0), depth: 5 };
    tuneWaterFootprint(deep, tuning);
    expect(deep.depth).toBe(2);
  });

  it("keeps the depth continuous as a point passes through the surface", () => {
    let last = 0;
    for (let sub = 0; sub <= 3; sub += 0.001) {
      const f = { ...footprint({}, 0), depth: sub };
      tuneWaterFootprint(f, tuning);
      expect(f.depth).toBeLessThanOrEqual(sub + 1e-12);
      expect(Math.abs(f.depth - last)).toBeLessThanOrEqual(0.001 + 1e-9);
      last = f.depth;
    }
  });

  it("leaves the depth alone without a depth, and opts out at strength 0", () => {
    const f = { ...footprint({}, 0), depth: 0.7 };
    tuneWaterFootprint(f, { ...tuning, depth: 0, radius: 0 });
    expect([f.depth, f.halfLength]).toEqual([0.7, 1]);
    expect(tuneWaterFootprint(footprint({}, 0), { ...tuning, strength: 0 })).toBe(false);
  });
});
