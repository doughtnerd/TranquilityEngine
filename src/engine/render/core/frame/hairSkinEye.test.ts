// The core frame's hair, skin and eye materials (task D18′; `hairSkinEye.ts`), through the surface on the null device:
// a row writer here stands in for the World's rows and asks the material port as `worldRows.ts` does (as
// `materialRows.kinds.test.ts`), and what is read is the core's own material table, the calls to the core's buffers,
// and what the core's shader registry takes and refuses. The oracles are the authored values under Babylon's backend's
// rules (`babylon/builtinMaterials.ts`, `materialOverrides.ts`, `hairMaterial.ts`, `skinMaterial.ts`,
// `eyeMaterial.ts`). The maths of the shaders runs as JavaScript from the KSL they compile; that their text is valid
// WGSL in the frame's four templates, for every variant and keyword, is `render-shader/tests/hair_skin_eye.rs`'s, over
// the golden files this test keeps (`native/render/testdata/shaders/hair-skin-eye/`; `npx vitest run <this file> -u` writes them).
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { DEFAULT_SLOT } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { MATERIAL, MATERIAL_SAMPLER, MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE, SHADING_MODEL_EYE, SHADING_MODEL_HAIR, SHADING_MODEL_SKIN, STATUS_OK, SURFACE_FLAGS } from "../abi";
import { CoreHost } from "../CoreHost";
import { HostBuffers } from "../HostBuffers";
import { CoreSurface } from "./CoreSurface";
import { EYE_SHADER, HAIR_SHADER, HAIR_SKIN_EYE_SHADERS, SKIN_SHADER, hairSkinEyeResolver } from "./hairSkinEye";
import { HAIR_STRAND, SKIN_SURFACE } from "./hairSkinEyeWgsl";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { registerMaterialResolver } from "./materialResolvers";
import { materialRowsWith, materialRunsOf, type MaterialRowState, type MaterialTextureRef, type MaterialTextureSource } from "./materialRows";
import { shaderRegistry, type ShaderCode } from "./shaderRegistry";

/** Just enough DOM for a surface to be made in Node (as `materialRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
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

/** Textures with a handle once loaded, by image and use. */
class FakeTextures implements MaterialTextureSource {
  version = 0;
  readonly ids = new Map<string, number>();
  readonly asked = new Set<string>();
  textureId(texture: MaterialTextureRef, usage: "color" | "data"): number {
    const key = `${String(texture)}:${usage}`;
    this.asked.add(key);
    return this.ids.get(key) ?? 0;
  }
  release(): void {}
  load(key: string, id: number): void {
    this.ids.set(key, id);
    this.version++;
  }
}

/** One renderer the stand-in draws: the key and row state the port gave, and its row. */
interface Slot {
  readonly r: MeshRenderer;
  key: string;
  state: MaterialRowState;
  handle: number;
  pending: boolean;
  stale: boolean;
}

let warn: MockInstance<typeof console.warn>;
const surfaces: CoreSurface[] = [];
const cores: CoreHost[] = [];
const removers: (() => void)[] = [];
let context: CoreFrameContext;
let textures: FakeTextures;
let slots: Slot[];
let files: Record<string, unknown>;
let tier = "";

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  files = { "s.json": { format: "myco.scene@1", nodes: [] } };
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Material._resetShared();
  textures = new FakeTextures();
  slots = [];
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  for (const core of cores.splice(0)) core.dispose();
  Graphics._apply(tier);
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The resolver, the material writer and, after them, the stand-in for the World's rows (as `materialRows.kinds.test.ts`). */
function register(): void {
  removers.push(registerMaterialResolver(hairSkinEyeResolver));
  removers.push(registerRowWriter(() => materialRowsWith(() => textures)));
  let cursor = -1, version = -1;
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync: () => {
          const changes = MeshRenderer._changes, port = materialRunsOf(c.host);
          const all = !changes.readable(cursor) || port.version !== version;
          version = port.version;
          for (const s of slots) if (all) s.stale = true;
          if (!all) for (let at = cursor; at < changes.end; at++) for (const s of slots) if (s.r === changes.at(at)) s.stale = true;
          cursor = changes.end;
        },
        prepare: (capacities) => {
          const port = materialRunsOf(c.host), state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
          for (const s of slots) {
            if (!s.stale) continue;
            s.stale = false;
            const key = port.slotPath(s.r, 0, DEFAULT_SLOT);
            port.rowState(DEFAULT_SLOT, key, state);
            if (s.handle !== 0 && key === s.key && state.kind === s.state.kind && state.flags === s.state.flags && state.alphaCutoff === s.state.alphaCutoff) continue;
            if (s.handle !== 0) {
              port.runFreed([s.handle]);
              c.host.free(MATERIAL.id, s.handle);
              s.handle = 0;
            }
            s.key = key;
            s.state = { ...state };
            s.pending = true;
          }
          capacities.materials = Math.max(capacities.materials, slots.length + 4);
        },
        write: () => {
          for (const s of slots) {
            if (!s.pending) continue;
            const h = c.host.alloc(MATERIAL.id);
            if (h === 0) continue;
            s.pending = false;
            s.handle = h;
            c.host.meshes.writeMaterial(h, s.state.kind, s.state.flags, s.state.alphaCutoff, 0, [1, 1, 0, 0], 1);
            materialRunsOf(c.host).runMade([h], [DEFAULT_SLOT], [s.key]);
          }
        },
      };
    }),
  );
}

