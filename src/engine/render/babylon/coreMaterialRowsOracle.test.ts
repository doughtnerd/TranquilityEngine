// The core frame's material rows against Babylon's material library (task D21′): for each kind of material a renderer
// draws (an asset, its shared script Material's values, a Material instance, the renderer's property overrides), the
// PBR material `BabylonMaterialLibrary` builds on the NullEngine and the core's material row hold the same values: base
// colour (linear), opacity, whether it blends, metal, roughness, emission, the F0 factor and the tiling. The row is the
// core's own (`render/core/frame/materialRows.ts` on the null device), made by a stand-in for the World's rows that asks
// the material port as `worldRows.ts` does. Babylon is the oracle here only where it is right (R107): the one known
// divergence, a value's emission losing the asset's `emissionIntensity` (`materialOverrides.ts` 145), is kept out of
// these cases by an intensity of 1 and is shown by `materialRows.kinds.test.ts`.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { srgbToLinear } from "../../core/colorSpace";
import { Color } from "../../core/math";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { DEFAULT_SLOT, materialSlots } from "../../scene/models";
import { MeshRenderer } from "../components";
import { MATERIAL, MATERIAL_SURFACE_TRANSPARENT } from "../core/abi";
import { CoreSurface } from "../core/frame/CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "../core/frame/hooks";
import { materialRowsWith, materialRunsOf, type MaterialRowState } from "../core/frame/materialRows";
import { BabylonMaterialLibrary } from "./materialLibrary";

function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas, addEventListener() {}, removeEventListener() {} });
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
const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });

let files: Record<string, unknown>;
let nullEngine: NullEngine;
let scene: BabylonScene;
let lib: BabylonMaterialLibrary;
const removers: (() => void)[] = [];
const surfaces: CoreSurface[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  files = { "s.json": { format: "myco.scene@1", nodes: [] } };
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Material._resetShared();
  nullEngine = new NullEngine();
  scene = new BabylonScene(nullEngine);
  lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  lib.dispose();
  scene.dispose();
  nullEngine.dispose();
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The core's rows of `renderers`' slot 0, each made as the World's rows make it (see `materialRows.kinds.test.ts`). */
async function coreRows(renderers: MeshRenderer[]): Promise<{ context: CoreFrameContext; handles: number[] }> {
  const handles = renderers.map(() => 0);
  let context!: CoreFrameContext;
  removers.push(registerRowWriter(() => materialRowsWith(() => ({ version: 0, textureId: () => 0, release() {} }))));
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync: () => {},
        prepare: (capacities) => {
          capacities.materials = Math.max(capacities.materials, renderers.length + 4);
        },
        write: () => {
          const port = materialRunsOf(c.host), state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
          renderers.forEach((r, i) => {
            if (handles[i] !== 0) return;
            const key = port.slotPath(r, 0, DEFAULT_SLOT);
            port.rowState(DEFAULT_SLOT, key, state);
            const h = c.host.alloc(MATERIAL.id);
            c.host.meshes.writeMaterial(h, state.kind, state.flags, state.alphaCutoff, 0, [1, 1, 0, 0], 1);
            port.runMade([h], [DEFAULT_SLOT], [key]);
            handles[i] = h;
          });
        },
      };
    }),
  );
  const world = World.require();
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  for (let i = 0; i < 3; i++) {
    s.sync(world);
    s.render(world);
  }
  await tick();
  s.sync(world);
  s.render(world);
  return { context, handles };
}

/**
 * A colour channel the library made linear by its 2.2 power (scaled by `k`, an emission's intensity), as the exact sRGB
 * curve makes it: the core's rows hold the exact curve's value (ruling R131), the library's material the power's.
 */
const exact = (channel: number, k = 1): number => srgbToLinear(Math.pow(channel / k, 1 / 2.2)) * k;

/** The core row's values and the library's material's, side by side; `emission` is the material's emission intensity. */
function compare(context: CoreFrameContext, handle: number, m: PBRMaterial, emission: number): void {
  const t = context.host.table(MATERIAL), row = handle & 0x3fffff;
  const base = Array.from(t.baseColor.subarray(row * 4, row * 4 + 4)), emissive = Array.from(t.emissive.subarray(row * 4, row * 4 + 3));
  const blended = m.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHABLEND || m.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHATESTANDBLEND;
  expect(t.surface[row] === MATERIAL_SURFACE_TRANSPARENT).toBe(blended);
  const expected = [
    exact(m.albedoColor.r), exact(m.albedoColor.g), exact(m.albedoColor.b), m.alpha, m.metallic ?? 0, m.roughness ?? 0,
    exact(m.emissiveColor.r, emission), exact(m.emissiveColor.g, emission), exact(m.emissiveColor.b, emission), m.metallicF0Factor,
  ];
  const actual = [...base, t.metallic[row]!, t.roughness[row]!, ...emissive, t.f0Factor[row]!];
  for (let i = 0; i < expected.length; i++) expect(actual[i], `column ${i}`).toBeCloseTo(expected[i]!, 5);
  const albedo = m.albedoTexture as Texture | null;
  if (albedo) expect([t.uvTransform[row * 4], t.uvTransform[row * 4 + 1]]).toEqual([albedo.uScale, albedo.vScale]);
}

const renderer = (values: Record<string, unknown>): MeshRenderer =>
  GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", ...values } as never) as MeshRenderer;

describe("the core's material rows hold what Babylon's material library builds (task D21′)", () => {
  it("for a material asset, its shared script Material's values, a Material instance and a renderer's overrides", async () => {
    files["m/a.material.json"] = material({ color: "#c08040", metalness: 0.3, roughness: 0.6, emission: "#204060", emissionIntensity: 2 });
    files["m/b.material.json"] = material({ color: "#ffffff", emission: "#000000", roughness: 0.4 });
    files["m/c.material.json"] = material({ shader: "physical", specularIntensity: 0.8, color: "#808080" });
    const plain = renderer({ material: "m/a.material.json" });
    const shared = renderer({ material: "m/b.material.json" });
    const instanced = renderer({ material: "m/a.material.json" });
    const overridden = renderer({ material: "m/a.material.json" });
    const physical = renderer({ material: "m/c.material.json" });
    Material.shared("m/b.material.json").setColor("color", Color.from("#40ff4080"));
    Material.shared("m/b.material.json").setColor("emission", Color.from("#ff0000"));
    Material.shared("m/b.material.json").setFloat("metalness", 0.9);
    const instance = instanced.getMaterialInstance(0);
    instance.clearAll();
    instance.setFloat("roughness", 0.15);
    instance.setColor("color", Color.from("#102030"));
    overridden.setMaterialProperty("roughness", 0.05);
    overridden.setMaterialProperty("metalness", 1);
    overridden.setMaterialProperty("color", Color.from("#ff00ff40"));
    const all = [plain, shared, instanced, overridden, physical];
    // (each one's emission intensity: `a`'s is 2, the others' the default)
    const intensities = [2, 1, 2, 2, 1];
    const { context, handles } = await coreRows(all);
    all.forEach((r, i) => {
      const m = lib.meshMaterials(r, materialSlots([])).material;
      expect(m).toBeInstanceOf(PBRMaterial);
      compare(context, handles[i]!, m as PBRMaterial, intensities[i]!);
    });
  });
});
