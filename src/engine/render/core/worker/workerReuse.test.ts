// Task K55, the World's core in a worker: a World built, unloaded as a scene unload does, and built again in the page
// rows its first build held (each a generation or more on) is drawn by the worker's core as it was the first time. The
// worker keeps maps from the page's handles to its own (`workerHandles.ts`: textures, host buffers; `workerAssets.ts`:
// meshes; `workerPalettes.ts`): a page handle freed and taken again must not find the old entry, which would show as
// a refusal of the worker's core, a warning, or other draws. Three kinds: a textured material, skinned meshes, a
// terrain. The page half and the worker's own logic as they are, over the null-device build
// (`workerDrive.testSupport.ts`): no shader runs. How a page row is taken again: `frame/coreReuse.testSupport.ts`.
//
// And task K58 in a worker: a terrain map the worker's device had no memory for is sent again by the page's writer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { Assets, Engine, GameObject, Material, SceneManager, Terrain } from "../../../../myco";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { DEFAULT_SLOT, loadModel, type MeshData, type ModelMesh } from "../../../scene/models";
import { Camera } from "../../camera";
import { Light } from "../../components";
import type { PaletteId, RenderFeature, SkinHost, SkinnedDrawable } from "../../feature/host";
import { Graphics } from "../../Graphics";
import { skinnedSourceOf, type SkinnedMeshSource } from "../../skinning/skinData";
import { BATCH, BATCH_FLAGS, MATERIAL, MESH,SKIN_FLAGS, SKIN_INSTANCE, TABLES, TERRAIN, TERRAIN_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { ROW_TABLE_IDS, type RowTableId } from "../CoreMemory";
import type { CoreDraw } from "../DrawLog";
import { image, material, quad, renderer } from "../frame/coreReach.testSupport";
import { misnamed } from "../frame/coreReuse.testSupport";
import { registerRowWriter, type CoreFrameContext, type RowWriter } from "../frame/hooks";
import "../frame/parts";
import { skinDrawer } from "../frame/skinDrawer";
import { POOL_ROWS } from "../Handles";
import { passNameLabel } from "../passNames";
import { drive, kinds, type Driven, type Framed } from "./workerDrive.testSupport";

const N = 65;
const ends: (() => unknown)[] = [];
let engine: Engine | null = null;
let tier = "";
/** The page half's context (its host is the page-side module's), and the pools its writer burns (`coreReuse.testSupport.ts`). */
let context: CoreFrameContext | null = null;
const burn = { pools: 0, tables: [] as RowTableId[] };

async function png(channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> {
  return `data:image/png;base64,${Buffer.from(await encodePng({ width: N, height: N, channels, depth, data })).toString("base64")}`;
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no platform decoder in Node")));
  tier = Graphics.quality;
  Graphics._apply("High");
  const heights = new Uint16Array(N * N), splat = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      heights[j * N + i] = Math.round(((i + 2 * j) / (3 * (N - 1))) * HEIGHT_MAX);
      splat.set([255 - i * 3, i * 3, 0, 0], (j * N + i) * 4);
    }
  }
  const a = await image();
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
      "a.png": a,
      "leaf.gltf": quad(["tangents", "uv2", "colours"], a),
      "opaque.gltf": quad(),
      "leaf.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", alphaMode: "cutout", doubleSided: true }),
      "terrain/ground.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 30, heightmap: "asset:terrain/ground.png", splat: ["asset:terrain/ground.splat.png"], layers: [{ tint: "#ffffff", tiling: 4 }, { tint: "#808080", tiling: 8 }] },
      "terrain/ground.png": await png(1, 16, heights),
      "terrain/ground.splat.png": await png(4, 8, splat),
    }),
  );
  Material._resetShared();
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  context = null;
  burn.pools = 0;
  ends.push(
    registerRowWriter(() => (made): RowWriter => {
      context = made;
      return {
        // a pool of each of `burn.tables` taken and given back, a frame a pool
        sync: () => {
          if (burn.pools === 0) return;
          burn.pools--;
          for (const table of burn.tables) {
            for (let i = 0; i < POOL_ROWS; i++) {
              const handle = made.host.alloc(table);
              if (handle === 0) break;
              made.host.free(table, handle);
            }
          }
        },
      };
    }),
  );
});

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A camera at `at` looking along +Z (no occlusion: a view that occludes is culled on the GPU, whose draws the log has no counts of), and a sun that casts. */
function cameraAndSun(at: readonly [number, number, number]): void {
  const node = GameObject.create("camera");
  node.transform!.position.set(...at);
  node.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200, occlusionCulling: false } as never);
  sun = GameObject.create("sun");
  sun.transform!.eulerAngles = [0.9, -0.5, 0];
  sun.addBehavior(Light, { type: "directional", castShadows: true, sun: true } as never);
}
/** The sun's node of the World as built last. */
let sun: GameObject | null = null;

