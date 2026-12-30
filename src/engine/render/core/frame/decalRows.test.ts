// A World's decals on the core frame (task D15a): `DecalProjector`s of a scene, through the Decals plugin's own feature
// and the core's decal service, to the core's decal table and the decals' material rows, over the null-device build.
// What the core draws from the rows is `native/render/crates/render-core/tests/kinds_decals.rs`'; what a decal looks
// like is the reference harness's `decals3d` fixture's to show, on a GPU.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { Assets, DecalProjector, Engine, GameObject, SceneManager } from "../../../../myco";
import { srgbToLinear } from "../../../core/colorSpace";
import { World } from "../../../core/World";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import type { DecalBatch, DecalLook } from "../../decals";
import { Graphics } from "../../Graphics";
import {
  DECAL,
  DECAL_BLEND_ALPHA,
  DECAL_BLEND_MULTIPLY,
  DECAL_FLAGS,
  MATERIAL,
  MATERIAL_SAMPLER,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  SURFACE_FLAGS,
  TABLE_MATERIAL,
} from "../abi";
import type { CoreHost } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { image } from "./coreReach.testSupport";
import { CoreSurface } from "./CoreSurface";
import { decalRows } from "./decalRows";
import { decalsOf } from "./decalService";
import { registerRowWriter, type RowWriter } from "./hooks";

/** Just enough DOM for a surface in Node (as `terrainRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  // (the page's decoder asks that the platform has one; the engine's own codec decodes `image`'s PNG)
  vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no platform decoder in Node")));
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const files: Record<string, unknown> = {};
let host!: CoreHost;
let surface!: CoreSurface;
let engine!: Engine;
let offs: (() => void)[] = [];
let tier = "";
let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  const png = await image();
  for (const key of Object.keys(files)) delete files[key];
  Object.assign(files, {
    "s.json": { format: "myco.scene@1", nodes: [] },
    "colour.png": png,
    "normal.png": png,
    "mask.png": png,
    "normal.png.meta.json": { format: "myco.import@1", normalMapGreen: "down", wrap: "clamp" },
    "mask.png.meta.json": { format: "myco.import@1", filter: "point" },
  });
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  offs = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
    registerRowWriter(() => decalRows),
  ];
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 0, -5);
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
  surface = new CoreSurface(fakeDom(), World.require().settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
  // (the plugin's code loads when a World first holds one of its components)
  const first = projector(0);
  for (let i = 0; i < 1000 && decals().length === 0; i++) await frames(1);
  GameObject.destroy(first.node);
  await frames(2);
  warn.mockClear();
});

afterEach(() => {
  surface.dispose();
  for (const off of offs) off();
  Graphics._apply(tier);
  Assets.clearSources();
  engine.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function frame(): void {
  const world = World.require();
  engine.step(1 / 60);
  surface.sync(world);
  surface.render(world);
}

/** Frames enough for a texture to be read, given to the core and named by its row. */
async function frames(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) {
    frame();
    await new Promise((done) => setTimeout(done, 1));
  }
}

function projector(x: number, fields: Partial<Record<keyof DecalProjector, unknown>> = {}): DecalProjector {
  const node = GameObject.create(`decal ${x}`);
  node.transform!.position.set(x, 0, 0);
  return node.addBehavior(DecalProjector, fields as never) as DecalProjector;
}

/** The core's live decal rows, by row. */
function decals() {
  const t = host.table(DECAL), out = [];
  for (let row = 1; row < t.flags.length; row++) {
    if ((t.flags[row]! & DECAL_FLAGS.LIVE) === 0) continue;
    out.push({
      flags: t.flags[row]!,
      shown: (t.flags[row]! & DECAL_FLAGS.ENABLED) !== 0,
      blend: t.blend[row]!,
      x: Math.round(t.world[row * 16 + 12]! * 1000) / 1000,
      world: Array.from(t.world.subarray(row * 16, row * 16 + 16)),
      order: t.order[row]!,
      material: t.material[row]!,
      color: Array.from(t.color.subarray(row * 4, row * 4 + 4)),
      uv: Array.from(t.uv.subarray(row * 4, row * 4 + 4)),
      angle: Array.from(t.angleFade.subarray(row * 2, row * 2 + 2)),
      edge: Array.from(t.edgeFade.subarray(row * 3, row * 3 + 3)),
      normalBlend: t.normalBlend[row]!,
    });
  }
  return out;
}

