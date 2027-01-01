// A World's decals on the core frame (task D15a): `DecalProjector`s of a scene, through the Decals plugin's own feature
// and the core's decal service, to the core's decal table and the decals' material rows, over the null-device build.
// What the core draws from the rows is `native/render/crates/render-core/tests/kinds_decals.rs`'; what a decal looks
// like is the reference harness's `decals3d` fixture's to show, on a GPU.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { Assets, DecalProjector, Engine, GameObject, Material, SceneManager } from "../../../../myco";
import { srgbToLinear } from "../../../core/colorSpace";
import { Color } from "../../../core/math";
import { World } from "../../../core/World";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Light } from "../../components";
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
  STATUS_OK,
  SURFACE_FLAGS,
  TABLE_MATERIAL,
} from "../abi";
import type { CoreHost } from "../CoreHost";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { image } from "./coreReach.testSupport";
import { CoreSurface } from "./CoreSurface";
import { decalRows } from "./decalRows";
import { lightRows } from "./lightRows";
import { decalsOf } from "./decalService";
import { registerRowWriter, type RowWriter } from "./hooks";
import { FIRST_SHADER_ID } from "./shaderRegistry";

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

describe("a shader graph or a shader asset", () => {
  type Json = Record<string, unknown>;
  const node = (id: string, type: string, extra: Json = {}): Json => ({ id, type, position: [0, 0], ...extra });
  const property = (name: string): Json => node(name, "property", { settings: { property: name } });
  /** A decal graph: a map times a tint, and a gain as the normal's opacity. */
  const STAIN = (fields: Json = {}): Json => ({
    format: "myco.shadergraph@1",
    target: "decal",
    nodes: [node("output", "output"), property("Gain"), property("Tint"), property("Map"), node("map", "sampleTexture"), node("lit", "multiply")],
    edges: [["Map.out", "map.texture"], ["map.rgb", "lit.a"], ["Tint.out", "lit.b"], ["lit.out", "output.baseColor"], ["map.a", "output.alpha"], ["Gain.out", "output.normalOpacity"]].map(([from, to]) => ({ from, to })),
    properties: [{ name: "Gain", type: "float", value: 0.5 }, { name: "Tint", type: "color", value: "#ffffff" }, { name: "Map", type: "texture", value: "colour.png" }],
    ...fields,
  });
  const RED = "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).baseColor = vec3f(1.0, 0.0, 0.0);\n}";
  const material_ = (fields: Json): Json => ({ format: "myco.material@1", ...fields });

  /** What the core's buffers were handed, by handle. */
  const given = new Map<number, Map<number, Uint8Array>>();
  beforeEach(() => {
    given.clear();
    const write = HostBuffers.prototype.write;
    vi.spyOn(HostBuffers.prototype, "write").mockImplementation(function (this: HostBuffers, buffer, offset, data) {
      const status = write.call(this, buffer, offset, data);
      if (status === STATUS_OK) given.set(buffer, (given.get(buffer) ?? new Map<number, Uint8Array>()).set(offset, data.slice()));
      return status;
    });
  });
  afterEach(() => Material._resetShared());

  /** The words of row `handle` that choose its shader and name what it reads of its own. */
  function own(handle: number) {
    const t = host.table(MATERIAL), row = handle & HANDLE_INDEX_MASK;
    const [buffer, offset, bytes] = t.values.subarray(row * 4, row * 4 + 3);
    return {
      shader: t.shader[row]!,
      keywords: t.keywords[row * 2]!,
      textures: Array.from(t.textures.subarray(row * 8, row * 8 + 8), (id) => id !== 0),
      values: bytes === 0 ? [] : Array.from(new Float32Array(given.get(buffer!)!.get(offset!)!.slice().buffer)),
    };
  }
  /** Of the one decal. */
  const only = () => own(decals()[0]!.material);

  it("gives its decals the registered shader, its values and its textures, and they draw once those are whole", async () => {
    files["stain.shadergraph.json"] = STAIN();
    projector(0, { material: "stain.shadergraph.json" });
    for (let i = 0; i < 100 && decals().length === 0; i++) await frames(1);
    expect(decals().map((d) => d.shown)).toEqual([false]);
    await frames();
    expect(decals().map((d) => d.shown)).toEqual([true]);
    const { shader, textures, values } = only();
    expect(shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    expect(textures).toEqual([true, false, false, false, false, false, false, false]);
    expect(values.filter((v) => v === 0.5)).toHaveLength(1);
    expect(material(decals()[0]!.material)).toMatchObject({ composes: true, maps: [false, false, false] });
    expect(warnings()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("draws by a shader asset, and by a material file that names a graph, with the file's values", async () => {
    files["red.shader.json"] = { format: "myco.shader@1", target: "lit", wgsl: { code: RED } };
    files["stain.shadergraph.json"] = STAIN();
    files["mine.mat.json"] = material_({ shader: "stain.shadergraph.json", properties: { Gain: 0.125, Map: "" } });
    projector(0, { material: "red.shader.json" });
    projector(1, { material: "mine.mat.json" });
    projector(2, { material: "stain.shadergraph.json" });
    await frames();
    expect(decals().map((d) => d.shown)).toEqual([true, true, true]);
    const [red, mine, stain] = decals().map((d) => own(d.material));
    expect(red!.shader).not.toBe(stain!.shader);
    expect(red!.values).toEqual([]);
    expect(mine!.shader).toBe(stain!.shader);
    expect([mine!.values.includes(0.125), stain!.values.includes(0.5)]).toEqual([true, true]);
    expect([mine!.textures[0], stain!.textures[0]]).toEqual([false, true]);
  });

  it("takes the values a script sets, each as it is set, with the same row and the same shader", async () => {
    files["stain.shadergraph.json"] = STAIN();
    files["mine.mat.json"] = material_({ shader: "stain.shadergraph.json", properties: { Gain: 0.125 } });
    projector(0, { material: "mine.mat.json" });
    await frames();
    const handle = decals()[0]!.material, { shader } = only();
    for (const gain of [0.25, 0.75]) {
      Material.shared("mine.mat.json").setFloat("Gain", gain);
      frame();
      expect([decals()[0]!.shown, decals()[0]!.material, only().shader]).toEqual([true, handle, shader]);
      expect(only().values).toContain(gain);
      expect(only().values).not.toContain(0.125);
    }
    Material._resetShared();
    frame();
    expect(only().values).toContain(0.125);
  });

  it("writes the main light into the block of one that reads it, and again when it moves (R120)", async () => {
    offs.push(registerRowWriter(() => lightRows));
    // the surface's writers are those registered when it starts
    surface.dispose();
    surface = new CoreSurface(fakeDom(), World.require().settings, "runtime", { device: "null" });
    expect(await surface.started).toBe(true);
    files["sun.shader.json"] = { format: "myco.shader@1", target: "lit", wgsl: { code: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).baseColor = uniforms.uMycoMainLightColor;\n}" } };
    projector(0, { material: "sun.shader.json" });
    await frames();
    // the two vec3f, on 16 bytes each; with no directional light the default sun's, white
    expect(only().values.slice(4, 7)).toEqual([1, 1, 1]);
    const node = GameObject.create("sun");
    node.addBehavior(Light as never, { type: "directional", intensity: 2, color: new Color(0, 1, 0, 1) } as never);
    await frames(2);
    // unturned it shines along +Z, so the way to it is -Z
    expect([...only().values.slice(0, 3), ...only().values.slice(4, 7)].map((v) => v + 0)).toEqual([0, 0, -1, 0, 2, 0]);
    expect(decals()[0]!.shown).toBe(true);
  });

  it("is refused by its name, once, and shows nothing while it can't be compiled; then draws", async () => {
    files["bad.shader.json"] = { format: "myco.shader@1", target: "lit", wgsl: { code: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).baseColor = mesh.world[3].xyz;\n}" } };
    files["late.mat.json"] = material_({ shader: "late.shadergraph.json" });
    projector(0, { material: "bad.shader.json" });
    projector(1, { material: "late.mat.json" });
    projector(2);
    await frames();
    expect(decals().filter((d) => d.shown).map((d) => d.x)).toEqual([2]);
    expect(warnings()).toEqual([
      expect.stringMatching(/^\[myco\] bad\.shader\.json: .*mesh\.world.*its decals nothing\.$/),
      "[myco] late.shadergraph.json: the shader graph isn't in the project. Its materials draw the default surface, its decals nothing.",
    ]);
    Assets.addSource(Assets.fromObject({ "late.shadergraph.json": STAIN(), "bad.shader.json": { format: "myco.shader@1", target: "lit", wgsl: { code: RED } } }));
    await frames();
    expect(decals().map((d) => d.shown)).toEqual([true, true, true]);
    expect(warnings()).toHaveLength(2);
  });

  it("says what of it the core's decals have no place for, and draws the rest", async () => {
    const emits = STAIN();
    (emits.edges as Json[]).push({ from: "Tint.out", to: "output.emission" });
    files["glow.shadergraph.json"] = emits;
    projector(0, { material: "glow.shadergraph.json" });
    await frames();
    expect(decals()[0]!.shown).toBe(true);
    expect(warnings()).toEqual([expect.stringMatching(/^\[myco\] glow\.shadergraph\.json: the render core's frame does not draw a decal's Emission.*F23.*; the rest of it is drawn\.$/)]);
  });

  it("becomes the built-in material when its file says so, and a graph's again, in the same row", async () => {
    files["stain.shadergraph.json"] = STAIN();
    files["mine.mat.json"] = material_({ shader: "stain.shadergraph.json" });
    projector(0, { material: "mine.mat.json" });
    await frames();
    const handle = decals()[0]!.material;
    Assets.addSource(Assets.fromObject({ "mine.mat.json": material_({ roughness: 0.25, texture: "colour.png" }) }));
    await frames();
    expect([decals()[0]!.shown, decals()[0]!.material]).toEqual([true, handle]);
    expect(only()).toMatchObject({ shader: 0, values: [], textures: new Array(8).fill(false) });
    expect(material(handle)).toMatchObject({ roughness: 0.25, maps: [true, false, false] });
    Assets.addSource(Assets.fromObject({ "mine.mat.json": material_({ shader: "stain.shadergraph.json" }) }));
    await frames();
    expect(decals()[0]!.shown).toBe(true);
    expect(only().shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    expect(material(handle).maps).toEqual([false, false, false]);
  });

  it("draws again on another device, its values and textures written to it", async () => {
    files["stain.shadergraph.json"] = STAIN();
    projector(0, { material: "stain.shadergraph.json" });
    await frames();
    given.clear();
    host.attachNullDevice();
    await frames(12);
    expect(decals()[0]!.shown).toBe(true);
    expect(only().values).toContain(0.5);
    expect(only().textures[0]).toBe(true);
  });

  it("gives its row, its block and its textures back with its last decal", async () => {
    files["stain.shadergraph.json"] = STAIN();
    await frames(2);
    const before = materialRows(), at: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const p = projector(i, { material: "stain.shadergraph.json" });
      await frames();
      const t = host.table(MATERIAL), row = decals()[0]!.material & HANDLE_INDEX_MASK;
      at.push(Array.from(t.values.subarray(row * 4, row * 4 + 3)));
      expect(materialRows()).toBe(before + 1);
      GameObject.destroy(p.node);
      await frames(3);
      expect(materialRows()).toBe(before);
    }
    expect(at).toEqual([at[0], at[0], at[0]]);
  });

  it("multiplies with a graph's colour", async () => {
    files["stain.shadergraph.json"] = STAIN();
    projector(0, { material: "stain.shadergraph.json", blend: "multiply" });
    await frames();
    expect([decals()[0]!.blend, decals()[0]!.shown]).toEqual([DECAL_BLEND_MULTIPLY, true]);
    expect(only().shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
  });
});

describe("what the core does not draw", () => {
  it("is refused by name, once, and shows nothing: an additive decal, a graph's too", async () => {
    files["g.shader.json"] = { format: "myco.shader@1", target: "lit", wgsl: { code: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).alpha = 0.5;\n}" } };
    projector(0, { blend: "additive" });
    projector(1, { blend: "additive", texture: "colour.png" });
    projector(2, { blend: "additive", material: "g.shader.json" });
    projector(4);
    await frames();
    expect(decals().filter((d) => d.shown).map((d) => d.x)).toEqual([4]);
    expect(warnings().sort()).toEqual(["[myco] the core frame does not draw additive decals yet (task F23); drawn without them."]);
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

  it("allocates nothing in a steady frame, nor in one whose decals move, a shader's among them", async () => {
    files["pale.shader.json"] = {
      format: "myco.shader@1", target: "lit", properties: [{ name: "Gain", type: "float", value: 0.5 }, { name: "Map", type: "texture", value: "mask.png" }],
      wgsl: { code: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).alpha = uniforms.Gain;\n}" },
    };
    files["pale.mat.json"] = { format: "myco.material@1", shader: "pale.shader.json" };
    Material.shared("pale.mat.json").setFloat("Gain", 0.25);
    const moving = projector(0, { texture: "colour.png" });
    projector(30, { material: "pale.mat.json" });
    for (let x = 1; x < 20; x++) projector(x, { order: x % 3 });
    await frames();
    expect(decals().every((d) => d.shown)).toBe(true);
    vi.restoreAllMocks();
    const own = /render\/core\/frame\/(decalRows|decalGraphs)\.ts/;
    expect(await steadyAllocations(own, frame, { tries: 40 })).toEqual([]);
    let x = 0;
    expect(await steadyAllocations(own, () => {
      moving.node.transform!.position.x = x = (x + 1) % 8;
      frame();
    }, { tries: 40 })).toEqual([]);
  }, 120_000);
});
