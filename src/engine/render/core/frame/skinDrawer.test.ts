import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type MeshData, type ModelMesh } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Light } from "../../components";
import type { RenderFeature, SkinHost } from "../../feature/host";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { skinnedSourceOf, type SkinnedModelFields, type SkinnedMeshSource } from "../../skinning/skinData";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, MESH, MESH_STREAMS, MORPH_WEIGHT, OCCLUSION_ROLE_NONE, OCCLUSION_ROLE_OCCLUDEE, PASS_NAME_COLOUR, PASS_NAME_SHADOW_FIRST, SKIN_FLAGS, SKIN_INSTANCE } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext, type RowWriter } from "./hooks";
import { skinDrawer } from "./skinDrawer";
import "./parts";

/** Just enough DOM for a surface in Node (as `worldRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

let context: CoreFrameContext | null = null;
let unregister: (() => void)[] = [];
let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Graphics.virtualShadows = false; // the cascades: the virtual maps have tests of their own
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  unregister = [
    registerRowWriter(() => (made): RowWriter => {
      context = made;
      return { sync() {} };
    }),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  context = null;
  for (const off of unregister) off();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(world: World): Promise<CoreHost> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return context!.host;
}

async function frames(world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    world.advanceClock(1 / 60); // a frame number of its own: the draw log is the newest frame's
    surface!.sync(world);
    surface!.render(world);
    await tick();
  }
}

/** The port the plugin's feature is handed by the drawer's core half, and the feature it answers. */
function drawer(): { skin: SkinHost; feature: RenderFeature } {
  let skin: SkinHost | null = null;
  const own = { dispose() {} } as unknown as RenderFeature;
  const feature = skinDrawer(context!, {
    feature: (port) => {
      skin = port;
      return own;
    },
  });
  return { skin: skin!, feature };
}

/** A quad of four vertices with a skin of four influences, `targets` morph targets and tangents: a skinned model mesh. */
function quad(targets = 1): SkinnedMeshSource {
  const data = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: null,
    indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    groups: [],
  } as unknown as MeshData;
  const fields: SkinnedModelFields = {
    skin: { influences: 4, joints: [0, 0, 0, 0, 1, 0, 0, 0, 2, 1, 0, 0, 1, 2, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 0.25, 0.75, 0, 0] },
    morphTargets: Array.from({ length: targets }, (_, t) => ({ name: `t${t}`, positions: new Float32Array(12).fill(0.25 * (t + 1)), normals: null })),
    tangents: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, -1, 1, 0, 0, -1]),
  };
  const model = { name: "Quad", data, surfaces: [DEFAULT_SLOT], ...fields } as ModelMesh;
  return skinnedSourceOf(model);
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const joints = (n: number): Float32Array => new Float32Array(Array.from({ length: n }, () => IDENTITY).flat());
const AT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 4, 5, 1];

/** The live rows of the skin instance table. */
function liveSkins(host: CoreHost): number[] {
  const flags = host.table(SKIN_INSTANCE).flags, rows: number[] = [];
  for (let row = 1; row < flags.length; row++) if (flags[row]! & SKIN_FLAGS.LIVE) rows.push(row);
  return rows;
}

