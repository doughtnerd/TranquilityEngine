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
  "pair.obj": `data:text/plain;base64,${Buffer.from("o One\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\no Two\nv 0 0 1\nv 1 0 1\nv 0 1 1\nf 4 5 6\n").toString("base64")}`,
};

let world: World;
let calls: { counts: Counts; nodes: number }[];

/** A World whose surface takes only `reserveObjects`, noting how many nodes the World's root held when it was asked. */
function surfaceThatReserves(w: World): void {
  w.render = {
    reserveObjects: (counts: Counts) => void calls.push({ counts: { ...counts }, nodes: w.root.children.length }),
  } as unknown as typeof w.render;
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

  it("asks nothing for a file with no mesh renderer", () => {
    surfaceThatReserves(world);
    instantiateFile(world, loadSceneFile("empty.scene.json"), world.root, "empty.scene.json");
    expect(calls).toEqual([]);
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
    expect(calls).toEqual([{ counts: { meshes: 2, submeshes: data.meshes.reduce((n, m) => n + m.surfaces.length, 0) }, nodes: 0 }]);
  });

  it("a call that names no World asks nothing", async () => {
    surfaceThatReserves(world);
    await loadModel("asset:pair.obj");
    await Promise.resolve();
    expect(calls).toEqual([]);
  });
});
