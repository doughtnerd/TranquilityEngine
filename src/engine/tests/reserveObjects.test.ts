// ADR 0827 (task B15, seam T12): a loader tells its World's renderer how many objects it is about to make, through
// `RenderSurface.reserveObjects`, before it makes the first one. A scene or prefab file says its mesh renderers' nodes, a
// parsed model its meshes and submeshes. The surface is the port, so the surface here is a recorder of the one method;
// the renderer's side (what it reserves in the core) is in `reserveObjectsRenderer.test.ts`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, GameObject } from "../index";
import { World } from "../core/World";
import { loadModel } from "../scene/models";
import { instantiateFile, loadSceneFile } from "../scene/SceneLoader";

type Counts = { drawables?: number; meshes?: number; submeshes?: number; materials?: number };

const files = {
  "level.scene.json": {
    format: "myco.scene@1",
    nodes: [
      { id: "a", name: "A", components: [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }] },
      { id: "b", name: "B", parent: "a", components: [{ type: "engine.MeshRenderer", data: { mesh: "builtin:sphere" } }] },
      { id: "c", name: "C", parent: "a" },
      { id: "d", name: "D", components: [{ type: "engine.Camera" }] },
    ],
  },
  "coin.prefab.json": {
    format: "myco.scene@1",
    nodes: [
      { id: "coin", name: "Coin", components: [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }] },
      { id: "glow", name: "Glow", parent: "coin", components: [{ type: "engine.MeshRenderer", data: { mesh: "builtin:sphere" } }] },
    ],
  },
  "empty.scene.json": { format: "myco.scene@1", nodes: [{ id: "x", name: "X" }] },
  "pair.scene.json": {
    format: "myco.scene@1",
    nodes: [
      { id: "p", name: "Pair", components: [{ type: "engine.MeshRenderer", data: { mesh: "asset:pair.obj" } }] },
      { id: "o", name: "One", components: [{ type: "engine.MeshRenderer", data: { mesh: "asset:pair.obj#One" } }] },
      { id: "c", name: "Cube", components: [{ type: "engine.MeshRenderer", data: {} }] },
    ],
  },
  "pair.obj": `data:text/plain;base64,${Buffer.from("o One\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\no Two\nv 0 0 1\nv 1 0 1\nv 0 1 1\nf 4 5 6\n").toString("base64")}`,
};

let world: World;
let calls: { counts: Counts; nodes: number }[];

/**
 * A World whose surface takes only `reserveObjects`, as a renderer with a core does: it counts, and notes the counts and
 * how many nodes the World's root held when it was asked.
 */
function surfaceThatReserves(w: World): void {
  w.render = {
    reserveObjects: <T>(count: (source: T) => Counts, source: T) => void calls.push({ counts: { ...count(source) }, nodes: w.root.children.length }),
  } as unknown as typeof w.render;
}

/** A World whose surface takes the word but runs no render core (every switch off): it never asks for the count. */
function surfaceWithoutCore(w: World): void {
  w.render = { reserveObjects: () => undefined } as unknown as typeof w.render;
}

/**
 * `file` with each component's `type` read through a getter that notes how many nodes the World held at the read:
 * a read before the first node is made is the loader counting, since making a node is what reads its components.
 */
function watchedTypes(file: ReturnType<typeof loadSceneFile>, w: World, reads: number[]): ReturnType<typeof loadSceneFile> {
  const nodes = file.nodes.map((node) => ({
    ...node,
    components: node.components?.map((c) => {
      const copy = { ...c };
      Object.defineProperty(copy, "type", { enumerable: true, get: () => (reads.push(countDescendants(w)), c.type) });
      return copy;
    }),
  }));
  return { ...file, nodes } as ReturnType<typeof loadSceneFile>;
}

function countDescendants(w: World): number {
  let n = 0;
  const walk = (node: GameObject): void => {
    for (const child of node.children) {
      n++;
      walk(child);
    }
  };
  walk(w.root);
  return n;
}

