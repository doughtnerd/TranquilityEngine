// ADR 0827 §6.2 (render core stages, task A14): what each material plugin of list A14 hands Babylon, recorded before the
// plugins' shader code moved into `SlotContribution`s and checked, unchanged, after it: for both stages and both
// languages the entries of `getCustomCode` (keys in order, text byte for byte), `getUniforms`, `getSamplers`,
// `isCompatible`, for every state of a plugin its callers use; and, per language, a hash of the vertex and fragment shader
// text Babylon composes when the plugins share one material (their order at a shared injection point included).
//
// The expected text is in `materialPluginCode/`, one file a plugin state and language. It was written from the
// unmodified plugins (commit "A14: record what the plugins hand Babylon"); to write it again, delete the folder and run
// `npx vitest run src/engine/render/babylon/materialPluginCode.test.ts`: Vitest writes the files that are missing
// (`-u` rewrites every file, so only use it on a source you mean to record).
//
// `getUniforms` is recorded without the empty `vertex`/`fragment` declarations a plugin may give (Babylon adds a
// declaration only when it is not empty), and an absent entry list as `{}` (Babylon reads `customCodes[p]?.[point]`).
import { createHash } from "node:crypto";
import { UnregisterAllMaterialPlugins } from "@babylonjs/core/Materials/materialPluginManager.js";
import type { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import type { ModelImpostor } from "../../scene/lod/types";
import { compileShaderGraph, type CompiledShaderGraph } from "../shaderGraph/compile";
import { compileShaderAsset } from "../shaderGraph/shaderAsset";
import { defaultShaderGraph, type GraphNode, type ShaderGraph, type ShaderGraphTarget } from "../../scene/shaderGraph";
import { parseShaderAsset } from "../../scene/shaderAsset";
import { graphPlugins } from "../../tests/graphPluginCode";
import { nullEngine, shaderText } from "../../tests/pbrShaderSource";
import { MycoAmbientOcclusionPlugin } from "./ambientOcclusionMaterial";
import { MycoContactShadowPlugin } from "./contactShadowMaterial";
import { MycoCutoutPlugin } from "./cutout";
import { MycoEyePlugin } from "./eyeMaterial";
import { MycoGeometryFlagsPlugin } from "./geometryFlags";
import { MycoHairPlugin } from "./hairMaterial";
import { MycoImpostorPlugin } from "./impostorMaterial";
import { MycoPlanarReceiverPlugin } from "./planarReceiver";
import { MycoRefractionPlugin } from "./refraction";
import { MycoRibbonPlugin } from "./ribbonPlugin";
import { MycoSoftParticlePlugin } from "./softParticles";

const LANGUAGES = [
  { name: "wgsl", language: ShaderLanguage.WGSL },
  { name: "glsl", language: ShaderLanguage.GLSL },
] as const;

type LanguageName = (typeof LANGUAGES)[number]["name"];

/** What `plugin` hands Babylon in `language`, as text. */
function handed(plugin: MaterialPluginBase, language: ShaderLanguage): string {
  const out: string[] = [`compatible: ${plugin.isCompatible(language)}`];
  for (const stage of ["vertex", "fragment"]) {
    out.push(`=== ${stage}`);
    for (const [key, text] of Object.entries(plugin.getCustomCode(stage, language) ?? {})) out.push(`--- ${JSON.stringify(key)}`, text, "--- end");
  }
  const uniforms = { ...plugin.getUniforms(language) } as Record<string, unknown>;
  for (const k of ["vertex", "fragment"]) if (uniforms[k] === "") delete uniforms[k];
  out.push("=== uniforms", JSON.stringify(uniforms, null, 1));
  const samplers: string[] = [];
  plugin.getSamplers(samplers);
  out.push("=== samplers", JSON.stringify(samplers));
  return out.join("\n") + "\n";
}

const impostor = { center: [0, 1, 0], radius: 2, frames: 8, resolution: 1024, layout: "hemisphere" } as unknown as ModelImpostor;

interface Case {
  readonly name: string;
  readonly make: (material: PBRMaterial, scene: Scene) => MaterialPluginBase;
}

/** The plugins of list A14 whose constructor takes a material, in each state its callers use. */
const CASES: Case[] = [
  { name: "ambientOcclusion", make: (m) => new MycoAmbientOcclusionPlugin(m) },
  { name: "contactShadow", make: (m) => new MycoContactShadowPlugin(m) },
  { name: "cutout", make: (m) => new MycoCutoutPlugin(m) },
  {
    name: "cutout-clip",
    make: (m) => {
      const p = new MycoCutoutPlugin(m);
      p.test = "clip";
      return p;
    },
  },
  {
    // The material is hair: the cut-out names its points and gives them no code (hair tests alpha itself).
    name: "cutout-on-hair",
    make: (m) => {
      new MycoHairPlugin(m);
      return new MycoCutoutPlugin(m);
    },
  },
  { name: "eye", make: (m) => new MycoEyePlugin(m) },
  { name: "geometryFlags", make: (m) => new MycoGeometryFlagsPlugin(m) },
  { name: "hair", make: (m) => new MycoHairPlugin(m) },
  {
    // A material that stopped being hair: its points stay named, with no code.
    name: "hair-off",
    make: (m) => {
      const p = new MycoHairPlugin(m);
      p.hair = false;
      return p;
    },
  },
  { name: "impostor", make: (m, scene) => new MycoImpostorPlugin(m, impostor, new BaseTexture(scene), new BaseTexture(scene)) },
  { name: "planarReceiver", make: (m) => new MycoPlanarReceiverPlugin(m) },
  { name: "refraction-thick", make: (m) => new MycoRefractionPlugin(m, true) },
  { name: "refraction-graph", make: (m) => new MycoRefractionPlugin(m, false) },
  { name: "ribbon", make: (m) => new MycoRibbonPlugin(m) },
  { name: "softParticles-pbr", make: (m) => new MycoSoftParticlePlugin(m, 0.5, { map: () => null }) },
];

/** Runs `body` on a fresh engine of `language` with Babylon's registered plugins dropped (each material carries its own only). */
async function onEngine<T>(language: LanguageName, body: (scene: Scene) => Promise<T> | T): Promise<T> {
  const engine = nullEngine(language);
  UnregisterAllMaterialPlugins();
  const scene = new Scene(engine);
  try {
    return await body(scene);
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

describe("what the plugins of list A14 hand Babylon (ADR 0827 §6.2)", () => {
  for (const c of CASES) {
    for (const l of LANGUAGES) {
      it(`${c.name}, ${l.name}`, async () => {
        const text = await onEngine(l.name, (scene) => handed(c.make(new PBRMaterial("m", scene), scene), l.language));
        await expect(text).toMatchFileSnapshot(`./materialPluginCode/${c.name}.${l.name}.txt`);
      });
    }
  }
});

// --- Shader graphs (`graphMaterial.ts`): the plugin `createGraphMaterial` makes, from graphs the compiler makes -------------

const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });

/** A graph of `target` with the output node's inline values `inputs`, and `nodes` wired by `edges` (`from`, `to` port ids). */
function graph(target: ShaderGraphTarget, inputs: Record<string, unknown> = {}, nodes: GraphNode[] = [], edges: [string, string][] = [], extra: Partial<ShaderGraph> = {}): ShaderGraph {
  const g: ShaderGraph = { ...defaultShaderGraph(), target, ...extra };
  g.nodes = [{ id: "output", type: "output", position: [0, 0], inputs: { ...(g.nodes.find((n) => n.type === "output")?.inputs ?? {}), ...inputs } as GraphNode["inputs"] }, ...nodes];
  g.edges = edges.map(([from, to]) => ({ from, to }));
  return g;
}

const UV = node("uv", "uv");
const TINT = node("tint", "color", { inputs: { color: [1, 0.5, 0.25, 1] } });
const AMOUNT = node("amount", "float", { inputs: { x: 0.4 } });
const OFFSET = node("offset", "vector3", { inputs: { x: 0, y: 0.5, z: 0 } });

const GRAPHS: { name: string; compiled: () => CompiledShaderGraph }[] = [
  { name: "lit", compiled: () => compileShaderGraph(graph("lit")) },
  { name: "lit-clip-normal", compiled: () => compileShaderGraph(graph("lit", { alphaClip: 0.4 }, [TINT, AMOUNT], [["tint.out", "output.baseColor"], ["tint.out", "output.emission"], ["amount.out", "output.alpha"], ["amount.out", "output.roughness"], ["amount.out", "output.metalness"]])) },
  { name: "lit-offset", compiled: () => compileShaderGraph(graph("lit", {}, [UV, OFFSET, TINT], [["offset.out", "output.vertexOffset"], ["tint.out", "output.baseColor"]])) },
  { name: "unlit", compiled: () => compileShaderGraph(graph("unlit", {}, [TINT], [["tint.out", "output.baseColor"]])) },
  { name: "physical", compiled: () => compileShaderGraph(graph("physical", { clearcoat: 0.5, clearcoatRoughness: 0.2, ior: 1.2, transmission: 0.3 }, [TINT, AMOUNT], [["tint.out", "output.baseColor"], ["amount.out", "output.sheenRoughness"], ["amount.out", "output.iridescence"], ["amount.out", "output.anisotropy"]])) },
  { name: "hair", compiled: () => compileShaderGraph(graph("hair", {}, [AMOUNT], [["amount.out", "output.hairShift"]])) },
  { name: "skin", compiled: () => compileShaderGraph(graph("skin", {}, [TINT, AMOUNT], [["tint.out", "output.scatteringColor"], ["amount.out", "output.translucency"]])) },
  { name: "eye", compiled: () => compileShaderGraph(graph("eye", {}, [UV, AMOUNT], [["uv.out", "output.eyeIrisUv"], ["amount.out", "output.irisDepth"]])) },
  { name: "subsurface", compiled: () => compileShaderGraph(graph("subsurface", {}, [AMOUNT], [["amount.out", "output.subsurfaceMask"], ["amount.out", "output.skinThickness"]])) },
  { name: "decal", compiled: () => compileShaderGraph(graph("decal", { baseColorOpacity: 0.5 }, [AMOUNT], [["amount.out", "output.decalAo"]])) },
  { name: "refraction", compiled: () => compileShaderGraph(graph("physical", {}, [OFFSET], [["offset.out", "output.refraction"]])) },
  { name: "sprite-lit", compiled: () => compileShaderGraph(graph("sprite-lit", {}, [TINT, AMOUNT], [["tint.out", "output.baseColor"], ["amount.out", "output.alpha"], ["amount.out", "output.alphaClip"]])) },
];

const SHADER_WGSL = `fn vertexOffset(v: MycoVertex) -> vec3f { return v.normal * 0.1 * sin(v.time); }
fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {
  (*out).baseColor = uniforms.Tint.rgb;
#ifdef KW_RIM
  (*out).emission = vec3f(pow(1.0 - max(dot(s.normal, s.viewDir), 0.0), uniforms.Rim));
#endif
}`;

const SHADER_GLSL = `vec3 vertexOffset(MycoVertex v) { return v.normal * 0.1 * sin(v.time); }
void surface(MycoSurfaceInput s, inout MycoSurface o) {
  o.baseColor = Tint.rgb * texture(Albedo, s.uv).rgb;
  o.normal = vec3(0.0, 0.0, 1.0);
#ifdef KW_RIM
  o.emission = vec3(pow(1.0 - max(dot(s.normal, s.viewDir), 0.0), Rim));
#endif
}`;

const SHADER = parseShaderAsset({
  format: "myco.shader@1",
  properties: [
    { name: "Tint", type: "color", value: "#ff8800" },
    { name: "Rim", type: "float", value: 2 },
    { name: "Albedo", type: "texture", value: "" },
  ],
  keywords: [{ name: "RIM" }],
  wgsl: "asset:shaders/rim.wgsl",
  glsl: { code: SHADER_GLSL },
}).shader;

/** Shader assets, which carry GLSL too. */
const ASSETS: { name: string; compiled: () => CompiledShaderGraph }[] = [
  { name: "asset", compiled: () => compileShaderAsset(SHADER, { wgsl: SHADER_WGSL, glsl: SHADER_GLSL }, ["shaders/rim.wgsl"]) },
  { name: "asset-cutout", compiled: () => compileShaderAsset({ ...SHADER, surface: "cutout", alphaClip: 0.3 }, { wgsl: SHADER_WGSL, glsl: SHADER_GLSL }, ["shaders/rim.wgsl"]) },
  { name: "asset-wgsl-only", compiled: () => compileShaderAsset(SHADER, { wgsl: SHADER_WGSL }, ["shaders/rim.wgsl"]) },
];

describe("what a shader graph's plugin hands Babylon (ADR 0827 §6.2)", () => {
  for (const g of [...GRAPHS, ...ASSETS]) {
    for (const l of LANGUAGES) {
      it(`${g.name}, ${l.name}`, async () => {
        const { main, shadow } = graphPlugins(g.compiled(), l.language);
        const parts = [`main: ${main ? "yes" : "none"}`, main ? handed(main, l.language) : "", `shadow: ${shadow ? "yes" : "none"}`, shadow ? handed(shadow, l.language) : ""];
        await expect(parts.join("\n")).toMatchFileSnapshot(`./materialPluginCode/graph-${g.name}.${l.name}.txt`);
      });
    }
  }
});

// --- Plugins sharing one material -----------------------------------------------------------------------------------

const sha = (text: string): string => `${createHash("sha256").update(text).digest("hex")} ${text.length}`;

describe("the shader Babylon composes from the plugins of list A14 on one material (ADR 0827 §6.2)", () => {
  for (const l of LANGUAGES) {
    it(`lit plugins together, ${l.name}`, async () => {
      const text = await onEngine(l.name, async (scene) => {
        const m = new PBRMaterial("together", scene);
        // The order the engine makes them in matters at a shared point; each one's own priority sorts them.
        new MycoAmbientOcclusionPlugin(m);
        new MycoContactShadowPlugin(m);
        new MycoPlanarReceiverPlugin(m);
        new MycoRefractionPlugin(m, true);
        new MycoGeometryFlagsPlugin(m);
        new MycoHairPlugin(m);
        new MycoCutoutPlugin(m);
        new MycoEyePlugin(m);
        new MycoRibbonPlugin(m);
        new MycoSoftParticlePlugin(m, 0.5, { map: () => null });
        const s = await shaderText(m);
        return `vertex ${sha(s.vertex)}\nfragment ${sha(s.fragment)}\ndefines ${sha(s.defines)}\n`;
      });
      await expect(text).toMatchFileSnapshot(`./materialPluginCode/together.${l.name}.txt`);
    });
  }
});
