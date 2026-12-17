// ADR 0786 §1.2, §1.3 (wave 2, T12): the partition build: static rows relative to their cell's origin, colliders with
// their scale baked into the shape, statics, LOD groups, actor fragments placed at their world pose, the persistent scene,
// the manifest's byte ranges into the archive, content layers, the report, and the cache hash.
import { describe, expect, it } from "vitest";
import { resolveScene } from "../../engine/scene/resolvedScene";
import { prefab, ref, scene, setField } from "../../engine/scene/sceneBuilder";
import type { SceneFile } from "../../engine/scene/SceneLoader";
import { COLLIDER_ROW, DRAW_FLAGS, DRAW_ROW, inflateEntry, NO_INDEX, readArchiveToc, readCellEntry, sectionRows, type CellEntry } from "../../engine/scene/partition/cellFile";
import type { CellActorsSection, CellLodGroup, CellShapesSection, CellStaticsSection } from "../../engine/scene/partition/cellSections";
import { parseCellKey } from "../../engine/scene/partition/grid";
import { DEFAULT_PARTITION, type Bounds6, type PartitionSettings } from "../../engine/scene/partition/types";
import { buildPartition, partitionFiles, partitionFolderOf, partitionHash, partitionStale, type PartitionBuild } from "./build";

const settings: PartitionSettings = { ...DEFAULT_PARTITION, enabled: true };
const SCENE = "scenes/city.scene.json";
const at = (x: number, y: number, z: number) => ({ position: [x, y, z] });
/** Every mesh is a 2 m box about its origin. */
const meshBounds = async (mesh: string): Promise<Bounds6 | null> => (mesh.includes("missing") ? null : [-1, -1, -1, 1, 1, 1]);

function build(file: SceneFile, files: Record<string, SceneFile> = {}, scripts: string[] = []): Promise<PartitionBuild> {
  const all: Record<string, SceneFile> = { [SCENE]: file, ...files };
  const resolved = resolveScene(SCENE, { read: (p) => all[p] });
  return buildPartition({ scenePath: SCENE, scene: resolved, settings, meshBounds, scripts, deflate: false });
}

/** The cell entry the manifest lists for `key`, read from the archive by its byte range. */
async function cell(b: PartitionBuild, key: string): Promise<CellEntry> {
  const record = b.manifest.cells.find((c) => c.key === key);
  if (!record) throw new Error(`no cell ${key} (cells: ${b.manifest.cells.map((c) => c.key).join(" ")})`);
  const toc = readArchiveToc(b.archive);
  const entry = toc.entries.find((e) => e.key === parseCellKey(key))!;
  expect([entry.offset, entry.storedLength]).toEqual([record.offset, record.length]);
  return readCellEntry(await inflateEntry(b.archive.subarray(record.offset, record.offset + record.length), entry));
}
const section = (c: CellEntry, kind: string) => c.sections.find((s) => s.kind === kind)?.bytes ?? null;
const json = <T>(c: CellEntry, kind: string): T => JSON.parse(new TextDecoder().decode(section(c, kind)!)) as T;

