// What a World tells the global distance field on the core frame (CM4 task D8c1): the rows of table 33 its renderers,
// its static blocks' cells and its terrains have, through the row writers `parts.ts` registers and the field's own
// (which `parts.ts` registers with the field's first reader), over the null-device build; and the same World with its core in a worker. What a row holds is `distanceFieldRows.test.ts`'.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Camera, Engine, GameObject, MeshRenderer, SceneManager, Terrain } from "../../../../myco";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import type { ModelMesh } from "../../../scene/models";
import { DRAW_FLAGS, NO_INDEX } from "../../../scene/partition/cellFile";
import { Graphics } from "../../Graphics";
import { STATIC_ROW, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { DRAWABLE, FIELD_INSTANCE, FIELD_INSTANCE_FLAGS, FIELD_SHAPE_BOX, FIELD_SHAPE_MESH, MESH } from "../abi";
import type { CoreHost } from "../CoreHost";
import { drive, kinds } from "../worker/workerDrive.testSupport";
import { CoreSurface } from "./CoreSurface";
import { distanceFieldRows } from "./distanceFieldRows";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const N = 33;
const ends: (() => unknown)[] = [];
let host!: CoreHost;
let engine!: Engine;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  const heights = Uint16Array.from({ length: N * N }, (_, i) => Math.min((i % N) * 2048, 65535));
  const png = async (channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> => `data:image/png;base64,${Buffer.from(await encodePng({ width: N, height: N, channels, depth, data })).toString("base64")}`;
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
      "red.material.json": { format: "myco.material@1", color: "#ff0000" },
      "g.terrain.json": { format: "myco.terrain@1", size: [32, 32], height: 10, heightmap: "asset:g.png", splat: ["asset:s.png"], layers: [{ tint: "#ff0000", tiling: 4 }, { tint: "#0000ff", tiling: 8 }] },
      "g.png": await png(1, 16, heights),
      // three quarters of the first layer, one of the second
      "s.png": await png(4, 8, Uint8Array.from({ length: N * N * 4 }, (_, i) => [192, 64, 0, 0][i % 4]!)),
    }),
  );
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  ends.push(registerRowWriter(() => distanceFieldRows));
});

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  injected.clear();
  Graphics._apply(tier);
  Assets.clearSources();
  engine.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** The World drawn on the page; the frames it is asked for. */
async function drawn(): Promise<(n: number) => Promise<void>> {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  ends.push(
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
  );
  const world = World.require();
  const surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  ends.push(() => surface.dispose());
  expect(await surface.started).toBe(true);
  return async (n) => {
    for (let i = 0; i < n; i++) {
      engine.step(1 / 60);
      surface.sync(world);
      surface.render(world);
      await tick();
    }
  };
}

/** The live rows of table 33 in `of`: whether it is shown, its mesh's shape (-1: a terrain), its heights and its colour. */
function field(of: CoreHost = host) {
  const t = of.table(FIELD_INSTANCE), out: { shown: boolean; shape: number; heights: number[]; albedo: number[] }[] = [];
  for (let row = 1; row < t.flags.length; row++) {
    if ((t.flags[row]! & FIELD_INSTANCE_FLAGS.LIVE) === 0) continue;
    const drawable = t.drawable[row]! & 0xfffff;
    out.push({
      shown: (t.flags[row]! & FIELD_INSTANCE_FLAGS.ENABLED) !== 0,
      shape: drawable === 0 ? -1 : of.table(MESH).fieldShape[of.table(DRAWABLE).mesh[drawable]!]!,
      heights: Array.from(t.heights.subarray(row * 2, row * 2 + 2), (v) => Math.round(v * 100) / 100),
      albedo: Array.from(t.albedo.subarray(row * 4, row * 4 + 3), (v) => Math.round(v * 100) / 100),
    });
  }
  return out;
}

function cube(values: Record<string, unknown> = {}): MeshRenderer {
  return GameObject.create("cube").addBehavior(MeshRenderer, { mesh: "builtin:cube", ...values } as never) as unknown as MeshRenderer;
}

/** `rock.glb`: a mesh with a field of its own. */
async function rock(): Promise<void> {
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const baked = { dims: [8, 8, 8], mipDims: [4, 4, 4], min: [-1, -1, -1], voxel: 0.25, flags: 1, triangles: 2, voxels: new Uint8Array(512).fill(90), mip: new Uint8Array(64).fill(90) };
  injected.set("rock.glb", [{ ...meshesIfLoaded("builtin:sphere")![0]!, name: "rock", distanceField: { key: "k", field: baked } }]);
}

