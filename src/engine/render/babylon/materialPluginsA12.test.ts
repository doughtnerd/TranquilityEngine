// Render core stages, task A12 (wave 3): what each plugin of list A12 gives Babylon, recorded before the plugins moved to
// `slotContribution()` and checked after, unchanged ("the shader text is byte-identical", ADR 0827 §2.4, §6.2).
//
// Per plugin: `getCustomCode` for both stages in both languages (the entries, in order), `getUniforms` and `getSamplers`
// (in both languages), and the shader Babylon composes for a PBR material carrying the plugin alone, in both languages
// (the vertex, fragment and defines text, kept as a SHA-256 and a length). One more case carries every plugin of the list
// that PBR materials take at once, so the order the plugins' code is concatenated in at each shared point is checked too.
//
// The expected values are in `materialPluginsA12.fixture.json`, written by this file from the unmodified sources:
//
//     MYCO_WRITE_FIXTURE=1 npx vitest run src/engine/render/babylon/materialPluginsA12.test.ts
//
// (on a checkout where the plugins still override `getCustomCode`: base `f4393b04d`). A uniform block's empty `fragment` or
// `vertex` text is left out of the record (Babylon ignores it); a plugin that gives its uniforms and samplers as a
// contribution's `uniforms` and `textures` records the same.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { UnregisterAllMaterialPlugins } from "@babylonjs/core/Materials/materialPluginManager.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { nullEngine, shaderText } from "../../tests/pbrShaderSource";
import type { PbrLanguage } from "./pbrInjection";
import { MycoClusterPullPlugin } from "./clusterVertexPull";
import { MycoCookiePlugin } from "./cookieLights";
import { MycoCrowdFillPlugin } from "./crowdVertexPull";
import { MycoGiPlugin } from "./giMaterial";
import { MycoHeightFogPlugin } from "./heightFog";
import { batchedSpriteMaterial, QuadMaskPlugin } from "./layeredQuads";
import { addLightmap, markTerrainLightmapSource, MycoLightmapPlugin, warmLightmapAtlas } from "./lightmapPlugin";
import { Light2DPlugin } from "./lights2DMaterial";
import { MycoLodFadePlugin } from "./lodFade";
import { MycoManyLightsPlugin } from "./manyLightsMaterial";
import { MycoMipBiasPlugin } from "./mipBias";
import { MycoProbeBlendPlugin } from "./probeBlend";
import { MycoProbeVolumePlugin } from "./probeVolumePlugin";
import { MycoShadowBudgetPlugin } from "./shadowBudget";
import { MycoSkinPlugin } from "./skinMaterial";
import type { MycoMaterialPlugin } from "./mycoMaterialPlugin";

const FIXTURE = fileURLToPath(new URL("./materialPluginsA12.fixture.json", import.meta.url));
const WRITE = process.env.MYCO_WRITE_FIXTURE === "1";

type Entries = [string, string][] | null;
interface Given {
  code: { [stage: string]: { [language: string]: Entries } };
  uniforms: { [language: string]: unknown };
  samplers: string[];
}
interface Composed {
  [language: string]: { [part: string]: { sha256: string; length: number } };
}
interface Recorded {
  given?: Given;
  composed: Composed;
}

const LANGUAGES: readonly PbrLanguage[] = ["wgsl", "glsl"];
const shaderLanguage = (l: PbrLanguage) => (l === "wgsl" ? ShaderLanguage.WGSL : ShaderLanguage.GLSL);

function given(plugin: MycoMaterialPlugin): Given {
  const code: Given["code"] = {};
  for (const stage of ["vertex", "fragment"]) {
    code[stage] = {};
    for (const l of LANGUAGES) {
      const entries = plugin.getCustomCode(stage, shaderLanguage(l));
      code[stage]![l] = entries ? Object.entries(entries) : null;
    }
  }
  const uniforms: Given["uniforms"] = {};
  for (const l of LANGUAGES) {
    const u = { ...plugin.getUniforms(shaderLanguage(l)) } as { [k: string]: unknown };
    for (const k of ["vertex", "fragment"]) if (!u[k]) delete u[k];
    uniforms[l] = u;
  }
  const samplers: string[] = [];
  plugin.getSamplers(samplers);
  return { code, uniforms, samplers };
}

const hash = (text: string) => ({ sha256: createHash("sha256").update(text).digest("hex"), length: text.length });

/** A mask texture that is ready at once (the quad mask draws nothing until it is; a NullEngine's textures never are). */
const texture = (_scene: Scene) => ({ isReady: () => true }) as unknown as Texture;

interface Case {
  readonly name: string;
  /** The languages the plugin has code for: all of them unless it says (the cluster and crowd plugins are WGSL only). */
  readonly languages?: readonly PbrLanguage[];
  /** Puts the plugin on a fresh material and returns it with the plugin (none for a case of a whole stack). */
  readonly make: (scene: Scene, language: PbrLanguage) => { material: Material; plugin: MycoMaterialPlugin | null };
}

const pbr = (scene: Scene) => new PBRMaterial("m", scene);
const atlas = warmLightmapAtlas("flat");