beforeEach(() => {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  world = new World("runtime", {}, { name: "reserve" });
  calls = [];
});
afterEach(() => {
  Assets.clearSources();
});

describe("a scene file's load reserves its mesh renderers' rows first (ADR 0827)", () => {
  it("asks once, with the file's mesh renderer nodes, before the first node is made", () => {
    surfaceThatReserves(world);
    const roots = instantiateFile(world, loadSceneFile("level.scene.json"), world.root, "level.scene.json");
    expect(calls).toEqual([{ counts: { drawables: 2 }, nodes: 0 }]);
    expect(roots.length).toBeGreaterThan(0);
  });

  it("asks once for a prefab spawned at run time, before its nodes are made", () => {
    surfaceThatReserves(world);
    const outer = World.active;
    World.active = world;
    try {
      const coin = GameObject.instantiate("coin.prefab.json");
      expect(coin.name).toBe("Coin");
    } finally {
      World.active = outer;
    }
    expect(calls).toEqual([{ counts: { drawables: 2 }, nodes: 0 }]);
  });

  it("counts no drawable for a file with no mesh renderer", () => {
    surfaceThatReserves(world);
    instantiateFile(world, loadSceneFile("empty.scene.json"), world.root, "empty.scene.json");
    expect(calls).toEqual([{ counts: { drawables: 0 }, nodes: 0 }]);
  });

  it("counts a drawable for each mesh of a loaded model a renderer draws, as the row writer makes them (ADR 0827, F3)", async () => {
    await loadModel("asset:pair.obj");
    surfaceThatReserves(world);
    instantiateFile(world, loadSceneFile("pair.scene.json"), world.root, "pair.scene.json");
    // the whole model's two meshes, one of them, and a renderer whose data names no mesh (a cube)
    expect(calls).toEqual([{ counts: { drawables: 2 + 1 + 1 }, nodes: 0 }]);
  });

  it("does no counting at all for a file's load when the World's renderer runs no render core (F2; a prefab spawn shares the path)", () => {
    surfaceWithoutCore(world);
    const reads: number[] = [];
    instantiateFile(world, watchedTypes(loadSceneFile("level.scene.json"), world, reads), world.root, "level.scene.json");
    expect(reads.length).toBeGreaterThan(0); // the watch sees the reads that make the nodes
    expect(reads.filter((nodes) => nodes === 0)).toEqual([]); // and none made before the first node: no count
    // the counting control: a surface with a core reads the components before the first node is made
    const counted = new World("runtime", {}, { name: "counted" });
    surfaceThatReserves(counted);
    const before: number[] = [];
    instantiateFile(counted, watchedTypes(loadSceneFile("level.scene.json"), counted, before), counted.root, "level.scene.json");
    expect(before.filter((nodes) => nodes === 0).length).toBeGreaterThan(0);
  });

  it("loads in a World whose surface takes no word, or no surface, as before", () => {
    for (const render of [null, {}]) {
      world.render = render as typeof world.render;
      expect(instantiateFile(world, loadSceneFile("level.scene.json"), world.root, "level.scene.json").length).toBeGreaterThan(0);
    }
  });
});

describe("a model's parse reserves its meshes' and submeshes' rows (ADR 0827)", () => {
  it("tells the World's surface the parsed model's mesh and submesh counts, once the parse is done", async () => {
    surfaceThatReserves(world);
    const promise = loadModel("asset:pair.obj", world);
    expect(calls).toEqual([]); // not parsed yet
    const data = await promise;
    await Promise.resolve();
    expect(data.meshes.length).toBe(2);
    // a mesh without geometry groups still takes one submesh row (the writer's rule), so two
    expect(data.meshes.map((m) => m.data.groups.length)).toEqual([0, 0]);
    expect(calls).toEqual([{ counts: { meshes: 2, submeshes: 2 }, nodes: 0 }]);
  });

  it("a call that names no World asks nothing", async () => {
    surfaceThatReserves(world);
    await loadModel("asset:pair.obj");
    await Promise.resolve();
    expect(calls).toEqual([]);
  });
});
