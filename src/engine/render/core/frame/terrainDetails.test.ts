// A terrain's details on the core frame (task D17a part 2): an `engine.Terrain` whose layers grow grass and a
// scattered mesh, through the Terrain plugin's own feature and the `terrain` built-in drawer's core half, to the rows of
// table 30, the meshes and materials they draw with, the one buffer of instances and the core's draws, over the
// null-device build. Nothing here runs a shader: the sway, the thinning, the fade and the shadows' look are the
// reference harness's `terrain3d` fixture's to show, on a GPU.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { sculpt } from "../../../../plugins/terrain/runtime/brushes";
import { grassClump } from "../../../../plugins/terrain/runtime/grassClump";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager, Terrain, WindZone } from "../../../../myco";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { FRAME_SETTINGS, MATERIAL, MATERIAL_FLAGS, MESH, MESH_FLAGS, MESH_STREAMS, STATUS_OK, SUBMESH, TERRAIN, TERRAIN_DETAIL, TERRAIN_DETAIL_FLAGS, TERRAIN_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { coreFrameHooks, registerBuiltinDrawer, registerRowWriter, type RowWriter } from "./hooks";
import "./parts";
import { DETAIL_SLOT_BYTES, DETAIL_SLOT_WORDS } from "./terrainDetailSlots";
import { terrainDrawer, terrainRows } from "./terrainRows";

const N = 65;
const SIZE = 128, HEIGHT = 30;
/** Where the terrain's node stands. */
const AT = [10, 5, -20] as const;
/** The grass's distance and the cube's, metres (the High tier's `detailDistance` is 1). */
const GRASS_FAR = 30, CUBE_FAR = 24, BLADE_FAR = 18;
const h01 = (i: number, j: number): number => (i + 2 * j) / (3 * (N - 1));

async function png(channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> {
  return `data:image/png;base64,${Buffer.from(await encodePng({ width: N, height: N, channels, depth, data })).toString("base64")}`;
}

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
let engine: Engine | null = null;
/** The camera's node. */
let eye: GameObject | null = null;
let tier = "";
let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Graphics.virtualShadows = false; // the cascades: the virtual maps have tests of their own
  const heights = new Uint16Array(N * N), splat = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      heights[j * N + i] = Math.round(h01(i, j) * HEIGHT_MAX);
      splat.set([255 - i * 3, i * 3, 0, 0], (j * N + i) * 4); // the first layer gives way to the second along x
    }
  }
  // Grass that casts where the first layer weighs, a few cubes where the second does.
  const grass = { mesh: "builtin:grass", material: "", density: 0.5, minWeight: 0.3, scale: [0.8, 1.2], maxSlope: 60, alignToGround: 0.3, distance: GRASS_FAR, colors: ["#ffffff", "#808080"], castShadows: true, wind: 0.75 };
  const cubes = { mesh: "builtin:cube", material: "", density: 0.05, minWeight: 0.3, scale: [0.5, 1], maxSlope: 60, alignToGround: 0, distance: CUBE_FAR, colors: ["#ffffff", "#ffffff"], castShadows: false, wind: 0 };
  // and, with the grass, the same clump drawn with a material asset (one that is not two-sided)
  const blades = { ...grass, material: "asset:blade.material.json", density: 0.2, distance: BLADE_FAR, castShadows: false };
  const layers = [{ tint: "#ffffff", tiling: 4, details: [grass, blades] }, { tint: "#808080", tiling: 8, details: [cubes] }];
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
      "blade.material.json": { format: "myco.material@1", shader: "lit", color: "#00ff00", roughness: 0.25 },
      "terrain/ground.terrain.json": { format: "myco.terrain@1", size: [SIZE, SIZE], height: HEIGHT, heightmap: "asset:terrain/ground.png", splat: ["asset:terrain/ground.splat.png"], layers },
      "terrain/ground.png": await png(1, 16, heights),
      "terrain/ground.splat.png": await png(4, 8, splat),
    }),
  );
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  unregister = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
  ];
  if (!coreFrameHooks().builtinDrawers.terrain) unregister.push(registerBuiltinDrawer("terrain", () => terrainDrawer), registerRowWriter(() => terrainRows));
});