const line = (d: CoreDraw): string => `${passNameLabel(d.passName)} ${d.pipelineKey.toString(16)} ${d.indexed ? (d.indexU32 ? "u32" : "u16") : "plain"} ${d.count} x${d.instances}`;

/** What the worker's core drew and holds: a frame's draws (without where their bytes and instances are), its counts, its live rows, and what its tables name otherwise than the audit's table says. */
interface Drawn {
  draws: string[];
  counts: number[];
  rows: number[];
  misnamed: string[];
}

function drawn(d: Driven, framed: Framed): Drawn {
  const now = d.worker.host.diagnostics();
  return {
    draws: (framed.draws ?? []).map(line).sort(),
    counts: [framed.views, framed.drawCalls, framed.triangles],
    rows: ROW_TABLE_IDS.map((id) => (id < 16 ? now.rowsLive[id]! : now.rowsLiveHigh[id - 16]!)),
    misnamed: misnamed(d.worker.host),
  };
}

/**
 * The record of a World once `ready` and steady. The sun turns a little before each frame and back before the next
 * (a light that stands still has its pages kept, not drawn), so every frame draws the sun's pages: frames until six
 * running are `ready`, with no pipeline to make, and drawn as the one before them.
 */
async function record(d: Driven, ready: (framed: Framed) => boolean): Promise<Drawn> {
  let last = "", same = 0, now: Drawn | null = null;
  for (let i = 0; i < 600 && same < 6; i++) {
    sun!.transform!.eulerAngles = [0.9, -0.5 + (i % 2) * 1e-3, 0];
    const framed = await d.frames(1);
    now = drawn(d, framed);
    const text = JSON.stringify(now);
    same = text === last && framed.pipelinesPending === 0 && ready(framed) ? same + 1 : 0;
    last = text;
  }
  expect(same, `the World's own sign that it is drawn, steady; the last frame: ${last.slice(0, 1500)}`).toBe(6);
  return now!;
}

const page = (): CoreHost => context!.host;
const generations = (): Map<number, Uint16Array> => new Map(ROW_TABLE_IDS.map((id) => [id, Uint16Array.from(page().table(TABLES.find((t) => t.id === id)!).gen as ArrayLike<number>)]));
const liveTables = (host: CoreHost): number[] => {
  const now = host.diagnostics();
  return ROW_TABLE_IDS.filter((id) => (id < 16 ? now.rowsLive[id]! : now.rowsLiveHigh[id - 16]!) > 0);
};

/**
 * The World unloaded as a scene unload does (after `drop`, for what is no node's), and the page's pools turned so the
 * next build takes the rows this one held; answers the page tables it held rows of. Both sides hold no row after it.
 */
async function unload(d: Driven, drop: () => void = () => {}): Promise<number[]> {
  const world = World.require(), before = generations(), live = liveTables(page());
  drop();
  world.render = { release: (c: never) => d.page.release(c) } as never;
  for (const scene of [...world.sceneNodes]) SceneManager.unload(scene);
  world.applyDestroys();
  world.render = null;
  for (let i = 0; i < 100 && (i < 3 || liveTables(page()).length > 0 || liveTables(d.worker.host).length > 0); i++) await d.frames(1);
  expect([liveTables(page()), liveTables(d.worker.host)], "tables that still hold a live row after the unload, on the page and in the worker").toEqual([[], []]);
  const held: number[] = [];
  for (const [id, gen] of generations()) if (gen.some((g, row) => row > 0 && g > (before.get(id)?.[row] ?? 0))) held.push(id);
  burn.tables = ROW_TABLE_IDS.filter((id) => live.includes(id) || held.includes(id));
  burn.pools = 3;
  for (let i = 0; i < 100 && burn.pools > 0; i++) await d.frames(1);
  expect(burn.pools).toBe(0);
  await d.frames(3);
  await SceneManager.load("s.json");
  return held;
}