describe("a World in the global distance field (CM4 task D8c1)", { timeout: 60_000 }, () => {
  it("has a row a renderer, shown while it is, and none once it is gone", async () => {
    const r = cube({ material: "red.material.json" });
    const frames = await drawn();
    await frames(6);
    expect(field()).toEqual([{ shown: true, shape: FIELD_SHAPE_BOX, heights: [0, 0], albedo: [1, 0, 0] }]);
    r.distanceField = false;
    await frames(2);
    expect(field()).toMatchObject([{ shown: false }]);
    r.distanceField = true;
    await frames(2);
    expect(field()).toMatchObject([{ shown: true }]);
    r.enabled = false;
    await frames(2);
    expect(field()).toMatchObject([{ shown: false }]);
    GameObject.destroy(r.gameObject);
    await frames(2);
    expect(field()).toEqual([]);
  });

  it("is told whole when the tier asks for a field later, and nothing before", async () => {
    Graphics._apply("Low");
    cube();
    const block = cell();
    staticBlockRoute(World.require()).bind(["builtin:cube"]);
    const frames = await drawn();
    await frames(3);
    staticBlockRoute(World.require()).blocks.show(block, 1);
    await frames(3);
    expect(field()).toEqual([]);
    Graphics._apply("High");
    await frames(4);
    expect(field().length).toBe(2);
    Graphics._apply("Low");
    await frames(3);
    expect(field()).toEqual([]);
  });

  it("has a row a cell's draw that asks for one", async () => {
    const frames = await drawn();
    const route = staticBlockRoute(World.require());
    route.bind(["builtin:cube"]);
    await frames(1);
    route.blocks.show(cell(DRAW_FLAGS.NO_DISTANCE_FIELD), 1);
    await frames(4);
    expect(field().length).toBe(1);
    route.blocks.release(7);
    await frames(2);
    expect(field()).toEqual([]);
  });

  it("has a terrain's heights and one colour", async () => {
    GameObject.create("camera").addBehavior(Camera, { projection: "perspective" } as never);
    const terrain = GameObject.create("ground").addBehavior(Terrain, { terrain: "asset:g.terrain.json" });
    for (let i = 0; i < 200 && !terrain.loaded; i++) {
      await new Promise((done) => setTimeout(done, 5));
      engine.step(1 / 60);
    }
    expect(terrain.loaded).toBe(true);
    const frames = await drawn();
    // (its feature and its maps come over a few turns, and its colour once its layers' images are read)
    for (let i = 0; i < 400 && field()[0]?.shown !== true; i++) await frames(1);
    await frames(8);
    expect(field()).toEqual([{ shown: true, shape: -1, heights: [0, 10], albedo: [0.75, 0, 0.25] }]);
    GameObject.destroy(terrain.gameObject);
    await frames(2);
    expect(field()).toEqual([]);
  });

  it("hands a mesh's voxels to a core in a worker once, and again to one started in its place", async () => {
    await rock();
    cube({ mesh: "rock.glb" });
    cube({ mesh: "rock.glb" });
    const d = await drive(World.require(), ends);
    await d.frames(8);
    expect(kinds(d.sent, "meshField")).toHaveLength(1);
    expect(field(d.worker.host).map((row) => row.shape)).toEqual([FIELD_SHAPE_MESH, FIELD_SHAPE_MESH]);
    d.sent.length = 0;
    await d.another();
    await d.frames(8);
    expect(kinds(d.sent, "meshField")).toHaveLength(1);
    expect(field(d.worker.host).length).toBe(2);
  });
});

/** Cell 7: two cubes, the second with the draw flags `flags`. */
function cell(flags = 0): StaticBlockCell {
  const words = new Uint32Array(2 * STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
  for (let r = 0; r < 2; r++) {
    words[r * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = NO_INDEX;
    floats.set([1, 0, 0, r * 2, 0, 1, 0, 0.5, 0, 0, 1, 3], r * STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
  }
  // (a cell of one draw when none is refused, so the case without flags has one row)
  const rows = flags === 0 ? 1 : 2;
  words[STATIC_ROW.WORDS + STATIC_ROW.FLAGS] = flags;
  return { key: 7, header: { origin: [0, 0, 0], assets: [0], layerRuns: [{ layer: 0, draws: rows }] }, json: { statics: { entries: [], materialSets: [] } }, draws: { words: words.subarray(0, rows * STATIC_ROW.WORDS), floats: floats.subarray(0, rows * STATIC_ROW.WORDS), rows } } as unknown as StaticBlockCell;
}
