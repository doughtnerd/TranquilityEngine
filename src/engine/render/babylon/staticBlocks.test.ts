// ADR 0786 §1.5, §1.6 (T14, the apply half): a streamed cell's static block into the mesh feature's batches (thin rows
// prepared hidden, shown by content layer, placed at the cell's origin less the render origin and again on a rebase),
// decal projectors into decal batches, point and spot lights and distance-field rows into the World's static content,
// a block refused whole when the rows don't fit or a model hasn't loaded, and everything given back on remove. NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../../core/World";
import { DRAW_FLAGS, NO_INDEX } from "../../scene/partition/cellFile";
import type { CellStaticsSection } from "../../scene/partition/cellSections";
import type { DecalBatch, DecalHost, DecalLook } from "../decals";
import { renderSpace } from "../renderOrigin";
import { STATIC_ROW, type StaticBlockAdd } from "../staticBlocks";
import { staticContent } from "../staticContent";
import { CASTERS_PASS, MeshBatches } from "./meshBatches";
import { Refill } from "./refill";
import { BabylonStaticBlocks } from "./staticBlocks";

interface FakeDecals {
  look: DecalLook;
  count: number;
  matrices: Float32Array;
  visible: boolean;
  disposed: boolean;
}

function fakeDecals(made: FakeDecals[]): DecalHost {
  return {
    createBatch(_name, look) {
      const b: FakeDecals = { look, count: 0, matrices: new Float32Array(0), visible: false, disposed: false };
      made.push(b);
      const batch: DecalBatch = {
        setInstances: (count, m) => Object.assign(b, { count, matrices: Float32Array.from(m) }),
        setOrder: () => {},
        setVisible: (v) => void (b.visible = v),
        loaded: () => true,
        dispose: () => void (b.disposed = true),
      };
      return batch;
    },
  };
}

/** Rows of `builtin:cube` (asset 0) at x offsets from the cell origin, flags given per row. */
function block(id: number, origin: [number, number, number], xs: number[], flags: number[], extra: Partial<StaticBlockAdd> = {}): StaticBlockAdd {
  const words = new Uint32Array(xs.length * STATIC_ROW.WORDS);
  const floats = new Float32Array(words.buffer);
  xs.forEach((x, r) => {
    const o = r * STATIC_ROW.WORDS;
    words[o + STATIC_ROW.ASSET] = 0;
    words[o + STATIC_ROW.MESH] = NO_INDEX;
    words[o + STATIC_ROW.MATERIAL] = NO_INDEX;
    words[o + STATIC_ROW.FLAGS] = flags[r]!;
    floats.set([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0], o + STATIC_ROW.MATRIX);
  });
  return { id, cell: id * 10, origin, words, floats, rows: xs.length, assets: ["builtin:cube"], statics: null, ...extra };
}