/**
 * A reuse case in a worker: `build` makes the World, recorded once `ready`; unloaded; built and recorded again. Expects
 * that the second build's page rows are rows at generation 1 or more, that the worker's core said nothing of either
 * build, and that the two records are the same. Answers the first record and the tables whose rows were held.
 */
async function builtAgain(d: Driven, build: () => void | Promise<void>, ready: (framed: Framed) => boolean, drop: () => void = () => {}): Promise<{ first: Drawn; held: number[] }> {
  await build();
  const first = await record(d, ready);
  const held = await unload(d, drop);
  const before = generations();
  await build();
  const second = await record(d, ready);
  for (const id of held) {
    const table = TABLES.find((t) => t.id === id)!, flags = page().table(table).flags as ArrayLike<number>;
    const fresh: number[] = [];
    for (let row = 1; row < flags.length; row++) if (flags[row]! & 1 && (before.get(id)?.[row] ?? 0) === 0) fresh.push(row);
    expect(fresh, `table ${id}: page rows of the second build that were never freed before`).toEqual([]);
  }
  expect(first.misnamed).toEqual([]);
  expect(second).toEqual(first);
  // the worker's core warned of nothing (a level written to a texture it freed, a buffer it has not, would be said)
  expect(d.worker.said.filter((m) => m.type === "warned")).toEqual([]);
  return { first, held };
}

const drew = (framed: Framed, ...passes: string[]): boolean => passes.every((pass) => (framed.draws ?? []).some((draw) => passNameLabel(draw.passName) === pass));

