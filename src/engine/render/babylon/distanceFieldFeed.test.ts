// ADR 0784 §2 (T18): the world's mesh renderers become the field's instance rows: built-in meshes as analytic shapes,
// following their nodes, out when disabled, opted out or destroyed; terrain through its hook; steady frames change
// nothing.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject } from "../../index";
import { loadMeshes } from "../../scene/models";
import type { DistanceField, FieldHeightmap } from "../distanceField";
import { INSTANCE, INSTANCE_FLAGS, INSTANCE_SOURCE, STILL_FRAMES } from "../distanceField/layout";
import { renderSpace } from "../renderOrigin";
import { MeshRenderer } from "../components";
import { DistanceFieldFeed } from "./distanceFieldFeed";
import { staticContent } from "../staticContent";
import { STATIC_ROW } from "../staticBlocks";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import type { PartitionHlodSetup } from "../../scene/partition/ports";
import { HlodProxyView } from "../hlod/proxies";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

/** A field that records what the feed tells it. */
function recordingField() {
  const heightmaps = new Map<number, FieldHeightmap | null>();
  const field = {
    setInstances() {},
    setMeshField() {},
    setHeightmap(i: number, m: FieldHeightmap | null) {
      heightmaps.set(i, m);
    },
  } as unknown as DistanceField;
  return { field, heightmaps };
}

async function setup() {
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  const { field, heightmaps } = recordingField();
  const feed = new DistanceFieldFeed(field, 64);
  return { engine, feed, heightmaps, world: engine.world };
}

const kindOf = (feed: DistanceFieldFeed, row: number) => feed.table.u32[row * INSTANCE.WORDS + INSTANCE.SOURCE]! >>> INSTANCE_SOURCE.KIND_SHIFT;
const boxOf = (feed: DistanceFieldFeed, row: number) => {
  const out = [0, 0, 0, 0, 0, 0];
  feed.table.worldBox(row, out);
  return out;
};