/** What the core's material table holds under `handle`. */
function material(handle: number) {
  const t = host.table(MATERIAL), row = handle & HANDLE_INDEX_MASK;
  return {
    surface: t.surface[row]!,
    composes: (t.surfaceFlags[row]! & SURFACE_FLAGS.CORE_COMPOSES) !== 0,
    greenDown: (t.surfaceFlags[row]! & SURFACE_FLAGS.NORMAL_MAP_GREEN_DOWN) !== 0,
    color: Array.from(t.baseColor.subarray(row * 4, row * 4 + 4)),
    metallic: t.metallic[row]!,
    roughness: t.roughness[row]!,
    normalScale: t.normalScale[row]!,
    maps: [t.baseColorTexture[row]! !== 0, t.normalTexture[row]! !== 0, t.metalRoughTexture[row]! !== 0],
    samplers: [t.sampler[row]! & 0xf, (t.sampler[row]! >> 4) & 0xf, (t.sampler[row]! >> 8) & 0xf],
    tiling: Array.from(t.uvTransform.subarray(row * 4, row * 4 + 4)),
  };
}

const near = (values: readonly number[]) => values.map((v) => expect.closeTo(v, 5));
/** What was said of decals, but for the table's row, which leaves when the writer is registered in `parts.ts`. */
const warnings = (): string[] => warn.mock.calls.map((call) => String(call[0])).filter((said) => /decal/.test(said) && !said.includes("(task D15a)"));
const materialRows = (): number => host.diagnostics().rowsLive[TABLE_MATERIAL]!;

/** A batch made directly of the core's service, with one unit box at the origin. */
function batch(look: DecalLook): DecalBatch {
  const b = decalsOf(host)!.createBatch("test", look);
  b.setInstances(1, Float32Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0)), new Float32Array(4).fill(1), Float32Array.of(1, 1, 0, 0), Float32Array.of(1, 0));
  b.setVisible(true);
  return b;
}

describe("a projector's row", () => {
  it("holds the box, the linear colour with the opacity, the UVs, the fades, the order and what it changes", async () => {
    projector(2, {
      size: { x: 2, y: 3, z: 4 }, pivot: { x: 0, y: 0, z: 0 }, color: { r: 0.5, g: 0.25, b: 1, a: 0.5 }, opacity: 0.5, order: 7,
      uvScale: { x: 2, y: 3 }, uvOffset: { x: 0.25, y: 0.5 }, angleFade: { x: 0, y: Math.PI / 2 }, edgeFade: { x: 0.1, y: 0.2, z: 0.3 },
      normalBlend: 0.75, affectsNormal: false,
    });
    await frames();
    expect(decals()).toHaveLength(1);
    const d = decals()[0]!;
    expect(d.flags).toBe(DECAL_FLAGS.LIVE | DECAL_FLAGS.ENABLED | DECAL_FLAGS.AFFECTS_ALBEDO | DECAL_FLAGS.AFFECTS_MASK);
    expect(d.blend).toBe(DECAL_BLEND_ALPHA);
    expect([d.world[0], d.world[5], d.world[10], d.world[12], d.world[15]]).toEqual([2, 3, 4, 2, 1]);
    expect(d.color).toEqual(near([srgbToLinear(0.5), srgbToLinear(0.25), 1, 0.25]));
    expect(d.uv).toEqual([2, 3, 0.25, 0.5]);
    expect(d.angle).toEqual(near([1, 0]));
    expect(d.edge).toEqual(near([0.1, 0.2, 0.3]));
    expect([d.order, d.normalBlend]).toEqual([7, 0.75]);
    expect(material(d.material)).toMatchObject({ surface: MATERIAL_SURFACE_TRANSPARENT, composes: true, color: [1, 1, 1, 1], metallic: 0, roughness: 1, maps: [false, false, false] });
    expect(warnings()).toEqual([]);
  });

  it("follows its projector: moved, dimmed, reordered, switched off and gone", async () => {
    const a = projector(1), b = projector(2, { order: 1 });
    await frames(3);
    expect(decals().map((d) => d.x)).toEqual([1, 2]);
    a.node.transform!.position.set(5, 0, 0);
    a.opacity = 0.5;
    b.order = -3;
    await frames(2);
    expect(decals().map((d) => [d.x, d.color[3], d.order]).sort()).toEqual([[2, 1, -3], [5, 0.5, 0]]);
    a.enabled = false;
    await frames(2);
    expect(decals().map((d) => d.x)).toEqual([2]);
    GameObject.destroy(b.node);
    await frames(3);
    expect(decals()).toEqual([]);
  });

  it("keeps the order the batches were made in among equal orders, however many decals join and leave the first", async () => {
    // two looks of one order: the core draws equal orders by row
    const first = [projector(0, { roughness: 0.5 }), projector(1, { roughness: 0.5 })];
    await frames(2);
    projector(10, { roughness: 0.25 });
    await frames(3);
    expect(decals().map((d) => d.x)).toEqual([0, 1, 10]);
    for (let x = 2; x < 9; x++) projector(x, { roughness: 0.5 });
    await frames(3);
    expect(decals().map((d) => d.x)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 10]);
    GameObject.destroy(first[0]!.node);
    await frames(3);
    expect(decals().map((d) => d.x)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10]);
  });

  it("is there for more decals than the table begins with", async () => {
    for (let x = 0; x < 300; x++) projector(x / 100);
    await frames(6);
    expect(decals()).toHaveLength(300);
    expect(decals().every((d) => d.shown)).toBe(true);
    expect(new Set(decals().map((d) => d.x)).size).toBe(300);
  });
});