describe("a World built again in the page rows it held, its core in a worker (K55)", { timeout: 120_000 }, () => {
  it("textured materials: a model's own image and a material file's two maps", async () => {
    const d = await drive(World.require(), ends);
    /** The worker core's live batches whose material row names a base map: how many, and how many of them a normal map too. */
    const mapped = (): number[] => {
      const b = d.worker.host.table(BATCH), m = d.worker.host.table(MATERIAL);
      let base = 0, normal = 0;
      for (let row = 1; row < b.flags.length; row++) {
        const of = b.material[row]!;
        if (!(b.flags[row]! & BATCH_FLAGS.LIVE) || m.baseColorTexture[of] === 0) continue;
        base++;
        if (m.normalTexture[of] !== 0) normal++;
      }
      return [base, normal];
    };
    const maps: number[][] = [];
    const built = await builtAgain(
      d,
      async () => {
        cameraAndSun([0, 0.5, -5]);
        await Promise.all([loadModel("leaf.gltf"), loadModel("opaque.gltf")]);
        renderer("leaf.gltf", {}, -1);
        renderer("opaque.gltf", { material: "leaf.material.json" }, 1);
        renderer("builtin:cube", {}, 2.5);
      },
      (framed) => {
        const now = mapped();
        if (now[0]! < 2 || now[1]! < 1 || !drew(framed, "geometry", "colour", "virtualShadows")) return false;
        if (maps.length === 0 || maps.at(-1)!.join() !== now.join()) maps.push(now);
        return true;
      },
    );
    for (const table of [1, 2, 3, 5]) expect(built.held).toContain(table);
    // both builds' material rows name the worker core's textures: two batches with a base map, one with a normal map too
    expect(maps).toEqual([[2, 2]]);
    expect(mapped()).toEqual([2, 2]);
    expect(built.first.draws.length).toBeGreaterThan(0);
    // the page's four textures were freed with the unload and their handles' slots taken again: each build sent its
    // four, and the worker's core was told to free the first build's (so its map from the page's handles let them go)
    expect([kinds(d.sent, "texture").length, kinds(d.sent, "textureFree").length]).toEqual([8, 4]);
    const freed = new Set(kinds(d.sent, "textureFree").map((u) => u.texture));
    const again = kinds(d.sent, "texture").slice(4).map((u) => u.texture);
    // (a slot taken again is another handle: its generation; and the same slot, or the case shows nothing)
    expect(again.filter((texture) => freed.has(texture))).toEqual([]);
    expect(again.map((texture) => texture & 0xffff).sort()).toEqual([...freed].map((texture) => texture & 0xffff).sort());
  });

  it("skinned meshes: two of two vertex counts with a palette each, posed after each build", async () => {
    const d = await drive(World.require(), ends);
    let skin!: SkinHost;
    skinDrawer(context!, { feature: (port) => ((skin = port), { dispose() {} } as unknown as RenderFeature) });
    const strip = (quads: number): SkinnedMeshSource => {
      const columns = quads + 1, vertices = columns * 2;
      const positions = new Float32Array(vertices * 3), normals = new Float32Array(vertices * 3);
      const joints: number[] = [], weights: number[] = [], indices: number[] = [];
      for (let c = 0; c < columns; c++) {
        for (let v = 0; v < 2; v++) {
          positions.set([c / quads, v, 0], (c * 2 + v) * 3);
          normals.set([0, 0, 1], (c * 2 + v) * 3);
          joints.push(c % 3, (c + 1) % 3, 0, 0);
          weights.push(0.75, 0.25, 0, 0);
        }
        if (c < quads) indices.push(c * 2, c * 2 + 2, c * 2 + 1, c * 2 + 2, c * 2 + 3, c * 2 + 1);
      }
      const data = { positions, normals, uvs: null, indices: new Uint32Array(indices), groups: [] } as unknown as MeshData;
      return skinnedSourceOf({ name: `Strip ${quads}`, data, surfaces: [DEFAULT_SLOT], skin: { influences: 4, joints, weights }, morphTargets: [{ name: "t", positions: new Float32Array(vertices * 3).fill(0.25), normals: null }], tangents: null } as unknown as ModelMesh);
    };
    const small = strip(1), large = strip(4);
    const jointsFrom = (from: number, count: number): Float32Array => Float32Array.from({ length: count * 12 }, (_, i) => from + i);
    let made: SkinnedDrawable[] = [], palettes: PaletteId[] = [];
    let pose = 100;
    /** The worker core's live skins: their mesh's vertices, their joints, and their palette's first float in the worker's arena. */
    const skins = (): string[] => {
      const host = d.worker.host, t = host.table(SKIN_INSTANCE), m = host.table(MESH), out: string[] = [];
      const address = host.memory.call.skin_palette_ptr() >>> 0;
      host.memory.sync();
      for (let row = 1; row < t.flags.length; row++) {
        if (!(t.flags[row]! & SKIN_FLAGS.LIVE)) continue;
        out.push(`vertices ${m.vertexCount[t.mesh[row]! & 0x3fffff]} joints ${t.joints[row]} first ${new Float32Array(host.memory.memory.buffer, address + t.palette[row]! * 48, 1)[0]}`);
      }
      return out.sort();
    };
    const posed: string[][] = [];
    const built = await builtAgain(
      d,
      () => {
        cameraAndSun([0.5, 0.5, -5]);
        // (the second build is posed with other numbers: a palette's old joints in the worker's arena would show)
        palettes =[skin.palette("three"), skin.palette("four")];
        skin.writePalette(palettes[0]!, jointsFrom(pose, 3));
        skin.writePalette(palettes[1]!, jointsFrom(pose + 1000, 4));
        made = [skin.create(small, "small"), skin.create(large, "large")];
        made.forEach((one, i) => {
          one.setPalette(palettes[i]!);
          one.setMorphWeights([0.5]);
          one.setWorldMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 2 - 1, 0, 0, 1], 0);
          one.setEnabled(true);
          one.setShadows(true, true);
        });
        posed.push([`vertices 10 joints 4 first ${pose + 1000}`, `vertices 4 joints 3 first ${pose}`]);
        pose += 50;
      },
      (framed) => skins().join() === posed.at(-1)!.join() && drew(framed, "geometry", "colour", "virtualShadows"),
      () => {
        for (const one of made) one.dispose();
        for (const palette of palettes) skin.freePalette(palette);
      },
    );
    for (const table of [1, 2, 3, 21]) expect(built.held).toContain(table);
    expect(posed).toHaveLength(2);
    expect(skins()).toEqual(posed[1]);
  });

  it("a terrain: its rows, its material's, its maps and its patches", async () => {
    const d = await drive(World.require(), ends);
    const live = (host: CoreHost): number[] => {
      host.memory.sync();
      const { flags } = host.table(TERRAIN), out: number[] = [];
      for (let row = 1; row < flags.length; row++) if (flags[row]! & TERRAIN_FLAGS.LIVE) out.push(row);
      return out;
    };
    /** The worker core's handles of the terrain's height and splat maps, as its row and its material's row name them. */
    const maps = (): number[] => {
      const host = d.worker.host, row = live(host)[0] ?? 0, t = host.table(TERRAIN);
      return row === 0 ? [] : [t.height[row]!, t.splat[row * 2]!];
    };
    const seen: number[][] = [];
    const built = await builtAgain(
      d,
      async () => {
        cameraAndSun([40, 30, -10]);
        const terrain = GameObject.create("ground").addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
        for (let i = 0; i < 200 && !terrain.loaded; i++) {
          await new Promise((done) => setTimeout(done, 5));
          engine!.step(1 / 60);
        }
        expect(terrain.loaded).toBe(true);
      },
      (framed) => {
        const now = maps();
        if (now.length !== 2 || now.includes(0) || !drew(framed, "geometry", "colour", "virtualShadows")) return false;
        if (seen.length === 0 || seen.at(-1)!.join() !== now.join()) seen.push(now);
        return true;
      },
    );
    for (const table of [5, 28]) expect(built.held).toContain(table);
    // each build's maps were the worker core's own textures, sent by the page each time, and freed between
    expect(seen).toHaveLength(2);
    expect(kinds(d.sent, "textureFree").length).toBeGreaterThanOrEqual(2);
    expect(kinds(d.sent, "texture").filter((u) => u.mip === 0).length).toBeGreaterThanOrEqual(4);
  });
});

