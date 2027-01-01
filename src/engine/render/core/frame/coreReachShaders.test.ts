// Task FX14: every material with code of its own on the core frame (shader graphs, hair, skin, eye, a plugin's code), in
// every pass that draws it, and every tone curve the present pass has, from a real World on the null device (what it
// checks and what not: `coreReach.testSupport.ts`). Each case makes its pipelines and layouts, draws, and is
// refused nothing. What the materials' rows hold is `graphShaders.test.ts`' and `hairSkinEye.test.ts`'.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Camera } from "../../camera";
import { PostProcessing } from "../../components";
import { GameObject } from "../../../index";
import { loadModel } from "../../../scene/models";
import { TONE_CURVE_ACES, TONE_CURVE_AGX, TONE_CURVE_NEUTRAL, TONE_CURVE_NONE, VIEW } from "../abi";
import { BOTH_WAYS, CASTER, castersOf, CoreReach, everyOf, graph, image, material, quad, renderer, SCENE, waves } from "./coreReach.testSupport";
import { registerMaterialFeatures, type PluginColumns } from "./materialResolvers";

const reach = { now: null as CoreReach | null };
const removers: (() => void)[] = [];
afterEach(() => {
  reach.now?.end();
  reach.now = null;
  for (const remove of removers.splice(0)) remove();
});

async function files(): Promise<Record<string, unknown>> {
  return {
    "a.png": await image(),
    "plain.gltf": quad(),
    "full.gltf": quad(["tangents", "uv2", "colours"]),
    "g/plain.shadergraph.json": graph([], []),
    "g/waves.shadergraph.json": waves(false),
    "g/clipped.shadergraph.json": waves(true),
    "g/keyed.shadergraph.json": graph([{ id: "wet", type: "keyword", position: [0, 0], settings: { keyword: "WET" } }],["wet.out>output.metalness"], { keywords: [{ name: "WET" }] }),
    ...Object.fromEntries(["plain", "waves", "clipped"].map((name) => [`${name}.material.json`, material({ shader: `g/${name}.shadergraph.json` })])),
    "keyed.material.json": material({ shader: "g/keyed.shadergraph.json", keywords: { WET: true } }),
    "hair.material.json": material({ shader: "hair", texture: "a.png", alphaMode: "cutout", flowMap: "a.png", doubleSided: true }),
    "hair-bare.material.json": material({ shader: "hair" }),
    "skin.material.json": material({ shader: "skin", texture: "a.png", normalMap: "a.png", curvatureMap: "a.png", specularMap: "a.png", thicknessMap: "a.png", translucency: 0.5 }),
    "skin-bare.material.json": material({ shader: "skin" }),
    "eye.material.json": material({ shader: "eye", irisTexture: "a.png", scleraTexture: "a.png" }),
    "eye-bare.material.json": material({ shader: "eye" }),
  };
}