describe("the built-in decal material", () => {
  it("draws once its colour texture is there, with its maps, their samplers and red as occlusion", async () => {
    projector(0, { texture: "colour.png", normalMap: "normal.png", maskMap: "mask.png", roughness: 0.5, metallic: 0.25 });
    for (let i = 0; i < 100 && decals().length === 0; i++) await frames(1);
    expect(decals().map((d) => d.shown)).toEqual([false]);
    await frames();
    const d = decals()[0]!;
    expect(d.shown).toBe(true);
    expect(d.flags & DECAL_FLAGS.MASK_OCCLUSION).not.toBe(0);
    const m = material(d.material);
    expect(m).toMatchObject({ surface: MATERIAL_SURFACE_TRANSPARENT, greenDown: true, metallic: 0.25, roughness: 0.5, maps: [true, true, true] });
    expect(m.samplers).toEqual([0, MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V, MATERIAL_SAMPLER.NEAREST]);
  });

  it("is one row for every decal that looks alike, given back with the last", async () => {
    await frames(2);
    const before = materialRows();
    const a = projector(0, { texture: "colour.png" }), b = projector(1, { texture: "colour.png", order: 1 });
    await frames();
    expect(new Set(decals().map((d) => d.material)).size).toBe(1);
    expect(materialRows()).toBe(before + 1);
    projector(2, { texture: "colour.png", roughness: 0.5 });
    await frames();
    expect(materialRows()).toBe(before + 2);
    GameObject.destroy(a.node);
    GameObject.destroy(b.node);
    await frames();
    expect(materialRows()).toBe(before + 1);
  });

  it("darkens by its colour alone in a multiply decal", async () => {
    projector(0, { texture: "colour.png", normalMap: "normal.png", blend: "multiply" });
    await frames();
    const d = decals()[0]!;
    expect([d.blend, d.shown]).toEqual([DECAL_BLEND_MULTIPLY, true]);
    expect(material(d.material).maps).toEqual([true, false, false]);
  });

  it("draws without a texture that can't be read, and says it is loaded", async () => {
    files["broken.png"] = "data:image/png;base64,AAAA";
    const b = batch({ material: "", texture: "broken.png", blend: "alpha" });
    expect(b.loaded()).toBe(false);
    await frames(12);
    expect([b.loaded(), decals()[0]!.shown]).toEqual([true, true]);
    expect(material(decals()[0]!.material).maps[0]).toBe(false);
  });

  it("draws again with its textures on another device", async () => {
    projector(0, { texture: "colour.png" });
    await frames();
    expect(decals()[0]!.shown).toBe(true);
    host.attachNullDevice();
    await frames(12);
    expect(decals()[0]!.shown).toBe(true);
    expect(material(decals()[0]!.material).maps[0]).toBe(true);
  });
});

