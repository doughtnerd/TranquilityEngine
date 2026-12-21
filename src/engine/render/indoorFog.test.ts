// ADR 0814: indoor fog zones. How far into a zone a point is, what share of the fog that leaves, and the World's zones together.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, GameObject, IndoorFog, SceneManager, Vector3 } from "../index";
import { indoorFogScale, indoorFogShare, indoorFogWeight } from "./indoorFog";

/** A node's world matrix (column by column): scale, a turn about y, then a move. */
function matrix(position: [number, number, number], scale: [number, number, number] = [1, 1, 1], turn = 0): number[] {
  const c = Math.cos(turn), s = Math.sin(turn);
  return [c * scale[0], 0, -s * scale[0], 0, 0, scale[1], 0, 0, s * scale[2], 0, c * scale[2], 0, ...position, 1];
}

describe("an indoor fog zone's weight", () => {
  it("is 1 inside the box and on its faces, 0 outside", () => {
    const m = matrix([10, 2, 0]);
    const at = (x: number, y: number, z: number) => indoorFogWeight(m, 0, 4, 2, 6, 0, x, y, z);
    expect(at(10, 2, 0)).toBe(1);
    expect(at(12, 3, 3)).toBe(1); // a corner
    expect(at(12.01, 2, 0)).toBe(0);
    expect(at(10, 3.01, 0)).toBe(0);
    expect(at(10, 2, -3.01)).toBe(0);
  });

  it("is shaped by the node: its scale stretches the box and its rotation turns it", () => {
    // 2 × 2 × 2 scaled to 12 × 2 × 4, then turned a quarter about y: the long side lies along z.
    const m = matrix([0, 0, 0], [6, 1, 2], Math.PI / 2);
    const at = (x: number, z: number) => indoorFogWeight(m, 0, 2, 2, 2, 0, x, 0, z);
    expect(at(0, 5.9)).toBe(1);
    expect(at(0, -5.9)).toBe(1);
    expect(at(5.9, 0)).toBe(0);
    expect(at(1.9, 0)).toBe(1);
    expect(at(2.1, 0)).toBe(0);
  });

  it("rises over the blend distance, measured in metres from the nearest face inward", () => {
    const m = matrix([0, 0, 0], [5, 1, 1]); // 10 m long in x
    const at = (x: number) => indoorFogWeight(m, 0, 2, 20, 20, 2, x, 0, 0);
    expect(at(5)).toBe(0);
    expect(at(4.5)).toBeCloseTo(0.25, 9);
    expect(at(4)).toBeCloseTo(0.5, 9);
    expect(at(3)).toBe(1);
    expect(at(0)).toBe(1);
    expect(at(-4)).toBeCloseTo(0.5, 9);
  });

  it("is 0 for a box with no size or a node squashed flat", () => {
    expect(indoorFogWeight(matrix([0, 0, 0], [1, 0, 1]), 0, 2, 2, 2, 0, 0, 0, 0)).toBe(0);
    expect(indoorFogWeight(matrix([0, 0, 0]), 0, 2, 2, -1, 0, 0, 0, 0.1)).toBe(0);
  });

  it("leaves the factor's share of the fog fully in, all of it outside", () => {
    expect(indoorFogShare(0, 0.05)).toBe(1);
    expect(indoorFogShare(1, 0.05)).toBeCloseTo(0.05, 12);
    expect(indoorFogShare(0.5, 0.2)).toBeCloseTo(0.6, 12);
    expect(indoorFogShare(1, -1)).toBe(0);
    expect(indoorFogShare(1, 3)).toBe(1);
  });
});

describe("a World's indoor fog zones", () => {
  let engine: Engine;
  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
  });
  afterEach(() => engine.dispose());

  it("leave a camera the least any enabled zone it is in leaves it", () => {
    const zone = (name: string, x: number, factor: number) => {
      const node = GameObject.create(name);
      node.transform!.position = [x, 0, 0];
      return node.addBehavior(IndoorFog, { size: new Vector3(10, 4, 10), factor });
    };
    const hall = zone("hall", 0, 0.5);
    const cellar = zone("cellar", 3, 0.1); // overlaps the hall from x = −2 to 5
    engine.step(1 / 60);
    const world = World.require();
    expect(indoorFogScale(world, 40, 0, 0)).toBe(1);
    expect(indoorFogScale(world, -4, 0, 0)).toBe(0.5);
    expect(indoorFogScale(world, 0, 0, 0)).toBeCloseTo(0.1, 12);
    expect(indoorFogScale(world, 7, 0, 0)).toBeCloseTo(0.1, 12);
    cellar.enabled = false;
    expect(indoorFogScale(world, 0, 0, 0)).toBe(0.5);
    hall.node.setActive(false);
    expect(indoorFogScale(world, 0, 0, 0)).toBe(1);
  });
});
