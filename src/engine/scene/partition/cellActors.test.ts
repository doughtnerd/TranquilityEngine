// ADR 0786 §1.5 step 4 (T15): a cell's actor groups are instantiated in the World (awake now, start at the next step)
// at the world pose their fragment holds, and destroyed with their lifecycle.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GameBehavior, GameObject, behavior } from "../../index";
import { World } from "../../core/World";
import type { LoadedCell } from "./cellLoader";
import type { CellActorGroup } from "./cellSections";
import { WorldCellActors } from "./cellActors";
import { cellKey } from "./grid";

const calls: string[] = [];

@behavior("test.partition.Guard")
class Guard extends GameBehavior {
  awake(): void {
    calls.push(`awake ${this.node.name}`);
  }
  start(): void {
    calls.push(`start ${this.node.name}`);
  }
  onDestroy(): void {
    calls.push(`destroy ${this.node.name}`);
  }
}

const K = cellKey(0, 1, 0, 1);

function cell(groups: CellActorGroup[]): LoadedCell {
  return {
    key: K,
    index: 0,
    header: { key: "0,1,1", origin: [128, 0, 128], counts: { draws: 0, lodGroups: 0, colliders: 0, shapes: 0, actors: groups.length }, assets: [], sections: [] },
    bytes: new Uint8Array(0),
    json: { shapes: null, statics: null, lodGroups: null, actors: { format: "myco.scene@6", groups } },
    draws: null,
    colliders: null,
  };
}

let world: World;
let previous: World | null;

beforeEach(() => {
  previous = World.active;
  world = new World("runtime", {}, { name: "partition" });
  World.active = world;
  calls.length = 0;
});

afterEach(() => {
  World.active = previous;
});

describe("cell actors in a World (ADR 0786 §1.5, T15)", () => {
  it("instantiates a group under the scene's node at its world pose, starts it next step, destroys it", () => {
    const scene = GameObject.create("city");
    const actors = new WorldCellActors(world, "scenes/city.scene.json", scene);
    const c = cell([
      {
        layer: 0,
        count: 2,
        bounds: [0, 0, 0, 1, 1, 1],
        nodes: [
          { id: "door", name: "Door", components: [{ type: "engine.Transform", data: { position: [140, 2, 150] } }, { type: "test.partition.Guard", data: {} }] },
          { id: "hinge", name: "Hinge", parent: "door", components: [{ type: "engine.Transform", data: { position: [1, 0, 0] } }, { type: "test.partition.Guard", data: {} }] },
        ],
      },
      { layer: 0, count: 1, bounds: [0, 0, 0, 1, 1, 1], nodes: [{ id: "cart", name: "Cart", components: [{ type: "test.partition.Guard", data: {} }] }] },
    ]);
    actors.spawn(c, 0);
    expect(calls).toEqual(["awake Door", "awake Hinge"]);
    const door = scene.children.find((n) => n.name === "Door")!;
    const p = door.transform!.position;
    expect([p.x, p.y, p.z]).toEqual([140, 2, 150]);
    expect(door.children[0]!.name).toBe("Hinge");
    world.step(1 / 60);
    expect(calls).toEqual(["awake Door", "awake Hinge", "start Door", "start Hinge"]);
    actors.spawn(c, 1);
    calls.length = 0;
    actors.destroy(K, 0);
    world.step(1 / 60);
    expect(calls).toContain("destroy Door");
    expect(calls).toContain("destroy Hinge");
    expect(calls).not.toContain("destroy Cart");
    expect(scene.children.map((n) => n.name)).toEqual(["Cart"]);
    actors.destroy(K, 0); // again: nothing
    expect(() => actors.spawn(c, 5)).toThrow(/no actor group 5/);
  });
});
