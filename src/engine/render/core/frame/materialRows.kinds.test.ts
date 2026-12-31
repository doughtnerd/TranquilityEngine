// The core frame's material rows, the rest of the library (task D21′): every material kind a renderer's slot can draw
// (slot sources, the model's import settings, shared script Materials, Material instances, a renderer's overrides, a
// slot's overrides, reflection probes) resolving to the rows the library resolves, and the resolver port later tasks
// deliver through. Driven through the surface on the null device: a row writer here stands in for the World's rows
// (`worldRows.ts`) and asks the port as it does (`slotPath`, `rowState` when a renderer changed or the port's version
// moved, `runMade`, `runFreed`); what is read is the core's own material table. The oracles are Babylon's backend's
// rules (`render/babylon/materialOverrides.ts`, `rendererCopies.ts`, `scriptMaterials.ts`, `materialLibrary.ts`), each
// cited with its line and computed here from the authored values; `render/babylon/coreMaterialRowsOracle.test.ts`
// compares the same rows with the materials Babylon's library builds.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { Color, Vector2 } from "../../../core/math";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type SurfaceInfo } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { ReflectionProbe } from "../../components";
import { MeshRenderer } from "../../meshRenderer";
import {
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SAMPLER,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  MATERIAL_TEXTURE_BASE_COLOR,
  MATERIAL_TEXTURE_OCCLUSION,
  SHADING_MODEL_DEFAULT,
  SHADING_MODEL_EYE,
  SHADING_MODEL_HAIR,
  SHADING_MODEL_SKIN,
  SHADING_MODEL_SUBSURFACE,
  SHADING_MODEL_UNLIT,
} from "../abi";
import { MeshWriter } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { materialRowsWith, materialRunsOf, type MaterialRowState, type MaterialTextureRef, type MaterialTextureSource } from "./materialRows";
import { registerMaterialResolver, type MaterialResolver, type MaterialSource } from "./materialResolvers";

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

/** Textures with a handle once loaded; references counted as the engine's source counts them. */
class FakeTextures implements MaterialTextureSource {
  version = 0;
  readonly ids = new Map<MaterialTextureRef, number>();
  readonly refs = new Map<string, number>();
  textureId(texture: MaterialTextureRef, usage: "color" | "data"): number {
    const key = `${String(texture)}:${usage}`;
    this.refs.set(key, (this.refs.get(key) ?? 0) + 1);
    return this.ids.get(texture) ?? 0;
  }
  release(texture: MaterialTextureRef, usage: "color" | "data"): void {
    const key = `${String(texture)}:${usage}`, n = this.refs.get(key) ?? 0;
    expect(n).toBeGreaterThan(0);
    if (n === 1) this.refs.delete(key);
    else this.refs.set(key, n - 1);
  }
  load(texture: MaterialTextureRef, id: number): void {
    this.ids.set(texture, id);
    this.version++;
  }
}

/** One slot of a renderer the stand-in draws: the key and row state the port gave, and its row. */
interface Slot {
  readonly r: MeshRenderer;
  readonly slot: number;
  readonly surface: SurfaceInfo;
  key: string;
  state: MaterialRowState;
  handle: number;
  /** Its row is to be made (the key or state changed). */
  pending: boolean;
  stale: boolean;
}

let warn: MockInstance<typeof console.warn>;
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];
let context: CoreFrameContext;
let textures: FakeTextures;
let slots: Slot[];
let files: Record<string, unknown>;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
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
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Registers the material writer and, after it, the stand-in for the World's rows: a slot is resolved again
 * (`slotPath`, `rowState`) when its renderer changed (`MeshRenderer._changes`) or the port's version moved, as
 * `worldRows.ts` resolves a renderer; a slot whose key or state changed frees its row in `prepare` and makes one in
 * `write`, as `worldRows.ts`' `resolve` and `makeRuns` do.
 */
function register(): void {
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
            const key = port.slotPath(s.r, s.slot, s.surface);
            port.rowState(s.surface, key, state);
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
            materialRunsOf(c.host).runMade([h], [s.surface], [s.key]);
          }
        },
      };
    }),
  );
}

