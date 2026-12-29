import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type MeshData, type ModelMesh } from "../../../scene/models";
import type { RenderFeature, SkinHost } from "../../feature/host";
import { Graphics } from "../../Graphics";
import { skinnedSourceOf, type SkinnedModelFields, type SkinnedMeshSource } from "../../skinning/skinData";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, MESH, MESH_STREAMS, MORPH_WEIGHT, SKIN_FLAGS, SKIN_INSTANCE } from "../abi";
import type { CoreHost } from "../CoreHost";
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
    expect(d.flags[row]).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.CAST_SHADOW);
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
