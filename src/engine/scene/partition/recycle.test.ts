// ADR 0786 wave 4 (T35): opt-in recycling of prefab instances. A cell's actor group that is one prefab instance with
// `Streaming.recycle` on is parked when its cell deactivates and taken back by the next cell that needs the same prefab
// and overrides: no new nodes or components, its fields and child poses reset, onDisable and onEnable run, start doesn't.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GameBehavior, GameObject, Vector3, behavior, field } from "../../index";
import { World } from "../../core/World";
import { Assets } from "../Assets";
import type { NodeEntry } from "../SceneLoader";
import type { LoadedCell } from "./cellLoader";
import type { CellActorGroup } from "./cellSections";
import { WorldCellActors } from "./cellActors";
import { cellKey } from "./grid";
import { InstanceRecycler } from "./recycle";
import { allocationsIn } from "../../tests/allocationProfile";

const calls: string[] = [];
let made = 0;

@behavior("test.recycle.Vendor")
class Vendor extends GameBehavior {
  @field(Number) stock = 5;
  @field(String) mood = "calm";
  @field(Vector3) home = new Vector3(0, 0, 0);
  @field([String]) sold: string[] = [];
  constructor() {
    super();
    made++;
  }
  awake(): void {
    calls.push("awake");
  }
  start(): void {
    calls.push("start");
  }
  onEnable(): void {
    calls.push("enable");
  }
  onDisable(): void {
    calls.push("disable");
  }
  onDestroy(): void {
    calls.push("destroy");
  }
}

const vendorPrefab = (recycle: boolean) => ({
  format: "myco.scene@6",
  nodes: [
    { id: "root", name: "Vendor", components: [{ type: "engine.Transform", data: {} }, { type: "test.recycle.Vendor", data: { stock: 5 } }, { type: "engine.Streaming", data: { mode: "actor", recycle } }] },
    { id: "cart", name: "Cart", parent: "root", components: [{ type: "engine.Transform", data: { position: [1, 0, 0] } }] },
  ],
});

/** A group of one instance of `prefab` at `position`, with `overrides` besides its pose. */
const instance = (id: string, prefab: string, position: number[], overrides: NodeEntry["overrides"] = []): CellActorGroup => ({
  layer: 0,
  count: 2,
  bounds: [0, 0, 0, 1, 1, 1],
  nodes: [{ id, prefab, overrides: [...overrides, { component: "engine.Transform", field: "position", value: position }, { component: "engine.Transform", field: "rotation", value: [0, 0, 0, 1] }, { component: "engine.Transform", field: "scale", value: [1, 1, 1] }] }],
});

function cell(x: number, groups: CellActorGroup[]): LoadedCell {
  return {
    key: cellKey(0, x, 0, 1),
    index: x,
    header: { key: `0,${x},0`, origin: [x * 128, 0, 0], counts: { draws: 0, lodGroups: 0, colliders: 0, shapes: 0, actors: groups.length }, assets: [], sections: [] },
    bytes: new Uint8Array(0),
    json: { shapes: null, statics: null, lodGroups: null, actors: { format: "myco.scene@6", groups } },
    draws: null,
    colliders: null,
  };
}

let world: World;
let previous: World | null;
const source = Assets.fromObject({ "prefabs/vendor.prefab.json": vendorPrefab(true), "prefabs/plain.prefab.json": vendorPrefab(false) });

beforeEach(() => {
  previous = World.active;
  world = new World("runtime", {}, { name: "recycle" });
  World.active = world;
  Assets.addSource(source);
  calls.length = 0;
  made = 0;
});

afterEach(() => {
  Assets.removeSource(source);
  World.active = previous;
});

const vendorOf = (scene: GameObject): GameObject[] => scene.children.filter((n) => n.name === "Vendor");