afterEach(() => {
  surface?.dispose();
  surface = host = null;
  for (const undo of unregister) undo();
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

async function frame(s: CoreSurface, world: World): Promise<void> {
  world.advanceClock(1 / 60);
  s.sync(world);
  s.render(world);
  await tick();
}

/** A camera low over the terrain looking along +Z, a sun that casts, and the terrain at {@link AT}. */
async function scene(): Promise<Terrain> {
  const camera = (eye = GameObject.create("camera"));
  camera.transform!.position.set(60, 22, 10);
  // (no occlusion: the cases count draws on the null device, where a view that occludes starts its colour pass frames later)
  camera.addBehavior(Camera, { projection: "perspective", occlusionCulling: false } as never);
  const sun = GameObject.create("sun");
  sun.transform!.eulerAngles = [0.9, -0.5, 0];
  sun.addBehavior(Light, { type: "directional", castShadows: true, sun: true } as never);
  const node = GameObject.create("ground");
  node.transform!.position.set(AT[0], AT[1], AT[2]);
  const terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
  for (let i = 0; i < 200 && !terrain.loaded; i++) {
    await new Promise((done) => setTimeout(done, 5));
    engine!.step(1 / 60);
  }
  expect(terrain.loaded).toBe(true);
  return terrain;
}

/** A live row of table 30, as the core reads it. */
interface Row {
  row: number;
  flags: number;
  terrain: number;
  bounds: number[];
  distance: number;
  mesh: number;
  material: number;
  materials: number;
  first: number;
  count: number;
  buffer: number;
  kind: number;
  healthy: number[];
  dry: number[];
  sway: number;
  density: number;
  meshHeight: number;
}

function rows(): Row[] {
  const t = host!.table(TERRAIN_DETAIL), out: Row[] = [];
  for (let row = 1; row < t.flags.length; row++) {
    if (!(t.flags[row]! & TERRAIN_DETAIL_FLAGS.LIVE)) continue;
    out.push({
      row,
      flags: t.flags[row]!,
      terrain: t.terrain[row]! & HANDLE_INDEX_MASK,
      bounds: Array.from(t.bounds.subarray(row * 6, row * 6 + 6)),
      distance: t.distance[row]!,
      mesh: t.mesh[row]! & HANDLE_INDEX_MASK,
      material: t.material[row]! & HANDLE_INDEX_MASK,
      materials: t.materialCount[row]!,
      first: t.firstInstance[row]!,
      count: t.instanceCount[row]!,
      buffer: t.instances[row]!,
      kind: t.kind[row]!,
      // (all four lanes: the fourth is spare, and holds nothing since revision 13)
      healthy: Array.from(t.healthy.subarray(row * 4, row * 4 + 4)),
      dry: Array.from(t.dry.subarray(row * 4, row * 4 + 4)),
      sway: t.sway[row]!,
      density: t.density[row]!,
      meshHeight: t.meshHeight[row]!,
    });
  }
  return out;
}

const grassRows = (): Row[] => rows().filter((r) => r.distance === GRASS_FAR);
const cubeRows = (): Row[] => rows().filter((r) => r.distance === CUBE_FAR);
const bladeRows = (): Row[] => rows().filter((r) => r.distance === BLADE_FAR);

/** Frames until both kinds' chunks near the camera are rows (the plugin places a few cells a frame) and nothing more arrives. */
async function settled(s: CoreSurface, world: World): Promise<void> {
  let last = -1, same = 0;
  for (let i = 0; i < 600; i++) {
    await frame(s, world);
    const now = rows().reduce((sum, r) => sum + r.count, 0);
    same = now === last && grassRows().length > 0 && cubeRows().length > 0 ? same + 1 : 0;
    last = now;
    if (same >= 12) return;
  }
  throw new Error(`the details did not settle (${rows().length} rows)`);
}

/** `words` 32-bit words of buffer `handle` from slot `slot`, read back: asked now, answered by a later frame's drain. */
async function readBack(s: CoreSurface, world: World, handle: number, slot: number, slots: number): Promise<{ floats: Float32Array; words: Uint32Array }> {
  const port = coreBuffers(host!);
  expect(port.request(handle, slot * DETAIL_SLOT_BYTES, slots * DETAIL_SLOT_BYTES, 77)).toBe(STATUS_OK);
  let got: Uint8Array | null = null;
  for (let n = 0; n < 6 && got === null; n++) {
    await frame(s, world);
    port.drain((channel, _frame, heap, at, length) => {
      if (channel === 77) got = heap.slice(at, at + length);
    });
  }
  expect(got, "the readback was answered").not.toBeNull();
  const bytes = got as unknown as Uint8Array;
  return { floats: new Float32Array(bytes.buffer, 0, slots * DETAIL_SLOT_WORDS), words: new Uint32Array(bytes.buffer, 0, slots * DETAIL_SLOT_WORDS) };
}

const views = (name: string): boolean => name === "geometry" || name === "colour";
const shadows = (name: string): boolean => name.startsWith("shadow");
/** The draws of `row`'s instances in the passes `pass` names. */
const drawsOf = (s: CoreSurface, row: Row, pass: (name: string) => boolean): number => s.diagnostics().draws!.filter((d) => pass(d.pass) && d.firstInstance === row.first && d.instances === row.count).length;
/** The submeshes of `row`'s mesh: a draw each in a pass that draws the row (the built-in cube has six, a face each). */
const submeshesOf = (row: Row): number => host!.table(MESH).submeshCount[row.mesh]!;
/** Whether `row` is drawn whole in both scene passes. */
const inViews = (s: CoreSurface, row: Row): boolean => drawsOf(s, row, views) === 2 * submeshesOf(row);
/** Frames in which every pipeline a new draw needs is made (a few a frame). */
const PIPELINES = 16;

/** Frames until `ready` (pipelines are made a few a frame; the plugin places a few cells a frame). */
async function eventually(s: CoreSurface, world: World, ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (ready()) return;
    await frame(s, world);
  }
  throw new Error(`never: ${what}`);
}
/**
 * What was said of the details or the terrain, and the core's errors, counted (a detail row that is live while its
 * terrain's, its mesh's or its buffer's is not is one: `terrain/details/plan.rs`' `LeftOut`).
 */
function said(): string[] {
  const lines = warn.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("terrain") || t.includes("detail"));
  const errors = host!.diagnostics().errorsReported;
  return errors === 0 ? lines : [...lines, `${errors} errors of the core's`];
}

