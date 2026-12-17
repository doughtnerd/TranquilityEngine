import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GameObject } from "../../myco";
import { World } from "../core/World";

// ADR 0786 §3 (D12): positions are double precision, so a node far from the origin still moves evenly. In single
// precision, 4 km out a float steps by 0.49 mm, and a 0.1 m/s walk at 60 Hz (1.67 mm a frame) moves by 3 or 4 steps.

let world: World;
let previous: World | null;
beforeEach(() => {
  previous = World.active;
  world = new World("runtime", {}, { name: "far" });
});
afterEach(() => {
  World.active = previous;
});

const STEP = 0.1 / 60;

describe("positions far from the origin", () => {
  it("a node 4 km out moving 0.1 m/s moves the same amount every frame", () => {
    const node = World._runIn(world, () => GameObject.create("walker"));
    const t = node.transform!;
    World._runIn(world, () => (t.position = [4000, 0, 4000]));
    let last = t.position.x;
    for (let f = 0; f < 600; f++) {
      t.position.x += STEP;
      const x = t.position.x;
      expect(Math.abs(x - last - STEP)).toBeLessThan(1e-9);
      last = x;
    }
    expect(t.position.x).toBeCloseTo(4001, 9);
  });

  it("a child under a parent 4 km out moves evenly in world space", () => {
    const parent = World._runIn(world, () => GameObject.create("block"));
    const child = World._runIn(world, () => GameObject.create("walker", { parent }));
    World._runIn(world, () => (parent.transform!.position = [4000, 0, -4000]));
    let last = child.transform!.localToWorld.value[12];
    for (let f = 0; f < 120; f++) {
      child.transform!.position.x += STEP;
      const x = child.transform!.localToWorld.value[12];
      expect(Math.abs(x - last - STEP)).toBeLessThan(1e-9);
      last = x;
    }
    expect(child.transform!.worldPosition.x).toBeCloseTo(4000.2, 9);
  });
});