/** A renderer of a model that never loads (the World's own rows draw nothing of it), drawn by the stand-in with material `path`. */
function slotOf(path: string): Slot {
  const r = GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", material: path } as never) as MeshRenderer;
  const s: Slot = { r, key: "", state: { kind: 0, flags: 0, alphaCutoff: 0 }, handle: 0, pending: false, stale: true };
  slots.push(s);
  return s;
}

const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });

/** `run` over a started surface with the writers registered; the frames that settle it first. */
async function start(): Promise<(n?: number) => void> {
  const world = World.require();
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  const frames = (n = 2): void => {
    for (let i = 0; i < n; i++) {
      s.sync(world);
      s.render(world);
    }
  };
  frames(3);
  await tick();
  frames(2);
  return frames;
}

/** A material row's columns as the core holds them. */
function columns(slot: Slot) {
  expect(slot.handle).not.toBe(0);
  const t = context.host.table(MATERIAL), row = slot.handle & 0x3fffff;
  return {
    metallic: t.metallic[row]!,
    roughness: t.roughness[row]!,
    f0Factor: t.f0Factor[row]!,
    lit: [t.baseColorTexture[row]!, t.normalTexture[row]!, t.metalRoughTexture[row]!, t.emissiveTexture[row]!],
    surface: t.surface[row]!,
    hashed: (t.surfaceFlags[row]! & SURFACE_FLAGS.HASHED_ALPHA) !== 0,
    alphaCutoff: t.alphaCutoff[row]!,
    model: t.shadingModel[row]!,
    params: Array.from(t.shadingParams.subarray(row * 8, row * 8 + 8)),
    shader: t.shader[row]!,
    keywords: t.keywords[row * 2]!,
    values: Array.from(t.values.subarray(row * 4, row * 4 + 4)),
    own: Array.from(t.textures.subarray(row * 8, row * 8 + 8)),
    samplers: t.textureSamplers[row]!,
  };
}

function near(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i], `[${i}]`).toBeCloseTo(expected[i]!, 5);
}

/** An sRGB byte as Babylon's material colour (`babylon/linearColor.ts`: a 2.2 power). */
const lin = (byte: number): number => Math.pow(byte / 255, 2.2);
/** What was warned of, but for the stand-in's own: its model that never loads, and a World with no environment map. */
/** Said once of every hair, skin or eye material drawn, until CM4 (`cannotDraw.ts`). */
const LIGHTS = "[myco] the core frame does not draw the lights of hair, skin and eye materials (they are lit as the built-in surface) yet (task CM4); drawn without it.";
const said = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((t) => !t.includes("models/unloaded.glb") && !t.includes("the studio room's light"));

/** The writes to the core's host buffers of an eye's 32 bytes, as `[buffer, offset, values]`. */
function eyeWrites(): () => [number, number, number[]][] {
  const seen: [number, number, number[]][] = [], write = HostBuffers.prototype.write;
  vi.spyOn(HostBuffers.prototype, "write").mockImplementation(function (this: HostBuffers, buffer, offset, data) {
    if (data.byteLength === 32) seen.push([buffer, offset, Array.from(new Float32Array(data.slice().buffer))]); // copied: the caller reuses its array
    return write.call(this, buffer, offset, data);
  });
  return () => seen.splice(0);
}