describe("the distance field's feed (ADR 0784 §2, T18)", () => {
  it("puts each built-in mesh in as its analytic shape, where its node is", async () => {
    const { feed, world } = await setup();
    const shapes = ["cube", "sphere", "capsule", "cylinder", "plane", "quad"];
    shapes.forEach((s, i) => {
      const r = GameObject.create(s).addComponent(MeshRenderer);
      r.mesh = `builtin:${s}`;
      r.node.transform!.position.set(i * 10, 1, 0);
    });
    feed.update(world);
    expect(feed.table.count).toBe(6);
    expect(feed.table.changed.subarray(0, feed.table.changedCount).length).toBe(6);
    expect([0, 1, 2, 3, 4, 5].map((r) => kindOf(feed, r))).toEqual([INSTANCE_SOURCE.BOX, INSTANCE_SOURCE.SPHERE, INSTANCE_SOURCE.CAPSULE, INSTANCE_SOURCE.CYLINDER, INSTANCE_SOURCE.PLANE, INSTANCE_SOURCE.QUAD]);
    expect(boxOf(feed, 0)).toEqual([-0.5, 0.5, -0.5, 0.5, 1.5, 0.5]);
    expect(boxOf(feed, 2)).toEqual([19.5, 0, -0.5, 20.5, 2, 0.5]);
    expect(feed.table.u32[4 * INSTANCE.WORDS + INSTANCE.FLAGS]! & INSTANCE_FLAGS.TWO_SIDED).toBe(INSTANCE_FLAGS.TWO_SIDED);
    expect(feed.counts).toEqual({ renderers: 6, meshesWithoutField: 0 });
  });

  it("changes nothing on a steady frame", async () => {
    const { feed, world } = await setup();
    GameObject.create("a").addComponent(MeshRenderer);
    feed.update(world);
    feed.table.takeChanges();
    feed.update(world);
    expect(feed.table.changedCount).toBe(0);
    expect(feed.table.dirtyBoxCount).toBe(0);
    expect(feed.table.movingCount).toBe(0);
  });

  it("moves a row with its node, as a mover", async () => {
    const { feed, world } = await setup();
    const r = GameObject.create("a").addComponent(MeshRenderer);
    feed.update(world);
    feed.table.takeChanges();
    r.node.transform!.position.set(3, 0, 0);
    feed.update(world);
    expect(boxOf(feed, 0)).toEqual([2.5, -0.5, -0.5, 3.5, 0.5, 0.5]);
    expect(feed.table.isMoving(0)).toBe(true);
  });

  it("takes a renderer out when it is disabled, opted out, destroyed or its mesh changes", async () => {
    const { engine, feed, world } = await setup();
    const a = GameObject.create("a").addComponent(MeshRenderer);
    const b = GameObject.create("b").addComponent(MeshRenderer);
    const c = GameObject.create("c").addComponent(MeshRenderer);
    const d = GameObject.create("d").addComponent(MeshRenderer);
    feed.update(world);
    expect(feed.table.count).toBe(4);
    a.enabled = false;
    b.distanceField = false;
    GameObject.destroy(c.node);
    engine.step(1 / 60); // destruction lands at the frame's end
    feed.update(world);
    expect(feed.table.count).toBe(1);
    d.mesh = "builtin:sphere";
    feed.update(world);
    expect(feed.table.count).toBe(1);
    const live = [...Array(feed.table.capacity).keys()].filter((row) => kindOf(feed, row) !== INSTANCE_SOURCE.NONE);
    expect(live.map((row) => kindOf(feed, row))).toEqual([INSTANCE_SOURCE.SPHERE]);
    a.enabled = true;
    feed.update(world);
    expect(feed.table.count).toBe(2);
  });

  it("takes in an opt-out, a mesh change and a move between steady frames (ADR 0793: only what changed is read)", async () => {
    const { feed, world } = await setup();
    const a = GameObject.create("a").addComponent(MeshRenderer);
    const b = GameObject.create("b").addComponent(MeshRenderer);
    feed.update(world);
    feed.update(world);
    expect(feed.table.count).toBe(2);
    a.distanceField = false;
    feed.update(world);
    expect(feed.table.count).toBe(1);
    a.distanceField = true;
    feed.update(world);
    expect(feed.table.count).toBe(2);
    b.mesh = "builtin:sphere";
    feed.update(world);
    const live = [...Array(feed.table.capacity).keys()].filter((row) => kindOf(feed, row) === INSTANCE_SOURCE.SPHERE);
    expect(live.length).toBe(1);
    b.node.transform!.position.set(5, 0, 0);
    feed.update(world);
    expect(boxOf(feed, live[0]!)).toEqual([4.5, -0.5, -0.5, 5.5, 0.5, 0.5]);
  });

  it("puts a terrain in through its hook, as a heightmap row over its samples", async () => {
    const { feed, heightmaps } = await setup();
    const map = { heights: new Float32Array([0, 1, 2, 3, 4, 5]), columns: 3, rows: 2, cell: 2 };
    feed.setTerrain("ground", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1], map);
    expect(feed.table.count).toBe(1);
    expect(kindOf(feed, 0)).toBe(INSTANCE_SOURCE.HEIGHTMAP);
    expect(heightmaps.get(0)).toBe(map);
    expect(boxOf(feed, 0)).toEqual([10, -8, 0, 14, 5, 2]);
    feed.setTerrain("ground", null, null);
    expect(feed.table.count).toBe(0);
    expect(heightmaps.get(0)).toBeNull();
  });

  it("moves a terrain given the same heights again without uploading them, and replaces them when they're new", async () => {
    const { feed, heightmaps } = await setup();
    const map = { heights: new Float32Array([0, 1, 2, 3]), columns: 2, rows: 2, cell: 1 };
    feed.setTerrain("ground", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], map);
    heightmaps.clear();
    feed.setTerrain("ground", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1], map);
    expect(heightmaps.size).toBe(0);
    expect(feed.table.count).toBe(1);
    expect(boxOf(feed, 0)).toEqual([5, -4, 0, 6, 3, 1]);
    const higher = { ...map, heights: new Float32Array([10, 10, 10, 10]) };
    feed.setTerrain("ground", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1], higher);
    expect([...heightmaps.values()]).toEqual([higher]);
    expect(feed.table.count).toBe(1);
  });

  it("lists a mesh without a field as a row that merges nothing, counted, over its vertices' box", async () => {
    const { feed, world } = await setup();
    const crate = readFileSync(new URL("../../../../samples/playground3d/models/crate.obj", import.meta.url)).toString("base64");
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "models/nofield.obj": `data:application/octet-stream;base64,${crate}` }));
    const [mesh] = await loadMeshes("asset:models/nofield.obj");
    const r = GameObject.create("crate").addComponent(MeshRenderer);
    r.mesh = "asset:models/nofield.obj";
    r.node.transform!.position.set(5, 0, 0);
    feed.update(world);
    expect(feed.table.count).toBe(1);
    const source = feed.table.u32[INSTANCE.SOURCE]!;
    expect(source >>> INSTANCE_SOURCE.KIND_SHIFT).toBe(INSTANCE_SOURCE.MESH);
    expect(source & INSTANCE_SOURCE.INDEX_MASK).toBe(INSTANCE_SOURCE.INDEX_MASK);
    expect(feed.counts).toEqual({ renderers: 1, meshesWithoutField: 1 });
    // The box is the vertices' box, moved with the node.
    const p = mesh!.data.positions;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      lo = Math.min(lo, p[i]!);
      hi = Math.max(hi, p[i]!);
    }
    const box = boxOf(feed, 0);
    expect(box[0]).toBeCloseTo(lo + 5, 4);
    expect(box[3]).toBeCloseTo(hi + 5, 4);
  });
});

