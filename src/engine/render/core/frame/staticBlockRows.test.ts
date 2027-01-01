import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager } from "../../../index";
import { DRAW_FLAGS, NO_INDEX } from "../../../scene/partition/cellFile";
import { Graphics } from "../../Graphics";
import { STATIC_ROW, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE, MATERIAL_SURFACE_TRANSPARENT, MESH, OCCLUSION_ROLE_OCCLUDER, STATIC_BLOCK, STATIC_BLOCK_FLAGS, TABLE_BATCH, TABLE_DRAWABLE, TABLE_MATERIAL, TABLE_MESH } from "../abi";
import { loadModel } from "../../../scene/models";
import type { CoreHost } from "../CoreHost";
import { NO_VIS_SLOT } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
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

let host: CoreHost | null = null;
let unregister: (() => void)[] = [];
let surface: CoreSurface | null = null;
let tier = "";
/** The project's files, served as they are now (a test changes one and calls `Assets.notifyChanged`). */
let files: Record<string, unknown> = {};

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  files = { "s.json": { format: "myco.scene@1", nodes: [] }, "red.material.json": { format: "myco.material@1", shader: "lit", color: "#ff0000" } };
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  unregister = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
  for (const off of unregister) off();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(world: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return s;
}

async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

const live = (table: number): number => host!.diagnostics().rowsLive[table]!;

/** Live rows of the static block table (the core's count stops at the first 16 tables): those flagged `LIVE`. */
function liveBlocks(): number {
  const flags = host!.table(STATIC_BLOCK).flags;
  let n = 0;
  for (let row = 1; row < flags.length; row++) if (flags[row]! & STATIC_BLOCK_FLAGS.LIVE) n++;
  return n;
}