describe("the core frame's hair, skin and eye materials (task D18′)", () => {
  it("draws hair with its shader, its lobes' values in the row, and neither metal nor the lit maps hair does not read", async () => {
    files["m/hair.material.json"] = material({
      shader: "hair", metalness: 1, roughness: 0.9, texture: "t/strands.png", metalRoughMap: "t/mr.png", emissionMap: "t/glow.png", alphaCutoff: 0.35,
      primaryShift: -0.2, secondaryShift: 0.15, primaryRoughness: 0.25, secondaryRoughness: 0.55, transmission: 0.4, rimTint: "#ff8000",
    });
    for (const image of ["t/strands.png:color", "t/glow.png:color", "t/mr.png:data"]) textures.load(image, 7);
    register();
    const hair = slotOf("m/hair.material.json");
    await start();
    const c = columns(hair);
    expect([c.shader, c.model, c.keywords, c.values, c.own]).toEqual([HAIR_SHADER, SHADING_MODEL_HAIR, 0, [0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0]]);
    near(c.params, [-0.2, 0.15, 0.25, 0.55, 0.4, 1, lin(128), 0]);
    near([c.metallic, c.roughness, c.f0Factor, c.alphaCutoff], [0, 0.25, 1, 0.35]);
    expect(c.lit).toEqual([7, 0, 0, 0]);
    expect(c.surface).toBe(MATERIAL_SURFACE_CUTOUT);
    // claimed: nothing says the core does not draw it, and the core refused nothing
    expect(said()).toEqual([LIGHTS]);
    expect(shaderRegistry(context.host).refusals()).toBe(0);
  });

  it("turns hair's flow map on when it arrives, read as data with its image's sampler, and off without one", async () => {
    files["m/hair.material.json"] = material({ shader: "hair", flowMap: "asset:t/flow.png" });
    files["m/tiled.material.json"] = material({ shader: "hair", flowMap: "t/flow.png", tiling: [2, 1] });
    files["m/plain.material.json"] = material({ shader: "hair" });
    files["t/flow.png.meta.json"] = { format: "myco.import@1", wrap: "clamp", filter: "point" };
    register();
    const hair = slotOf("m/hair.material.json"), tiled = slotOf("m/tiled.material.json"), plain = slotOf("m/plain.material.json");
    const frames = await start();
    // loading: drawn along the tangent
    expect([columns(hair).keywords, columns(hair).own[1], columns(plain).keywords]).toEqual([0, 0, 0]);
    expect([...textures.asked]).toEqual(["t/flow.png:data"]);
    textures.load("t/flow.png:data", 31);
    frames();
    const flow = 1 << shaderRegistry(context.host).keywordBit(HAIR_SHADER, "KW_FLOW_MAP");
    expect(flow).toBe(1);
    const clamp = MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V, point = MATERIAL_SAMPLER.NEAREST;
    expect([columns(hair).keywords, columns(hair).own[1], columns(hair).samplers]).toEqual([flow, 31, (clamp | point) << 4]);
    expect(columns(tiled).samplers).toBe(point << 4); // a tiled map repeats
    expect([columns(plain).keywords, columns(plain).own[1]]).toEqual([0, 0]);
    // the image's import settings changed: the rows that read it are written again
    files["t/flow.png.meta.json"] = { format: "myco.import@1", wrap: "mirror" };
    Assets.notifyChanged("t/flow.png.meta.json");
    frames();
    expect(columns(hair).samplers).toBe(MATERIAL_SAMPLER.MIRROR << 4);
  });

  it("hashes hair's cut while the tier's anti-aliasing is TAA, and no other material's", async () => {
    files["m/hair.material.json"] = material({ shader: "hair", alphaCutoff: 0.4 });
    files["m/skin.material.json"] = material({ shader: "skin" });
    files["m/eye.material.json"] = material({ shader: "eye" });
    const tierWith = (taa: boolean): string => {
      for (const name of Graphics.tiers) {
        Graphics._apply(name);
        if ((Graphics.tier.antialias === "taa") === taa) return name;
      }
      throw new Error(`no quality tier with${taa ? "" : "out"} TAA`);
    };
    const plain = tierWith(false), taa = tierWith(true);
    Graphics._apply(plain);
    register();
    const hair = slotOf("m/hair.material.json"), skin = slotOf("m/skin.material.json"), eye = slotOf("m/eye.material.json");
    const frames = await start();
    const flags = (): boolean[] => [hair, skin, eye].map((s) => columns(s).hashed);
    expect(flags()).toEqual([false, false, false]);
    Graphics._apply(taa);
    frames();
    expect(flags()).toEqual([true, false, false]);
    expect([columns(hair).surface, columns(skin).surface]).toEqual([MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE]);
    expect(columns(hair).alphaCutoff).toBeCloseTo(0.4, 5); // the hash is centred on it (`hashedAlpha.ts`)
    Graphics._apply(plain);
    frames();
    expect(flags()).toEqual([false, false, false]);
  });

  it("draws skin with its maps, its scattering in millimetres and its second lobe", async () => {
    const skin = { shader: "skin", metalness: 0.1, roughness: 0.4, scatteringColor: "#ff8040", scatteringRadius: 4, translucency: 0.3, secondaryRoughness: 0.7, lobeMix: 0.2, specularIntensity: 0.9 };
    files["m/plain.material.json"] = material(skin);
    files["m/spec.material.json"] = material({ ...skin, specularMap: "t/spec.png" });
    files["m/curv.material.json"] = material({ ...skin, curvatureMap: "t/curv.png" });
    files["m/both.material.json"] = material({ ...skin, specularMap: "t/spec.png", curvatureMap: "t/curv.png" });
    textures.load("t/spec.png:data", 41);
    textures.load("t/curv.png:data", 42);
    register();
    const drawn = ["plain", "spec", "curv", "both"].map((m) => slotOf(`m/${m}.material.json`));
    await start();
    const [plain, spec, curv, both] = drawn.map(columns);
    for (const c of [plain!, spec!, curv!, both!]) {
      expect([c.shader, c.model, c.values]).toEqual([SKIN_SHADER, SHADING_MODEL_SKIN, [0, 0, 0, 0]]);
      near(c.params, [4, 4 * lin(128), 4 * lin(64), 0.7, 0.2, 0.3, 1, 0]);
      near([c.metallic, c.roughness, c.f0Factor], [0.1, 0.4, 0.9]);
    }
    const bit = (kw: string): number => 1 << shaderRegistry(context.host).keywordBit(SKIN_SHADER, kw);
    const S = bit("KW_SPECULAR_MAP"), C = bit("KW_CURVATURE_MAP");
    expect([S, C]).toEqual([1, 2]);
    expect([plain!, spec!, curv!, both!].map((c) => [c.keywords, c.own[1], c.own[2]])).toEqual([[0, 0, 0], [S, 41, 0], [C, 0, 42], [S | C, 41, 42]]);
    expect(said()).toEqual([LIGHTS]);
  });

  it("takes skin's and the sclera's F0 from their diffusion profile, unless the material or an override sets it", async () => {
    const profile = (ior: number, multiplier = 1): Record<string, unknown> => ({ format: "myco.diffusion@1", scatteringColor: "#ffffff", multiplier, worldScale: 1, ior });
    files["p/wet.diffusion.json"] = profile(1.4, 2);
    for (const shader of ["skin", "eye"]) {
      files[`m/${shader}.material.json`] = material({ shader, diffusionProfile: "asset:p/wet.diffusion.json" });
      files[`m/${shader}-own.material.json`] = material({ shader, diffusionProfile: "p/wet.diffusion.json", specularIntensity: 0.5 });
    }
    files["m/lost.material.json"] = material({ shader: "skin", diffusionProfile: "p/none.diffusion.json" });
    register();
    const skin = slotOf("m/skin.material.json"), eye = slotOf("m/eye.material.json"), skinOwn = slotOf("m/skin-own.material.json"), eyeOwn = slotOf("m/eye-own.material.json");
    const over = slotOf("m/skin.material.json"), slot = slotOf("m/skin.material.json"), lost = slotOf("m/lost.material.json");
    over.r.setMaterialProperty("specularIntensity", 0.7); // the shader's own default, but set
    slot.r.setMaterialProperty("specularIntensity", 0.3, 0);
    const frames = await start();
    const f0 = (ior: number): number => ((ior - 1) / (ior + 1)) ** 2 / 0.04;
    near([skin, eye, skinOwn, eyeOwn, over, slot, lost].map((s) => columns(s).f0Factor), [f0(1.4), f0(1.4), 0.5, 0.5, 0.7, 0.3, 0.7]);
    near(columns(skin).params.slice(0, 3), [2, 2, 2]);
    expect(said().filter((t) => t.includes("diffusion profile"))).toEqual(['[myco] m/lost.material.json: diffusion profile "p/none.diffusion.json" isn\'t in the project; it draws without one.']);
    // the profile's file edited: the rows that read it are written again
    files["p/wet.diffusion.json"] = profile(1.33, 3);
    Assets.notifyChanged("p/wet.diffusion.json");
    frames();
    near([skin, eye, skinOwn].map((s) => columns(s).f0Factor), [f0(1.33), f0(1.33), 0.5]);
    near(columns(skin).params.slice(0, 3), [3, 3, 3]);
  });

  it("draws the eye with its iris and ring in the row and in a block of the core's buffers, and its two maps as colour", async () => {
    const eye = { shader: "eye", irisRadius: 0.2, irisDepth: 3, pupilScale: 1.5, corneaIOR: 1.4, limbalRingWidth: 0.15, limbalRingColor: "#804020", tiling: [3, 3] };
    files["m/plain.material.json"] = material(eye);
    files["m/iris.material.json"] = material({ ...eye, irisTexture: "t/iris.png" });
    files["m/sclera.material.json"] = material({ ...eye, scleraTexture: "t/sclera.png", irisDepth: 1 });
    files["m/both.material.json"] = material({ ...eye, irisTexture: "t/iris.png", scleraTexture: "t/sclera.png" });
    files["t/iris.png.meta.json"] = { format: "myco.import@1", wrap: "clamp" };
    textures.load("t/iris.png:color", 51);
    textures.load("t/sclera.png:color", 52);
    register();
    const written = eyeWrites();
    const drawn = ["plain", "iris", "sclera", "both"].map((m) => slotOf(`m/${m}.material.json`));
    const frames = await start();
    const rows = drawn.map(columns), blocks = new Map(written().map(([buffer, offset, values]) => [`${buffer}:${offset}`, values]));
    rows.forEach((c, i) => {
      const expected = [0.2, i === 2 ? 1 : 3, 1.5, 1.4, lin(128), lin(64), lin(32), 0.15];
      expect([c.shader, c.model]).toEqual([EYE_SHADER, SHADING_MODEL_EYE]);
      near(c.params, expected);
      const [buffer, offset, bytes, spare] = c.values as [number, number, number, number];
      expect([buffer !== 0, offset % 256, bytes, spare]).toEqual([true, 0, 32, 0]);
      near(blocks.get(`${buffer}:${offset}`)!, expected);
    });
    expect(new Set(rows.map((c) => `${c.values[0]}:${c.values[1]}`)).size).toBe(4); // a block a material
    const bit = (kw: string): number => 1 << shaderRegistry(context.host).keywordBit(EYE_SHADER, kw);
    const I = bit("KW_IRIS_MAP"), S = bit("KW_SCLERA_MAP");
    expect([I, S]).toEqual([1, 2]);
    expect(rows.map((c) => [c.keywords, c.own[1], c.own[2]])).toEqual([[0, 0, 0], [I, 51, 0], [S, 0, 52], [I | S, 51, 52]]);
    expect(rows[1]!.samplers).toBe((MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V) << 4); // the mesh's own UV: the tiling does not make it repeat
    // a value animated goes to the same block, and one left as it was is not sent again
    const before = columns(drawn[0]!).values;
    Material.shared("m/plain.material.json").setFloat("pupilScale", 0.8);
    frames();
    expect(columns(drawn[0]!).values).toEqual(before);
    const again = written();
    expect(again.map(([buffer, offset]) => [buffer, offset])).toEqual([before.slice(0, 2)]);
    near(again[0]![2], [0.2, 3, 0.8, 1.4, lin(128), lin(64), lin(32), 0.15]);
    Material.shared("m/plain.material.json").setFloat("roughness", 0.8);
    frames();
    expect(written()).toEqual([]);
    expect(said()).toEqual([LIGHTS]);
  });

  it("takes a renderer's overrides of each model's values, and hair's metalness and roughness over what hair fixes", async () => {
    for (const shader of ["hair", "skin", "eye"]) files[`m/${shader}.material.json`] = material({ shader });
    register();
    const hair = slotOf("m/hair.material.json"), slot = slotOf("m/hair.material.json"), skin = slotOf("m/skin.material.json"), eye = slotOf("m/eye.material.json");
    for (const [name, value] of Object.entries({ metalness: 0.5, roughness: 0.6, specularIntensity: 0.8, primaryShift: 0.05, transmission: 0.9, rimTint: "#800000" })) hair.r.setMaterialProperty(name, value);
    for (const [name, value] of Object.entries({ metalness: 0.25, roughness: 0.35, transmission: 0.1, primaryShift: 0.3 })) slot.r.setMaterialProperty(name, value, 0);
    for (const [name, value] of Object.entries({ scatteringRadius: 7, scatteringColor: "#ffffff", lobeMix: 0.4 })) skin.r.setMaterialProperty(name, value);
    for (const [name, value] of Object.entries({ irisRadius: 0.3, limbalRingColor: "#ffffff" })) eye.r.setMaterialProperty(name, value);
    await start();
    const h = columns(hair), s = columns(slot);
    near([h.metallic, h.roughness, h.f0Factor, h.params[0]!, h.params[4]!, h.params[5]!, h.params[6]!], [0.5, 0.6, 0.8, 0.05, 0.9, lin(128), 0]);
    // a slot's override reaches hair's transmission and none of its other numbers (`materialOverrides.ts` 286 to 292)
    near([s.metallic, s.roughness, s.params[0]!, s.params[4]!], [0.25, 0.35, -0.1, 0.1]);
    near([columns(skin).params[0]!, columns(skin).params[1]!, columns(skin).params[4]!], [7, 7, 0.4]);
    near([columns(eye).params[0]!, ...columns(eye).params.slice(4, 7)], [0.3, 1, 1, 1]);
  });

  it("gives an eye's block back once its material is gone: as many eyes again take no more memory", async () => {
    setFlagsFromString("--expose_gc");
    const collect = runInNewContext("gc") as () => void;
    files["m/lit.material.json"] = material({});
    for (let i = 0; i < 128; i++) files[`m/${i}.material.json`] = material({ shader: "eye", pupilScale: 1 + i / 1000 });
    register();
    const alloc = vi.spyOn(HostBuffers.prototype, "alloc");
    for (let i = 0; i < 64; i++) slotOf(`m/${i}.material.json`); // one buffer's worth
    const frames = await start();
    const buffer = columns(slots[0]!).values[0];
    expect(new Set(slots.map((s) => columns(s).values[0]))).toEqual(new Set([buffer]));
    const made = alloc.mock.calls.length;
    for (const s of slots) s.r.material = "m/lit.material.json";
    frames(3);
    for (let i = 0; i < 10; i++) {
      collect();
      await tick();
    }
    slots.forEach((s, i) => (s.r.material = `m/${64 + i}.material.json`));
    frames(3);
    expect(new Set(slots.map((s) => columns(s).values[0]))).toEqual(new Set([buffer]));
    expect(new Set(slots.map((s) => columns(s).values[1])).size).toBe(64);
    expect(alloc.mock.calls.length).toBe(made);
  });

  it("makes the eyes' blocks again on a new device, and a second buffer past one's 64", async () => {
    files["m/eye.material.json"] = material({ shader: "eye" });
    register();
    const written = eyeWrites();
    const alloc = vi.spyOn(HostBuffers.prototype, "alloc");
    const eye = slotOf("m/eye.material.json");
    const frames = await start();
    expect(written()).toHaveLength(1);
    const before = alloc.mock.calls.length;
    expect(context.host.attachNullDevice()).toBe(STATUS_OK);
    frames();
    const second = columns(eye).values;
    // a buffer of the new device, whatever number its handle has, with the values in it
    expect([alloc.mock.calls.length - before, second[0] !== 0]).toEqual([1, true]);
    expect(written().map(([buffer, offset]) => [buffer, offset])).toEqual([second.slice(0, 2)]);
    // 80 eyes: more than one buffer's 64
    const made = alloc.mock.calls.length;
    for (let i = 0; i < 80; i++) {
      files[`m/${i}.material.json`] = material({ shader: "eye", pupilScale: 1 + i / 100 });
      slotOf(`m/${i}.material.json`);
    }
    frames(3);
    expect(alloc.mock.calls.length - made).toBe(1);
    const places = slots.map((s) => columns(s).values.slice(0, 2).join(":"));
    expect(new Set(places).size).toBe(81);
    expect(shaderRegistry(context.host).refusals()).toBe(0);
    expect(said()).toEqual([LIGHTS]);
  });

  it("draws an eye without its iris, said once, when the core has no buffer left", async () => {
    files["m/eye.material.json"] = material({ shader: "eye" });
    register();
    vi.spyOn(HostBuffers.prototype, "alloc").mockReturnValue(0);
    const eye = slotOf("m/eye.material.json");
    const frames = await start();
    frames(3);
    expect([columns(eye).shader, columns(eye).values]).toEqual([EYE_SHADER, [0, 0, 0, 0]]); // zeroes: no iris, no ring
    expect(said()).toEqual([LIGHTS, "[myco] m/eye.material.json: the render core has no buffer left for the eye's values; it draws without its iris"]);
  });

  it("claims those three alone: a subsurface material is still said, by name, not to be drawn", async () => {
    files["m/wax.material.json"] = material({ shader: "subsurface" });
    files["m/lit.material.json"] = material({});
    register();
    const wax = slotOf("m/wax.material.json"), lit = slotOf("m/lit.material.json");
    await start();
    expect([columns(wax).shader, columns(lit).shader]).toEqual([0, 0]);
    expect(said().filter((t) => t.includes("does not draw")).map((t) => /does not draw (.*) yet/.exec(t)![1])).toEqual(["subsurface materials"]);
  });

  it("allocates nothing in a steady frame", async () => {
    files["m/hair.material.json"] = material({ shader: "hair", flowMap: "t/flow.png" });
    files["m/skin.material.json"] = material({ shader: "skin", specularMap: "t/spec.png", diffusionProfile: "builtin:diffusion/skin" });
    files["m/eye.material.json"] = material({ shader: "eye", irisTexture: "t/iris.png" });
    textures.load("t/flow.png:data", 1);
    textures.load("t/spec.png:data", 2); // the iris is still loading
    register();
    for (const m of ["hair", "skin", "eye"]) slotOf(`m/${m}.material.json`);
    const frames = await start();
    expect(await steadyAllocations(/hairSkinEye(Wgsl)?\.ts/, () => frames(1), { tries: 40 })).toEqual([]);
  });
});