describe("a terrain map the worker's device had no memory for (K58)", { timeout: 60_000 }, () => {
  it("is sent again by the page's writer, once for each time the worker's core says so", async () => {
    // The worker's device's first word of each texture is that it had no memory for it (`texture_answer`'s 2).
    cameraAndSun([40, 30, -10]);
    const terrain = GameObject.create("ground").addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
    for (let i = 0; i < 200 && !terrain.loaded; i++) {
      await new Promise((done) => setTimeout(done, 5));
      engine!.step(1 / 60);
    }
    const d = await drive(World.require(), ends);
    const core = d.worker.host.memory.call as unknown as { texture_answer(texture: number): number };
    const answer = core.texture_answer.bind(core);
    const said = new Map<number, number>();
    vi.spyOn(core, "texture_answer").mockImplementation((texture) => {
      const real = answer(texture) >>> 0;
      if (real === 0) return 0;
      const words = said.get(texture) ?? 0;
      said.set(texture, words + 1);
      return words < 1 ? 2 : real;
    });
    const row = (): number => {
      const { flags } = page().table(TERRAIN);
      for (let r = 1; r < flags.length; r++) if (flags[r]! & TERRAIN_FLAGS.LIVE) return r;
      return 0;
    };
    // until the worker's device has vouched for both maps, and the page waits for nothing
    await d.until(() => row() !== 0 && said.size >= 2 && [...said.values()].every((words) => words >= 2) && !d.page.waiting(), 400);
    const t = page().table(TERRAIN), height = t.height[row()]!, splat = t.splat[row() * 2]!;
    const sent = (texture: number): number => kinds(d.sent, "texture").filter((u) => u.texture === texture && u.mip === 0).length;
    // each of the page's two maps crossed twice: once, and once more after the worker's device said it was gone
    expect([height !== 0, splat !== 0, sent(height), sent(splat)]).toEqual([true, true, 2, 2]);
    // what ends it: the device has them; nothing more crosses
    const before = kinds(d.sent, "texture").length;
    await d.frames(8);
    expect(kinds(d.sent, "texture")).toHaveLength(before);
  });
});