describe("the partition build (ADR 0786 T12)", () => {
  it("writes static draw rows relative to their cell's origin, with their assets, materials and flags", async () => {
    const file = scene("city")
      .node("lamp", (n) => n.component("engine.Transform", at(130.5, 2, 10)).component("engine.MeshRenderer", { mesh: "asset:models/lamp.glb", material: "asset:m/iron.material.json", receiveShadows: false }))
      .node("sign", (n) => n.layer(3).component("engine.Transform", { position: [140, 0, 20], scale: [2, 1, 1] }).component("engine.MeshRenderer", { mesh: "builtin:cube", materials: ["", "asset:m/neon.material.json"], receiveDecals: false }))
      .toJSON();
    const b = await build(file);
    expect(b.report.staticNodes).toEqual(["lamp", "sign"]);
    expect(b.manifest.cells.map((c) => c.key)).toEqual(["0,1,0"]);
    const c = await cell(b, "0,1,0");
    expect(c.header.origin).toEqual([128, 0, 0]);
    expect(c.header.assets.map((a) => b.manifest.assets[a])).toEqual(["asset:models/lamp.glb", "asset:m/iron.material.json", "builtin:cube", "asset:m/neon.material.json"]);
    const rows = sectionRows(section(c, "draws")!);
    expect(rows.rows).toBe(2);
    const w = (r: number, k: number) => rows.words[r * DRAW_ROW.WORDS + k]!;
    const m = (r: number) => [...rows.floats.subarray(r * DRAW_ROW.WORDS + DRAW_ROW.MATRIX, (r + 1) * DRAW_ROW.WORDS)];
    expect([w(0, DRAW_ROW.ASSET), w(0, DRAW_ROW.MESH), w(0, DRAW_ROW.MATERIAL), w(0, DRAW_ROW.FLAGS)]).toEqual([0, NO_INDEX, 1, DRAW_FLAGS.CASTS]);
    expect(m(0)).toEqual([1, 0, 0, 2.5, 0, 1, 0, 2, 0, 0, 1, 10]); // row-major, translation from the cell's corner
    expect(w(1, DRAW_ROW.FLAGS)).toBe(DRAW_FLAGS.CASTS | DRAW_FLAGS.RECEIVES | DRAW_FLAGS.MATERIAL_SET | DRAW_FLAGS.NO_DECALS | (3 << DRAW_FLAGS.LAYER_SHIFT));
    expect(m(1)).toEqual([2, 0, 0, 12, 0, 1, 0, 0, 0, 0, 1, 20]);
    const statics = json<CellStaticsSection>(c, "statics");
    expect(statics.materialSets[w(1, DRAW_ROW.MATERIAL)]).toEqual([NO_INDEX, 3]);
    expect(c.header.layerRuns).toBeUndefined();
  });

  it("writes static colliders with a rigid matrix and the node's scale in the shape, and lights as statics", async () => {
    const file = scene("city")
      .node("crate", (n) =>
        n
          .component("engine.Transform", { position: [10, 1, 10], scale: [2, 3, 4] })
          .component("engine.BoxCollider", { size: [1, 1, 1], center: [0, 0.5, 0], layer: "Walls", isTrigger: true })
          .component("engine.CapsuleCollider", { radius: 0.25, height: 1, direction: "x", material: { friction: 0.9, bounciness: 0.1 } }),
      )
      .node("lamp", (n) => n.component("engine.Transform", at(20, 3, 20)).component("engine.Light", { type: "point", range: 5 }))
      .toJSON();
    const b = await build(file);
    const c = await cell(b, "0,0,0");
    const rows = sectionRows(section(c, "colliders")!, COLLIDER_ROW.BYTES);
    expect(rows.rows).toBe(2);
    const shapes = json<CellShapesSection>(c, "shapes");
    expect(shapes.shapes).toEqual([{ kind: "box", halfExtents: [1, 1.5, 2] }, { kind: "capsule", radius: 1, halfHeight: 0 }]); // radius × max(3, 4); 1 × 2 − 2r < 0: a sphere
    expect(shapes.layers).toEqual(["Walls", "Default"]);
    expect(shapes.materials).toEqual([{ friction: 0.5, bounciness: 0 }, { friction: 0.9, bounciness: 0.1 }]);
    const words = (r: number) => [...rows.words.subarray(r * 16, r * 16 + 4)];
    expect(words(0)).toEqual([0, 0, 0, 1]);
    expect(words(1)).toEqual([1, 1, 1, 0]);
    const box = [...rows.floats.subarray(4, 16)];
    expect(box).toEqual([1, 0, 0, 10, 0, 1, 0, 2.5, 0, 0, 1, 10]); // centre (0, 0.5, 0) scaled by 3: 1.5 up
    const capsule = [...rows.floats.subarray(16 + 4, 32)].map((v) => Math.round(v * 1e6) / 1e6 + 0);
    expect(capsule).toEqual([0, 1, 0, 10, -1, 0, 0, 1, 0, 0, 1, 10]); // y turned onto x
    const statics = json<CellStaticsSection>(c, "statics");
    expect(statics.entries).toEqual([{ node: "lamp", type: "engine.Light", data: { type: "point", range: 5 }, matrix: [1, 0, 0, 20, 0, 1, 0, 3, 0, 0, 1, 20], layer: 0 }]);
    expect(c.header.counts).toEqual({ draws: 0, lodGroups: 0, colliders: 2, shapes: 2, actors: 0 });
  });

  it("keeps an LODGroup's rows in its cell and marks them with the group", async () => {
    const file = scene("city")
      .node("tree", (n) =>
        n
          .component("engine.Transform", at(120, 0, 10))
          .component("engine.LODGroup", { levels: [0.5, 0.1, 0] })
          .child("lod0", (c) => c.component("engine.Transform", at(10, 0, 0)).component("engine.MeshRenderer", { mesh: "asset:t.glb#LOD0" }))
          .child("lod1", (c) => c.component("engine.Transform", at(-30, 0, 0)).component("engine.MeshRenderer", { mesh: "asset:t.glb#LOD1" })),
      )
      .toJSON();
    const b = await build(file);
    expect(b.manifest.cells.map((c) => c.key)).toEqual(["0,0,0"]); // lod0's own centre (130) is in cell 1
    const c = await cell(b, "0,0,0");
    const groups = json<CellLodGroup[]>(c, "lodGroups");
    expect(groups).toEqual([{ node: "tree", levels: [0.5, 0.1, 0], fade: "crossfade", fadeDuration: 0.3, size: 0, forceLevel: -1, bounds: [89, -1, 9, 131, 1, 11] }]);
    const rows = sectionRows(section(c, "draws")!);
    expect([0, 1].map((r) => rows.words[r * 16 + DRAW_ROW.FLAGS]! >>> DRAW_FLAGS.LOD_SHIFT)).toEqual([1, 1]);
  });

  it("writes actor groups as scene fragments at their world pose, prefab references intact", async () => {
    const files = { "prefabs/cart.prefab.json": prefab("Cart", (r) => r.component("engine.Transform").component("game.Vendor").child("Wheel", (c) => c.component("engine.MeshRenderer"))).toJSON() };
    const file = scene("city")
      .node("block", (n) =>
        n
          .component("engine.Transform", at(300, 0, 300))
          .component("engine.MeshRenderer")
          .child("door", (c) => c.id("door").component("engine.Transform", at(2, 0, 0)).component("game.Door", { opens: ref("hinge") }).component("engine.MeshRenderer").child("hinge", (h) => h.id("hinge").component("engine.Transform", at(0, 1, 0)))),
      )
      .node("cart", (n) => n.id("cart").instanceOf("prefabs/cart.prefab.json", { overrides: [setField("engine.Transform", "position", [40, 0, 40])] }))
      .toJSON();
    const b = await build(file, files);
    expect(b.classification.kinds).toEqual(["static", "actor", "actor", "actor", "actor"]);
    const door = await cell(b, "0,2,2");
    const fragment = json<CellActorsSection>(door, "actors");
    expect(fragment.format).toMatch(/^myco\.scene@\d+$/);
    expect(fragment.groups.map((g) => [g.count, g.nodes.map((e) => [e.id, e.parent])])).toEqual([[2, [["door", undefined], ["hinge", "door"]]]]);
    expect(fragment.groups[0]!.nodes[0]!.components![0]).toEqual({ type: "engine.Transform", data: { position: [302, 0, 300], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } });
    expect(fragment.groups[0]!.nodes[0]!.components![1]).toEqual({ type: "game.Door", data: { opens: { $node: "hinge" } } });
    const cart = json<CellActorsSection>(await cell(b, "0,0,0"), "actors");
    expect(cart.groups[0]!.count).toBe(2);
    expect(cart.groups[0]!.nodes).toEqual([
      {
        id: "cart",
        name: "cart",
        prefab: "prefabs/cart.prefab.json",
        overrides: [
          { component: "engine.Transform", field: "position", value: [40, 0, 40] },
          { component: "engine.Transform", field: "rotation", value: [0, 0, 0, 1] },
          { component: "engine.Transform", field: "scale", value: [1, 1, 1] },
        ],
      },
    ]);
    expect(b.report.actorNodes).toBe(4);
  });

  it("writes the persistent scene: what stays loaded, a node whose parent went into a cell at its world pose", async () => {
    const file = scene("city")
      .settings({ physics: "3d" })
      .node("manager", (n) => n.id("manager").component("engine.Transform").component("game.Manager"))
      .node("lamp", (n) => n.id("lamp").component("engine.Transform", at(10, 0, 10)).component("engine.MeshRenderer").child("anchor", (c) => c.id("anchor").component("engine.Transform", at(0, 5, 0))))
      .toJSON();
    const b = await build(file);
    expect(b.persistent.settings).toEqual({ physics: "3d" });
    expect(b.persistent.nodes.map((e) => [e.id, e.parent])).toEqual([
      ["manager", undefined],
      ["anchor", undefined],
    ]);
    expect(b.persistent.nodes[1]!.components).toEqual([{ type: "engine.Transform", data: { position: [10, 5, 10], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } }]);
    expect(b.report.persistentNodes).toBe(2);
  });

  it("makes a node a script names an actor, and lists problems by node", async () => {
    const file = scene("city")
      .node("Lamp 12", (n) => n.component("engine.Transform", at(10, 0, 10)).component("engine.MeshRenderer"))
      .node("Ghost", (n) => n.component("engine.Transform", at(20, 0, 10)).component("engine.Streaming", { mode: "static" }).component("engine.MeshRenderer").component("game.Ghost"))
      .node("Car", (n) => n.component("engine.Transform", at(30, 0, 10)).component("engine.MeshRenderer", { variant: "red" }))
      .node("Muzzle", (n) => n.component("engine.Transform", at(40, 0, 10)).component("engine.MeshRenderer"))
      .node("bench", (n) => n.component("engine.Transform", at(50, 0, 10)).component("engine.MeshRenderer"))
      .toJSON();
    const b = await build(file, {}, ['const lamp = GameObject.find("Lamp 12");\nconst m = this.node.find(`Weapon/Muzzle`);\nconst kind = q.get("bench");']);
    expect(b.classification.kinds).toEqual(["actor", "actor", "actor", "actor", "static"]); // a string that isn't looked up doesn't count
    expect(b.report.problems).toEqual([{ node: "ghost", name: "Ghost", message: expect.stringMatching(/forced static but has game\.Ghost/) }]);
    expect(b.report.staticNodes).toEqual(["bench"]);
  });

  it("groups rows by content layer and lists the runs", async () => {
    const file = scene("city")
      .node("night", (n) =>
        n
          .component("engine.Transform")
          .component("engine.Streaming", { layers: ["night"] })
          .child("neon", (c) => c.component("engine.Transform", at(10, 0, 10)).component("engine.MeshRenderer").component("engine.BoxCollider")),
      )
      .node("bin", (n) => n.component("engine.Transform", at(12, 0, 10)).component("engine.MeshRenderer"))
      .toJSON();
    const b = await build(file);
    expect(b.manifest.layers).toEqual(["", "night"]);
    expect(b.manifest.cells[0]!.layers).toEqual([0, 1]);
    const c = await cell(b, "0,0,0");
    expect(c.header.layerRuns).toEqual([
      { layer: 0, draws: 1, colliders: 0 },
      { layer: 1, draws: 1, colliders: 1 },
    ]);
  });

  it("hashes what the build reads, so a changed scene or setting makes the cache stale", async () => {
    const file = scene("city").node("lamp", (n) => n.component("engine.Transform", at(10, 0, 10)).component("engine.MeshRenderer")).toJSON();
    const b = await build(file);
    const resolved = (f: SceneFile) => resolveScene(SCENE, { read: (p) => (p === SCENE ? f : undefined) });
    const h = partitionHash(resolved(file), settings);
    expect(b.manifest.sceneHash).toBe(h);
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(partitionStale(b.manifest, h)).toBe(false);
    const moved = scene("city").node("lamp", (n) => n.component("engine.Transform", at(11, 0, 10)).component("engine.MeshRenderer")).toJSON();
    expect(partitionHash(resolved(moved), settings)).not.toBe(h);
    expect(partitionHash(resolved(file), { ...settings, cellSize: 64 })).not.toBe(h);
    expect(partitionHash(resolved(file), settings, ["find('x')"])).not.toBe(h);
    expect(partitionStale(null, h)).toBe(true);
    expect(partitionFiles(b).map((f) => f.path)).toEqual(["partition.json", "cells.mycocells", "persistent.scene.json"]);
    expect(partitionFolderOf("scenes/city.scene.json")).toBe("scenes/city.partition");
  });

  it("deflates entries and the manifest's ranges still read back", async () => {
    const file = scene("city");
    for (let i = 0; i < 40; i++) file.node(`prop${i}`, (n) => n.component("engine.Transform", at(5 + i, 0, 5)).component("engine.MeshRenderer"));
    const resolved = resolveScene(SCENE, { read: (p) => (p === SCENE ? file.toJSON() : undefined) });
    const b = await buildPartition({ scenePath: SCENE, scene: resolved, settings, meshBounds });
    const record = b.manifest.cells[0]!;
    const entry = readArchiveToc(b.archive).entries[0]!;
    expect(entry.flags).toBe(1);
    expect(record.length).toBeLessThan(entry.rawLength);
    const c = readCellEntry(await inflateEntry(b.archive.subarray(record.offset, record.offset + record.length), entry));
    expect(c.header.counts.draws).toBe(40);
  });
});