describe("the skinning drawer's core half (task D14 part 1)", () => {
  it("a skinned drawable is a drawable row that names a skin instance row, its mesh's bytes hold the joints and the morphs, and its palette is in the arena", async () => {
    const world = World.require();
    const host = await start(world);
    await frames(world, 2);
    const copied = host.palettes.copiedBytes;
    const { skin } = drawer();
    const palette = skin.palette("hero");
    skin.writePalette(palette, joints(3));
    const drawn = skin.create(quad(), "hero");
    expect(drawn.levelCount).toBe(1);
    expect(drawn.drawable).toBe(0); // no row until a frame writes one
    drawn.setPalette(palette);
    drawn.setMorphWeights([0.5]);
    drawn.setWorldMatrix(AT, 0);
    drawn.setEnabled(true);
    drawn.setShadows(true, false);
    drawn.setLayer(3);
    drawn.dispatch();
    skin.endDispatches();
    await frames(world, 3);

    const row = drawn.drawable & HANDLE_INDEX_MASK;
    expect(row).not.toBe(0);
    expect(drawn.level(2)).toBe(drawn.drawable);
    const d = host.table(DRAWABLE);
    expect(d.flags[row]).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.CAST_SHADOW | DRAWABLE_FLAGS.SKINNED);
    expect(d.layerMask[row]).toBe(1 << 3);
    // the skin instance: live, of the drawable's mesh, its palette's run in the arena and its one morph weight
    const skins = liveSkins(host);
    expect(skins).toHaveLength(1);
    expect(d.skinMeshInstance[row]).toBe(skins[0]);
    const t = host.table(SKIN_INSTANCE), s = skins[0]!;
    expect(t.palette[s]).toBeGreaterThan(0); // joint 0 is the arena's header
    expect(d.skinPalette[row]).toBe(t.palette[s]);
    expect(t.joints[s]).toBe(3);
    expect([t.morphFirst[s], t.morphCount[s]]).toEqual([0, 1]);
    expect(host.table(MORPH_WEIGHT).weight[0]).toBe(0.5);
    // its mesh row: the streams the core's skin kernel reads, beside the tangents a draw binds
    const mesh = t.mesh[s]! & HANDLE_INDEX_MASK, m = host.table(MESH);
    expect(m.streams[mesh]).toBe(MESH_STREAMS.TANGENT | MESH_STREAMS.JOINTS | MESH_STREAMS.MORPHS);
    expect(m.vertexCount[mesh]).toBe(4);
    // its batch is opaque and yet not culled on the GPU: the cull's kind draws a mesh's own buffers, the rest pose
    const b = host.table(BATCH), batches: number[] = [];
    for (let at = 1; at < b.flags.length; at++) if (b.flags[at]! & BATCH_FLAGS.LIVE && (b.mesh[at]! & HANDLE_INDEX_MASK) === mesh) batches.push(at);
    expect(batches).toHaveLength(1);
    expect(b.flags[batches[0]!]! & (BATCH_FLAGS.THIN | BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.GPU_CULLED)).toBe(BATCH_FLAGS.THIN | BATCH_FLAGS.CAST_SHADOW);
    // the palette's upload has a caller: three joints of 48 bytes were copied into the arena
    expect(host.palettes.copiedBytes - copied).toBe(3 * 48);
    expect(host.palettes.joints).toBe(1 + 3);
    // the core counts the row live, and said nothing of it
    expect(host.diagnostics().rowsLiveHigh[SKIN_INSTANCE.id - 16]).toBe(1);
    expect(vi.mocked(console.warn).mock.calls.map((call) => String(call[0])).filter((text) => /skin|refus|mesh/i.test(text))).toEqual([]);
  });

  it("a palette written with another number of joints is laid out again and its skin instances are written again; a freed one names none", async () => {
    const world = World.require();
    const host = await start(world);
    const { skin } = drawer();
    const first = skin.palette("a"), second = skin.palette("b");
    skin.writePalette(first, joints(2));
    skin.writePalette(second, joints(2));
    const drawn = skin.create(quad(0), "a");
    drawn.setPalette(second);
    drawn.setEnabled(true);
    await frames(world, 3);
    const t = host.table(SKIN_INSTANCE), s = liveSkins(host)[0]!;
    expect([t.palette[s], t.joints[s]]).toEqual([3, 2]); // after the header and the first palette's two joints
    expect(t.morphCount[s]).toBe(0);
    skin.writePalette(second, joints(5));
    await frames(world, 2);
    expect(t.joints[s]).toBe(5);
    expect(t.palette[s]).toBe(host.table(DRAWABLE).skinPalette[drawn.drawable & HANDLE_INDEX_MASK]);
    expect(host.palettes.joints).toBeGreaterThanOrEqual(1 + 2 + 5);
    skin.freePalette(second);
    await frames(world, 2);
    expect([t.palette[s], t.joints[s]]).toEqual([0, 0]);
  });

  it("the morph weights are the list's rows in the drawables' order, and a drawable that goes gives its rows back", async () => {
    const world = World.require();
    const host = await start(world);
    const { skin, feature } = drawer();
    const a = skin.create(quad(2), "a"), b = skin.create(quad(3), "b");
    a.setEnabled(true);
    b.setEnabled(true);
    a.setMorphWeights([0.25, 0.5]);
    b.setMorphWeights([1, 2, 3]);
    await frames(world, 3);
    const t = host.table(SKIN_INSTANCE);
    const of = (handle: number): number => host.table(DRAWABLE).skinMeshInstance[handle & HANDLE_INDEX_MASK]!;
    expect([t.morphFirst[of(a.drawable)], t.morphCount[of(a.drawable)]]).toEqual([0, 2]);
    expect([t.morphFirst[of(b.drawable)], t.morphCount[of(b.drawable)]]).toEqual([2, 3]);
    expect(Array.from(host.table(MORPH_WEIGHT).weight.subarray(0, 5))).toEqual([0.25, 0.5, 1, 2, 3]);
    // the two draw one model mesh each: two mesh rows, two skin instances
    expect(liveSkins(host)).toHaveLength(2);
    const second = of(b.drawable);
    a.dispose();
    await frames(world, 2);
    expect(liveSkins(host)).toEqual([second]);
    expect([t.morphFirst[second], t.morphCount[second]]).toEqual([0, 3]);
    expect(Array.from(host.table(MORPH_WEIGHT).weight.subarray(0, 3))).toEqual([1, 2, 3]);
    // the feature's dispose frees what the drawer still holds
    feature.dispose();
    await frames(world, 2);
    expect(liveSkins(host)).toEqual([]);
  });
});