/** Every slot of Babylon's three plugins the lights, the profile's target and the cornea's coat are given in, and what the core says of each until CM4. */
const REFUSED: readonly { model: "hair" | "skin" | "eye"; what: string; code: ShaderCode; says: RegExp }[] = [
  { model: "hair", what: "the lobes' diffuse", code: { slot: "directDiffuse", wgsl: "return value;", reads: [] }, says: /`directDiffuse`.*CM4 \(D5b\)/ },
  { model: "hair", what: "R, TT and TRT", code: { slot: "directSpecular", wgsl: "return value;", reads: [] }, says: /`directSpecular`.*CM4 \(D5b\)/ },
  { model: "hair", what: "the environment's lobes", code: { slot: "irradiance", wgsl: "return value;", reads: [] }, says: /`irradiance`.*CM4 \(D5b\)/ },
  { model: "skin", what: "the pre-integrated diffuse", code: { slot: "directDiffuse", wgsl: "return value;", reads: [] }, says: /`directDiffuse`.*CM4 \(D5b\)/ },
  { model: "skin", what: "the second specular lobe", code: { slot: "directSpecular", wgsl: "return value;", reads: [] }, says: /`directSpecular`.*CM4 \(D5b\)/ },
  { model: "skin", what: "the translucency's front", code: { slot: "translucencyFront", wgsl: "return value;", reads: [] }, says: /`translucencyFront`.*CM4 \(D5b\)/ },
  { model: "skin", what: "the translucency's irradiance", code: { slot: "translucencyIrradiance", wgsl: "return value;", reads: [] }, says: /`translucencyIrradiance`.*CM4 \(D5b\)/ },
  { model: "skin", what: "the diffuse the blur takes out", code: { slot: "finalDiffuse", wgsl: "return value;", reads: [] }, says: /`finalDiffuse`.*CM4 \(D5b\)/ },
  { model: "skin", what: "the profile's target", code: { slot: "fragment.end", wgsl: "return;", reads: ["irradiance"] }, says: /`fragment\.end`.*`irradiance` is not in the slot's context/ },
  { model: "eye", what: "the iris's caustic", code: { slot: "directDiffuse", wgsl: "return value;", reads: [] }, says: /`directDiffuse`.*CM4 \(D5b\)/ },
  { model: "eye", what: "the cornea's coat", code: { slot: "clearcoatNormal", wgsl: "return value;" }, says: /`clearcoatNormal`.*the layer's task/ },
  { model: "eye", what: "the coat's reflection", code: { slot: "clearcoatRadiance", wgsl: "return value;", reads: [] }, says: /`clearcoatRadiance`.*CM4 \(D5b\)/ },
];

describe("the three models' shaders", () => {
  it("register whole on the core, and each lighting half with them is refused by its slot's name until CM4", async () => {
    const core = await CoreHost.create([], { device: "null", wholeFrame: true });
    cores.push(core);
    const registry = shaderRegistry(core);
    REFUSED.forEach(({ model, what, code, says }, i) => {
      const shader = HAIR_SKIN_EYE_SHADERS[model];
      expect(registry.registerShader({ ...shader, code: [...shader.code, code] }), `${model}: ${what}`).toBe(false);
      expect(registry.lastRefusal(), `${model}: ${what}`).toMatch(says);
      expect(registry.refusals()).toBe(i + 1);
    });
    for (const shader of Object.values(HAIR_SKIN_EYE_SHADERS)) expect(registry.registerShader(shader), shader.name).toBe(true);
    expect(registry.refusals()).toBe(REFUSED.length);
  });

  it("are the golden files the shader crate's test composes and validates", async () => {
    for (const shader of Object.values(HAIR_SKIN_EYE_SHADERS)) {
      const text = [
        `shader ${shader.id} ${shader.model}`,
        `keywords ${shader.keywords!.join(" ")}`,
        ...shader.code.map((c) => `//@@ ${c.slot}\n${c.wgsl}`),
      ].join("\n");
      await expect(`${text}\n`).toMatchFileSnapshot(`../../../../../native/render/testdata/shaders/hair-skin-eye/${shader.name}.txt`);
    }
  });
});

type V2 = [number, number];
type V3 = [number, number, number];

describe("the surface maths, run from the KSL the shaders compile", () => {
  const strand = HAIR_STRAND.js().fn("mycoHairStrand") as unknown as (N: V3, tangent: number[], dp1: V3, dp2: V3, duv1: V2, duv2: V2, flow: V2) => V3;
  const N: V3 = [0, 0, 1], NONE = [0, 0, 0, 0];
  /** A card facing +Z whose u runs along `u` and v along `v` (unit, in its plane), a pixel right and up being 1 mm of +X and +Y. */
  const card = (u: V2, v: V2): [V3, V3, V2, V2] => [[0.001, 0, 0], [0, 0.001, 0], [u[0] * 0.001, v[0] * 0.001], [u[1] * 0.001, v[1] * 0.001]];
  const flat = card([1, 0], [0, 1]);
  /** The same card drawn the other way up (Babylon's `dpdy`): both y derivatives turn. */
  const flipped = ([dp1, dp2, duv1, duv2]: [V3, V3, V2, V2]): [V3, V3, V2, V2] => [dp1, dp2.map((x) => -x) as V3, duv1, duv2.map((x) => -x) as V2];

  it("runs hair's strand along the tangent, or along u where the mesh has none, whichever way up the frame is drawn", () => {
    near(strand(N, NONE, ...flat, [0, 0]), [1, 0, 0]);
    near(strand(N, NONE, ...flipped(flat), [0, 0]), [1, 0, 0]);
    near(strand(N, NONE, ...card([0, 1], [-1, 0]), [0, 0]), [0, 1, 0]);
    near(strand(N, [0, 1, 0, 1], ...flat, [0, 0]), [0, 1, 0]); // the mesh's own tangent wins
    near(strand([0, Math.SQRT1_2, Math.SQRT1_2], [0, 1, 0, 1], ...flat, [0, 0]), [0, Math.SQRT1_2, -Math.SQRT1_2]); // along the surface
    near(strand(N, NONE, [0.001, 0, 0], [0, 0.001, 0], [0, 0], [0, 0], [0, 0]), [0, 0, 0]); // no UV: no strand
  });

  it("turns it by the flow map: red along u, green along v, mirrored UVs and tangents of either hand alike", () => {
    const d = Math.SQRT1_2;
    near(strand(N, NONE, ...flat, [0, 1]), [0, 1, 0]);
    near(strand(N, NONE, ...flipped(flat), [0, 1]), [0, 1, 0]);
    near(strand(N, NONE, ...flat, [-0.5, 0.5]), [-d, d, 0]);
    const mirrored = card([-1, 0], [0, 1]);
    near(strand(N, NONE, ...mirrored, [1, 0]), [-1, 0, 0]);
    near(strand(N, NONE, ...mirrored, [0, 1]), [0, 1, 0]);
    near(strand(N, [1, 0, 0, 1], ...flat, [0, 1]), [0, 1, 0]);
    near(strand(N, [-1, 0, 0, -1], ...mirrored, [0, 1]), [0, 1, 0]);
    // 8 bits have no exact 0.5: 127 and 128 are both none
    for (const b of [127, 128]) near(strand(N, NONE, ...flat, [(b / 255) * 2 - 1, (b / 255) * 2 - 1]), [1, 0, 0]);
  });

  it("takes skin's curvature from how fast the normal turns: 1/12 per mm on a 12 mm ball", () => {
    const curvature = SKIN_SURFACE.js().fn("mycoSkinCurvature") as unknown as (dn: V3, dp: V3) => number;
    const angle = 0.001;
    const dn: V3 = [Math.sin(angle), 0, Math.cos(angle) - 1];
    expect(curvature(dn, dn.map((x) => x * 0.012) as V3)).toBeCloseTo(1 / 12, 5);
    expect(curvature([0, 0, 0], [0.001, 0, 0])).toBe(0);
    expect(curvature([0, 0, 0], [0, 0, 0])).toBe(0);
  });

  it("gives the diffuse what the specular map takes from F0 (Babylon's reflectivity block)", () => {
    const scale = SKIN_SURFACE.js().fn("mycoSkinDiffuse") as unknown as (f0: number, specular: number) => number;
    const f0 = 0.028, base = 0.6;
    // the template made `base * (1 - f0)`; Babylon makes `base * (1 - f0 * specular)`
    for (const specular of [0, 0.5, 1]) expect(base * (1 - f0) * scale(f0, specular)).toBeCloseTo(base * (1 - f0 * specular), 9);
    expect(Number.isFinite(scale(1, 0.5))).toBe(true);
  });
});