/** A renderer drawing `surface` in slot `slot` (the stand-in's), with `values` set on it. */
function slotOf(values: Record<string, unknown>, surface: SurfaceInfo = DEFAULT_SLOT, slot = 0, renderer?: MeshRenderer): Slot {
  // A model that never loads: the World's own rows (`worldRows.ts`, registered by the surface) draw nothing of it, so
  // the stand-in's rows are the only ones.
  const r = renderer ?? (GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", ...values } as never) as MeshRenderer);
  const s: Slot = { r, slot, surface, key: "", state: { kind: 0, flags: 0, alphaCutoff: 0 }, handle: 0, pending: false, stale: true };
  slots.push(s);
  return s;
}

async function start(world: World): Promise<CoreSurface> {
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  return s;
}

function frames(s: CoreSurface, world: World, n: number): void {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
  }
}

async function settle(s: CoreSurface, world: World): Promise<void> {
  frames(s, world, 3);
  await tick();
  frames(s, world, 2);
}

/** A material row's columns as the core holds them. */
function columns(handle: number) {
  const t = context.host.table(MATERIAL);
  const row = handle & 0x3fffff, at = row * 4;
  const four = (a: Float32Array): number[] => [a[at]!, a[at + 1]!, a[at + 2]!, a[at + 3]!];
  return {
    baseColor: four(t.baseColor),
    metallic: t.metallic[row]!,
    roughness: t.roughness[row]!,
    normalScale: t.normalScale[row]!,
    emissive: four(t.emissive).slice(0, 3),
    textures: [t.baseColorTexture[row]!, t.normalTexture[row]!, t.metalRoughTexture[row]!, t.emissiveTexture[row]!],
    uvTransform: four(t.uvTransform),
    uvRotation: t.uvRotation[row]!,
    sampler: t.sampler[row]!,
    f0Factor: t.f0Factor[row]!,
    surface: t.surface[row]!,
    flags: t.flags[row]!,
    alphaCutoff: t.alphaCutoff[row]!,
    shadingModel: t.shadingModel[row]!,
    shadingParams: Array.from(t.shadingParams.subarray(row * 8, row * 8 + 8)),
    // layout revision 12 (seam S0g)
    shader: t.shader[row]!,
    keywords: Array.from(t.keywords.subarray(row * 2, row * 2 + 2)),
    features: Array.from(t.features.subarray(row * 2, row * 2 + 2)),
    values: Array.from(t.values.subarray(row * 4, row * 4 + 4)),
    moreTextures: Array.from(t.textures.subarray(row * 8, row * 8 + 8)),
    textureSamplers: t.textureSamplers[row]!,
  };
}

function near(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 5);
}

/** An sRGB byte as linear light, by the curve's definition (ruling R131: not Babylon's 2.2 power); every byte here is over its knee. */
const lin = (byte: number): number => ((byte / 255 + 0.055) / 1.055) ** 2.4;
const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });
const said = (): string[] => warn.mock.calls.map((c) => String(c[0]));

function writes(): { handles: () => number[]; reset: () => void } {
  const spy = vi.spyOn(MeshWriter.prototype, "writeMaterialSurface");
  return { handles: () => spy.mock.calls.map((c) => c[0]), reset: () => spy.mockClear() };
}