/**
 * The quad with generated levels as a model's are (`models/lod/meshLods.ts`): level 1 is the quad's vertex arrays
 * under one triangle's indices; level 2 has vertex arrays of its own (which no generated level has).
 */
function quadWithLevels(): SkinnedMeshSource {
  const lod0 = { ...quad(1).model } as { -readonly [K in keyof ModelMesh]: ModelMesh[K] };
  const coarse = { ...lod0, data: { ...lod0.data, indices: new Uint32Array([0, 1, 2]) } } as ModelMesh;
  const foreign = { ...lod0, data: { ...lod0.data, positions: new Float32Array(lod0.data.positions), indices: new Uint32Array([1, 3, 2]) } } as ModelMesh;
  const level = (mesh: ModelMesh, error: number) => ({ mesh, error, drawError: error, triangles: mesh.data.indices.length / 3 });
  lod0.lods = { levels: [level(lod0, 0), level(coarse, 0.01), level(foreign, 0.02)], occluder: null, bounds: [0, 0, 0, 1, 1, 0], pixelError: 1 };
  return skinnedSourceOf(lod0);
}

/** The rows of the live batches of `host`, by the index count of each one's mesh. */
function batchesByIndices(host: CoreHost): Map<number, number[]> {
  const b = host.table(BATCH), m = host.table(MESH), out = new Map<number, number[]>();
  for (let row = 1; row < b.flags.length; row++) {
    if (!(b.flags[row]! & BATCH_FLAGS.LIVE)) continue;
    const indices = m.indexCount[b.mesh[row]! & HANDLE_INDEX_MASK]!;
    out.set(indices, [...(out.get(indices) ?? []), row]);
  }
  return out;
}

