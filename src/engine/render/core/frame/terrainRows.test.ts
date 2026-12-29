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
async function scene(turned = 0): Promise<Terrain> {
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
  it("writes the terrain's row, its material row with the maps the kind reads, and the frame's patches", async () => {
    const world = World.require();
    const terrain = await scene();
    const s = await start(world);
    await until(s, world);

    const rows = terrains();
    expect(rows).toHaveLength(1);
    const row = rows[0]!, t = host!.table(TERRAIN);
    expect(t.flags[row]).toBe(TERRAIN_FLAGS.LIVE | TERRAIN_FLAGS.CASTS); // tints alone: Node decodes no layer image
    expect(Array.from(t.origin.subarray(row * 4, row * 4 + 3))).toEqual([10, 5, -20]);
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

    // the material row the core finds the terrain's maps by: the height map in own slot 5, the splat map in 6, clamped
    const m = host!.table(MATERIAL), mine: number[] = [];
    for (let r = 1; r < m.textureSamplers.length; r++) if (m.textures[r * 8 + 1] === height) mine.push(r);
    expect(mine).toHaveLength(1);
    const material = mine[0]!;
    expect(Array.from(m.textures.subarray(material * 8, material * 8 + 8))).toEqual([0, height, splat, 0, 0, 0, 0, 0]);
    const clamped = MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
    expect(m.textureSamplers[material]).toBe((clamped << 4) | (clamped << 8) | (clamped << 12));
    expect([m.roughness[material], m.metallic[material]]).toEqual([Math.fround(0.9), 0]);

    // the patch list: the plugin's selection, each patch of this terrain, its corner in the terrain's place
    const count = patchCount(), p = host!.table(TERRAIN_PATCH);
    expect(count).toBe(s.diagnostics().features.terrain!.patches);
    let area = 0;
    for (let i = 0; i < count; i++) {
      expect(p.terrain[i]! & 0x3fffff, `patch ${i}`).toBe(row);
      const span = p.span[i]!, level = p.level[i]!;
      expect(span).toBe(SIZE >> level);
      expect((p.origin[i * 2]! - 10) % span).toBe(0);
      expect((p.origin[i * 2 + 1]! + 20) % span).toBe(0);
      expect(p.skirt[i]).toBeGreaterThan(0);
      expect(p.range[i * 2]).toBeLessThanOrEqual(p.range[i * 2 + 1]!);
      expect(p.stitch[i]).toBeLessThan(16);
      area += span * span;
    }
    expect(area).toBeLessThanOrEqual(SIZE * SIZE); // (the plugin leaves out patches outside the main view)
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
    // The first layer takes a colour image and a mask, the second a normal map: both arrays are made, two layers each.
    const data = terrain._data!, [first, second] = data.settings.layers;
    data.setSettings({ ...data.settings, layers: [{ ...first!, albedo: "asset:terrain/ground.png", mask: "asset:terrain/ground.splat.png" }, { ...second!, normal: "asset:terrain/ground.splat.png" }] });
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

  it("says once, by its name, that a turned terrain is drawn upright, and draws it at its node's place", async () => {
    const world = World.require();
    await scene(45);
    const s = await start(world);
    await until(s, world);
    for (let i = 0; i < 4; i++) await frame(s, world);
    expect(said()).toEqual(['[myco] the terrain "ground" is turned or scaled by its node: the core frame draws a terrain upright and unscaled at its node\'s position.']);
    const t = host!.table(TERRAIN), row = terrains()[0]!;
    expect(Array.from(t.origin.subarray(row * 4, row * 4 + 3))).toEqual([10, 5, -20]);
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
