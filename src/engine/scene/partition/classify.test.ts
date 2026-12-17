// ADR 0786 §1.1, §1.2, §1.8: the partition build's classifier: static rows, actor groups and the persistent part, cell
// assignment, content layers, and the problems the panel lists.
import { describe, expect, it } from "vitest";
import { classifyScene, PHYSICS_EXTENT, type ClassifyNode } from "./classify";
import { cellKeyText, cellLevel } from "./grid";
import { DEFAULT_PARTITION, type Bounds6, type PartitionSettings, type StreamingMode } from "./types";

const settings: PartitionSettings = { ...DEFAULT_PARTITION, enabled: true };

/** A node at `[x, z]` with a 2 m box, or with `bounds` given. */
function node(id: string, options: Partial<Omit<ClassifyNode, "streaming">> & { at?: [number, number]; mode?: StreamingMode; layers?: string[] } = {}): ClassifyNode {
  const [x, z] = options.at ?? [10, 10];
  const bounds: Bounds6 | null = options.bounds !== undefined ? options.bounds : options.at ? [x - 1, 0, z - 1, x + 1, 2, z + 1] : null;
  return {
    id,
    name: options.name ?? id,
    parent: options.parent ?? -1,
    components: options.components ?? ["engine.Transform", "engine.MeshRenderer"],
    streaming: options.mode || options.layers ? { mode: options.mode ?? "auto", layers: options.layers ?? [] } : null,
    bounds,
    instance: options.instance ?? false,
    referenced: options.referenced ?? false,
    refs: options.refs ?? [],
    blockers: options.blockers ?? [],
    ...(options.placeWith !== undefined ? { placeWith: options.placeWith } : {}),
  };
}

const key = (c: number): string => cellKeyText(c, true);

