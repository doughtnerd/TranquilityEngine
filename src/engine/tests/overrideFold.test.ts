// The prefab-override fold (ADR 0280) through two of its adapters: the resolved scene view and
// instantiation agree on every case of the shared table (the editor's Apply runs the same table in
// src/editor/prefabApplyFold.test.ts).
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../index";
import { instantiateDocument, listComponents } from "../editor";
import { resolveScene } from "../scene/resolvedScene";
import { FORMAT, PREFAB, expectCase, observeResolved, overrideCases, prefabFiles, type Observed, type OverrideCase } from "./overrideCases";

const sceneFile = (c: OverrideCase) => ({ format: FORMAT, nodes: [{ id: "inst", prefab: PREFAB, overrides: c.overrides }] });

afterEach(() => Assets.clearSources());

describe("the override fold: resolved view and instantiation agree (ADR 0280)", () => {
  for (const c of overrideCases) {
    it(`resolved view: ${c.name}`, () => {
      const files: Record<string, unknown> = { ...prefabFiles, "s.scene.json": sceneFile(c) };
      expectCase(c, observeResolved("s.scene.json", (p) => files[p]));
    });

    it(`instantiation: ${c.name}`, async () => {
      await Engine.create({ headless: true, assets: Assets.fromObject({ ...prefabFiles, "s.scene.json": sceneFile(c) }) });
      const scene = await SceneManager.load("s.scene.json");
      const root = scene.children[0];
      const out = new Map<string, Observed>();
      const visit = (node: GameObject): void => {
        const infos = listComponents(node);
        const of = (type: string, index: number) => infos.find((i) => i.type === type && i.index === index);
        out.set(node.name, {
          parent: node === root ? null : node.parent!.name,
          active: node.active,
          tags: [...node.tags],
          behaviours: infos.filter((i) => i.kind === "behavior").map((i) => i.type),
          data: infos.filter((i) => i.kind === "data").map((i) => i.type),
          field: (type, index, field) => of(type, index)?.fields.find((f) => f.name === field)?.value,
          enabled: (type, index) => of(type, index)?.enabled ?? false,
        });
        node.children.forEach(visit);
      };
      visit(root);
      expectCase(c, out);
    });
  }
});

describe("the override fold's node references", () => {
  it("resolves a reference in an added component's data among the scene's nodes", async () => {
    const scene = {
      format: FORMAT,
      nodes: [
        { id: "target", name: "Target" },
        { id: "inst", prefab: PREFAB, overrides: [{ addComponent: { type: "test.fold.A", data: { ref: { $node: "target" } } } }] },
      ],
    };
    await Engine.create({ headless: true, assets: Assets.fromObject({ ...prefabFiles, "s.scene.json": scene }) });
    const loaded = await SceneManager.load("s.scene.json");
    const root = loaded.children.find((n) => n.name === "Root")!;
    const added = listComponents(root).filter((i) => i.type === "test.fold.A")[2];
    expect((added.fields.find((f) => f.name === "ref")!.value as GameObject).name).toBe("Target");
  });
});

describe("removeNode and the removed node's descendants (B5)", () => {
  const inner = { format: FORMAT, nodes: [{ id: "r", name: "R" }, { id: "a", parent: "r", name: "A" }, { id: "b", parent: "a", name: "B" }] };
  const scene = { format: FORMAT, nodes: [{ id: "i", prefab: "inner.prefab.json", overrides: [{ target: ["a"], removeNode: true }, { target: ["b"], name: "Renamed" }] }] };

  it("reports a later override on a descendant as a missing target (editor)", async () => {
    const engine = await Engine.create({ headless: true, assets: Assets.fromObject({ "inner.prefab.json": inner }) });
    const problems: string[] = [];
    const root = instantiateDocument(engine.world, scene as never, "s.scene.json", { onProblem: (message) => problems.push(message) });
    expect(problems).toEqual([expect.stringMatching(/override target "b" not found/)]);
    expect(root.children[0].children.map((c) => c.name)).toEqual([]);
  });

  it("stops a game's load on it with the same problem", async () => {
    await Engine.create({ headless: true, assets: Assets.fromObject({ "inner.prefab.json": inner, "s.scene.json": scene }) });
    await expect(SceneManager.load("s.scene.json")).rejects.toThrow(/override target "b" not found/);
  });
});