describe("a terrain's details on the core frame (task D17a part 2)", () => {
  it("gives a World's first chunks their rows in the frame that brings them, none refused (K63)", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    const marked: number[] = [];
    for (let i = 0; i < 600 && marked.length === 0; i++) {
      const buffers = host === null ? null : vi.spyOn(coreBuffers(host), "alloc");
      const written = host === null ? null : vi.spyOn(host.meshes, "markWritten");
      await frame(s, world);
      // (the details' buffer is made in the frame of the first chunks: one of each kind, as all three reach the camera)
      if (buffers?.mock.calls.some((c) => c[0] === 4096 * DETAIL_SLOT_BYTES)) marked.push(...written!.mock.calls.filter((c) => c[0] === TERRAIN_DETAIL).map((c) => c[1] & HANDLE_INDEX_MASK));
      buffers?.mockRestore();
      written?.mockRestore();
    }
    expect(new Set(marked).size).toBe(3);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("is full"))).toEqual([]);
  });

  it("writes a row a chunk, kind and mesh, with the mesh and the material rows it draws with", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await settled(s, world);
    const terrain = host!.table(TERRAIN), meshes = host!.table(MESH), submeshes = host!.table(SUBMESH), materials = host!.table(MATERIAL);
    const grass = grassRows(), cubes = cubeRows();
    const clump = grassClump();

    for (const r of [...grass, ...cubes]) {
      expect(terrain.flags[r.terrain]! & TERRAIN_FLAGS.LIVE).not.toBe(0);
      expect(meshes.flags[r.mesh]! & MESH_FLAGS.LIVE).not.toBe(0);
      expect(r.buffer).not.toBe(0);
      expect(r.count).toBeGreaterThan(0);
      // the slot of its first instance (its own column): past slot 0, which is nobody's
      expect(r.first).toBeGreaterThanOrEqual(1);
      // its box is around its terrain's ground (which stands at the node's place), grown by what an instance reaches
      expect(r.bounds[0]!).toBeGreaterThanOrEqual(AT[0] - 4);
      expect(r.bounds[3]!).toBeLessThanOrEqual(AT[0] + SIZE + 4);
      expect(r.bounds[2]!).toBeGreaterThanOrEqual(AT[2] - 4);
      expect(r.bounds[5]!).toBeLessThanOrEqual(AT[2] + SIZE + 4);
      expect(r.bounds[1]!).toBeGreaterThanOrEqual(AT[1] - 4);
      expect(r.bounds[4]!).toBeLessThanOrEqual(AT[1] + HEIGHT + 4);
      expect(r.bounds[3]! - r.bounds[0]!).toBeGreaterThan(8);
    }
    // one buffer for all of them, and no two rows' runs of slots (an instance a slot, and no slot between two runs:
    // a run has no head) meet. (Where the lowest starts is not said: a chunk that grows leaves its run free, and how the
    // chunks grow is the plugin's budget of wall-clock time.)
    expect(new Set([...grass, ...cubes].map((r) => r.buffer)).size).toBe(1);
    const runs = rows().map((r) => [r.first, r.first + r.count] as const).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < runs.length; i++) expect(runs[i]![0]).toBeGreaterThanOrEqual(runs[i - 1]![1]);
    expect(runs.some((run, i) => i > 0 && run[0] === runs[i - 1]![1]), "two runs touch").toBe(true);

    // The grass: the plugin's clump, one mesh row for every chunk, with its colours as a stream; a material row of its
    // own, seen from both sides; it casts, as its kind says; tinted white where healthy, grey where dry.
    expect(new Set(grass.map((r) => r.mesh)).size).toBe(1);
    const g = grass[0]!;
    expect([meshes.vertexCount[g.mesh], meshes.indexCount[g.mesh]]).toEqual([clump.positions.length / 3, clump.indices.length]);
    expect(meshes.streams[g.mesh]! & MESH_STREAMS.COLOR).not.toBe(0);
    expect(meshes.submeshCount[g.mesh]).toBe(1);
    expect(submeshes.indexCount[meshes.submeshFirst[g.mesh]!]).toBe(clump.indices.length);
    expect(materials.flags[g.material]! & MATERIAL_FLAGS.DOUBLE_SIDED).not.toBe(0);
    expect(materials.roughness[g.material]).toBeCloseTo(0.8, 6);
    expect(materials.metallic[g.material]).toBe(0);
    expect(g.flags).toBe(TERRAIN_DETAIL_FLAGS.LIVE | TERRAIN_DETAIL_FLAGS.CASTS | TERRAIN_DETAIL_FLAGS.KEEPS_NORMALS);
    expect(g.kind).toBe(0);
    expect(g.healthy).toEqual([1, 1, 1, 0]);
    expect(g.dry[0]).toBeCloseTo(0.2158, 3); // #808080, linear
    expect(g.dry[3]).toBe(0);
    // what a head slot held until revision 13, in the row's own columns: the kind's sway, the tier's density, the
    // clump's height; and its material run's rows (one surface)
    expect(g.sway).toBeCloseTo(0.75, 6);
    expect(g.density).toBeCloseTo(Graphics.tier.detailDensity ?? 1, 6);
    expect(g.meshHeight).toBeCloseTo(clump.height, 6);
    expect(g.materials).toBe(1);

    // The cubes: a model's mesh (the built-in cube, with its UVs), another mesh and material row; they cast nothing.
    const c = cubes[0]!;
    expect(c.mesh).not.toBe(g.mesh);
    expect(c.material).not.toBe(g.material);
    expect(meshes.indexCount[c.mesh]).toBe(36);
    expect(c.flags).toBe(TERRAIN_DETAIL_FLAGS.LIVE);
    expect(c.kind).toBe(2); // the terrain's third kind, after its first layer's two
    // its material run: a row a surface (the cube's six faces are one surface, and each names slot 0 of the run)
    expect(c.materials).toBe(1);
    for (let i = 0; i < meshes.submeshCount[c.mesh]!; i++) expect(submeshes.materialSlot[meshes.submeshFirst[c.mesh]! + i]).toBeLessThan(c.materials);

    // The clump with a material asset: the asset's surface (its roughness), still seen from both sides.
    const b = bladeRows()[0]!;
    expect(b.material).not.toBe(g.material);
    expect(materials.roughness[b.material]).toBeCloseTo(0.25, 6);
    expect(materials.flags[b.material]! & MATERIAL_FLAGS.DOUBLE_SIDED).not.toBe(0);
    expect(b.flags).toBe(TERRAIN_DETAIL_FLAGS.LIVE | TERRAIN_DETAIL_FLAGS.KEEPS_NORMALS); // (the clump's normals, whatever draws it)
    expect(meshes.indexCount[b.mesh]).toBe(clump.indices.length);
    expect(said()).toEqual([]);
  });

  it("writes a chunk's instances into the buffer as the core reads them, each naming its row", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await settled(s, world);
    const r = grassRows().find((row) => row.count >= 2)!;
    const { floats, words } = await readBack(s, world, r.buffer, r.first, 2);
    // two instances, from the row's first slot (no head before them): each a matrix in the terrain's own space, inside
    // the row's box once at the terrain's place, whose `w` lanes hold its two values (0 to 1), its row of table 30 and 0
    for (const at of [0, 16]) {
      const place = [floats[at + 12]! + AT[0], floats[at + 13]! + AT[1], floats[at + 14]! + AT[2]];
      for (let k = 0; k < 3; k++) {
        expect(place[k]!).toBeGreaterThanOrEqual(r.bounds[k]!);
        expect(place[k]!).toBeLessThanOrEqual(r.bounds[k + 3]!);
      }
      const scale = Math.hypot(floats[at]!, floats[at + 1]!, floats[at + 2]!);
      expect(scale).toBeGreaterThan(0.79);
      expect(scale).toBeLessThan(1.21);
      expect(floats[at + 3]!).toBeGreaterThanOrEqual(0);
      expect(floats[at + 3]!).toBeLessThan(1);
      expect(floats[at + 7]!).toBeGreaterThanOrEqual(0);
      expect(floats[at + 7]!).toBeLessThanOrEqual(1);
      expect([words[at + 11], words[at + 15]]).toEqual([r.row, 0]);
    }
    // the last of the run is its own too
    const last = await readBack(s, world, r.buffer, r.first + r.count - 1, 1);
    expect(last.words[11]).toBe(r.row);
    // slot 0 is nobody's: zeros
    const zero = await readBack(s, world, r.buffer, 0, 1);
    expect([...zero.words]).toEqual(new Array(16).fill(0));
  });

  it("is drawn in the views, each row's instances from its own slots, and casts where its kind does", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await settled(s, world);
    await eventually(s, world, () => grassRows().some((r) => inViews(s, r)) && cubeRows().some((r) => inViews(s, r)), "a row of each kind drawn in the views");
    // a row the view and its kind's distance do not rule out is drawn once a submesh in each scene pass, from the
    // slot of its first instance, as many instances as it has; the others not at all
    const grass = grassRows(), cubes = cubeRows();
    for (const r of [...grass, ...cubes]) expect([0, 2 * submeshesOf(r)]).toContain(drawsOf(s, r, views));
    // and nothing else is drawn from those slots: every instanced draw of the scene passes is one of the rows'
    const all = rows();
    for (const d of s.diagnostics().draws!.filter((d) => views(d.pass) && d.firstInstance >= 2)) expect(all.some((r) => r.first === d.firstInstance && r.count === d.instances)).toBe(true);
    // The grass casts: its rows are drawn into the sun's maps, in every frame (details move with the wind and with
    // the camera's distance, so no kept layer holds them); the cubes, which do not cast, never are.
    let cast = 0;
    for (let i = 0; i < 4; i++) {
      await frame(s, world);
      cast += grass.reduce((sum, r) => sum + drawsOf(s, r, shadows), 0);
      expect(cubes.reduce((sum, r) => sum + drawsOf(s, r, shadows), 0)).toBe(0);
    }
    expect(cast).toBeGreaterThan(0);
    expect(said()).toEqual([]);
  });

  it("writes instances when a chunk changes and at no other time", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await settled(s, world);
    const write = vi.spyOn(coreBuffers(host!), "write");
    const before = rows();
    for (let i = 0; i < 30; i++) await frame(s, world);
    expect(write).not.toHaveBeenCalled();
    expect(rows()).toEqual(before);

    // A sculpt stroke under the camera: the plugin places the cells it touched again and hands their chunks over.
    const data = terrain._data!;
    // (samples 11 to 15 along x: metres 22 to 30 of the first 64-metre chunk, well short of the second)
    data.heightsChanged(sculpt(data.heights, "raise", 13, 14, { radius: 2, strength: 1, falloff: 0.5 }));
    const marked = vi.spyOn(host!.meshes, "markWritten");
    for (let i = 0; i < 60; i++) await frame(s, world);
    expect(write.mock.calls.length).toBeGreaterThan(0);
    // The core copies the slots of the rows written in a frame: a row whose slots were written was written too, and a
    // chunk the stroke did not touch has neither.
    const touched = new Set(marked.mock.calls.filter((c) => c[0] === TERRAIN_DETAIL).map((c) => c[1] & HANDLE_INDEX_MASK));
    const now = rows();
    for (const [, offset] of write.mock.calls) {
      const slot = offset / DETAIL_SLOT_BYTES;
      const of = now.find((r) => slot >= r.first - 1 && slot < r.first + r.count);
      expect(of).toBeDefined();
      expect(touched.has(of!.row)).toBe(true);
    }
    expect(now.some((r) => !touched.has(r.row))).toBe(true);
    // every write is inside the one buffer, at a whole slot, of whole slots
    const buffer = rows()[0]!.buffer;
    for (const [handle, offset, bytes] of write.mock.calls) {
      expect(handle).toBe(buffer);
      expect(offset % DETAIL_SLOT_BYTES).toBe(0);
      expect(bytes.byteLength % DETAIL_SLOT_BYTES).toBe(0);
    }
    // fewer slots than every chunk's: only what changed was written (a slot counts once: on a busy machine the stroke's
    // cells come in several goes, and their chunk is written in each)
    const written = new Set<number>();
    for (const [, offset, bytes] of write.mock.calls) {
      for (let at = 0; at < bytes.byteLength; at += DETAIL_SLOT_BYTES) written.add((offset + at) / DETAIL_SLOT_BYTES);
    }
    expect(written.size).toBeLessThan(rows().reduce((sum, r) => sum + r.count + 1, 0));
    // and then nothing again
    write.mockClear();
    for (let i = 0; i < 30; i++) await frame(s, world);
    expect(write).not.toHaveBeenCalled();
    // (while the stroke's heights were on their way the terrain's row was not live: its details' rows were not either)
    expect(said()).toEqual([]);
  });

  it("leaves with its terrain and comes back with it", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await settled(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    const before = rows();
    expect(before.length).toBeGreaterThan(1);
    const write = vi.spyOn(coreBuffers(host!), "write");

    // Hidden: its rows are written not live, and nothing is drawn. Whether it shows is in a row, not in an instance.
    terrain.enabled = false;
    await frame(s, world);
    await frame(s, world);
    expect(rows()).toEqual([]);
    expect(s.diagnostics().draws!.filter((d) => views(d.pass)).length).toBe(0);
    terrain.enabled = true;
    await settled(s, world);
    expect(rows()).toEqual(before);
    await eventually(s, world, () => grassRows().some((r) => inViews(s, r)), "the grass drawn again");

    // With no main view the plugin hides the details alone (the terrain's row stays live): the same.
    const camera = eye!.getBehavior(Camera)!;
    camera.enabled = false;
    await frame(s, world);
    await frame(s, world);
    expect(rows()).toEqual([]);
    expect(host!.table(TERRAIN).flags[before[0]!.terrain]! & TERRAIN_FLAGS.LIVE).not.toBe(0);
    camera.enabled = true;
    await settled(s, world);
    expect(rows()).toEqual(before);

    // Moved (and the camera with it, so the plugin places nothing anew): the rows' boxes follow the terrain's place;
    // the instances, which are in the terrain's own space, stay.
    terrain.gameObject.transform!.position.set(AT[0] + 3, AT[1] - 2, AT[2] + 7);
    eye!.transform!.position.set(60 + 3, 22 - 2, 10 + 7);
    await frame(s, world);
    await frame(s, world);
    const moved = rows();
    expect(moved.map((r) => [r.row, r.first, r.count])).toEqual(before.map((r) => [r.row, r.first, r.count]));
    for (let i = 0; i < moved.length; i++) {
      const delta = moved[i]!.bounds.map((v, k) => v - before[i]!.bounds[k]!);
      for (let k = 0; k < 6; k++) expect(delta[k]).toBeCloseTo([3, -2, 7][k % 3]!, 3);
    }
    expect(write).not.toHaveBeenCalled();

    // Destroyed: its rows are gone.
    GameObject.destroy(terrain.gameObject);
    engine!.step(1 / 60); // (a node is destroyed at the end of the World's frame)
    await frame(s, world);
    await frame(s, world);
    expect(rows()).toEqual([]);
    expect(said()).toEqual([]);
  });

  it("is written again, into another buffer, when the core's device was replaced", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await settled(s, world);
    const before = rows();
    const write = vi.spyOn(coreBuffers(host!), "write");
    host!.attachNullDevice();
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    const after = rows();
    // the same rows, at the same slots, of a buffer of the new device
    expect(after.map((r) => [r.row, r.first, r.count])).toEqual(before.map((r) => [r.row, r.first, r.count]));
    expect(new Set(after.map((r) => r.buffer)).size).toBe(1);
    const written = write.mock.calls.filter((c) => c[0] === after[0]!.buffer).reduce((sum, c) => sum + c[2].byteLength, 0);
    // (an instance a slot, and nothing else: no head)
    expect(written).toBe(after.reduce((sum, r) => sum + r.count * DETAIL_SLOT_BYTES, 0));
    const r = grassRows()[0]!;
    const { words } = await readBack(s, world, r.buffer, r.first, 1);
    expect(words[11]).toBe(r.row);
    await eventually(s, world, () => grassRows().some((g) => inViews(s, g)), "the grass drawn on the new device");
    expect(said()).toEqual([]);
  });

  it("hands the wind to the core in the frame's settings, and still air without a wind zone", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await settled(s, world);
    // what the core is handed, read as frame_begin is called
    const sent: number[][] = [];
    const frameBegin = host!.memory.call.frame_begin;
    vi.spyOn(host!.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      const data = host!.memory.data, f = FRAME_SETTINGS.fields;
      const wind = [0, 1, 2, 3].map((i) => data.getFloat32(settingsAt + f.detailWind.offset + i * 4, true));
      sent.push([...wind, data.getFloat32(settingsAt + f.detailPulse.offset, true)]);
      return frameBegin(at, settingsAt);
    });
    await frame(s, world);
    expect(sent.at(-1)).toEqual([0, 1, 0, 0, 0]); // still: a direction, no strength

    // a wind zone blowing along +x (its node's forward turned a quarter turn about y)
    const zone = GameObject.create("wind");
    zone.transform!.eulerAngles = [0, Math.PI / 2, 0];
    zone.addBehavior(WindZone, { strength: 4, turbulence: 0.25, pulseFrequency: 0.5 } as never);
    await frame(s, world);
    await frame(s, world);
    const [x, z, strength, turbulence, pulse] = sent.at(-1)!;
    expect(Math.abs(x!)).toBeCloseTo(1, 5);
    expect(z!).toBeCloseTo(0, 5);
    expect([strength, turbulence, pulse]).toEqual([4, 0.25, 0.5]);
  });

  it("allocates nothing in a steady frame", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await settled(s, world);
    const steady = (): void => {
      world.advanceClock(1 / 60);
      s.sync(world);
      s.render(world);
    };
    for (let i = 0; i < 200; i++) steady();
    expect(await steadyAllocations(/terrainDetail/, steady, { tries: 40 })).toEqual([]);
    expect(rows().length).toBeGreaterThan(1);
  }, 120_000);
});
