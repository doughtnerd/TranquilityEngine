// Task W12b: what the render features and the built-in drawers' core halves draw, the World's core in a worker (task
// C5's rule, `pageFrame.ts`): the features run on the page half, and their rows, bytes and palettes cross. The page half
// and the worker's own logic as they are, over the null-device build (`workerDrive.testSupport.ts`): no shader runs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { Assets, Engine, GameObject, SceneManager, Terrain, WindZone } from "../../../../myco";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import type { RenderFeatureDiagnostics } from "../../RenderSurface";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import type { RenderFeature, SkinHost } from "../../feature/host";
import { skinnedSourceOf, type SkinnedMeshSource } from "../../skinning/skinData";
import { DEFAULT_SLOT, type MeshData, type ModelMesh } from "../../../scene/models";
import { DRAWABLE, FRAME_SETTINGS, MATERIAL, MESH, MESH_STREAMS, MORPH_WEIGHT, PASS_NAME_GEOMETRY, SKIN_FLAGS, SKIN_INSTANCE, TERRAIN, TERRAIN_DETAIL, TERRAIN_DETAIL_FLAGS, TERRAIN_FLAGS, TERRAIN_PATCH } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { registerRowWriter, type CoreFrameContext, type RowWriter } from "../frame/hooks";
import "../frame/parts";
import { BUFFER_USAGE } from "../HostBuffers";
import { skinDrawer } from "../frame/skinDrawer";
import { drive, kinds } from "./workerDrive.testSupport";

/** Samples a side: 64 cells, so two levels. */
const N = 65;

async function png(channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> {
  return `data:image/png;base64,${Buffer.from(await encodePng({ width: N, height: N, channels, depth, data })).toString("base64")}`;
}

let engine: Engine | null = null;
/** Grass where the first layer weighs. */
const GRASS = { mesh: "builtin:grass", material: "", density: 0.5, minWeight: 0.3, scale: [0.8, 1.2], maxSlope: 60, alignToGround: 0.3, distance: 30, colors: ["#ffffff", "#808080"], castShadows: false, wind: 0.75 };

let tier = "";
const ends: (() => unknown)[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  const heights = new Uint16Array(N * N), splat = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      heights[j * N + i] = Math.round(((i + 2 * j) / (3 * (N - 1))) * HEIGHT_MAX);
      splat.set([255 - i * 3, i * 3, 0, 0], (j * N + i) * 4);
    }
  }
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
      "terrain/ground.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 30, heightmap: "asset:terrain/ground.png", splat: ["asset:terrain/ground.splat.png"], layers: [{ tint: "#ffffff", tiling: 4 }, { tint: "#808080", tiling: 8 }] },
      "terrain/grassy.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 30, heightmap: "asset:terrain/ground.png", splat: ["asset:terrain/ground.splat.png"], layers: [{ tint: "#ffffff", tiling: 4, details: [GRASS] }, { tint: "#808080", tiling: 8 }] },
      "terrain/ground.png": await png(1, 16, heights),
      "terrain/ground.splat.png": await png(4, 8, splat),
    }),
  );
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.restoreAllMocks();
});

function camera(): void {
  const node = GameObject.create("camera");
  node.transform!.position.set(40, 30, -10);
  node.addBehavior(Camera, { projection: "perspective", occlusionCulling: false } as never);
}

/** A quad of four vertices with a skin of four influences, one morph target and tangents. */
function quad(): SkinnedMeshSource {
  const data = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: null,
    indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    groups: [],
  } as unknown as MeshData;
  return skinnedSourceOf({
    name: "Quad",
    data,
    surfaces: [DEFAULT_SLOT],
    skin: { influences: 4, joints: [0, 0, 0, 0, 1, 0, 0, 0, 2, 1, 0, 0, 1, 2, 0, 0], weights: [1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 0.25, 0.75, 0, 0] },
    morphTargets: [{ name: "smile", positions: new Float32Array(12).fill(0.25), normals: null }],
    tangents: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, -1, 1, 0, 0, -1]),
  } as unknown as ModelMesh);
}

/** `count` joints whose every float is `from` and up. */
const jointsFrom = (from: number, count: number): Float32Array => Float32Array.from({ length: count * 12 }, (_, i) => from + i);

/** `count` joints of `host`'s arena from joint `at`. */
function arena(host: CoreHost, at: number, count: number): number[] {
  const address = host.memory.call.skin_palette_ptr() >>> 0;
  host.memory.sync();
  return [...new Float32Array(host.memory.memory.buffer, address + at * 48, count * 12)];
}

/** The skin instance rows that are live in `host`'s core. */
function skins(host: CoreHost): number[] {
  const { flags } = host.table(SKIN_INSTANCE), out: number[] = [];
  for (let row = 1; row < flags.length; row++) if (flags[row]! & SKIN_FLAGS.LIVE) out.push(row);
  return out;
}