describe("removeNode aimed at the prefab's root id", () => {
  // `["r"]` is the instance's root by its alias: removing it would leave the scene's id "i" naming a destroyed node.
  const inner = { format: FORMAT, nodes: [{ id: "r", name: "R" }, { id: "a", parent: "r", name: "A" }] };
  const scene = { format: FORMAT, nodes: [{ id: "keep", name: "Keep" }, { id: "i", prefab: "inner.prefab.json", overrides: [{ target: ["r"], removeNode: true }] }] };

  it("stops a game's load, as an empty target does", async () => {
    await Engine.create({ headless: true, assets: Assets.fromObject({ "inner.prefab.json": inner, "s.scene.json": scene }) });
    await expect(SceneManager.load("s.scene.json")).rejects.toThrow(/can't remove the instance's own root/);
  });

  it("is reported and skipped in the editor, keeping the instance", async () => {
    const engine = await Engine.create({ headless: true, assets: Assets.fromObject({ "inner.prefab.json": inner }) });
    const problems: string[] = [];
    const root = instantiateDocument(engine.world, scene as never, "s.scene.json", { onProblem: (message) => problems.push(message) });
    expect(problems).toEqual([expect.stringMatching(/can't remove the instance's own root/)]);
    expect(root.children.map((c) => `${c.name}:${c.isValid}`)).toEqual(["Keep:true", "R:true"]);
  });

  it("resolved view keeps the instance's nodes", () => {
    const files: Record<string, unknown> = { "inner.prefab.json": inner, "s.scene.json": scene };
    const { nodes } = resolveScene("s.scene.json", { read: (p) => files[p] });
    expect(nodes.map((n) => n.name)).toEqual(["Keep", "R", "A"]);
  });
});

describe("a node written before its parent", () => {
  // "a" comes before its parent "p", "b" after it: siblings keep the list's order, and so do the top-level nodes.
  const scene = {
    format: FORMAT,
    nodes: [
      { id: "a", parent: "p", name: "A" },
      { id: "first", name: "First" },
      { id: "p", name: "P" },
      { id: "b", parent: "p", name: "B" },
      { id: "a1", parent: "a", name: "A1" },
    ],
  };

  it("resolved view: its children and the top-level nodes come in list order", () => {
    const { nodes } = resolveScene("s.scene.json", { read: () => scene });
    expect(nodes.filter((n) => n.parent === "p").map((n) => n.id)).toEqual(["a", "b"]);
    expect(nodes.filter((n) => n.parent === undefined).map((n) => n.id)).toEqual(["first", "p"]);
    expect(nodes.find((n) => n.id === "a1")?.parent).toBe("a");
  });

  it("instantiation: its children and the top-level nodes come in list order", async () => {
    await Engine.create({ headless: true, assets: Assets.fromObject({ "s.scene.json": scene }) });
    const root = await SceneManager.load("s.scene.json");
    expect(root.children.map((c) => c.name)).toEqual(["First", "P"]);
    expect(root.children[1].children.map((c) => c.name)).toEqual(["A", "B"]);
    expect(root.children[1].children[0].children.map((c) => c.name)).toEqual(["A1"]);
  });

  it("still reports a parent cycle as a missing parent", async () => {
    const cycle = { format: FORMAT, nodes: [{ id: "x", parent: "y" }, { id: "y", parent: "x" }, { id: "z" }] };
    await Engine.create({ headless: true, assets: Assets.fromObject({ "c.scene.json": cycle }) });
    await expect(SceneManager.load("c.scene.json")).rejects.toThrow(/node\(s\) "x", "y" reference a missing parent/);
  });
});