describe("the core frame's material rows, every kind the library resolves (task D21′)", () => {
  describe("slot sources (materialLibrary.ts 454 to 466, materialResolution.ts 252 to 292)", () => {
    it("draws a slot's own material, then the renderer's, then the model's import settings' map, then the model's own", async () => {
      files["m/own.material.json"] = material({ color: "#ff0000" });
      files["m/wide.material.json"] = material({ color: "#00ff00" });
      files["m/mapped.material.json"] = material({ color: "#0000ff" });
      files["models/ship.glb.meta.json"] = { format: "myco.import@1", materials: { Hull: "m/mapped.material.json" } };
      const hull: SurfaceInfo = { ...DEFAULT_SLOT, name: "Hull", color: [0.5, 0.5, 0.5] };
      const deck: SurfaceInfo = { ...DEFAULT_SLOT, name: "Deck", color: [0.25, 0.25, 0.25] };
      register();
      const own = slotOf({ material: "m/wide.material.json", materials: ["", "m/own.material.json"] }, deck, 1);
      const wide = slotOf({ material: "m/wide.material.json" }, hull);
      const mapped = slotOf({ mesh: "models/ship.glb" }, hull);
      const model = slotOf({ mesh: "models/ship.glb" }, deck, 1);
      const world = World.require();
      const s = await start(world);
      await settle(s, world);

      expect([own.key, wide.key, mapped.key, model.key]).toEqual(["m/own.material.json", "m/wide.material.json", "m/mapped.material.json", ""]);
      near(columns(own.handle).baseColor, [1, 0, 0, 1]);
      near(columns(wide.handle).baseColor, [0, 1, 0, 1]);
      near(columns(mapped.handle).baseColor, [0, 0, 1, 1]);
      near(columns(model.handle).baseColor, [0.25, 0.25, 0.25, 1]); // the model's own, already linear (modelMaterials.ts 102)
    });

    it("falls through a path that names no material, and draws it once it loads (the port's version moves)", async () => {
      files["models/ship.glb.meta.json"] = { format: "myco.import@1", materials: { Hull: "m/late.material.json" } };
      const hull: SurfaceInfo = { ...DEFAULT_SLOT, name: "Hull", color: [0.5, 0.25, 0.125] };
      register();
      const a = slotOf({ mesh: "models/ship.glb", material: "m/missing.material.json" }, hull);
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      // assetMaterials.ts 108 to 121: a missing asset builds no material; pickSlot (materialResolution.ts 286) asks the
      // model's map, also missing, then the model's own draws.
      expect(a.key).toBe("");
      near(columns(a.handle).baseColor, [0.5, 0.25, 0.125, 1]);
      const version = materialRunsOf(context.host).version;

      files["m/late.material.json"] = material({ color: "#ffffff", metalness: 1 });
      Assets.notifyChanged("m/late.material.json");
      frames(s, world, 2);
      expect(materialRunsOf(context.host).version).toBeGreaterThan(version);
      expect(a.key).toBe("m/late.material.json");
      expect(columns(a.handle).metallic).toBe(1);
    });
  });

  describe("shared script Materials (ADR 0107: materialLibrary.ts 169 to 180, scriptMaterials.ts 44 to 51)", () => {
    it("draws an asset's shared Material's values on every renderer drawing it, follows their changes, and keys the rows again when the colour starts to blend", async () => {
      files["m/sign.material.json"] = material({ color: "#808080", roughness: 0.9 });
      files["m/cut.material.json"] = material({ alphaMode: "cutout", alphaCutoff: 0.3 });
      register();
      const a = slotOf({ material: "m/sign.material.json" });
      const b = slotOf({ material: "m/sign.material.json" });
      const cut = slotOf({ material: "m/cut.material.json" });
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      Material.shared("m/sign.material.json").setFloat("roughness", 0.2);
      Material.shared("m/sign.material.json").setColor("emission", Color.from("#ff0000"));
      Material.shared("m/cut.material.json").setColor("color", Color.from("#ffffff40"));
      frames(s, world, 2);
      expect(a.key).toBe("m/sign.material.json"); // still the asset's path: every renderer shares its rows
      for (const slot of [a, b]) {
        const c = columns(slot.handle);
        expect(c.roughness).toBeCloseTo(0.2, 6); // materialOverrides.ts 147 to 151
        near(c.emissive, [1, 0, 0]); // 145: the emission (its intensity 1)
        near(c.baseColor, [lin(0x80), lin(0x80), lin(0x80), 1]);
      }
      // an explicitly cut-out surface does not start blending with its colour's alpha (143: `followsAlpha`)
      expect(columns(cut.handle).surface).toBe(MATERIAL_SURFACE_CUTOUT);
      expect(columns(cut.handle).alphaCutoff).toBeCloseTo(0.3, 6);

      const version = materialRunsOf(context.host).version;
      const w = writes();
      frames(s, world, 3);
      expect(w.handles()).toEqual([]); // a steady frame writes nothing
      Material.shared("m/sign.material.json").setColor("color", Color.from("#ff000080"));
      frames(s, world, 2);
      // an `auto` surface blends at the colour's alpha (143, stampCopy 85 to 95): a new row state, keyed again
      expect(materialRunsOf(context.host).version).toBeGreaterThan(version);
      const c = columns(a.handle);
      expect(c.surface).toBe(MATERIAL_SURFACE_TRANSPARENT);
      near(c.baseColor, [1, 0, 0, 0x80 / 255]);
    });
  });

  describe("Material instances (scriptMaterials.ts 53 to 121)", () => {
    it("draws an instance's values over its asset's settings, as rows of its own, not over the shared Material's", async () => {
      files["m/brick.material.json"] = material({ color: "#804020", roughness: 0.7, tiling: [2, 2], texture: "t/brick.png" });
      files["t/moss.png.meta.json"] = { format: "myco.import@1", filter: "point" };
      textures.load("t/moss.png", 31);
      register();
      const plain = slotOf({ material: "m/brick.material.json" });
      const mine = slotOf({ material: "m/brick.material.json" });
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      Material.shared("m/brick.material.json").setFloat("metalness", 0.5);
      const instance = mine.r.getMaterialInstance(0);
      instance.clearAll(); // the shared values it was cloned with: an instance reads its asset's file (applyBuiltinSettings)
      instance.setFloat("roughness", 0.1);
      instance.setTexture("texture", "t/moss.png");
      frames(s, world, 2);

      expect(mine.key).not.toBe(plain.key);
      const p = columns(plain.handle), m = columns(mine.handle);
      expect([p.metallic, p.roughness]).toEqual([0.5, expect.closeTo(0.7, 6)]);
      expect([m.metallic, m.roughness]).toEqual([0, expect.closeTo(0.1, 6)]);
      near(m.baseColor, [lin(0x80), lin(0x40), lin(0x20), 1]);
      // copyTextures.ts 25 to 37: the value's image as the base colour, sampled by its own import settings; the core
      // reads it with the material's tiling (one transform for the four textures: see `materialValues.ts`).
      expect(m.textures[0]).toBe(31);
      expect(m.sampler & 0xf).toBe(MATERIAL_SAMPLER.NEAREST);
      near(m.uvTransform, [2, 2, 0, 0]);
      expect(textures.refs.get("t/moss.png:color")).toBe(1);

      // the instance changing again rewrites its rows alone
      const w = writes();
      instance.setFloat("metalness", 0.75);
      frames(s, world, 1);
      expect(w.handles()).toEqual([mine.handle]);
      expect(columns(mine.handle).metallic).toBeCloseTo(0.75, 6);
    });

    it("draws an instance of no asset as the default material with its values (scriptMaterials.ts 55, materialResolution.ts 351)", async () => {
      register();
      const a = slotOf({});
      const world = World.require();
      const s = await start(world);
      const m = new Material("");
      m.setColor("color", Color.from("#00ff00"));
      a.r.setSharedMaterial(0, m);
      await settle(s, world);
      const c = columns(a.handle);
      near(c.baseColor, [0, 1, 0, 1]);
      expect([c.metallic, c.roughness]).toEqual([0, 0.5]);
    });

    it("says once a material that a script sets a keyword on a built-in one, which has none (materialResolution.ts 359)", async () => {
      files["m/brick.material.json"] = material({ color: "#804020" });
      files["m/moss.material.json"] = material({ color: "#208040" });
      register();
      const mine = slotOf({ material: "m/brick.material.json" }), bare = slotOf({});
      slotOf({ material: "m/moss.material.json" });
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      const said = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("keywords"));
      const text = (what: string): string => `[myco] ${what} is a built-in material; it has no keywords (shader graphs and shader assets do, ADR 0106).`;
      Material.shared("m/moss.material.json").setFloat("roughness", 0.25); // a value is no keyword
      frames(s, world, 2);
      expect(said()).toEqual([]);
      const shared = Material.shared("asset:m/brick.material.json");
      shared.setKeyword("RIM", true);
      frames(s, world, 2);
      expect(said()).toEqual([text("m/brick.material.json")]);
      const none = new Material("");
      none.setKeyword("RIM", true);
      bare.r.setSharedMaterial(0, none);
      frames(s, world, 2);
      // (Babylon's library says it once a material, whichever script's Material asks)
      mine.r.getMaterialInstance(0).setKeyword("SNOW", true);
      shared.setKeyword("SNOW", true);
      frames(s, world, 2);
      expect(said()).toEqual([text("m/brick.material.json"), text("the default material")]);
    });
  });

  describe("a renderer's property overrides (ADR 0049: rendererCopies.ts 81 to 124, materialOverrides.ts 57 to 161)", () => {
    it("overrides its renderer-wide material, slot 0's instance included, but not a slot with a material of its own nor the model's own", async () => {
      files["m/a.material.json"] = material({ color: "#ffffff", roughness: 0.5, emission: "#404040", emissionIntensity: 3 });
      files["m/b.material.json"] = material({ color: "#ffffff" });
      register();
      const wide = slotOf({ material: "m/a.material.json", materials: ["", "m/b.material.json"] });
      const ownSlot = slotOf({}, { ...DEFAULT_SLOT, name: "two" }, 1, wide.r);
      const bare = slotOf({}, { ...DEFAULT_SLOT, color: [0.5, 0.5, 0.5] });
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      for (const r of [wide.r, bare.r]) {
        r.setMaterialProperty("roughness", 0.25);
        r.setMaterialProperty("color", Color.from("#ff8000"));
        r.setMaterialProperty("emission", Color.from("#ff0000"));
      }
      frames(s, world, 2);
      const c = columns(wide.handle);
      expect(c.roughness).toBeCloseTo(0.25, 6);
      near(c.baseColor, [1, lin(0x80), 0, 1]); // 140: sRGB to linear
      near(c.emissive, [1, 0, 0]); // 145: the value is the whole emitted light, without the file's intensity (K112)
      near(columns(ownSlot.handle).baseColor, [1, 1, 1, 1]); // materials[1] draws its own (materialLibrary.ts 462 to 466)
      expect(columns(ownSlot.handle).roughness).toBeCloseTo(0.5, 6);
      near(columns(bare.handle).baseColor, [0.5, 0.5, 0.5, 1]); // no renderer-wide material: nothing to override (85)
      expect(bare.key).toBe("");

      // slot 0's instance is the renderer-wide material the overrides go over (materialLibrary.ts 258 to 259)
      const instance = wide.r.getMaterialInstance(0);
      instance.setFloat("metalness", 0.6);
      frames(s, world, 2);
      expect(columns(wide.handle).metallic).toBeCloseTo(0.6, 6);
      expect(columns(wide.handle).roughness).toBeCloseTo(0.25, 6);

      // another value leaves the emission as set; a cleared one gives the file's back, its intensity included
      near(columns(wide.handle).emissive, [1, 0, 0]);
      wide.r.clearMaterialProperty("emission");
      frames(s, world, 2);
      near(columns(wide.handle).emissive, [3 * lin(0x40), 3 * lin(0x40), 3 * lin(0x40)]);
    });

    it("makes thin glass of a transmission value, blends a translucent colour on an `auto` surface only, and says a physical layer once", async () => {
      files["m/lit.material.json"] = material({});
      files["m/solid.material.json"] = material({ alphaMode: "opaque" });
      register();
      const glass = slotOf({ material: "m/lit.material.json" });
      const fade = slotOf({ material: "m/lit.material.json" });
      const solid = slotOf({ material: "m/solid.material.json" });
      const coat = slotOf({ material: "m/lit.material.json" });
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      glass.r.setMaterialProperty("transmission", 0.8); // 152 to 153, glass.ts 77: whatever the shader
      fade.r.setMaterialProperty("color", [1, 1, 1, 0.5]);
      solid.r.setMaterialProperty("color", [1, 1, 1, 0.5]);
      coat.r.setMaterialProperty("clearcoat", 1); // 38: the layer switches on
      frames(s, world, 2);
      expect(columns(glass.handle).surface).toBe(MATERIAL_SURFACE_TRANSPARENT);
      expect(columns(fade.handle).surface).toBe(MATERIAL_SURFACE_TRANSPARENT);
      expect(columns(fade.handle).baseColor[3]).toBeCloseTo(0.5, 6);
      expect(columns(solid.handle).surface).toBe(MATERIAL_SURFACE_OPAQUE);
      expect(columns(solid.handle).baseColor[3]).toBe(1);
      expect(said().filter((l) => l.includes("physical material layers"))).toHaveLength(1);
      expect(said().filter((l) => l.includes("transparent and transmissive"))).toHaveLength(1);
    });

    it("rewrites only the overridden renderer's rows while an override animates, and the port's version stays", async () => {
      files["m/a.material.json"] = material({ color: "#ffffff" });
      register();
      const anim = slotOf({ material: "m/a.material.json" });
      const other = slotOf({ material: "m/a.material.json" });
      const world = World.require();
      const s = await start(world);
      anim.r.setMaterialProperty("roughness", 0);
      await settle(s, world);
      const version = materialRunsOf(context.host).version, handle = anim.handle;
      const w = writes();
      for (let i = 1; i <= 5; i++) {
        anim.r.setMaterialProperty("roughness", i / 10);
        frames(s, world, 1);
        expect(columns(anim.handle).roughness).toBeCloseTo(i / 10, 6);
      }
      expect(new Set(w.handles())).toEqual(new Set([handle]));
      expect(anim.handle).toBe(handle); // the same row: keyed once
      expect(materialRunsOf(context.host).version).toBe(version);
      expect(w.handles().includes(other.handle)).toBe(false);
    });
  });

  describe("a slot's own overrides (ADR 0371: materialOverrides.ts 283 to 346, linear colours)", () => {
    it("sets a model surface's linear colour and its alpha, its cutoff, its normal map's strength and its live texture transform", async () => {
      const live = { offset: [0.1, 0.2] as const, scale: [2, 3] as const, rotation: 0.5 };
      const normal = { image: null, src: "blob:n" };
      const own: SurfaceInfo = { ...DEFAULT_SLOT, name: "own", animatedTextureTransform: live, normalMap: normal, normalScale: 1 };
      const cut: SurfaceInfo = { ...DEFAULT_SLOT, name: "cut", alphaMode: "cutout", alphaCutoff: 0.5 };
      register();
      const a = slotOf({}, own);
      const b = slotOf({}, cut, 1, a.r);
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      a.r.setMaterialProperty("color", new Color(0.2, 0.4, 0.6, 0.5), 0);
      a.r.setMaterialProperty("normalScale", 0.3, 0);
      a.r.setMaterialProperty("specularIntensity", 0.6, 0);
      a.r.setMaterialProperty("textureTransform.offset", new Vector2(0.3, 0.4), 0);
      a.r.setMaterialProperty("textureTransform.rotation", 1, 0);
      a.r.setMaterialProperty("alphaCutoff", 0.8, 1);
      a.r.setMaterialProperty("normalScale", 0.3, 1); // no normal map: nothing to scale (320)
      frames(s, world, 2);
      const c = columns(a.handle);
      // 305 to 311: linear as given; the alpha blends the model's `auto` surface (stampCopy)
      expect(c.surface).toBe(MATERIAL_SURFACE_TRANSPARENT);
      near(c.baseColor, [0.2, 0.4, 0.6, 0.5]);
      expect(c.normalScale).toBeCloseTo(0.3, 6);
      expect(c.f0Factor).toBeCloseTo(0.6, 6);
      // 332 to 343: the live transform with the slot's offset and rotation, its own scale (babylon/textureTransform.ts 40 to 52)
      near(c.uvTransform, [2, 3, 2 * Math.sin(1) + 0.3, 1 - 3 * Math.cos(1) - 0.4]);
      expect(c.uvRotation).toBeCloseTo(1, 6);
      const k = columns(b.handle);
      expect(k.surface).toBe(MATERIAL_SURFACE_CUTOUT);
      expect(k.alphaCutoff).toBeCloseTo(0.8, 6); // 318
      expect(k.normalScale).toBe(1);
    });

    it("applies over an asset the slot draws, after the asset's values", async () => {
      files["m/a.material.json"] = material({ color: "#ffffff", metalness: 0.2 });
      register();
      const a = slotOf({ material: "m/a.material.json" });
      const world = World.require();
      const s = await start(world);
      a.r.setMaterialProperty("color", Color.from("#00ff00")); // the renderer's (sRGB)
      a.r.setMaterialProperty("color", [0.5, 0, 0], 0); // the slot's (linear), over it
      a.r.setMaterialProperty("metalness", 0.9, 0);
      await settle(s, world);
      const c = columns(a.handle);
      near(c.baseColor, [0.5, 0, 0, 1]);
      expect(c.metallic).toBeCloseTo(0.9, 6);
    });
  });

  it("draws a renderer inside a reflection probe with its base's rows (probeCopies.ts 86 to 99: the probe changes the reflection map alone)", async () => {
    files["m/a.material.json"] = material({ color: "#336699", roughness: 0.3 });
    register();
    const outside = slotOf({ material: "m/a.material.json" });
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    const before = columns(outside.handle);
    GameObject.create("probe").addBehavior(ReflectionProbe, {} as never);
    const inside = slotOf({ material: "m/a.material.json" });
    frames(s, world, 2);
    expect(inside.key).toBe(outside.key);
    expect(columns(inside.handle)).toEqual(before);
  });

  it("writes revision 11's shading model from the shader, its values zero but for hair, skin and eye, whose resolver fills them", async () => {
    for (const shader of ["lit", "unlit", "physical", "hair", "skin", "eye", "subsurface"]) files[`m/${shader}.material.json`] = material({ shader });
    register();
    const rows = ["lit", "unlit", "physical", "hair", "skin", "eye", "subsurface"].map((shader) => slotOf({ material: `m/${shader}.material.json` }));
    const unlitSurface = slotOf({}, { ...DEFAULT_SLOT, unlit: true });
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    expect(rows.map((r) => columns(r.handle).shadingModel)).toEqual([
      SHADING_MODEL_DEFAULT,
      SHADING_MODEL_UNLIT,
      SHADING_MODEL_DEFAULT,
      SHADING_MODEL_HAIR,
      SHADING_MODEL_SKIN,
      SHADING_MODEL_EYE,
      SHADING_MODEL_SUBSURFACE,
    ]);
    expect(columns(unlitSurface.handle).shadingModel).toBe(SHADING_MODEL_UNLIT);
    // hair, skin and eye are their resolver's (D18′, registered in `parts.ts`; its values: `hairSkinEye.test.ts`)
    const params = rows.map((r) => columns(r.handle).shadingParams);
    for (const i of [0, 1, 2, 6]) expect(params[i]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    for (const i of [3, 4, 5]) expect(params[i]!.some((v) => v !== 0)).toBe(true);
  });

  describe("the resolver port (materialResolvers.ts)", () => {
    /** A stand-in for D6's resolver: draws shader graphs red, cut out at 0.25, with a texture of its own. */
    function graphResolver(): MaterialResolver & { version: number; seen: MaterialSource[] } {
      return {
        name: "stand-in graphs",
        version: 0,
        seen: [],
        claims(source) {
          return source.kind === "graph";
        },
        rowState(_source, _surface, out) {
          out.kind = MATERIAL_SURFACE_CUTOUT;
          out.flags |= MATERIAL_FLAGS.CASTS;
          out.alphaCutoff = 0.25;
        },
        write(source, _surface, out, textures) {
          this.seen.push(source);
          (out.baseColor as Float32Array).set([1, 0, 0, 1]);
          out.shadingModel = SHADING_MODEL_SKIN;
          out.shadingParams[0] = typeof source.values?.glow === "number" ? source.values.glow : -1;
          // revision 12: the shader it registered, two of its keywords, a feature, its values' block, an occlusion map
          out.shader = 9;
          out.keywords.set([0b101, 0x8000_0000]);
          out.features.set([0b10, 1]);
          out.values.set([3, 512, 64, 0]);
          out.textureSamplers = 0x21;
          expect(textures.take(MATERIAL_TEXTURE_OCCLUSION + 8, "t/none.png", "data")).toBe(0); // a row has twelve slots
          const occlusion = textures.take(MATERIAL_TEXTURE_OCCLUSION, "t/orm.png", "data") === 0;
          return textures.take(MATERIAL_TEXTURE_BASE_COLOR, "t/graph.png", "color") === 0 || occlusion;
        },
      };
    }

    it("lets a registered resolver draw what it claims, with the values the library resolves, and leaves it to the next claimant without it", async () => {
      files["g/water.shadergraph.json"] = { format: "myco.shadergraph@1" };
      files["m/water.material.json"] = material({ shader: "g/water.shadergraph.json", properties: { glow: 2 } });
      files["m/lit.material.json"] = material({ color: "#00ff00" });
      const resolver = graphResolver();
      const remove = registerMaterialResolver(resolver);
      removers.push(remove);
      register();
      const g = slotOf({ material: "m/water.material.json" });
      const lit = slotOf({ material: "m/lit.material.json" });
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      g.r.setMaterialProperty("glow", 5); // a renderer's override reaches the graph's values
      frames(s, world, 2);

      const c = columns(g.handle);
      near(c.baseColor, [1, 0, 0, 1]);
      expect(c.surface).toBe(MATERIAL_SURFACE_CUTOUT);
      expect(c.alphaCutoff).toBeCloseTo(0.25, 6);
      expect(c.shadingModel).toBe(SHADING_MODEL_SKIN);
      expect(c.shadingParams[0]).toBe(5);
      expect(c.textures[0]).toBe(0); // not loaded yet: the row waits
      // revision 12's columns as the resolver set them
      expect([c.shader, c.keywords, c.features, c.values, c.textureSamplers]).toEqual([9, [0b101, 0x8000_0000], [0b10, 1], [3, 512, 64, 0], 0x21]);
      expect(c.moreTextures).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
      textures.load("t/graph.png", 77);
      frames(s, world, 1);
      expect(columns(g.handle).textures[0]).toBe(77);
      expect(columns(g.handle).moreTextures[0]).toBe(0); // the occlusion map still on its way: the row still waits
      textures.load("t/orm.png", 78);
      frames(s, world, 1);
      expect(columns(g.handle).moreTextures).toEqual([78, 0, 0, 0, 0, 0, 0, 0]);
      expect([...textures.refs.keys()].sort()).toEqual(["t/graph.png:color", "t/orm.png:data"]);
      expect(resolver.seen.every((src) => src.kind === "graph" && src.graph === "g/water.shadergraph.json")).toBe(true);
      near(columns(lit.handle).baseColor, [0, 1, 0, 1]); // not claimed: the writer's own
      // and a row no resolver draws holds the built-in `lit`, no keyword, no feature, no values, no further texture
      const own = columns(lit.handle);
      expect([own.shader, own.keywords, own.features, own.values, own.moreTextures, own.textureSamplers]).toEqual([0, [0, 0], [0, 0], [0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], 0]);
      expect(said().filter((l) => l.includes("shader graph materials"))).toEqual([]);

      // a resolver's version moving asks it again
      const asked = resolver.seen.length;
      resolver.version++;
      frames(s, world, 2);
      expect(resolver.seen.length).toBeGreaterThan(asked);

      remove();
      frames(s, world, 3);
      const d = columns(g.handle);
      near(d.baseColor, [1, 1, 1, 1]); // the default surface again
      expect(d.surface).toBe(MATERIAL_SURFACE_OPAQUE);
      expect(d.shadingModel).toBe(SHADING_MODEL_DEFAULT);
      expect([d.shader, d.keywords, d.features, d.values, d.moreTextures, d.textureSamplers]).toEqual([0, [0, 0], [0, 0], [0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], 0]);
      expect([...textures.refs.keys()]).toEqual([]); // the resolver's textures given back, the occlusion map's too
      // the next claimant draws it: the engine's shader graphs (D6, `parts.ts`), for which an empty graph is a plain
      // lit surface with no code of its own, so nothing is said of it
      expect(said().filter((l) => l.includes("shader graph"))).toEqual([]);
    });
  });

  it("allocates nothing a frame with instances, shared Materials and overrides in use", async () => {
    for (let i = 0; i < 4; i++) files[`m/${i}.material.json`] = material({ color: "#336699", texture: `t/${i}.png` });
    register();
    for (let i = 0; i < 4; i++) {
      const a = slotOf({ material: `m/${i}.material.json` });
      a.r.setMaterialProperty("roughness", 0.3);
      a.r.setMaterialProperty("color", [0.5, 0.5, 0.5], 0);
      slotOf({ material: `m/${i}.material.json` }).r.getMaterialInstance(0).setFloat("metalness", 0.5);
      Material.shared(`m/${i}.material.json`).setFloat("roughness", 0.8);
    }
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    frames(s, world, 5);
    const sampled = await steadyAllocations(/material(Rows|Values|Resolvers)\.ts/, () => frames(s, world, 1), { tries: 40 });
    expect(sampled).toEqual([]);
  }, 120_000);
});