/** An embedded glTF of one triangle `size` metres wide, as a data URL: a model that loads (asynchronously) rather than a builtin. */
function triangle(size = 1): string {
  const bin = new Uint8Array(36 + 8);
  bin.set(new Uint8Array(new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0]).buffer), 0);
  bin.set(new Uint8Array(new Uint16Array([0, 1, 2, 0]).buffer), 36);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Tri", mesh: 0 }],
    meshes: [{ name: "Tri", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ name: "Bark", pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [size, size, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}`, byteLength: bin.length }],
  };
  return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(json)).toString("base64")}`;
}

/** The live drawable rows of a static block (owner 0, a `block`), in row order. */
function blockDrawables(): number[] {
  const t = host!.table(DRAWABLE), rows: number[] = [];
  for (let row = 1; row < t.flags.length; row++) if (t.flags[row]! & DRAWABLE_FLAGS.LIVE && t.block[row] !== 0) rows.push(row);
  return rows;
}

/**
 * A cell at `origin` of three draw rows of the builtin cube (its asset table: the cube, the red material): row 0 on
 * content layer 0, casting and receiving, render layer 2, an occluder; rows 1 and 2 on content layer 3, row 1 with the
 * red material through a material set, row 2 with no flags (and asset 2, a loaded model, when `loaded`).
 */
function cell(key: number, origin: readonly [number, number, number], loaded = false): StaticBlockCell {
  const words = new Uint32Array(3 * STATIC_ROW.WORDS);
  const floats = new Float32Array(words.buffer);
  for (let r = 0; r < 3; r++) {
    const o = r * STATIC_ROW.WORDS;
    words[o + STATIC_ROW.ASSET] = r === 2 && loaded ? 2 : 0;
    words[o + STATIC_ROW.MATERIAL] = NO_INDEX;
    floats.set([1, 0, 0, r * 2, 0, 1, 0, 0.5, 0, 0, 1, 3], o + STATIC_ROW.MATRIX);
  }
  words[STATIC_ROW.FLAGS] = DRAW_FLAGS.CASTS | DRAW_FLAGS.RECEIVES | (2 << DRAW_FLAGS.LAYER_SHIFT) | (1 << DRAW_FLAGS.OCCLUSION_SHIFT);
  words[STATIC_ROW.WORDS + STATIC_ROW.FLAGS] = DRAW_FLAGS.MATERIAL_SET | DRAW_FLAGS.NO_DECALS;
  words[STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = 0; // material set 0
  return {
    key,
    header: { origin, assets: [0, 1, 2], layerRuns: [{ layer: 0, draws: 1 }, { layer: 3, draws: 2 }] },
    json: { statics: { entries: [], materialSets: [[1]] } },
    draws: { words, floats, rows: 3 },
  };
}

describe("a World's static blocks on the core frame (task D24)", () => {
  it("makes a cell's rows into drawables of its content layers' block rows, and shows a layer by its block row alone", async () => {
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json"]);
    const s = await start(world);
    await frames(s, world, 1);
    expect(route.attached).not.toBeNull(); // the core's writer took the World's blocks
    route.blocks.show(cell(7, [1000, 0, -2000]), 1 << 0);
    await frames(s, world, 1);
    // the first block has its rows in the frame it is shown, and none was refused (P13)
    expect([host!.diagnostics().createRefused, liveBlocks(), blockDrawables().length]).toEqual([0, 2, 3]);
    await frames(s, world, 2);
    expect(route.blocks.stats).toMatchObject({ blocks: 1, shown: 1, refused: 0 });
    expect(liveBlocks()).toBe(2); // content layers 0 and 3
    const rows = blockDrawables();
    expect(rows).toHaveLength(3);
    const d = host!.table(DRAWABLE), sb = host!.table(STATIC_BLOCK), b = host!.table(BATCH);
    const [r0, r1, r2] = rows as [number, number, number];
    // row 0: its own block row; rows 1 and 2 the other one
    expect(d.block[r1]).toBe(d.block[r2]);
    expect(d.block[r0]).not.toBe(d.block[r1]);
    const shownRow = d.block[r0]!, hiddenRow = d.block[r1]!;
    expect([sb.flags[shownRow], sb.layerMask[shownRow], sb.fade[shownRow], sb.cell[shownRow]]).toEqual([STATIC_BLOCK_FLAGS.LIVE, 0xffffffff, 0, 7]);
    expect([sb.flags[hiddenRow], sb.layerMask[hiddenRow]]).toEqual([STATIC_BLOCK_FLAGS.LIVE, 0]);
    // the drawables: flags, layers, occlusion role and world from the row (doubles less the render origin, here 0)
    expect(d.flags[r0]).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.OCCLUDABLE | DRAWABLE_FLAGS.CAST_SHADOW | DRAWABLE_FLAGS.RECEIVE_SHADOW);
    expect(d.flags[r2]).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.OCCLUDABLE);
    expect([d.layerMask[r0], d.layerMask[r2]]).toEqual([1 << 2, 1]);
    expect([d.occlusionRole[r0], d.visSlot[r0], d.owner[r0]]).toEqual([OCCLUSION_ROLE_OCCLUDER, NO_VIS_SLOT, 0]);
    expect([d.world[r2 * 16 + 12], d.world[r2 * 16 + 13], d.world[r2 * 16 + 14]]).toEqual([1004, 0.5, -1997]);
    // the shadow switches are the batch's; the material set gives row 1 a material run (and batch) of its own
    const batch = (row: number): number => d.levelBatch[row * 8]!;
    expect(b.flags[batch(r0)]! & (BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.RECEIVE_SHADOW | BATCH_FLAGS.GPU_CULLED)).toBe(BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.RECEIVE_SHADOW | BATCH_FLAGS.GPU_CULLED);
    expect(b.flags[batch(r2)]! & (BATCH_FLAGS.CAST_SHADOW | BATCH_FLAGS.RECEIVE_SHADOW)).toBe(0);
    // (K76) row 1's renderer refuses decals; the others take them
    expect([r0, r1, r2].map((r) => b.flags[batch(r)]! & BATCH_FLAGS.REFUSES_DECALS)).toEqual([0, BATCH_FLAGS.REFUSES_DECALS, 0]);
    expect(batch(r1)).not.toBe(batch(r2));
    expect(d.matFirst[r1]).not.toBe(d.matFirst[r2]);
    expect(d.casterBatch[r0 * 8]).toBe(batch(r0));
    expect(d.casterBatch[r2 * 8]).toBe(0);
    // every level draws level 0's batch (static rows draw LOD0)
    for (let k = 1; k < 8; k++) expect(d.levelBatch[r0 * 8 + k]).toBe(batch(r0));
    // the bounds: the cube (±0.5) at each row, relative to the render origin
    expect(Array.from(sb.bounds.subarray(shownRow * 6, shownRow * 6 + 6))).toEqual([999.5, 0, -1997.5, 1000.5, 1, -1996.5]);
    expect(Array.from(sb.bounds.subarray(hiddenRow * 6, hiddenRow * 6 + 6))).toEqual([1001.5, 0, -1997.5, 1004.5, 1, -1996.5]);
    expect(route.blocks.ready(7)).toBe(true);

    // shown on layer 3 too, then hidden: only the block rows are written, never a drawable's
    const spies: MockInstance[] = [];
    for (const o of [host!.drawables, host!.transforms] as unknown as Record<string, unknown>[]) {
      for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(o))) {
        if (name === "constructor" || typeof o[name] !== "function" || name === "setOrigin") continue;
        spies.push(vi.spyOn(o as never, name as never) as unknown as MockInstance);
      }
    }
    const writeBlock = vi.spyOn(host!.meshes, "writeStaticBlock");
    route.blocks.show(cell(7, [1000, 0, -2000]), (1 << 0) | (1 << 3));
    await frames(s, world, 1);
    expect([sb.layerMask[shownRow], sb.layerMask[hiddenRow]]).toEqual([0xffffffff, 0xffffffff]);
    route.blocks.hide(7);
    await frames(s, world, 1);
    expect([sb.layerMask[shownRow], sb.layerMask[hiddenRow]]).toEqual([0, 0]);
    expect(route.blocks.ready(7)).toBe(false); // hidden
    expect(writeBlock.mock.calls.length).toBe(4); // two block rows, two writes each
    // a steady frame writes nothing
    await frames(s, world, 3);
    expect(writeBlock.mock.calls.length).toBe(4);
    expect(spies.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(0);
  });

  it("refuses a block until its models have loaded, and gives every row back when its cell goes", async () => {
    Assets.addSource(Assets.fromObject({ "tri.gltf": triangle() }));
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await frames(s, world, 1);
    const before = [live(TABLE_DRAWABLE), live(TABLE_BATCH), liveBlocks()];
    route.blocks.show(cell(8, [0, 0, 0], true), 1);
    expect(route.blocks.waitingBlocks).toBe(1); // the triangle is loading: refused whole, offered again each frame
    expect(route.blocks.stats.refused).toBe(1);
    await loadModel("tri.gltf");
    await frames(s, world, 2);
    expect(route.blocks.waitingBlocks).toBe(0);
    expect(live(TABLE_DRAWABLE)).toBe(before[0]! + 3);
    expect(liveBlocks()).toBe(before[2]! + 2);
    for (let i = 0; i < 100 && !route.blocks.ready(8); i++) await frames(s, world, 1); // (its pipelines are being made)
    expect(route.blocks.ready(8)).toBe(true);

    route.blocks.release(8);
    await frames(s, world, 2);
    expect([live(TABLE_DRAWABLE), live(TABLE_BATCH), liveBlocks()]).toEqual(before);
    expect(blockDrawables()).toEqual([]);
  });

  it("is ready once no pipeline its first shown frame asked for is still to be made, and stays so (V2)", async () => {
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json"]);
    const s = await start(world);
    await frames(s, world, 1);
    // a device that takes a while over the pipelines: the core has some left to make until the test lets it finish
    let compiling = true;
    const diagnostics = host!.diagnostics.bind(host!);
    const read = vi.spyOn(host!, "diagnostics").mockImplementation(() => Object.assign(diagnostics(), compiling ? { pipelinesSettled: false } : {}));
    await frames(s, world, 1);
    const steady = read.mock.calls.length; // what a frame with no cell reads
    route.blocks.show(cell(7, [0, 0, 0]), 1);
    route.blocks.show(cell(8, [50, 0, 0]), 1);
    const states: boolean[] = [];
    // (frames enough for the pipelines the two cells' first frame asks for, and the kernels beside them: some a frame)
    for (let i = 0; i < 40; i++) {
      await frames(s, world, 1);
      states.push(route.blocks.ready(7), route.blocks.drawn(8));
    }
    expect(states).toEqual(states.map(() => false));
    read.mockClear();
    await frames(s, world, 1);
    expect(read.mock.calls.length - steady, "read once a frame, not once a cell").toBe(1);
    compiling = false;
    await frames(s, world, 1);
    expect([route.blocks.ready(7), route.blocks.ready(8)]).toEqual([true, true]);
    // another cell's pipelines are not theirs
    compiling = true;
    read.mockClear();
    await frames(s, world, 1);
    expect([route.blocks.ready(7), route.blocks.ready(8), read.mock.calls.length]).toEqual([true, true, steady]);
  });

  it("says a cell whose mesh the core keeps refusing once, by name, and lets its proxy go (V6)", async () => {
    files["tri.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await frames(s, world, 1);
    const alloc = host!.meshAlloc.bind(host!);
    // the triangle's bytes: 3 indices, where the cube has 36
    vi.spyOn(host!, "meshAlloc").mockImplementation((mesh, vertices, indices, layout) => (indices === 12 ? 0 : alloc(mesh, vertices, indices, layout)));
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    await frames(s, world, 10);
    expect([route.blocks.drawn(8), warn.mock.calls.length], "it may still be taken").toEqual([false, 0]);
    await frames(s, world, 120);
    expect(route.blocks.drawn(8)).toBe(true);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/static cell .* is drawn without a mesh of tri\.gltf: the core has refused it/)]);
  });

  /** From here on the core's device refuses the triangles' bytes (three indices, where the cube has 36) while `refusing`. */
  function refuseTriangles(): { refusing: boolean; filled: number; offered: number } {
    const state = { refusing: true, filled: 0, offered: 0 };
    const alloc = host!.meshAlloc.bind(host!), commit = host!.meshCommit.bind(host!), triangles = new Set<number>();
    vi.spyOn(host!, "meshAlloc").mockImplementation((mesh, vertices, indices, layout) => {
      if (indices === 12) {
        triangles.add(mesh);
        state.filled++;
      }
      return alloc(mesh, vertices, indices, layout);
    });
    vi.spyOn(host!, "meshCommit").mockImplementation((mesh) => {
      if (!triangles.has(mesh)) return commit(mesh);
      state.offered++;
      return state.refusing ? false : commit(mesh);
    });
    return state;
  }

  it("counts a mesh whose buffers the device refuses as one not sent: offered again, said, and drawn once taken (Q3)", async () => {
    files["tri.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await frames(s, world, 1);
    const device = refuseTriangles(), warn = vi.mocked(console.warn);
    warn.mockClear();
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    await frames(s, world, 10);
    expect([route.blocks.drawn(8), warn.mock.calls.length], "it may still be taken").toEqual([false, 0]);
    await frames(s, world, 60);
    expect(route.blocks.drawn(8)).toBe(true);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/static cell .* is drawn without a mesh of tri\.gltf: the core has refused it/)]);
    // offered each frame, its bytes written once
    expect([device.filled, device.offered >= 60]).toEqual([1, true]);
    device.refusing = false;
    await frames(s, world, 1);
    const taken = device.offered;
    await frames(s, world, 3);
    expect(device.offered, "taken: not offered again").toBe(taken);
  });

  it("hands a mesh over again that a browser says later it had no memory for, and a waiting cell waits until it has (Q34)", async () => {
    files["tri.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await frames(s, world, 1);
    // a browser: the bytes are taken (3), and a frame later there was no memory for them (4: they are gone); those handed
    // over next are kept, and each commit is a try whose answer is still to come (3), until there is room (1)
    const call = host!.memory.call, alloc = call.mesh_alloc!, commit = call.mesh_commit!, triangles = new Set<number>();
    const said: number[] = [];
    let filled = 0, short = true;
    vi.spyOn(call, "mesh_alloc").mockImplementation((mesh, vertices, indices, layout) => {
      if (indices === 12) triangles.add(mesh), filled++;
      return alloc(mesh, vertices, indices, layout);
    });
    vi.spyOn(call, "mesh_commit").mockImplementation((mesh) => {
      if (!triangles.has(mesh)) return commit(mesh);
      said.push(!short ? 1 : said.length === 2 ? 4 : 3);
      return said.at(-1)!;
    });
    const own = host!.diagnostics.bind(host!);
    let compiling = 3;
    vi.spyOn(host!, "diagnostics").mockImplementation(() => {
      const d = own();
      if (compiling !== 0) d.pipelinesSettled = false;
      return d;
    });
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    await frames(s, world, 6);
    // asked once a frame of what became of it; handed over again in the frame that hears it is gone, and from then on
    // tried by a commit alone
    expect([said.slice(0, 6), filled]).toEqual([[3, 3, 4, 3, 3, 3], 2]);
    compiling = 0;
    await frames(s, world, 6);
    expect(route.blocks.drawn(8), "not sent until the device has it").toBe(false);
    short = false;
    await frames(s, world, 6);
    expect(route.blocks.drawn(8)).toBe(true);
    expect([said.filter((answer) => answer === 1).length, filled], "the device has it: not asked again").toEqual([1, 2]);
  });

  it("says a cell that keeps drawing a model as it was because its reloaded mesh stays refused (Q6)", async () => {
    files["tri.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await frames(s, world, 1);
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    await frames(s, world, 3);
    const reload = async (size: number): Promise<void> => {
      files["tri.gltf"] = triangle(size);
      Assets.notifyChanged("tri.gltf");
      await frames(s, world, 1);
      await loadModel("tri.gltf");
    };
    /** How wide the triangle drawn is. */
    const width = (): number => {
      const d = host!.table(DRAWABLE), row = blockDrawables().find((r) => d.world[r * 16 + 12] === 4 && host!.table(STATIC_BLOCK).layerMask[d.block[r]!] !== 0)!;
      return -host!.table(MESH).localBounds[host!.table(BATCH).mesh[d.levelBatch[row * 8]!]! * 6]!;
    };
    const device = refuseTriangles(), warn = vi.mocked(console.warn);
    const said = (): string[] => warn.mock.calls.map((c) => String(c[0]));
    const kept = /static cell .* draws tri\.gltf as it was before it was loaded again: the core has refused its new mesh/;
    warn.mockClear();
    await reload(3);
    await frames(s, world, 10);
    expect([width(), said()], "it may still be taken").toEqual([1, []]);
    await frames(s, world, 120);
    expect([width(), route.blocks.ready(8)]).toEqual([1, true]);
    expect(said()).toEqual([expect.stringMatching(kept)]);
    // the refused mesh gives way to the next one, which the core takes: drawn, and the next refusal is news
    device.refusing = false;
    await reload(5);
    await frames(s, world, 3);
    expect([width(), said().length]).toEqual([5, 1]);
    device.refusing = true;
    await reload(7);
    await frames(s, world, 70);
    expect([width(), said()]).toEqual([5, [expect.stringMatching(kept), expect.stringMatching(kept)]]);
    device.refusing = false;
    await frames(s, world, 3);
    expect(width(), "still offered").toBe(7);
  });

  it("says a cell past the static rows' room once, by name, and offers it again without a word (V6)", async () => {
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json"]);
    const s = await start(world);
    await frames(s, world, 1);
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    // 65,537 rows of a cube: one past the room
    const one = cell(9, [0, 0, 0]), rows = 65_537, words = new Uint32Array(rows * STATIC_ROW.WORDS);
    for (let r = 0; r < rows; r++) words.set(one.draws!.words.subarray(2 * STATIC_ROW.WORDS, 3 * STATIC_ROW.WORDS), r * STATIC_ROW.WORDS);
    route.blocks.show({ ...one, draws: { words, floats: new Float32Array(words.buffer), rows } }, 1);
    await frames(s, world, 3);
    expect(route.blocks.drawn(9), "its proxy stays: nothing else is drawn of it").toBe(false);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/static cell .*65,537.*65,536/)]);
  });

  /** What drawable row `row` draws with: its material row's kind and colour, and its batch's flags. */
  function drawn(row: number): { kind: number; color: number[]; batch: number; culled: boolean } {
    const d = host!.table(DRAWABLE), mat = host!.table(MATERIAL), b = host!.table(BATCH);
    const m = d.matFirst[row]!, batch = d.levelBatch[row * 8]!;
    expect(b.flags[batch]! & BATCH_FLAGS.LIVE).toBe(BATCH_FLAGS.LIVE);
    expect(b.material[batch]).toBe(m);
    return { kind: mat.surface[m]!, color: Array.from(mat.baseColor.subarray(m * 4, m * 4 + 3)), batch, culled: (b.flags[batch]! & BATCH_FLAGS.GPU_CULLED) !== 0 };
  }

  it("follows a material file changed to another kind, or loaded after its cell, as a renderer's rows do (H1)", async () => {
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json"]);
    const s = await start(world);
    await frames(s, world, 1);
    route.blocks.show(cell(7, [0, 0, 0]), (1 << 0) | (1 << 3));
    await frames(s, world, 3);
    const [plain, red] = blockDrawables() as [number, number];
    expect(drawn(red)).toMatchObject({ kind: MATERIAL_SURFACE_OPAQUE, culled: true });
    const rows = [live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL)], before = drawn(plain);

    files["red.material.json"] = { format: "myco.material@1", color: "#ff000080" };
    Assets.notifyChanged("red.material.json");
    await frames(s, world, 3);
    expect(drawn(red)).toMatchObject({ kind: MATERIAL_SURFACE_TRANSPARENT, culled: false });
    expect(drawn(plain), "another material's rows are as they were").toEqual(before);
    files["red.material.json"] = { format: "myco.material@1", color: "#ff0000", alphaMode: "cutout" };
    Assets.notifyChanged("red.material.json");
    await frames(s, world, 3);
    expect(drawn(red)).toMatchObject({ kind: MATERIAL_SURFACE_CUTOUT, culled: true });
    // the old runs and batches went with their last user
    expect([live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL)]).toEqual(rows);
    expect(blockDrawables().slice(0, 2)).toEqual([plain, red]);

    // a cell whose material is not there yet, and arrives blended
    route.bind(["builtin:cube", "late.material.json"]);
    route.blocks.show(cell(9, [50, 0, 0]), (1 << 0) | (1 << 3));
    await frames(s, world, 3);
    const late = blockDrawables().find((row) => host!.table(DRAWABLE).world[row * 16 + 12] === 52)!;
    expect(drawn(late).kind).toBe(MATERIAL_SURFACE_OPAQUE);
    files["late.material.json"] = { format: "myco.material@1", color: "#00ff0080" };
    Assets.notifyChanged("late.material.json");
    await frames(s, world, 3);
    expect(drawn(late)).toMatchObject({ kind: MATERIAL_SURFACE_TRANSPARENT, culled: false });

    route.blocks.release(7);
    route.blocks.release(9);
    await frames(s, world, 2);
    expect([live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL)]).toEqual([0, 0, 0]);
    expect(host!.diagnostics().staleWrites).toBe(0);
  });

  it("follows a reloaded model's meshes, and draws the old ones until the new are there (H6)", async () => {
    files["tri.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await frames(s, world, 1);
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    route.blocks.show(cell(9, [50, 0, 0]), 1 << 0); // draws no model that is reloaded
    await frames(s, world, 3);
    const other = blockDrawables().filter((row) => host!.table(DRAWABLE).world[row * 16 + 12]! >= 50);
    /** The mesh row of the triangle's drawable (the only one at x 4), its model-space width (towards -x), and its block row's left and top. */
    const triangleRow = (): { mesh: number; width: number; box: number[]; shown: boolean } => {
      const d = host!.table(DRAWABLE), sb = host!.table(STATIC_BLOCK);
      const row = blockDrawables().find((r) => d.world[r * 16 + 12] === 4)!, mesh = host!.table(BATCH).mesh[d.levelBatch[row * 8]!]!, block = d.block[row]!;
      return { mesh, width: -host!.table(MESH).localBounds[mesh * 6]!, box: [sb.bounds[block * 6]!, sb.bounds[block * 6 + 4]!], shown: sb.layerMask[block] !== 0 };
    };
    const rows = [live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL), live(TABLE_MESH), liveBlocks()];
    const before = triangleRow();
    expect(before).toMatchObject({ width: 1, box: [1.5, 1.5], shown: true });

    files["tri.gltf"] = triangle(3);
    Assets.notifyChanged("tri.gltf");
    await frames(s, world, 1);
    expect(triangleRow(), "loading: as it was").toEqual(before);
    await loadModel("tri.gltf");
    for (let i = 0; i < 3; i++) {
      await frames(s, world, 1);
      expect(blockDrawables(), `drawn whole in frame ${i}`).toHaveLength(6);
    }
    expect(triangleRow()).toMatchObject({ width: 3, box: [1, 3.5], shown: true });
    expect(route.blocks.ready(8)).toBe(true);
    expect([live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL), live(TABLE_MESH), liveBlocks()], "the old rows went").toEqual(rows);
    expect(blockDrawables().filter((row) => host!.table(DRAWABLE).world[row * 16 + 12]! >= 50), "the other cell's stay").toEqual(other);

    route.blocks.release(8);
    route.blocks.release(9);
    await frames(s, world, 2);
    expect([live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL), live(TABLE_MESH), liveBlocks()]).toEqual([0, 0, 0, 0, 0]);
    expect(host!.diagnostics().staleWrites).toBe(0);
  });

  it("loads a changed model again that static blocks alone draw, and draws it whole meanwhile (Q10)", async () => {
    files["tri.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await frames(s, world, 1);
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    await frames(s, world, 3);
    const width = (): number => {
      const d = host!.table(DRAWABLE), row = blockDrawables().find((r) => d.world[r * 16 + 12] === 4)!;
      return -host!.table(MESH).localBounds[host!.table(BATCH).mesh[d.levelBatch[row * 8]!]! * 6]!;
    };
    const rows = blockDrawables().length;
    expect(width()).toBe(1);
    files["tri.gltf"] = triangle(3);
    Assets.notifyChanged("tri.gltf");
    for (let i = 0; i < 100 && width() !== 3; i++) {
      await frames(s, world, 1);
      expect(blockDrawables(), `drawn whole in frame ${i}`).toHaveLength(rows);
    }
    expect(width()).toBe(3);
  });

  it("keeps its rows while other models load, those of one mesh of a model and of a model that failed too (Q1)", async () => {
    files["tri.gltf"] = triangle();
    files["bad.gltf"] = "data:model/gltf+json;base64,e30=x";
    const world = World.require();
    const route = staticBlockRoute(world);
    // what a partition's build writes for a mesh of a model: the asset's lookup gives an array of its own each time
    route.bind(["tri.gltf#Tri", "red.material.json", "bad.gltf"]);
    const s = await start(world);
    await loadModel("tri.gltf");
    await expect(loadModel("bad.gltf")).rejects.toThrow();
    await frames(s, world, 1);
    route.blocks.show(cell(8, [0, 0, 0], true), (1 << 0) | (1 << 3));
    await frames(s, world, 3);
    const rows = blockDrawables();
    expect([rows.length, liveBlocks(), route.blocks.drawn(8)], "two of the triangle, none of the failed model").toEqual([2, 2, true]);

    const spies = [vi.spyOn(host!, "alloc"), vi.spyOn(host!, "free"), vi.spyOn(host!.drawables, "create"), vi.spyOn(host!.drawables, "release")];
    for (const name of ["one.gltf", "two.gltf"]) {
      files[name] = triangle(2);
      await loadModel(name); // two steps of the load version each, nothing of the cell's among them
      await frames(s, world, 2);
    }
    expect(spies.map((spy) => spy.mock.calls.length), "nothing made or freed").toEqual([0, 0, 0, 0]);
    expect(blockDrawables()).toEqual(rows);

    // the models themselves loaded again are still followed, by the slice and once the failed one is mended
    files["tri.gltf"] = triangle(3);
    files["bad.gltf"] = triangle();
    Assets.notifyChanged("tri.gltf");
    Assets.notifyChanged("bad.gltf");
    await frames(s, world, 1);
    await Promise.all([loadModel("tri.gltf"), loadModel("bad.gltf")]);
    await frames(s, world, 3);
    const d = host!.table(DRAWABLE), after = blockDrawables();
    expect(after).toHaveLength(3);
    expect(after.map((row) => -host!.table(MESH).localBounds[host!.table(BATCH).mesh[d.levelBatch[row * 8]!]! * 6]!).sort()).toEqual([1, 3, 3]);
  });

  it("draws a slot with the material its model's import settings map it to, and with the surface's own where a path gives none (H2)", async () => {
    files["tri.gltf"] = triangle();
    files["tri.gltf.meta.json"] = { format: "myco.import@1", materials: { Bark: "red.material.json" } };
    files["blue.gltf"] = triangle();
    const world = World.require();
    const route = staticBlockRoute(world);
    const s = await start(world);
    await Promise.all([loadModel("tri.gltf"), loadModel("blue.gltf")]);
    await frames(s, world, 1);
    const row2 = (): number => blockDrawables().at(-1)!;
    // row 2 names no material: the import settings' "Bark"
    route.bind(["builtin:cube", "red.material.json", "tri.gltf"]);
    route.blocks.show(cell(8, [0, 0, 0], true), 1 << 3);
    await frames(s, world, 3);
    expect(drawn(row2()).color).toEqual([1, 0, 0]);
    // row 2 of a cell whose asset gives no material: the surface's own, until the file is there
    route.bind(["builtin:cube", "red.material.json", "blue.gltf", "gone.material.json"]);
    const named = cell(9, [50, 0, 0], true);
    named.draws!.words[2 * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = 3;
    route.blocks.show({ ...named, header: { ...named.header, assets: [0, 1, 2, 3] } }, 1 << 3);
    await frames(s, world, 3);
    const at = blockDrawables().find((row) => host!.table(DRAWABLE).world[row * 16 + 12] === 54)!;
    expect(drawn(at).color).toEqual([0, 0, 1]);
    files["gone.material.json"] = { format: "myco.material@1", color: "#00ff00" };
    Assets.notifyChanged("gone.material.json");
    await frames(s, world, 3);
    expect(drawn(at).color).toEqual([0, 1, 0]);
  });
});