describe("a skinned drawable's levels (task D14b, K42)", () => {
  it("its one row draws each level's batch, a level past the last the last one's; the skin is level 0's, and every level's mesh has the kernel's streams", async () => {
    const world = World.require();
    const host = await start(world);
    const { skin } = drawer();
    const drawn = skin.create(quadWithLevels(), "hero");
    // the levels that share level 0's vertices: one range of the skin's output serves them all
    expect(drawn.levelCount).toBe(2);
    drawn.setEnabled(true);
    await frames(world, 3);
    const row = drawn.drawable & HANDLE_INDEX_MASK;
    expect(row).not.toBe(0);
    expect([drawn.level(0), drawn.level(1), drawn.level(7)]).toEqual([drawn.drawable, drawn.drawable, drawn.drawable]);
    const batches = batchesByIndices(host);
    const fine = batches.get(6)!, coarse = batches.get(3)!;
    expect([fine.length, coarse.length, batches.size]).toEqual([1, 1, 2]);
    const d = host.table(DRAWABLE);
    const levels = (column: Uint32Array): number[] => Array.from(column.subarray(row * 8, row * 8 + 8));
    expect(levels(d.levelBatch)).toEqual([fine[0], ...Array.from({ length: 7 }, () => coarse[0])]);
    expect(levels(d.casterBatch)).toEqual(levels(d.levelBatch));
    expect(d.lodGroup[row]).toBe(0);
    // no batch of a skinned level is culled on the GPU (R150), and each level's mesh row has the kernel's streams and
    // level 0's vertices: the kind draws it from the skin's range
    const b = host.table(BATCH), m = host.table(MESH);
    for (const batch of [fine[0]!, coarse[0]!]) {
      const mesh = b.mesh[batch]! & HANDLE_INDEX_MASK;
      expect(b.flags[batch]! & BATCH_FLAGS.GPU_CULLED).toBe(0);
      expect(m.streams[mesh]).toBe(MESH_STREAMS.TANGENT | MESH_STREAMS.JOINTS | MESH_STREAMS.MORPHS);
      expect(m.vertexCount[mesh]).toBe(4);
    }
    // one skin instance, of level 0's mesh
    const skins = liveSkins(host);
    expect(skins).toHaveLength(1);
    expect(host.table(SKIN_INSTANCE).mesh[skins[0]!]! & HANDLE_INDEX_MASK).toBe(b.mesh[fine[0]!]! & HANDLE_INDEX_MASK);
    // it stops casting: no level casts
    drawn.setShadows(false, true);
    await frames(world, 2);
    expect(levels(d.casterBatch)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(new Set(levels(d.levelBatch)).size).toBe(2);
    // gone: every level's rows are given back
    drawn.dispose();
    await frames(world, 2);
    expect(batchesByIndices(host).size).toBe(0);
  });

  it("a drawable made for a member of an LODGroup draws the level its group chooses in the view, and is tested for occlusion as its member says", async () => {
    const world = World.require();
    const camera = at(GameObject.create("camera"), 0.5, 0.5, -8);
    camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    // a group of two levels, one metre tall: level 0 while it fills half the view's height, level 1 from there on.
    // Its member is a renderer of the group's node (any component an `LODGroup` controls: the plugin's is its
    // `SkinnedMeshRenderer`), which draws nothing of its own here.
    const node = at(GameObject.create("hero"), 0.5, 0.5, 0);
    node.addBehavior(LODGroup, { levels: [0.5, 0.0001], size: 1 } as never);
    const member = GameObject.create("hero mesh", { parent: node }).addBehavior(MeshRenderer, { mesh: "" } as never) as MeshRenderer;
    const host = await start(world);
    const { skin } = drawer();
    const drawn = skin.create(quadWithLevels(), "hero", member);
    drawn.setWorldMatrix(HERE, 0);
    drawn.setEnabled(true);
    drawn.setShadows(false, false);
    const colour = async (): Promise<number[]> => {
      await frames(world);
      const draws = (surface!.diagnostics().draws ?? []) as readonly CoreDraw[];
      return draws.filter((d) => d.passName === PASS_NAME_COLOUR && (d.count === 6 || d.count === 3)).map((d) => d.count);
    };
    // eight metres away it is a ninth of the view's height: level 1, the one triangle
    let counts: number[] = [];
    for (let i = 0; i < 60 && counts.length === 0; i++) counts = await colour();
    expect(counts).toEqual([3]);
    // (the table's views are asked for anew at each read: frames between may grow the core's memory, which detaches
    // a view held across them)
    const row = drawn.drawable & HANDLE_INDEX_MASK, d = () => host.table(DRAWABLE);
    expect(d().lodGroup[row]).not.toBe(0);
    // one metre away it fills most of it: level 0
    camera.transform!.position.set(0.5, 0.5, -1);
    counts = [];
    for (let i = 0; i < 60 && !counts.includes(6); i++) counts = await colour();
    expect(counts).toEqual([6]);
    // and back: the level changes again (nothing of the drawable's rows was written between)
    camera.transform!.position.set(0.5, 0.5, -8);
    for (let i = 0; i < 60 && !counts.includes(3); i++) counts = await colour();
    expect(counts).toEqual([3]);
    // its occlusion role is its member's: tested (by its pose's bounds) and never an occluder; "none": never hidden
    expect([d().occlusionRole[row], d().flags[row]! & DRAWABLE_FLAGS.OCCLUDABLE]).toEqual([OCCLUSION_ROLE_OCCLUDEE, DRAWABLE_FLAGS.OCCLUDABLE]);
    member.occlusion = "none";
    await frames(world, 2);
    expect([d().occlusionRole[row], d().flags[row]! & DRAWABLE_FLAGS.OCCLUDABLE]).toEqual([OCCLUSION_ROLE_NONE, 0]);
    // the member leaves its group (the group is disabled): level 0 at any distance
    node.getBehavior(LODGroup)!.enabled = false;
    counts = [];
    for (let i = 0; i < 60 && !counts.includes(6); i++) counts = await colour();
    expect(counts).toEqual([6]);
    expect(d().lodGroup[row]).toBe(0);
  });
});

/** A node at (x, y, z). */
function at(node: GameObject, x: number, y: number, z: number): GameObject {
  node.transform!.position.set(x, y, z);
  return node;
}

/** `n` joints that move what they deform by `x` along x. */
const moved = (n: number, x: number): Float32Array => new Float32Array(Array.from({ length: n }, () => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0]).flat());
const HERE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** One frame, and the quad's draws in it (its six indices; nothing else of these scenes has six) in passes named `pass`. */
async function quadDraws(world: World, pass: number): Promise<CoreDraw[]> {
  await frames(world);
  return ((surface!.diagnostics().draws ?? []) as readonly CoreDraw[]).filter((d) => d.passName === pass && d.count === 6);
}