describe("static blocks on Babylon (ADR 0786 T14)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let batches: MeshBatches;
  let material: StandardMaterial;
  let world: World;
  let decals: FakeDecals[];
  let blocks: BabylonStaticBlocks;
  const make = (capacity = 1000) =>
    new BabylonStaticBlocks({
      batches,
      clusters: null,
      materials: { slotMaterials: () => () => material as Material, fogless: () => false },
      decals: fakeDecals(decals),
      capacity,
    });
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    batches = new MeshBatches(scene);
    material = new StandardMaterial("m", scene);
    world = new World();
    decals = [];
    blocks = make();
    blocks.setWorld(world);
  });
  afterEach(() => {
    blocks.dispose();
    batches.dispose();
    scene.dispose();
    engine.dispose();
  });

  /** Each drawn thin instance's translation, from the batches' sources after a flush. */
  function drawn(): number[][] {
    batches.flush();
    const out: number[][] = [];
    for (const mesh of scene.meshes) {
      const m = (mesh as unknown as { _thinInstanceDataStorage?: { matrixData: Float32Array | null; instancesCount: number } })._thinInstanceDataStorage;
      if (!m?.matrixData) continue;
      for (let i = 0; i < m.instancesCount; i++) out.push([m.matrixData[i * 16 + 12]!, m.matrixData[i * 16 + 13]!, m.matrixData[i * 16 + 14]!]);
    }
    return out.sort((a, b) => a[0]! - b[0]!);
  }

  it("adds rows hidden, shows them by content layer at the cell's origin less the render origin, and hides them again", () => {
    const casts = DRAW_FLAGS.CASTS | DRAW_FLAGS.RECEIVES;
    expect(blocks.add(block(1, [5000, 0, 0], [1, 2, 3], [casts, casts, casts], { layerRuns: [{ layer: 0, draws: 2 }, { layer: 1, draws: 1 }] }))).toBe(true);
    expect(drawn()).toEqual([]);
    blocks.show(1, 0b01);
    expect(drawn()).toEqual([
      [5001, 0, 0],
      [5002, 0, 0],
    ]);
    blocks.show(1, 0b11);
    expect(drawn().map((p) => p[0])).toEqual([5001, 5002, 5003]);
    blocks.hide(1);
    expect(drawn()).toEqual([]);
    expect(blocks.counts).toMatchObject({ blocks: 1, shown: 0, rows: 3 });
  });

  it("places the rows again when the render origin moves (a rebase), in metres from the new origin", () => {
    blocks.add(block(1, [5000.5, 0, -3000], [1], [0]));
    blocks.show(1, 1);
    blocks.frame(world);
    expect(drawn()).toEqual([[5001.5, 0, -3000]]);
    renderSpace(world).moveTo(5120, 0, -3072);
    blocks.frame(world);
    expect(drawn()).toEqual([[-118.5, 0, 72]]);
  });

  it("refuses a block whole when its rows don't fit, and takes it once there is room", () => {
    blocks.dispose();
    blocks = make(4);
    blocks.setWorld(world);
    expect(blocks.add(block(1, [0, 0, 0], [1, 2, 3], [0, 0, 0]))).toBe(true);
    expect(blocks.add(block(2, [0, 0, 0], [1, 2], [0, 0]))).toBe(false);
    expect(blocks.counts).toMatchObject({ blocks: 1, rows: 3, full: 1 });
    blocks.remove(1);
    expect(blocks.add(block(2, [0, 0, 0], [1, 2], [0, 0]))).toBe(true);
    expect(blocks.counts).toMatchObject({ blocks: 1, rows: 2 });
  });

  it("lists shown rows in every view's pass and casting rows in the casters pass", () => {
    blocks.add(block(1, [0, 0, 0], [1, 2], [DRAW_FLAGS.CASTS, 0]));
    blocks.show(1, 1);
    batches.setPassMode(true);
    batches.beginPasses();
    const views = [new Refill<AbstractMesh>(), new Refill<AbstractMesh>()];
    const casters = new Refill<AbstractMesh>();
    for (const v of views) v.begin();
    casters.begin();
    blocks.listInPasses([{ visibility: { key: "a" } }, { visibility: { key: "b" } }], [false, false], views, casters);
    batches.endPasses();
    batches.passMeshes("a", views[0]!);
    batches.passMeshes("b", views[1]!);
    batches.passMeshes(CASTERS_PASS, casters);
    const count = (list: Refill<AbstractMesh>) => list.items.reduce((n, m) => n + ((m as unknown as { thinInstanceCount?: number }).thinInstanceCount ?? 0), 0);
    expect([count(views[0]!), count(views[1]!), count(casters)]).toEqual([2, 2, 1]);
  });

  it("draws decal projectors in decal batches by look and layer, shown with their layer and re-placed on a rebase", () => {
    const statics: CellStaticsSection = {
      materialSets: [],
      entries: [
        { node: "d1", type: "engine.DecalProjector", data: { texture: "t.png", size: [2, 2, 1], pivot: [0, 0, 0.5] }, matrix: [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0], layer: 0 },
        { node: "d2", type: "engine.DecalProjector", data: { texture: "t.png", size: [2, 2, 1], pivot: [0, 0, 0.5] }, matrix: [1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0], layer: 0 },
        { node: "d3", type: "engine.DecalProjector", data: { texture: "u.png", blend: "additive" }, matrix: [1, 0, 0, 30, 0, 1, 0, 0, 0, 0, 1, 0], layer: 1 },
        { node: "probe", type: "engine.ReflectionProbe", data: {}, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], layer: 0 },
      ],
    };
    blocks.add(block(1, [2048, 0, 0], [0], [0], { statics }));
    expect(decals.map((d) => [d.look.texture, d.count, d.visible])).toEqual([
      ["t.png", 2, false],
      ["u.png", 1, false],
    ]);
    // Box: translate(10, 0, 0.5) × scale(2, 2, 1), at the cell's origin.
    expect(Array.from(decals[0]!.matrices.slice(0, 16))).toEqual([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 2058, 0, 0.5, 1]);
    blocks.show(1, 0b01);
    expect(decals.map((d) => d.visible)).toEqual([true, false]);
    renderSpace(world).moveTo(2048, 0, 0);
    blocks.frame(world);
    expect(decals[0]!.matrices[12]).toBe(10);
    expect(blocks.counts.skipped).toBe(1);
    blocks.remove(1);
    expect(decals.every((d) => d.disposed)).toBe(true);
  });

  it("publishes its point and spot lights and its distance-field rows on the shown layers, and takes them back", () => {
    const statics: CellStaticsSection = {
      materialSets: [],
      entries: [
        { node: "lamp", type: "engine.Light", data: { type: "point", color: [1, 1, 1, 1], intensity: 2, range: 8 }, matrix: [1, 0, 0, 1, 0, 1, 0, 4, 0, 0, 1, 2], layer: 0 },
        { node: "sun", type: "engine.Light", data: { type: "directional" }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], layer: 0 },
        { node: "night", type: "engine.Light", data: { type: "spot", color: [1, 0, 0, 1], unit: "lumen", intensity: 4 * Math.PI }, matrix: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0], layer: 1 },
      ],
    };
    blocks.add(block(1, [100, 0, 0], [1, 2], [0, DRAW_FLAGS.NO_DISTANCE_FIELD], { statics }));
    const content = staticContent(world);
    expect(content.blocks).toEqual([]);
    blocks.show(1, 0b01);
    expect(content.blocks).toHaveLength(1);
    const b = content.blocks[0]!;
    expect(b.origin).toEqual([100, 0, 0]);
    expect(b.fieldRows).toEqual([0]);
    expect(b.fieldMeshes).toEqual(["builtin:cube"]);
    expect(b.lights).toEqual([expect.objectContaining({ type: "point", offset: [1, 4, 2], color: [2, 2, 2], range: 8 })]);
    const v = content.version;
    blocks.show(1, 0b11);
    expect(content.version).toBeGreaterThan(v);
    const spot = content.blocks[0]!.lights[1]!;
    // Lumen: spread over the sphere (1 / 4π); +Z of a node turned to look down −Y.
    expect(spot.type).toBe("spot");
    expect(spot.color[0]).toBeCloseTo(1);
    expect(spot.direction).toEqual([0, -1, 0]);
    blocks.hide(1);
    expect(content.blocks).toEqual([]);
    expect(blocks.counts.skipped).toBe(1);
  });
});
