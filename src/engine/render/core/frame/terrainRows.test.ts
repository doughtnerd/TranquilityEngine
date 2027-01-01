// A World's terrains on the core frame (task D17a part 1): an `engine.Terrain` of a scene, through the Terrain plugin's
// own feature and the `terrain` built-in drawer's core half, to the core's terrain row, its material row, its maps, the
// frame's patch list and the core's draws, over the null-device build. Nothing here runs a shader: what a patch looks
// like is the reference harness's `terrain3d` fixture's to show, on a GPU.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { sculpt } from "../../../../plugins/terrain/runtime/brushes";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager, Terrain } from "../../../../myco";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { MATERIAL, MATERIAL_SAMPLER, TERRAIN, TERRAIN_FLAGS, TERRAIN_PATCH } from "../abi";
import type { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { coreFrameHooks, registerBuiltinDrawer, registerRowWriter, type RowWriter } from "./hooks";
import "./parts";
import { terrainDrawer, terrainRows } from "./terrainRows";
import { worldReady } from "./worldReady";

/** Samples a side: 64 cells, so two levels (the whole terrain one patch, or four of 32 cells). */
const N = 65;
const SIZE = 128, HEIGHT = 30;
/** Height (0 to 1) at sample (i, j): a slope along x, twice as steep along z. */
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
  const layers = [{ tint: "#ffffff", tiling: 4 }, { tint: "#808080", tiling: 8 }];
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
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
  // The two lines `parts.ts` gains at the task's merge; until then the test fills the slots itself.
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

/** A camera 12 m over the terrain's near corner looking along +Z, a sun that casts, and the terrain at (10, 5, -20). */
async function scene(turned = 0, scale: readonly [number, number, number] = [1, 1, 1]): Promise<Terrain> {
  const camera = GameObject.create("camera");
  camera.transform!.position.set(40, 30, -10);
  // (no occlusion: the cases count draws on the null device, where a view that occludes starts its colour pass frames later)
  camera.addBehavior(Camera, { projection: "perspective", occlusionCulling: false } as never);
  const sun = GameObject.create("sun");
  sun.transform!.eulerAngles = [0.9, -0.5, 0];
  sun.addBehavior(Light, { type: "directional", castShadows: true, sun: true } as never);
  const node = GameObject.create("ground");
  node.transform!.position.set(10, 5, -20);
  node.transform!.eulerAngles = [0, turned, 0];
  node.transform!.scale.set(scale[0], scale[1], scale[2]);
  const terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
  // its asset is read by the plugin's service, in the World's steps (as `plugins/terrain/terrain.test.ts` waits)
  for (let i = 0; i < 200 && !terrain.loaded; i++) {
    await new Promise((done) => setTimeout(done, 5));
    engine!.step(1 / 60);
  }
  expect(terrain.loaded).toBe(true);
  return terrain;
}

/** The live terrain rows. */
function terrains(): number[] {
  const t = host!.table(TERRAIN), out: number[] = [];
  for (let row = 1; row < t.flags.length; row++) if (t.flags[row]! & TERRAIN_FLAGS.LIVE) out.push(row);
  return out;
}

const patchCount = (): number => host!.settings.terrainPatchCount ?? 0;

/** Frames until the terrain's row is live and its patches are in the list (its asset, the plugin's feature and the maps come over a few turns). */
async function until(s: CoreSurface, world: World, ready = (): boolean => terrains().length > 0 && patchCount() > 0): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await frame(s, world);
    if (ready()) return;
  }
  throw new Error("the terrain was not drawn");
}

const draws = (s: CoreSurface, pass: (name: string) => boolean): number => s.diagnostics().draws!.filter((d) => pass(d.pass)).length;
const views = (name: string): boolean => name === "geometry" || name === "colour";
const shadows = (name: string): boolean => name.startsWith("shadow");
/** Frames in which every pipeline a new draw needs is made (a few a frame). */
const PIPELINES = 12;
/** What was said of a terrain (the "cannot draw yet" table's own line for the feature aside: its row leaves at the task's merge). */
const said = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("terrain") && !t.includes("does not draw terrain yet"));