describe("a material with code of its own, in every pass that draws it, refused nothing", () => {
  for (const tier of ["High", "Medium", "Paged"]) { // (hair's cutout is hashed on a tier with TAA, High, and not on Medium)
    for (const mesh of ["plain.gltf", "full.gltf"]) {
      for (const name of ["plain", "waves", "clipped", "keyed", "hair", "hair-bare", "skin", "skin-bare", "eye", "eye-bare"]) {
        it(`${name} on ${mesh} (${tier})`, async () => {
          const r = (reach.now = new CoreReach());
          await r.start(tier, await files(), async () => {
            await loadModel(mesh);
            renderer(mesh, { material: `${name}.material.json` });
          });
          expect(r.refused()).toEqual([]);
          expect(r.reached()).toEqual(everyOf(tier));
          if (name === "hair" || name === "clipped") {
            expect(r.drewWith("geometry", SCENE.CUTOUT)).toBe(true);
            for (const pass of castersOf(tier)) expect(r.drewWith(pass, CASTER.CUTOUT), pass).toBe(true);
          }
        });
      }
    }
  }

  for (const tier of BOTH_WAYS) for (const mesh of ["plain.gltf", "full.gltf"]) {
    it(`a plugin's code in the surface and the vertices of ${mesh} (${tier})`, async () => {
      const code = (owner: string, slot: "vertex.position" | "albedoBlock", wgsl: string): void => {
        removers.push(registerMaterialFeatures({ name: owner, plugin: { owner, slots: [{ slot, wgsl }] }, claims: (source) => source.kind === "surface" }));
      };
      code("tinted", "albedoBlock", "surface.albedo *= 0.5;");
      code("swaying", "vertex.position", "vertex.pos_local.x += 0.125;");
      const r = (reach.now = new CoreReach());
      await r.start(tier, await files(), async () => {
        await loadModel(mesh);
        renderer(mesh);
      });
      expect(r.refused()).toEqual([]);
      expect(r.reached()).toEqual(everyOf(tier));
    });
  }

  // one block holds the material's own values and the plugin's (binding 9), in the fragments and the vertices alike
  for (const tier of BOTH_WAYS) for (const name of ["waves", "clipped", "hair", "skin", "eye"]) {
    it(`${name} with a plugin that has values and a texture of its own (${tier})`, async () => {
      const slots = [{ slot: "albedoBlock", wgsl: "surface.albedo *= plugin.gust.level;" }, { slot: "vertex.position", wgsl: "vertex.pos_local.x += plugin.gust.level;" }] as const;
      const write = vi.fn((_source: unknown, out: PluginColumns): void => void out.set("level", 0.5));
      removers.push(registerMaterialFeatures({ name: "gust", plugin: { owner: "gust", slots, uniforms: [{ name: "level", type: "f32" }], textures: name === "eye" ? [{ name: "film", dim: "2d" }] : [] }, claims: () => true, write }));
      const r = (reach.now = new CoreReach());
      await r.start(tier, await files(), async () => {
        await loadModel("full.gltf");
        renderer("full.gltf", { material: `${name}.material.json` });
      });
      expect(r.refused()).toEqual([]);
      expect(r.reached()).toEqual(everyOf(tier));
      expect(write).toHaveBeenCalled();
    });
  }

  // a shader asset whose own names meet the composer's: drawn where it can be, else refused where it is placed, before
  // any pipeline is asked for
  for (const tier of BOTH_WAYS) for (const [what, code, said] of [
    ["parameters and locals named `uniforms` and `plugin`", "fn gain(uniforms: f32) -> f32 {\n  let plugin = uniforms;\n  return plugin * 2.0;\n}\nfn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).roughness = gain(uniforms.Gain);\n}", []],
    ["a `uniforms` of its own at module scope", "struct P { Gain: f32 }\nvar<private> uniforms: P;\nfn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).roughness = uniforms.Gain;\n}", [expect.stringMatching(/own\.shader\.json.*declares "uniforms" at module scope/)]],
  ] as const) {
    it(`a shader asset with ${what} (${tier})`, async () => {
      const r = (reach.now = new CoreReach());
      const asset = `${tier}-own.shader.json`; // (a file's fault is said once)
      const own = { format: "myco.shader@1", target: "lit", properties: [{ name: "Gain", type: "float", value: 0.5 }], wgsl: { code } };
      await r.start(tier, { ...(await files()), [asset]: own, "own.material.json": material({ shader: asset }) }, async () => {
        await loadModel("full.gltf");
        renderer("full.gltf", { material: "own.material.json" });
      });
      expect(r.reached()).toEqual(everyOf(tier));
      expect(r.refused()).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls.map((call) => String(call[0])).filter((line) => line.includes(asset))).toEqual(said);
    });
  }

  // the engine's own shaders keep their values under these names: the plugin is left off by name, and the material draws
  for (const tier of BOTH_WAYS) for (const [name, owner] of [["eye", "eye"], ["waves", "myco_graph"], ["waves", "myco-graph"], ["hair", "hair"]] as const) {
    it(`${name} with a plugin that has the engine's name "${owner}" (${tier})`, async () => {
      const slots = [{ slot: "albedoBlock", wgsl: `surface.albedo *= plugin.${owner.replace("-", "_")}.level;` }] as const;
      const write = vi.fn();
      removers.push(registerMaterialFeatures({ name: "own", plugin: { owner, slots, uniforms: [{ name: "level", type: "f32" }] }, claims: () => true, write }));
      const r = (reach.now = new CoreReach());
      await r.start(tier, await files(), async () => {
        await loadModel("full.gltf");
        renderer("full.gltf", { material: `${name}.material.json` });
      });
      expect(r.reached()).toEqual(everyOf(tier));
      expect(r.refused()).toEqual([expect.stringMatching(new RegExp(`contribution "${owner}" is not registered with the render core: .*the engine's own shaders`))]);
      expect(write).not.toHaveBeenCalled();
    });
  }
});

describe("every tone curve, refused nothing", () => {
  for (const [toneMapping, curve] of [["none", TONE_CURVE_NONE], ["aces", TONE_CURVE_ACES], ["agx", TONE_CURVE_AGX], ["neutral", TONE_CURVE_NEUTRAL]] as const) {
    it(toneMapping, async () => {
      const r = (reach.now = new CoreReach());
      await r.start("High", {}, () => {
        const camera = GameObject.findObjectsOfType(Camera)[0]!;
        camera.node.addBehavior(PostProcessing, { toneMapping } as never);
        renderer("builtin:cube");
      });
      expect(r.refused()).toEqual([]);
      expect(r.host.table(VIEW).toneCurve[0]).toBe(curve);
      expect(r.reached()).toEqual(everyOf("High"));
    });
  }
});