describe("the partition classifier (ADR 0786 §1.2)", () => {
  it("makes drawing and colliding nodes static, each in the cell of its bounds' centre", () => {
    const c = classifyScene(
      [
        node("lamp", { at: [10, 10] }),
        node("wall", { at: [300, -20], components: ["engine.Transform", "engine.MeshRenderer", "engine.BoxCollider"] }),
        node("light", { at: [140, 5], components: ["engine.Transform", "engine.Light"] }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["static", "static", "static"]);
    expect([...c.cellOf].map(key)).toEqual(["0,0,0", "0,2,-1", "0,1,0"]);
    expect(c.cells.map((cell) => [key(cell.key), cell.statics, cell.layers])).toEqual([
      ["0,0,0", [0], [0]],
      ["0,1,0", [2], [0]],
      ["0,2,-1", [1], [0]],
    ]);
    expect(c.groups).toEqual([]);
    expect(c.problems).toEqual([]);
  });

  it("makes a node with a behaviour an actor whose children go with it, and a static parent's actor child its own group", () => {
    const c = classifyScene(
      [
        node("door", { at: [10, 10], components: ["engine.Transform", "game.Door"] }),
        node("panel", { at: [12, 10], parent: 0 }), // static-capable, but an actor's child
        node("block", { at: [300, 300] }),
        node("sign", { at: [302, 300], parent: 2, components: ["engine.Transform", "game.Blink"] }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["actor", "actor", "static", "actor"]);
    expect(c.groups.map((g) => [g.roots, g.members, key(g.cell)])).toEqual([
      [[0], [0, 1], "0,0,0"],
      [[3], [3], "0,2,2"],
    ]);
    expect([...c.groupOf]).toEqual([0, 0, -1, 1]);
  });

  it("keeps a node something names as an actor, and joins actors that reference each other into one group", () => {
    const c = classifyScene(
      [
        node("lamp", { at: [10, 10], referenced: true }), // a script finds it
        node("switch", { at: [20, 10], components: ["engine.Transform", "game.Switch"], refs: [0, 2] }),
        node("gate", { at: [400, 10], components: ["engine.Transform", "game.Gate"] }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["actor", "actor", "actor"]);
    expect(c.groups).toHaveLength(1);
    expect(c.groups[0]!.members).toEqual([0, 1, 2]);
    expect(c.groups[0]!.roots).toEqual([0, 1, 2]);
    expect(c.groups[0]!.bounds).toEqual([9, 0, 9, 401, 2, 11]);
    expect(cellLevel(c.groups[0]!.cell)).toBe(2); // 392 m across: level 2's 512 m cells
  });

  it("moves an instance as one: static members when all could be static, one actor group otherwise", () => {
    const c = classifyScene(
      [
        node("bench", { at: [10, 10], instance: true }),
        node("bench/seat", { at: [10, 10], parent: 0 }),
        node("cart", { at: [200, 10], instance: true, components: ["engine.Transform"], bounds: null }),
        node("cart/wheel", { at: [200, 10], parent: 2 }),
        node("cart/vendor", { at: [201, 10], parent: 2, components: ["engine.Transform", "game.Vendor"] }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["static", "static", "actor", "actor", "actor"]);
    expect(c.groups.map((g) => [g.roots, g.members])).toEqual([[[2], [2, 3, 4]]]);
  });

  it("leaves containers, nodes with no bounds and always-loaded nodes in the persistent part", () => {
    const c = classifyScene(
      [
        node("city", { components: ["engine.Transform"] }),
        node("lamp", { at: [10, 10], parent: 0 }),
        node("manager", { components: ["engine.Transform", "game.Manager"] }),
        node("sun", { components: ["engine.Transform", "engine.Light"] }), // a directional light: no bounds
        node("quest", { at: [50, 50], mode: "always", components: ["engine.Transform", "game.Quest"] }),
        node("quest/marker", { at: [51, 50], parent: 4 }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["persistent", "static", "persistent", "persistent", "persistent", "persistent"]);
    expect(c.groups).toEqual([]);
    expect([...c.cellOf].map((k) => (Number.isNaN(k) ? "-" : key(k)))).toEqual(["-", "0,0,0", "-", "-", "-", "-"]);
  });

  it("leaves a manager (a behaviour with no bounds) persistent alone and classifies its children on their own", () => {
    const nodes = (mode?: StreamingMode) => [
      node("city", { components: ["engine.Transform", "engine.Streaming", "game.CityClock"], ...(mode ? { mode } : {}) }),
      node("lamp", { at: [10, 10], parent: 0 }),
      node("cop", { at: [20, 10], parent: 0, components: ["engine.Transform", "engine.MeshRenderer", "game.Patrol"] }),
    ];
    const c = classifyScene(nodes(), settings);
    expect(c.kinds).toEqual(["persistent", "static", "actor"]);
    expect(c.groups.map((g) => g.members)).toEqual([[2]]);
    // Forced to be an actor, it keeps its children: one group, placed by their bounds.
    expect(classifyScene(nodes("actor"), settings).kinds).toEqual(["actor", "actor", "actor"]);
  });

  it("makes a group persistent when it and the persistent part reference each other", () => {
    const c = classifyScene(
      [
        node("hud", { mode: "always", components: ["engine.Transform", "game.Hud"], refs: [1] }),
        node("target", { at: [10, 10], components: ["engine.Transform", "game.Target"] }),
        node("other", { at: [20, 10], components: ["engine.Transform", "game.Other"] }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["persistent", "persistent", "actor"]);
    expect(c.groups.map((g) => g.members)).toEqual([[2]]);
  });

  it("follows Streaming's forced modes down the tree and reports forcing static on a node with behaviours", () => {
    const c = classifyScene(
      [
        node("props", { mode: "actor", components: ["engine.Transform", "engine.Streaming"], bounds: null }),
        node("crate", { at: [10, 10], parent: 0 }),
        node("ruin", { at: [300, 300], mode: "static", components: ["engine.Transform", "engine.Streaming", "engine.MeshRenderer"] }),
        node("ghost", { at: [302, 300], parent: 2, components: ["engine.Transform", "game.Ghost"] }), // inherits static
        node("statue", { at: [100, 300], mode: "static", referenced: true }),
      ],
      settings,
    );
    expect(c.kinds).toEqual(["actor", "actor", "static", "actor", "static"]);
    expect(c.problems.map((p) => [p.kind, p.node])).toEqual([
      ["forcedStatic", 3],
      ["staticReferenced", 4],
    ]);
    expect(c.problems[0]!.message).toMatch(/"ghost" is forced static but has game\.Ghost/);
  });

  it("keeps as an actor a node whose content static rows can't carry", () => {
    const c = classifyScene([node("car", { at: [10, 10], blockers: ["MeshRenderer.variant"] })], settings);
    expect(c.kinds).toEqual(["actor"]);
    const forced = classifyScene([node("car", { at: [10, 10], mode: "static", blockers: ["MeshRenderer.variant"], components: ["engine.Transform", "engine.Streaming", "engine.MeshRenderer"] })], settings);
    expect(forced.problems.map((p) => p.message)).toEqual([expect.stringMatching(/forced static but has MeshRenderer\.variant/)]);
  });

  it("lists content layers (inherited, the default first) and each cell's layers", () => {
    const c = classifyScene(
      [
        node("night", { mode: "auto", layers: ["night"], components: ["engine.Transform", "engine.Streaming"] }),
        node("neon", { at: [10, 10], parent: 0 }),
        node("bin", { at: [12, 10] }),
        node("guard", { at: [14, 10], layers: ["quest-3"], components: ["engine.Transform", "engine.Streaming", "game.Guard"] }),
        node("radio", { layers: ["night"], mode: "always", components: ["engine.Transform", "engine.Streaming", "game.Radio"] }),
      ],
      settings,
    );
    expect(c.layers).toEqual(["", "night", "quest-3"]);
    expect([...c.layerOf]).toEqual([0, 1, 0, 2, 0]);
    expect(c.cells.map((cell) => cell.layers)).toEqual([[0, 1, 2]]);
    expect(c.groups[0]!.layer).toBe(2);
    expect(c.problems.map((p) => [p.kind, p.node])).toEqual([["layerOnPersistent", 4]]);
  });

  it("reports content too large for the top level and colliders past the physics extent", () => {
    const c = classifyScene(
      [
        node("road", { bounds: [-3000, 0, -5, 3000, 1, 5] }),
        node("far", { at: [PHYSICS_EXTENT + 100, 0], components: ["engine.Transform", "engine.BoxCollider"] }),
        node("farMesh", { at: [PHYSICS_EXTENT + 100, 0] }), // draws only: no physics problem
      ],
      { ...settings, physicsOrigin: [0, 0, 0] },
    );
    expect(c.problems.map((p) => [p.kind, p.node])).toEqual([
      ["tooLarge", 0],
      ["physicsExtent", 1],
    ]);
    expect(cellLevel(c.cellOf[0]!)).toBe(settings.levels - 1);
    // Measured from the physics origin.
    const moved = classifyScene([node("far", { at: [PHYSICS_EXTENT + 100, 0], components: ["engine.Transform", "engine.BoxCollider"] })], { ...settings, physicsOrigin: [4096, 0, 0] });
    expect(moved.problems).toEqual([]);
  });

  it("puts an LODGroup's members in their group's cell, wherever their own bounds are", () => {
    const c = classifyScene(
      [
        node("tree", { components: ["engine.Transform", "engine.LODGroup"], bounds: [100, 0, 0, 140, 10, 10] }),
        node("tree/lod0", { at: [130, 5], parent: 0, placeWith: 0 }), // its own centre is in cell 1
        node("tree/lod1", { at: [126, 5], parent: 0, placeWith: 0 }),
      ],
      settings,
    );
    expect([...c.cellOf].map(key)).toEqual(["0,0,0", "0,0,0", "0,0,0"]);
    expect(c.cells.map((cell) => cell.statics)).toEqual([[0, 1, 2]]);
    // Without it, a member's own bounds place it.
    const loose = classifyScene([node("tree", { components: ["engine.Transform", "engine.LODGroup"], bounds: [100, 0, 0, 140, 10, 10] }), node("tree/lod0", { at: [130, 5], parent: 0 })], settings);
    expect([...loose.cellOf].map(key)).toEqual(["0,0,0", "0,1,0"]);
  });

  it("refuses a node listed before its parent", () => {
    expect(() => classifyScene([node("a", { parent: 1 }), node("b")], settings)).toThrow(/before its parent/);
  });
});