describe("a World's terrains on the core frame (task D17a)", () => {
  it("says once that a terrain's baked lightmap is not drawn, and draws the terrain without it", async () => {
    const terrain = (id: string, x: number): object => ({ id, name: id, components: [{ type: "engine.Transform", data: { position: [x, 0, 0] } }, { type: "engine.Terrain", data: { terrain: "asset:terrain/ground.terrain.json" } }] });
    Assets.addSource(
      Assets.fromObject({
        "baked.scene.json": { format: "myco.scene@5", nodes: [{ id: "eye", name: "eye", components: [{ type: "engine.Transform", data: { position: [40, 30, -10] } }, { type: "engine.Camera", data: {} }] }, terrain("near", 0), terrain("far", 200)] },
        "baked.lightmaps/lightmaps.json": { format: "myco.lightmaps@1", settings: {}, inputHash: "0", atlases: [{ width: N, height: N, light: "light-0.png" }], renderers: { near: { atlas: 0, scaleOffset: [0.5, 0.5, 0, 0] }, far: { atlas: 0, scaleOffset: [0.5, 0.5, 0.5, 0] } } },
        "baked.lightmaps/light-0.png": await png(4, 8, new Uint8Array(N * N * 4).fill(200)),
      }),
    );
    await SceneManager.load("baked.scene.json");
    const world = World.require(), s = await start(world);
    const loaded = (): boolean => world._componentsOfType(Terrain).every((t) => t.loaded);
    for (let i = 0; i < 200 && !loaded(); i++) {
      await new Promise((done) => setTimeout(done, 5));
      engine!.step(1 / 60);
    }
    await until(s, world, () => terrains().length === 2);
    for (let i = 0; i < 5; i++) await frame(s, world);
    expect(said()).toEqual(["[myco] the core frame does not draw a terrain's baked lightmap yet (task CM4); drawn without it."]);
  });

  it("writes the terrain's row, its material row with the maps the kind reads, and the frame's patches", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await until(s, world);

    const rows = terrains();
    expect(rows).toHaveLength(1);
    const row = rows[0]!, t = host!.table(TERRAIN);
    expect(t.flags[row]).toBe(TERRAIN_FLAGS.LIVE | TERRAIN_FLAGS.CASTS); // tints alone: Node decodes no layer image
    // its node's matrix (layout revision 13): here a place alone; the origin it had is retired, and written 0
    expect(Array.from(t.world.subarray(row * 16, row * 16 + 16))).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 5, -20, 1]);
    expect(Array.from(t.origin.subarray(row * 4, row * 4 + 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(t.size.subarray(row * 4, row * 4 + 4))).toEqual([SIZE, SIZE, HEIGHT, N]);
    expect(t.layerCount[row]).toBe(2);
    const layers = Array.from(t.layers.subarray(row * 32, row * 32 + 8));
    expect(layers.slice(0, 4)).toEqual([1, 1, 1, 4]);
    expect(layers[7]).toBe(8);
    expect(layers[4]).toBeCloseTo(0.2158, 3); // #808080, linear by the exact curve
    expect(t.triplanar[row]).toBeCloseTo(Math.cos(Math.PI / 4), 6);
    const height = t.height[row]!, splat = t.splat[row * 2]!;
    expect(height).not.toBe(0);
    expect(splat).not.toBe(0);
    expect(t.splat[row * 2 + 1]).toBe(0);
    expect([t.albedo[row], t.normal[row]]).toEqual([0, 0]);

    // the material row the terrain's row names (layout revision 13: the core searches no table for it), the one row
    // with the terrain's maps: the height map in own slot 5, the splat map in 6, clamped
    const m = host!.table(MATERIAL), mine: number[] = [];
    for (let r = 1; r < m.textureSamplers.length; r++) if (m.textures[r * 8 + 1] === height) mine.push(r);
    expect(mine).toHaveLength(1);
    const material = mine[0]!;
    expect(t.material[row]).not.toBe(0);
    expect(t.material[row]! & 0x3fffff).toBe(material);
    expect(Array.from(m.textures.subarray(material * 8, material * 8 + 8))).toEqual([0, height, splat, 0, 0, 0, 0, 0]);
    const clamped = MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
    expect(m.textureSamplers[material]).toBe((clamped << 4) | (clamped << 8) | (clamped << 12));
    expect([m.roughness[material], m.metallic[material]]).toEqual([Math.fround(0.9), 0]);

    // the patch list: the plugin's selection, each patch of this terrain, its corner in the terrain's own space (the
    // terrain's matrix places it), on the grid of its level
    const count = patchCount(), p = host!.table(TERRAIN_PATCH);
    expect(count).toBe(s.diagnostics().features.terrain!.patches);
    let area = 0, away = 0;
    for (let i = 0; i < count; i++) {
      expect(p.terrain[i]! & 0x3fffff, `patch ${i}`).toBe(row);
      const span = p.span[i]!, level = p.level[i]!;
      expect(span).toBe(SIZE >> level);
      const x = p.corner[i * 2]!, z = p.corner[i * 2 + 1]!;
      expect([x % span, z % span]).toEqual([0, 0]);
      expect(x >= 0 && z >= 0 && x + span <= SIZE && z + span <= SIZE, `patch ${i} at ${x}, ${z}`).toBe(true);
      if (x > 0 || z > 0) away++;
      expect([p.origin[i * 2], p.origin[i * 2 + 1]]).toEqual([0, 0]); // retired
      expect(p.skirt[i]).toBeGreaterThan(0);
      expect(p.range[i * 2]).toBeLessThanOrEqual(p.range[i * 2 + 1]!);
      expect(p.stitch[i]).toBeLessThan(16);
      area += span * span;
    }
    expect(area).toBeLessThanOrEqual(SIZE * SIZE); // (the plugin leaves out patches outside the main view)
    expect(away).toBeGreaterThan(0);
    expect(terrain.loaded).toBe(true);
    expect(said()).toEqual([]);
  });

  it("is drawn in the views and casts into the sun's shadow maps; hidden, it leaves the list and the draws", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await until(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    // one draw a stitch mask in use, in each of the two scene passes
    const p = host!.table(TERRAIN_PATCH), masks = new Set<number>();
    for (let i = 0; i < patchCount(); i++) masks.add(p.stitch[i]!);
    expect(draws(s, views)).toBe(masks.size * 2);
    // the row written once: the shadow maps drew it, and keep what they drew
    let cast = 0;
    for (let i = 0; i < PIPELINES && cast === 0; i++) {
      // (a map over the terrain is drawn again when its row is written)
      terrain.castShadows = false;
      await frame(s, world);
      terrain.castShadows = true;
      await frame(s, world);
      for (let k = 0; k < 4 && cast === 0; k++) {
        cast = draws(s, shadows);
        await frame(s, world);
      }
    }
    expect(cast).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) await frame(s, world);
    expect(draws(s, shadows)).toBe(0); // kept: a still terrain is not drawn into its maps again

    terrain.castShadows = false;
    await frame(s, world);
    expect(host!.table(TERRAIN).flags[terrains()[0]!]).toBe(TERRAIN_FLAGS.LIVE);

    terrain.enabled = false;
    await frame(s, world);
    expect([terrains(), patchCount(), draws(s, views)]).toEqual([[], 0, 0]);
    terrain.enabled = true;
    await frame(s, world);
    await frame(s, world);
    expect(terrains()).toHaveLength(1);
    expect(draws(s, views)).toBeGreaterThan(0);
  });

  it("has the shadow maps over a terrain drawn again when its heights change, and not while nothing does (R137)", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await until(s, world);
    // until the terrain's caster pipelines are made and it was drawn into its maps once, which then keep it
    for (let i = 0; i < PIPELINES * 2; i++) await frame(s, world);
    const row = terrains()[0]!;
    expect(draws(s, shadows)).toBe(0);
    // A sculpt stroke: the plugin sends the changed rows of the heights; the height map is sent again and the terrain's
    // row written with it, which is what tells the core's shadow plan.
    const data = terrain._data!;
    data.heightsChanged(sculpt(data.heights, "raise", 32, 32, { radius: 6, strength: 1, falloff: 0.5 }));
    await frame(s, world);
    expect(terrains()).toEqual([row]); // drawn through the stroke: its row stays live
    expect(draws(s, views)).toBeGreaterThan(0);
    expect(draws(s, shadows)).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) await frame(s, world);
    expect(draws(s, shadows)).toBe(0);
  });

  it("draws the layers' images as two arrays once they are decoded and taken, and the tints until then", async () => {
    // A platform that decodes images (Node has none): every image is `size`² texels of one grey.
    const asked: string[] = [];
    vi.stubGlobal("createImageBitmap", async (_blob: Blob, options: { resizeWidth: number; resizeHeight: number }) => {
      asked.push(`${options.resizeWidth}x${options.resizeHeight}`);
      return { close() {} };
    });
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          private readonly width: number,
          private readonly height: number,
        ) {}
        getContext(): unknown {
          return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4).fill(200) }) };
        }
      },
    );
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await until(s, world);
    const t = (): number => host!.table(TERRAIN).flags[terrains()[0]!]!;
    expect(t()).toBe(TERRAIN_FLAGS.LIVE | TERRAIN_FLAGS.CASTS);
    for (let i = 0; i < 20 && !worldReady(host!); i++) await frame(s, world);
    expect(worldReady(host!)).toBe(true);
    // The first layer takes a colour image and a mask, the second a normal map: both arrays are made, two layers each.
    const data = terrain._data!, [first, second] = data.settings.layers;
    data.setSettings({ ...data.settings, layers: [{ ...first!, albedo: "asset:terrain/ground.png", mask: "asset:terrain/ground.splat.png" }, { ...second!, normal: "asset:terrain/ground.splat.png" }] });
    // (a reflection probe's picture waits for them: task D13b)
    s.sync(world);
    expect(worldReady(host!)).toBe(false);
    const complete = TERRAIN_FLAGS.HAS_ALBEDO | TERRAIN_FLAGS.HAS_NORMAL;
    for (let i = 0; i < 20 && !worldReady(host!); i++) await frame(s, world);
    expect([worldReady(host!), t() & complete]).toEqual([true, complete]);
    for (let i = 0; i < 20 && t() !== (TERRAIN_FLAGS.LIVE | TERRAIN_FLAGS.CASTS | TERRAIN_FLAGS.HAS_ALBEDO | TERRAIN_FLAGS.HAS_NORMAL); i++) await frame(s, world);
    expect(t()).toBe(TERRAIN_FLAGS.LIVE | TERRAIN_FLAGS.CASTS | TERRAIN_FLAGS.HAS_ALBEDO | TERRAIN_FLAGS.HAS_NORMAL);
    expect(asked).toEqual(["1024x1024", "1024x1024", "1024x1024"]);
    const rows = host!.table(TERRAIN), row = terrains()[0]!;
    const maps = [rows.height[row]!, rows.splat[row * 2]!, rows.albedo[row]!, rows.normal[row]!];
    expect(maps.every((handle) => handle !== 0)).toBe(true);
    expect(new Set(maps).size).toBe(4);
    // and it is drawn with them: a draw whose array is not whole is left out by the core
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    expect(draws(s, views)).toBeGreaterThan(0);
    expect(said()).toEqual([]);
  });

  it("writes a turned, scaled node's whole matrix, says nothing of it, and draws the terrain; a matrix that changes is a row written", async () => {
    const world = World.require();
    const terrain = await scene(0.6, [2, 1.5, 0.5]);
    const s = await start(world);
    await until(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    expect(said()).toEqual([]);
    const row = terrains()[0]!;
    const matrix = (): number[] => Array.from(host!.table(TERRAIN).world.subarray(row * 16, row * 16 + 16));
    // the node's axes and place, as its transform places points (the render origin is the world's here)
    const transform = terrain.gameObject.transform!;
    const expected = (): number[] => {
      const at = transform.transformPoint([0, 0, 0]);
      const out: number[] = [];
      for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) {
        const tip = transform.transformPoint(axis);
        out.push(tip.x - at.x, tip.y - at.y, tip.z - at.z, 0);
      }
      return [...out, at.x, at.y, at.z, 1];
    };
    const first = expected();
    for (let k = 0; k < 16; k++) expect([k, matrix()[k]]).toEqual([k, expect.closeTo(first[k]!, 5)]);
    // turned and scaled indeed: its x axis is 2 long and leaves the world's, its y axis 1.5 up
    expect(Math.hypot(first[0]!, first[1]!, first[2]!)).toBeCloseTo(2, 5);
    expect(Math.abs(first[2]!)).toBeGreaterThan(0.5);
    expect(first[5]).toBeCloseTo(1.5, 5);
    // the patches' corners stay in the terrain's own space, and it is drawn
    const p = host!.table(TERRAIN_PATCH);
    for (let i = 0; i < patchCount(); i++) expect(p.corner[i * 2]! + p.span[i]!).toBeLessThanOrEqual(SIZE);
    expect(draws(s, views)).toBeGreaterThan(0);

    // Turned further: the row is written with the new matrix (which has every shadow map over it drawn again, R137);
    // while nothing changes, no row is written.
    const written = vi.spyOn(host!.meshes, "markWritten");
    const terrainWrites = (): number => written.mock.calls.filter((c) => c[0] === TERRAIN).length;
    for (let i = 0; i < 3; i++) await frame(s, world);
    expect(terrainWrites()).toBe(0);
    transform.eulerAngles = [0, 0.9, 0];
    await frame(s, world);
    expect(terrainWrites()).toBe(1);
    const second = expected();
    expect(second[0]).not.toBeCloseTo(first[0]!, 3);
    for (let k = 0; k < 16; k++) expect([k, matrix()[k]]).toEqual([k, expect.closeTo(second[k]!, 5)]);
    expect(said()).toEqual([]);
  });

  it("says new heights again in the next frame when the terrain moved in theirs, as it does with the render origin (K108)", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await until(s, world);
    for (let i = 0; i < PIPELINES; i++) await frame(s, world);
    const written = vi.spyOn(host!.meshes, "markWritten");
    const writes = async (): Promise<number[]> => {
      const counts: number[] = [];
      for (let i = 0; i < 4; i++) {
        written.mockClear();
        await frame(s, world);
        counts.push(written.mock.calls.filter((c) => c[0] === TERRAIN).length);
      }
      return counts;
    };
    const raise = (): void => {
      const data = terrain._data!;
      data.heightsChanged(sculpt(data.heights, "raise", 32, 32, { radius: 6, strength: 1, falloff: 0.5 }));
    };
    const move = (): void => void (terrain.gameObject.transform!.position.x += 4);
    raise();
    expect(await writes()).toEqual([1, 0, 0, 0]);
    move();
    expect(await writes()).toEqual([1, 0, 0, 0]);
    raise();
    move();
    expect(await writes()).toEqual([1, 1, 0, 0]);
  });

  it("allocates nothing in a steady frame", async () => {
    const world = World.require();
    await scene();
    const s = await start(world);
    await until(s, world);
    const steady = (): void => {
      world.advanceClock(1 / 60);
      s.sync(world);
      s.render(world);
    };
    for (let i = 0; i < 200; i++) steady();
    expect(await steadyAllocations(/terrainRows|terrainMaps/, steady, { tries: 40 })).toEqual([]);
    expect(patchCount()).toBeGreaterThan(0);
  }, 120_000);
});
