// ADR 0683: data components hold references to nodes and their components, as the node's slot and generation.
import { describe, expect, it } from "vitest";
import { GameBehavior, GameObject, Transform, behavior, defineComponent, i32, list, ref, type Columns } from "../index";
import { World } from "../core/World";
import { instantiateFile } from "../scene/SceneLoader";
import { scene } from "../scene/sceneBuilder";

@behavior("test.refs.Hud")
class Hud extends GameBehavior {
  shown = 0;
}

@behavior("test.refs.Other")
class Other extends GameBehavior {}

const Links = defineComponent("test.refs.Links", { player: i32, hud: ref(Hud), camera: ref(GameObject), crew: list(ref(GameObject), 3) });

function destroy(node: GameObject): void {
  GameObject.destroy(node);
  node.world.applyDestroys();
}

function make(world: World, name: string): GameObject {
  return World._runIn(world, () => GameObject.create(name));
}

describe("ref fields (ADR 0683)", () => {
  it("read back the node, or its component, typed; null when unset", () => {
    const world = new World();
    const owner = make(world, "owner");
    const hudNode = make(world, "hud");
    const hud = hudNode.addBehavior(Hud);
    const cam = make(world, "cam");
    const links = owner.addData(Links, { player: 1, hud, camera: cam });
    expect(links.hud).toBe(hud);
    expect(links.camera).toBe(cam);
    links.hud!.shown = 3; // typed as Hud | null
    expect(hud.shown).toBe(3);
    const empty = make(world, "empty").addData(Links);
    expect(empty.hud).toBeNull();
    expect(empty.camera).toBeNull();
  });

  it("take a node for a component ref and read its component, attached or on a component node", () => {
    const world = new World();
    const holder = make(world, "holder");
    const hudNode = make(world, "hud");
    const links = holder.addData(Links);
    const untyped = links as { hud: unknown }; // the property is typed Hud | null; a node is taken all the same
    untyped.hud = hudNode; // no Hud yet
    expect(links.hud).toBeNull();
    const hud = hudNode.addBehavior(Hud);
    expect(links.hud).toBe(hud);
    const outer = make(world, "outer");
    const child = World._runIn(world, () => outer.addChildBehavior(Hud)); // on a component node (ADR 0009)
    untyped.hud = outer;
    expect(links.hud).toBe(child);
  });

  it("read null once the node is destroyed, even after its slot is reused", () => {
    const world = new World();
    const holder = make(world, "holder");
    const target = make(world, "target");
    const links = holder.addData(Links, { camera: target });
    const slot = target.entity;
    destroy(target);
    expect(links.camera).toBeNull();
    let reused: GameObject | null = null;
    for (let i = 0; i < 64 && !reused; i++) {
      const n = make(world, `n${i}`);
      if (n.entity === slot) reused = n;
    }
    expect(reused).not.toBeNull();
    expect(links.camera).toBeNull();
  });

  it("bump the change version only when the reference changes", () => {
    const world = new World();
    const holder = make(world, "holder");
    const a = make(world, "a");
    const b = make(world, "b");
    const links = holder.addData(Links, { camera: a });
    const store = world._dataStore(Links);
    const v = store.changeVersion(holder.entity);
    links.camera = a;
    expect(store.changeVersion(holder.entity)).toBe(v);
    links.camera = b;
    expect(store.changeVersion(holder.entity)).not.toBe(v);
  });

  it("refuse a node from another World, and anything that isn't a node or component", () => {
    const one = new World();
    const two = new World();
    const links = make(one, "holder").addData(Links);
    expect(() => (links.camera = make(two, "far"))).toThrow(/another World/);
    expect(() => ((links as { camera: unknown }).camera = 5)).toThrow(TypeError);
  });

  it("hold lists of references", () => {
    const world = new World();
    const ship = make(world, "ship");
    const crew = [make(world, "anne"), make(world, "mary")];
    const links = ship.addData(Links, { crew });
    expect([...links.crew]).toEqual(crew);
    links.crew.push(ship);
    expect(links.crew[2]).toBe(ship);
    destroy(crew[0]!);
    expect(links.crew[0]).toBeNull();
  });

  it("show as { $node } in plain JSON (scene id, or #slot:generation) and write back from it", () => {
    const world = new World();
    const holder = make(world, "holder");
    const target = make(world, "target");
    world.ids[target.entity] = "the-target";
    const links = holder.addData(Links, { camera: target });
    expect(JSON.parse(JSON.stringify(links)).camera).toEqual({ $node: "the-target" });
    const store = world._dataStore(Links);
    const other = make(world, "other");
    store.writeField(holder.entity, "camera", { $node: `#${other.entity}:${other.generation}` });
    expect(links.camera).toBe(other);
    store.writeField(holder.entity, "camera", { $node: "the-target" });
    expect(links.camera).toBe(target);
    store.writeField(holder.entity, "camera", null);
    expect(links.camera).toBeNull();
  });

  it("give columns of slots and generations", () => {
    const world = new World();
    const holder = make(world, "holder");
    const target = make(world, "target");
    holder.addData(Links, { camera: target });
    const cols = world._dataStore(Links).columns() as unknown as Columns<typeof Links.schema>;
    expect(cols["camera.$slot"][holder.entity]).toBe(target.entity);
    expect(cols["camera.$generation"][holder.entity]).toBe(target.generation);
    expect(cols["camera.$slot"]).toBeInstanceOf(Uint32Array);
  });

  it("type a query's rows: a ref reads as the node or the component, or null", () => {
    // Type-level: `links.hud` is Hud | null, `links.camera` GameObject | null.
    const world = new World();
    const links = make(world, "h").addData(Links);
    const hud: Hud | null = links.hud;
    const cam: GameObject | null = links.camera;
    // @ts-expect-error a Hud ref doesn't take an Other (and an unattached one has no node to point at)
    expect(() => (links.hud = new Other())).toThrow(TypeError);
    void [hud, cam, Transform];
  });

  it("load from scene files: { $node } resolves among the file's own nodes, after they all exist", () => {
    const file = scene("Refs")
      .node("Holder", (n) => n.component("test.refs.Links", { player: 2, hud: ref("hud"), crew: [ref("hud"), ref("cam")] }))
      .node("Hud", (n) => n.component("test.refs.Hud"))
      .node("Cam", (n) => n)
      .toJSON();
    const world = new World();
    // Twice: each copy's references point into that copy, not at the first node with the id.
    const copies = [0, 1].map(() => World._runIn(world, () => instantiateFile(world, file, world.root, "refs.scene.json")));
    for (const [holder, hudNode, cam] of copies) {
      const links = holder!.getData(Links)!;
      expect(links.player).toBe(2);
      expect(links.hud).toBe(hudNode!.getBehavior(Hud));
      expect([...links.crew]).toEqual([hudNode, cam]);
    }
  });
});
