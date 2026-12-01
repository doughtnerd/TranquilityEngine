// ADR 0657: the per-World buffer of water footprints.
import { describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { enableWaterDisturbances, pushWaterFootprint, takeWaterFootprints, waterDisturbancesEnabled, type WaterFootprint } from "./disturbances";

function footprint(key: object, x: number): WaterFootprint {
  return { key, x, z: 0, hx: 1, hz: 0, halfLength: 1, halfWidth: 1, depth: 0.5, profile: "round", vx: 0, vy: 0, vz: 0, strength: 1, foam: 0.5 };
}

describe("water disturbances (ADR 0657)", () => {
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