const CASES: Case[] = [
  { name: "MycoClusterPull", languages: ["wgsl"], make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoClusterPullPlugin(m) }; } },
  { name: "MycoCookies", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoCookiePlugin(m) }; } },
  { name: "MycoCrowdFill", languages: ["wgsl"], make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoCrowdFillPlugin(m) }; } },
  { name: "MycoGi", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoGiPlugin(m) }; } },
  { name: "MycoHeightFog on PBR", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoHeightFogPlugin(m) }; } },
  { name: "MycoHeightFog on Standard", make: (s) => { const m = new StandardMaterial("m", s); return { material: m, plugin: new MycoHeightFogPlugin(m) }; } },
  { name: "MycoQuadMask", make: (s) => { const m = pbr(s); return { material: m, plugin: new QuadMaskPlugin(m, { texture: texture(s), uv: [1, 0, 0, 0, 1, 0] }) }; } },
  { name: "MycoSpriteUv", make: (s) => { const m = pbr(s); batchedSpriteMaterial(m); return { material: m, plugin: m.pluginManager!.getPlugin("MycoSpriteUv") as MycoMaterialPlugin }; } },
  { name: "MycoLightmap", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoLightmapPlugin(m) }; } },
  {
    name: "MycoLightmap on a terrain",
    make: (s) => {
      const m = pbr(s);
      const mesh = CreateBox("terrain", { size: 1 }, s);
      mesh.material = m;
      markTerrainLightmapSource(mesh, atlas, [1, 1, 0, 0]);
      return { material: m, plugin: m.pluginManager!.getPlugin("MycoLightmap") as MycoMaterialPlugin };
    },
  },
  { name: "MycoLight2D", make: (s) => { const m = pbr(s); return { material: m, plugin: new Light2DPlugin(m, { batch: 0, normal: null, mask: null, greenDown: false }) }; } },
  { name: "MycoLodFade", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoLodFadePlugin(m) }; } },
  { name: "MycoManyLights", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoManyLightsPlugin(m) }; } },
  { name: "MycoMipBias", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoMipBiasPlugin(m) }; } },
  { name: "MycoProbeBlend", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoProbeBlendPlugin(m, { texture: null, weight: 0.5, intensityRatio: 1, box: null }) }; } },
  { name: "MycoProbeVolumes", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoProbeVolumePlugin(m) }; } },
  { name: "MycoShadowBudget", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoShadowBudgetPlugin(m) }; } },
  { name: "MycoSkin", make: (s) => { const m = pbr(s); return { material: m, plugin: new MycoSkinPlugin(m) }; } },
  {
    // Every plugin of the list a PBR material takes in both languages, in one shader: the order of their code at each
    // shared point (the cluster and crowd plugins are WGSL's processor's, and the quad mask and Light2D one-offs of 2D).
    name: "the list's plugins together",
    make: (s) => {
      const m = pbr(s);
      new MycoLightmapPlugin(m);
      new MycoProbeVolumePlugin(m);
      new MycoProbeBlendPlugin(m, { texture: null, weight: 0.5, intensityRatio: 1, box: null });
      new MycoLodFadePlugin(m);
      new MycoHeightFogPlugin(m);
      new MycoCookiePlugin(m);
      new MycoManyLightsPlugin(m);
      new MycoGiPlugin(m);
      new MycoSkinPlugin(m);
      new MycoMipBiasPlugin(m);
      new MycoShadowBudgetPlugin(m);
      batchedSpriteMaterial(m);
      new QuadMaskPlugin(m, { texture: texture(s), uv: [1, 0, 0, 0, 1, 0] });
      new Light2DPlugin(m, { batch: 0, normal: null, mask: null, greenDown: false });
      addLightmap(m);
      return { material: m, plugin: null };
    },
  },
];

async function record(c: Case): Promise<Recorded> {
  const composed: Composed = {};
  let recorded: Given | undefined;
  for (const language of c.languages ?? LANGUAGES) {
    const engine = nullEngine(language);
    UnregisterAllMaterialPlugins();
    const scene = new Scene(engine);
    try {
      const { material, plugin } = c.make(scene, language);
      if (plugin && language === "wgsl") recorded = given(plugin);
      const text = await shaderText(material);
      composed[language] = { vertex: hash(text.vertex), fragment: hash(text.fragment), defines: hash(text.defines) };
    } finally {
      scene.dispose();
      engine.dispose();
    }
  }
  return recorded ? { given: recorded, composed } : { composed };
}

const stored: { [name: string]: Recorded } = WRITE ? {} : JSON.parse(readFileSync(FIXTURE, "utf8"));

describe("list A12's plugins give Babylon what they gave before they moved to contributions (ADR 0827 §6.2)", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const now = await record(c);
      if (WRITE) {
        stored[c.name] = now;
        return;
      }
      expect(stored[c.name], `no recorded values for ${c.name}`).toBeDefined();
      // The code, the uniforms and the samplers, then what Babylon composes from them.
      expect(now.given).toEqual(stored[c.name]!.given);
      expect(now.composed).toEqual(stored[c.name]!.composed);
    }, 60_000);
  }

  it.runIf(WRITE)("writes the fixture", () => {
    writeFileSync(FIXTURE, `${JSON.stringify(stored, null, 1)}\n`);
  });
});