describe("the feed across a render origin rebase (ADR 0786 §3.2, T17)", () => {
  it("moves every row with the space, not as a move: no mover, no dirty box, the shift handed to the field once", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    const world = engine.world;
    const space = renderSpace(world);
    space.begin(5000, 0, 0); // origin 5,120
    const feed = new DistanceFieldFeed(recordingField().field, 64, () => space.frame);
    const r = GameObject.create("crate").addComponent(MeshRenderer);
    r.node.transform!.position.set(5000, 1, 0);
    const map = { heights: new Float32Array([0, 1, 2, 3]), columns: 2, rows: 2, cell: 1 };
    const ground = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, Math.fround(x), 0, 0, 1];
    feed.setTerrain("ground", ground(4990 - 5120), map);
    feed.update(world);
    expect(boxOf(feed, 1)).toEqual([-120.5, 0.5, -0.5, -119.5, 1.5, 0.5]);
    expect(feed.takeOriginShift()).toBeNull();
    feed.table.takeChanges();
    for (let i = 0; i <= STILL_FRAMES; i++) feed.table.endFrame();
    feed.table.takeChanges();

    expect(space.begin(5900, 0, 0)).toBe(true); // origin 6,144
    feed.setTerrain("ground", ground(4990 - 6144), map); // the terrain's drawing, re-placed in the new space
    feed.update(world);
    expect(boxOf(feed, 1)).toEqual([-1144.5, 0.5, -0.5, -1143.5, 1.5, 0.5]);
    expect(boxOf(feed, 0)[0]).toBeCloseTo(4990 - 6144, 3);
    expect(feed.table.dirtyBoxCount).toBe(0);
    expect(feed.table.movingCount).toBe(0);
    expect(feed.table.changedCount).toBe(2); // uploaded again
    expect(Array.from(feed.takeOriginShift()!)).toEqual([1024, 0, 0]);
    expect(feed.takeOriginShift()).toBeNull();
  });

  it("holds shown static blocks' rows (ADR 0786 T14) at their cell's origin less the render origin, until they're hidden", async () => {
    const { feed, world } = await setup();
    const floats = new Float32Array(2 * STATIC_ROW.WORDS);
    floats.set([1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0], STATIC_ROW.MATRIX);
    floats.set([1, 0, 0, 9, 0, 1, 0, 0, 0, 0, 1, 0], STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
    renderSpace(world).moveTo(4096, 0, 0);
    const block = { origin: [4100, 1, 0] as [number, number, number], floats, fieldRows: [0, 1], fieldMeshes: ["builtin:cube", "builtin:sphere"], lights: [] };
    staticContent(world).add(block);
    feed.update(world);
    expect(feed.table.count).toBe(2);
    expect(boxOf(feed, 0)).toEqual([6.5, 0.5, -0.5, 7.5, 1.5, 0.5]);
    expect(kindOf(feed, 1)).toBe(INSTANCE_SOURCE.SPHERE);
    feed.table.takeChanges();
    feed.update(world);
    expect(feed.table.changedCount).toBe(0);
    staticContent(world).remove(block);
    feed.update(world);
    expect(feed.table.count).toBe(0);
  });

  it("holds a drawn HLOD proxy (ADR 0786 §2.4) as still rows at its origin less the render origin, with the field its entry carries", async () => {
    const { feed, world } = await setup();
    const box = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2]);
    const field = { key: "slab", field: { dims: [2, 2, 2] as const, mipDims: [1, 1, 1] as const, min: [-1, -1, -1] as const, voxel: 2, flags: 0, triangles: 4, voxels: new Uint8Array(8), mip: new Uint8Array(1) } };
    const streams = { positions: box, normals: null, uvs: null, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] };
    const meshes = [{ material: "a", streams, indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, { material: "b", streams, indices: new Uint32Array([0, 1, 2]) }];
    const bytes = writeHlodProxyEntry({ cell: "0,0,0", layer: "near", origin: [5000, 10, -3000], meshes, sourceTriangles: 3, triangles: 3, bounds: [0, 0, 0, 2, 2, 2] }, null, { fields: [field, null] });
    const view = new HlodProxyView(world, { settings: { cellSize: 128 } as PartitionHlodSetup["settings"], cells: [{ key: cellKeyText(cellKey(0, 0, 0, 0), true) }], hlodCells: [{ layer: 0, key: "0,0,0", bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 }], layers: [{ cells: 1 }] });
    let cellShown = false;
    const input = { cellShown: () => cellShown, proxyReady: () => true, proxyBytes: () => bytes };
    renderSpace(world).moveTo(4096, 0, -2048);
    view.select(input, 0);
    feed.update(world);
    // The mesh with a field merges it (a mesh number), the one without merges nothing; both at origin − O.
    expect(feed.table.count).toBe(2);
    const source = (row: number) => feed.table.u32[row * INSTANCE.WORDS + INSTANCE.SOURCE]!;
    expect(source(0) >>> INSTANCE_SOURCE.KIND_SHIFT).toBe(INSTANCE_SOURCE.MESH);
    expect(source(0) & INSTANCE_SOURCE.INDEX_MASK).not.toBe(INSTANCE_SOURCE.INDEX_MASK);
    expect(source(1) & INSTANCE_SOURCE.INDEX_MASK).toBe(INSTANCE_SOURCE.INDEX_MASK);
    expect(boxOf(feed, 0)).toEqual([903, 9, -953, 907, 13, -949]); // the field's box: min + dims × voxel
    // Still: a steady frame changes nothing.
    feed.table.takeChanges();
    view.select(input, 0);
    feed.update(world);
    expect(feed.table.changedCount).toBe(0);
    // Its cell shown, the proxy isn't drawn: out of the field.
    cellShown = true;
    view.select(input, 0);
    feed.update(world);
    expect(feed.table.count).toBe(0);
  });
});