describe("recycling prefab instances (ADR 0786 wave 4, T35)", () => {
  it("parks an opted-in instance when its cell goes and gives it, reset, to the next cell that needs it", () => {
    const scene = GameObject.create("city");
    const recycler = new InstanceRecycler();
    const actors = new WorldCellActors(world, "scenes/city.scene.json", scene, recycler);
    const a = cell(0, [instance("v-a", "prefabs/vendor.prefab.json", [10, 0, 20])]);
    const b = cell(1, [instance("v-b", "prefabs/vendor.prefab.json", [140, 0, 30])]);
    actors.spawn(a, 0);
    world.step(1 / 60);
    const first = vendorOf(scene)[0]!;
    expect(first.id).toBe("v-a");
    const v = first.getBehavior(Vendor)!;
    // Play changes it: fields, a child's pose and active flag.
    v.stock = 1;
    v.mood = "angry";
    v.home.set(9, 9, 9);
    v.sold.push("noodles");
    const cart = first.children[0]!;
    cart.transform!.position.set(5, 5, 5);
    cart.setActive(false);
    expect(made).toBe(1);
    expect(calls).toEqual(["awake", "enable", "start"]);
    calls.length = 0;

    actors.destroy(a.key, 0);
    world.step(1 / 60);
    expect(first.isValid).toBe(true);
    expect(first.active).toBe(false);
    expect(calls).toEqual(["disable"]);
    calls.length = 0;

    actors.spawn(b, 0);
    world.step(1 / 60);
    const second = vendorOf(scene);
    expect(second).toHaveLength(1);
    expect(second[0]).toBe(first);
    expect(first.id).toBe("v-b");
    expect(first.active).toBe(true);
    const p = first.transform!.position;
    expect([p.x, p.y, p.z]).toEqual([140, 0, 30]);
    expect(v.stock).toBe(5);
    expect(v.mood).toBe("calm");
    expect([v.home.x, v.home.y, v.home.z]).toEqual([0, 0, 0]);
    expect(v.sold).toEqual([]);
    const c = cart.transform!.position;
    expect([c.x, c.y, c.z]).toEqual([1, 0, 0]);
    expect(cart.active).toBe(true);
    // No new component, no awake or start: only onEnable.
    expect(made).toBe(1);
    expect(calls).toEqual(["enable"]);
    expect(recycler.stats).toMatchObject({ made: 1, parked: 1, reused: 1, refused: 0, pooled: 0 });
  });

  it("destroys instances that didn't opt in, and doesn't hand an instance to a group with other overrides", () => {
    const scene = GameObject.create("city");
    const recycler = new InstanceRecycler();
    const actors = new WorldCellActors(world, "scenes/city.scene.json", scene, recycler);
    actors.spawn(cell(0, [instance("p", "prefabs/plain.prefab.json", [0, 0, 0])]), 0);
    actors.destroy(cellKey(0, 0, 0, 1), 0);
    world.step(1 / 60);
    expect(calls).toContain("destroy");
    expect(vendorOf(scene)).toHaveLength(0);

    actors.spawn(cell(1, [instance("v", "prefabs/vendor.prefab.json", [0, 0, 0])]), 0);
    actors.destroy(cellKey(0, 1, 0, 1), 0);
    world.step(1 / 60);
    expect(recycler.stats.pooled).toBe(1);
    const sold = { component: "test.recycle.Vendor", field: "stock", value: 9 };
    actors.spawn(cell(2, [instance("w", "prefabs/vendor.prefab.json", [0, 0, 0], [sold])]), 0);
    world.step(1 / 60);
    expect(recycler.stats.reused).toBe(0);
    expect(vendorOf(scene)).toHaveLength(2); // the parked one and a new one
    expect(made).toBe(3);
  });

  it("keeps at most perPrefab instances a key: past it the instance is destroyed", () => {
    const scene = GameObject.create("city");
    const recycler = new InstanceRecycler(1);
    const actors = new WorldCellActors(world, "scenes/city.scene.json", scene, recycler);
    const c = cell(0, [instance("v1", "prefabs/vendor.prefab.json", [0, 0, 0]), instance("v2", "prefabs/vendor.prefab.json", [4, 0, 0])]);
    actors.spawn(c, 0);
    actors.spawn(c, 1);
    world.step(1 / 60);
    actors.destroy(c.key, 1);
    actors.destroy(c.key, 0);
    world.step(1 / 60);
    expect(recycler.stats).toMatchObject({ parked: 1, refused: 1, pooled: 1 });
    expect(vendorOf(scene)).toHaveLength(1);
    recycler.clear();
    world.step(1 / 60);
    expect(vendorOf(scene)).toHaveLength(0);
  });

  it("makes nothing in a steady churn: cells coming and going reuse the same nodes and components", () => {
    const scene = GameObject.create("city");
    const recycler = new InstanceRecycler();
    const actors = new WorldCellActors(world, "scenes/city.scene.json", scene, recycler);
    const cells = [0, 1, 2, 3].map((x) => cell(x, [instance(`v${x}`, "prefabs/vendor.prefab.json", [x * 128, 0, 0])]));
    // Two cells active at once, sliding along: after the first two, every spawn is a reuse.
    actors.spawn(cells[0]!, 0);
    actors.spawn(cells[1]!, 0);
    world.step(1 / 60);
    const nodes = () => scene.children.length;
    for (let k = 2; k < 200; k++) {
      actors.destroy(cells[(k - 2) % 4]!.key, 0);
      actors.spawn(cells[k % 4]!, 0);
      world.step(1 / 60);
      expect(nodes()).toBe(2);
    }
    expect(made).toBe(2);
    expect(recycler.stats.reused).toBe(198);
  });

  it("allocates nothing itself in a steady churn (best of five sampled runs)", async () => {
    const scene = GameObject.create("city");
    const recycler = new InstanceRecycler();
    const actors = new WorldCellActors(world, "scenes/city.scene.json", scene, recycler);
    const cells = [0, 1, 2, 3].map((x) => cell(x, [instance(`v${x}`, "prefabs/vendor.prefab.json", [x * 128, 0, 0])]));
    actors.spawn(cells[0]!, 0);
    actors.spawn(cells[1]!, 0);
    let k = 2;
    const lap = () => {
      actors.destroy(cells[(k - 2) % 4]!.key, 0);
      actors.spawn(cells[k % 4]!, 0);
      k++;
    };
    for (let i = 0; i < 200; i++) lap();
    const runs: number[] = [];
    for (let r = 0; r < 5; r++) {
      const sampled = await allocationsIn(/recycle\.ts/, () => {
        for (let i = 0; i < 500; i++) lap();
      });
      runs.push(sampled.reduce((n, [, bytes]) => n + bytes, 0));
    }
    expect(made).toBe(2);
    expect(Math.min(...runs)).toBe(0);
  });
});