describe("a material asset", () => {
  const asset = (fields: Record<string, unknown>) => ({ format: "myco.material@1", ...fields });

  it("gives its colour, factors, tiling and maps; opaque, its row says so, and red is no occlusion", async () => {
    files["paint.mat.json"] = asset({ color: "#808080", metalness: 0.5, roughness: 0.25, normalScale: 2, tiling: [2, 3], texture: "colour.png", normalMap: "normal.png", metalRoughMap: "mask.png" });
    projector(0, { material: "paint.mat.json" });
    await frames();
    const d = decals()[0]!, m = material(d.material);
    expect([d.shown, d.flags & DECAL_FLAGS.MASK_OCCLUSION]).toEqual([true, 0]);
    expect(m).toMatchObject({ surface: MATERIAL_SURFACE_OPAQUE, composes: true, greenDown: true, metallic: 0.5, roughness: 0.25, normalScale: 2, tiling: [2, 3, 0, 0], maps: [true, true, true] });
    expect(m.color).toEqual(near([...[0, 0, 0].map(() => srgbToLinear(128 / 255)), 1]));
    // a tiled texture repeats, whatever its import says
    expect(m.samplers[1]).toBe(0);
  });

  it("covers by its alpha and its texture's when it blends, with no word that the core can't draw it", async () => {
    files["glaze.mat.json"] = asset({ color: "#ffffff80", alphaMode: "blend", texture: "colour.png" });
    projector(0, { material: "glaze.mat.json" });
    await frames();
    const m = material(decals()[0]!.material);
    expect(m.surface).toBe(MATERIAL_SURFACE_TRANSPARENT);
    expect(m.color[3]).toBeCloseTo(128 / 255, 5);
    expect(warnings()).toEqual([]);
  });

  it("is written again when its file changes", async () => {
    files["paint.mat.json"] = asset({ roughness: 0.25 });
    projector(0, { material: "paint.mat.json" });
    await frames();
    const handle = decals()[0]!.material;
    Assets.addSource(Assets.fromObject({ "paint.mat.json": asset({ roughness: 0.75, texture: "colour.png" }) }));
    await frames();
    expect(material(handle)).toMatchObject({ roughness: 0.75, maps: [true, false, false] });
    expect(decals()[0]!.shown).toBe(true);
  });

  it("that isn't there draws nothing and is said once, then draws when it comes", async () => {
    projector(0, { material: "late.mat.json" });
    await frames();
    expect(decals()[0]!.shown).toBe(false);
    expect(warnings()).toEqual([`[myco] decal material "late.mat.json" couldn't be loaded; its decals don't draw.`]);
    expect(batch({ material: "late.mat.json", texture: "", blend: "alpha" }).loaded()).toBe(true);
    Assets.addSource(Assets.fromObject({ "late.mat.json": asset({}) }));
    await frames();
    expect(decals()[0]!.shown).toBe(true);
  });
});

describe("what the core does not draw", () => {
  it("is refused by name, once, and shows nothing: an additive decal, a shader graph's, a graph material's", async () => {
    files["g.shadergraph.json"] = { format: "myco.shadergraph@1", nodes: [{ id: "output", type: "output", position: [0, 0] }], edges: [] };
    files["by.mat.json"] = { format: "myco.material@1", shader: "g.shadergraph.json" };
    projector(0, { blend: "additive" });
    projector(1, { blend: "additive", texture: "colour.png" });
    projector(2, { material: "g.shadergraph.json" });
    projector(3, { material: "by.mat.json" });
    projector(4);
    await frames();
    expect(decals().filter((d) => d.shown).map((d) => d.x)).toEqual([4]);
    expect(warnings().sort()).toEqual([
      `[myco] the core frame does not draw a decal by a shader graph or shader asset yet ("by.mat.json"); drawn without it.`,
      `[myco] the core frame does not draw a decal by a shader graph or shader asset yet ("g.shadergraph.json"); drawn without it.`,
      "[myco] the core frame does not draw additive decals yet (task F23); drawn without them.",
    ]);
  });
});

describe("the writer's life", () => {
  it("frees every row with the World, and draws the next one's decals", async () => {
    await frames(2);
    const before = materialRows();
    projector(0, { texture: "colour.png" });
    await frames();
    expect(materialRows()).toBe(before + 1);
    surface.releaseWorld();
    await SceneManager.load("s.json");
    await frames(3);
    expect(decals()).toEqual([]);
    expect(materialRows()).toBeLessThanOrEqual(before);
    projector(3, { texture: "colour.png" });
    await frames();
    expect(decals().map((d) => [d.x, d.shown])).toEqual([[3, true]]);
  });

  it("takes its service away with the surface, and a batch let go after it is nothing's", async () => {
    await frames(2);
    const b = batch({ material: "", texture: "", blend: "alpha" });
    await frames(2);
    const of = host;
    surface.dispose();
    expect(decalsOf(of)).toBeNull();
    expect(() => b.dispose()).not.toThrow();
  });

  it("allocates nothing in a steady frame, nor in one whose decals move", async () => {
    const moving = projector(0, { texture: "colour.png" });
    for (let x = 1; x < 20; x++) projector(x, { order: x % 3 });
    await frames();
    vi.restoreAllMocks();
    const own = /render\/core\/frame\/decalRows\.ts/;
    expect(await steadyAllocations(own, frame, { tries: 40 })).toEqual([]);
    let x = 0;
    expect(await steadyAllocations(own, () => {
      moving.node.transform!.position.x = x = (x + 1) % 8;
      frame();
    }, { tries: 40 })).toEqual([]);
  }, 120_000);
});