describe("a skinned drawable's bounds are its pose's (task D14b, K40)", () => {
  it("a pose well outside the rest box, the camera on the pose and off the rest box, is drawn; and culled again where its bounds leave the view", async () => {
    const world = World.require();
    // the camera looks along +z at x 50.5: 8 m away its view is under 10 m to either side, so the rest box (x 0 to 1) is off it
    at(GameObject.create("camera"), 50.5, 0.5, -8).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    const host = await start(world);
    const { skin } = drawer();
    const palette = skin.palette("hero");
    skin.writePalette(palette, moved(3, 50));
    const drawn = skin.create(quad(0), "hero");
    drawn.setPalette(palette);
    drawn.setWorldMatrix(HERE, 0);
    drawn.setEnabled(true);
    drawn.setShadows(false, false);
    // no bounds given yet: the rest box, which the camera does not see
    for (let i = 0; i < 6; i++) expect(await quadDraws(world, PASS_NAME_COLOUR)).toEqual([]);
    const row = drawn.drawable & HANDLE_INDEX_MASK;
    expect(row).not.toBe(0);
    const box = (): number[] => Array.from(host.table(DRAWABLE).worldBounds.subarray(row * 8, row * 8 + 8)).filter((_, i) => i % 4 !== 3);
    for (const [i, value] of [0, 0, 0, 1, 1, 0].entries()) expect(box()[i]).toBeCloseTo(value, 4);
    // the pose's bounds, as the animation gives them at each dispatch
    drawn.setBounds([50, 0, 0, 51, 1, 0]);
    let draws: CoreDraw[] = [];
    for (let i = 0; i < 60 && draws.length === 0; i++) draws = await quadDraws(world, PASS_NAME_COLOUR);
    expect(draws.map((d) => d.instances)).toEqual([1]);
    for (const [i, value] of [50, 0, 0, 51, 1, 0].entries()) expect(box()[i]).toBeCloseTo(value, 4);
    // the same box again writes nothing; another one moves the bounds with it, off the view again
    for (let i = 0; i < 3; i++) {
      drawn.setBounds([50, 0, 0, 51, 1, 0]);
      expect(await quadDraws(world, PASS_NAME_COLOUR)).toHaveLength(1);
    }
    drawn.setBounds([-51, 0, 0, -50, 1, 0]);
    expect(await quadDraws(world, PASS_NAME_COLOUR)).toEqual([]);
    for (const [i, value] of [-51, 0, 0, -50, 1, 0].entries()) expect(box()[i]).toBeCloseTo(value, 4);
    // its bounds are its own: a second drawable of the same mesh keeps the rest box until it is given one
    const other = skin.create(drawn.source, "other");
    other.setPalette(palette);
    other.setWorldMatrix(HERE, 0);
    other.setEnabled(true);
    drawn.setBounds([50, 0, 0, 51, 1, 0]);
    await frames(world, 3);
    const second = other.drawable & HANDLE_INDEX_MASK;
    expect(Array.from(host.table(DRAWABLE).worldBounds.subarray(second * 8, second * 8 + 3)).map((v) => Math.round(v) + 0)).toEqual([0, 0, 0]);
    expect(await quadDraws(world, PASS_NAME_COLOUR)).toHaveLength(1);
    // a drawable that goes gives its bounds' row back; the next one's bounds are its own, in a row handed out again
    const meshesLive = host.diagnostics().rowsLiveHigh[MESH.id - 1];
    drawn.dispose();
    other.dispose();
    await frames(world, 2);
    const third = skin.create(drawn.source, "third");
    third.setPalette(palette);
    third.setWorldMatrix(HERE, 0);
    third.setEnabled(true);
    third.setShadows(false, false);
    third.setBounds([50, 0, 0, 51, 1, 0]);
    draws = [];
    for (let i = 0; i < 60 && draws.length === 0; i++) draws = await quadDraws(world, PASS_NAME_COLOUR);
    expect(draws).toHaveLength(1);
    expect(host.diagnostics().rowsLiveHigh[MESH.id - 1]).toBe(meshesLive);
    expect(vi.mocked(console.warn).mock.calls.map((call) => String(call[0])).filter((text) => /skin|refus|mesh|stale/i.test(text))).toEqual([]);
  });

  it("a skinned caster is drawn into the sun's maps every frame, still or not, and where its pose's bounds put it", async () => {
    const world = World.require();
    at(GameObject.create("camera"), 0.5, 0.5, -8).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    const sun = GameObject.create("Sun");
    sun.transform!.eulerAngles = [0.9, -0.5, 0];
    sun.addBehavior(Light, { type: "directional", intensity: 1.4, castShadows: true, sun: true } as never);
    await start(world);
    const { skin } = drawer();
    const drawn = skin.create(quad(0), "hero");
    drawn.setWorldMatrix(HERE, 0);
    drawn.setEnabled(true);
    drawn.setShadows(true, true);
    let cast = 0;
    for (let i = 0; i < 60 && cast === 0; i++) cast = (await quadDraws(world, PASS_NAME_SHADOW_FIRST)).length;
    expect(cast).toBeGreaterThan(0);
    // (the skin kind's outputs are made and its casters' pipelines come: the frames between, the maps wait for them)
    await frames(world, 16);
    // nothing of its rows is written from here on, and its vertices still move: no map keeps it from the frame before
    for (let i = 0; i < 12; i++) expect((await quadDraws(world, PASS_NAME_SHADOW_FIRST)).length).toBeGreaterThan(0);
    // its pose leaves the view and every cascade with it: nothing casts; back, it casts again
    drawn.setBounds([5000, 0, 0, 5001, 1, 0]);
    await frames(world, 2);
    expect(await quadDraws(world, PASS_NAME_SHADOW_FIRST)).toEqual([]);
    drawn.setBounds([0, 0, 0, 1, 1, 0]);
    await frames(world);
    expect((await quadDraws(world, PASS_NAME_SHADOW_FIRST)).length).toBeGreaterThan(0);
  });

  it("a frame that gives every drawable another box allocates nothing in the drawer", async () => {
    const world = World.require();
    at(GameObject.create("camera"), 0.5, 0.5, -8).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    await start(world);
    const { skin } = drawer();
    const source = quad(1);
    const drawn = Array.from({ length: 8 }, (_, i) => skin.create(source, `d${i}`));
    for (const d of drawn) {
      d.setWorldMatrix(HERE, 0);
      d.setEnabled(true);
    }
    await frames(world, 20);
    const box: [number, number, number, number, number, number] = [0, 0, 0, 1, 1, 0];
    let n = 0;
    const steady = (): void => {
      n++;
      box[3] = 1 + (n % 7) * 0.125;
      for (let i = 0; i < drawn.length; i++) {
        drawn[i]!.setBounds(box);
        drawn[i]!.setMorphWeights(box);
      }
      world.advanceClock(1 / 60);
      surface!.sync(world);
      surface!.render(world);
    };
    expect(await steadyAllocations(/frame[\\/](skinDrawer|worldRows)/, steady, { tries: 40 })).toEqual([]);
    const rows = context!.host.table(DRAWABLE).worldBounds, row = drawn[7]!.drawable & HANDLE_INDEX_MASK;
    expect(rows[row * 8 + 4]).toBeCloseTo(box[3], 4);
  }, 120_000);
});