/** The terrain rows that are live in `host`'s core. */
function terrains(host: CoreHost): number[] {
  host.memory.sync();
  const { flags } = host.table(TERRAIN), out: number[] = [];
  for (let row = 1; row < flags.length; row++) if (flags[row]! & TERRAIN_FLAGS.LIVE) out.push(row);
  return out;
}

describe("a World's skinned drawables, its core in a worker (W12b, for D14)", { timeout: 60_000 }, () => {
  it("are drawn there by their skeletons: rows, morph weights and the joints written, sent once and again to a worker that lacks them", async () => {
    camera();
    let context: CoreFrameContext | null = null;
    const off = registerRowWriter(() => (made): RowWriter => {
      context = made;
      return { sync() {} };
    });
    ends.push(off);
    const d = await drive(World.require(), ends);
    let skin!: SkinHost;
    skinDrawer(context!, {
      feature: (port) => {
        skin = port;
        return { dispose() {} } as unknown as RenderFeature;
      },
    });
    const palette = skin.palette("hero");
    const pose = (from: number): void => {
      skin.writePalette(palette, jointsFrom(from, 3));
      drawn.dispatch();
      skin.endDispatches();
    };
    const drawn = skin.create(quad(), "hero");
    drawn.setPalette(palette);
    drawn.setMorphWeights([0.5]);
    drawn.setWorldMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 40, 30, 0, 1], 0);
    drawn.setEnabled(true);
    pose(100);
    const posed = (from: number) => (): boolean => {
      const row = skins(d.worker.host)[0];
      return row !== undefined && arena(d.worker.host, d.worker.host.table(SKIN_INSTANCE).palette[row]!, 1)[0] === from;
    };
    await d.until(posed(100));

    const { host } = d.worker, row = skins(host)[0]!, t = host.table(SKIN_INSTANCE);
    expect([t.joints[row], t.morphFirst[row], t.morphCount[row], host.table(MORPH_WEIGHT).weight[0]]).toEqual([3, 0, 1, 0.5]);
    expect(t.palette[row]).toBeGreaterThan(0); // (joint 0 is the arena's header, the worker core's own)
    expect(arena(host, t.palette[row]!, 3)).toEqual([...jointsFrom(100, 3)]);
    // its mesh there has the streams the skin kernel reads, and as many morph targets as on the page
    const mesh = t.mesh[row]! & 0x3fffff, page = context!.host.table(MESH);
    expect(host.table(MESH).streams[mesh]).toBe(MESH_STREAMS.TANGENT | MESH_STREAMS.JOINTS | MESH_STREAMS.MORPHS);
    expect(host.table(MESH).streams[mesh]).toBe(page.streams[mesh]);
    expect(host.table(DRAWABLE).skinMeshInstance).toContain(row);
    // drawn there: its mesh's bytes crossed, the joints and the morphs with them, and its six indices are drawn
    await d.until((f) => (f.draws ?? []).some((draw) => draw.passName === PASS_NAME_GEOMETRY && draw.count === 6));
    // and the page reads what the worker's core counted, by the name it has there (protocol 13)
    const counted = (): number => context!.host.diagnostics().skinnedVertices;
    let from = 100;
    await d.until(() => counted() > 0 || (pose(++from), false)); // (only a frame in which it moves skins it)
    expect(counted()).toBe(host.diagnostics().skinnedVertices);
    await d.until(posed(from));

    // a skeleton at rest sends nothing; one that moves, its joints with the next frame
    const before = kinds(d.sent, "palette").length;
    await d.frames(6);
    expect(kinds(d.sent, "palette")).toHaveLength(before);
    pose(500);
    await d.until(posed(500), 3);
    expect(kinds(d.sent, "palette")).toHaveLength(before + 1);
    // and another worker has them again with no skeleton moving
    await d.another();
    await d.until(posed(500), 200);
    expect(arena(d.worker.host, d.worker.host.table(SKIN_INSTANCE).palette[skins(d.worker.host)[0]!]!, 3)).toEqual([...jointsFrom(500, 3)]);
  });
});