describe("the frame deforms the skinned drawables it draws (task D14b, K39 and K43)", () => {
  it("the diagnostics' skinned vertices are those of the drawables a view draws: one whose pose is off the view is not deformed, and is again when it is back", async () => {
    const world = World.require();
    at(GameObject.create("camera"), 0.5, 0.5, -8).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    const host = await start(world);
    const { skin } = drawer();
    const source = quad(0);
    // three drawables of the quad (four vertices each), none casting: only the view draws them
    const drawn = [0, 1, 2].map((i) => skin.create(source, `d${i}`));
    const palette = skin.palette("three");
    skin.writePalette(palette, joints(3));
    for (const d of drawn) {
      d.setPalette(palette);
      d.setWorldMatrix(HERE, 0);
      d.setEnabled(true);
      d.setShadows(false, false);
    }
    const skinned = async (): Promise<number> => {
      await frames(world);
      return host.diagnostics().skinnedVertices;
    };
    // (the kind's outputs are made and its kernel's pipeline comes: nothing is deformed until then)
    let vertices = 0;
    for (let i = 0; i < 60 && vertices === 0; i++) vertices = await skinned();
    expect(vertices).toBe(12);
    // one's pose leaves the view (its bounds say so): the other two's vertices; two: one's; all three: none
    drawn[0]!.setBounds([500, 0, 0, 501, 1, 0]);
    expect(await skinned()).toBe(8);
    drawn[1]!.setBounds([500, 0, 0, 501, 1, 0]);
    expect(await skinned()).toBe(4);
    drawn[2]!.setEnabled(false);
    expect(await skinned()).toBe(0);
    expect(await skinned()).toBe(0);
    // back in the view: deformed in the frame they are back in
    drawn[0]!.setBounds([0, 0, 0, 1, 1, 0]);
    drawn[2]!.setEnabled(true);
    expect(await skinned()).toBe(8);
    // a drawable that goes is no longer deformed
    drawn[0]!.dispose();
    expect(await skinned()).toBe(4);
    expect(vi.mocked(console.warn).mock.calls.map((call) => String(call[0])).filter((text) => /skin|refus|mesh|stale/i.test(text))).toEqual([]);
  });
});