describe("a terrain's details, its core in a worker (W12b, for D17a part 2)", { timeout: 60_000 }, () => {
  it("are drawn there: their rows, their instances' buffer and the wind cross, and nothing but the packet once they stand", async () => {
    camera();
    GameObject.create("wind").addBehavior(WindZone, { strength: 4, turbulence: 0.25, pulseFrequency: 0.5 } as never);
    const terrain = GameObject.create("ground").addBehavior(Terrain, { terrain: "asset:terrain/grassy.terrain.json" });
    for (let i = 0; i < 200 && !terrain.loaded; i++) {
      await new Promise((done) => setTimeout(done, 5));
      engine!.step(1 / 60);
    }
    let page: CoreHost | null = null;
    ends.push(registerRowWriter(() => (context): RowWriter => ((page = context.host), { sync() {} })));
    const d = await drive(World.require(), ends);
    // (a buffer of the worker core's own first, so that no handle there is the page's number by chance)
    expect(coreBuffers(d.worker.host).alloc(16, BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST)).not.toBe(0);
    const live = (host: CoreHost): number[] => {
      host.memory.sync();
      const { flags } = host.table(TERRAIN_DETAIL), out: number[] = [];
      for (let row = 1; row < flags.length; row++) if (flags[row]! & TERRAIN_DETAIL_FLAGS.LIVE) out.push(row);
      return out;
    };
    // (the chunks are planted a few a frame: every one the page has written, and at least one)
    let still = 0, before = -1;
    const last = await d.until(() => {
      const count = live(page!).length;
      still = count === before && live(d.worker.host).length === count ? still + 1 : 0;
      before = count;
      return count > 0 && still > 5;
    });
    const { host } = d.worker, rows = live(host), t = host.table(TERRAIN_DETAIL), own = page!.table(TERRAIN_DETAIL);
    expect(rows).toEqual(live(page!));
    for (const row of rows) {
      expect([t.terrain[row], t.mesh[row]]).toEqual([own.terrain[row], own.mesh[row]]);
      expect(t.instances[row], "the worker core's own buffer").toBe(t.instances[rows[0]!]);
    }
    expect([0, own.instances[rows[0]!]]).not.toContain(t.instances[rows[0]!]);
    // the clumps, as instances of one mesh in the geometry pass
    expect(Math.max(...last.draws!.filter((draw) => draw.passName === PASS_NAME_GEOMETRY).map((draw) => draw.instances))).toBeGreaterThan(50);
    // the frame's settings, with the wind the plugin gave the port
    const call = host.memory.call, begin = call.frame_begin.bind(call), wind = new Float32Array(4);
    const spy = vi.spyOn(call, "frame_begin").mockImplementation((capacities, settings) => {
      host.memory.sync();
      wind.set(new Float32Array(host.memory.memory.buffer, settings + FRAME_SETTINGS.fields.detailWind.offset, 4));
      return begin(capacities, settings);
    });
    // standing: no upload, whatever sways
    const sent = d.sent.length;
    await d.frames(10);
    expect(d.sent.slice(sent).flat()).toEqual([]);
    spy.mockRestore();
    expect(Math.hypot(wind[0]!, wind[1]!)).toBeCloseTo(1, 5);
    expect([wind[2], wind[3]]).toEqual([4, 0.25]);
  });
});

describe("a World's terrain, its core in a worker (W12b)",{ timeout: 60_000 }, () => {
  it("is drawn there: the plugin's feature runs on the page, its rows, maps and patches in the worker, whose handles they name", async () => {
    camera();
    const node = GameObject.create("ground");
    const terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
    for (let i = 0; i < 200 && !terrain.loaded; i++) {
      await new Promise((done) => setTimeout(done, 5));
      engine!.step(1 / 60);
    }
    let page: CoreHost | null = null;
    ends.push(registerRowWriter(() => (context): RowWriter => ((page = context.host), { sync() {} })));
    const d = await drive(World.require(), ends);
    const patches = (f: { draws: readonly { passName: number; indexed: boolean; instances: number }[] | null }): number => (f.draws ?? []).reduce((sum, draw) => sum + draw.instances, 0);
    const last = await d.until((f) => terrains(d.worker.host).length === 1 && patches(f) > 0);
    const { host } = d.worker, row = terrains(host)[0]!, t = host.table(TERRAIN), m = host.table(MATERIAL);
    expect(last.instances + patches(last)).toBeGreaterThan(0);
    // the maps are the worker core's own textures, the same in the terrain's row and in its material's
    const height = t.height[row]!, splat = t.splat[row * 2]!;
    expect([height !== 0, splat !== 0, height !== splat, t.splat[row * 2 + 1]]).toEqual([true, true, true, 0]);
    let material = 0;
    for (let r = 1; r < m.textureSamplers.length; r++) if (m.textures[r * 8 + 1] === height) material = r;
    expect(m.textures[material * 8 + 2]).toBe(splat);
    // the patches the page's feature chose
    const features: RenderFeatureDiagnostics = {};
    d.page.diagnose(features);
    const chosen = features.terrain!.patches;
    expect(chosen).toBeGreaterThan(0);
    expect([...host.table(TERRAIN_PATCH).terrain.subarray(0, chosen)].map((of) => of & 0x3fffff)).toEqual(Array.from({ length: chosen }, () => row));
    expect(features.coreFrame!.features).toContain("terrain");
    // counted there, and read here by the same names (protocol 13)
    const { terrainPatches, terrainTiles, indirectDraws } = (page as unknown as CoreHost).diagnostics(), there = host.diagnostics();
    expect([terrainPatches, terrainTiles, indirectDraws]).toEqual([there.terrainPatches, there.terrainTiles, there.indirectDraws]);
    expect(terrainPatches).toBeGreaterThan(0);
    expect(terrainTiles).toBe(1);
    // gone with its node
    GameObject.destroy(node);
    World.require().applyDestroys();
    await d.until(() => terrains(d.worker.host).length === 0);
  });
});
