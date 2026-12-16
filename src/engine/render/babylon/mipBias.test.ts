// ADR 0780 §1.5: the mip-bias plugin, seen in the PBR fragment shader Babylon compiles with it, in both languages. The
// guard: every material texture read is biased and no lookup is. A Babylon upgrade that renames a read fails here.
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nullEngine, shaderText } from "../../tests/pbrShaderSource";
import { pbr } from "./enginePbr";
import { BIASED_SAMPLERS, MIP_BIAS_UNIFORM, MycoMipBiasPlugin, mipBiasOf, registerMipBias, setMipBias, unregisterMipBias } from "./mipBias";

const noSpace = (s: string): string => s.replace(/\s+/g, "");

/** Lookups that must stay unbiased, by sampler name (as the expanded PBR shader names them). */
const LOOKUPS = ["lightmapSampler", "environmentBrdfSampler", "reflectionSampler", "irradianceSampler", "shadowTexture0", "shadowSampler"];

beforeAll(() => registerMipBias());
afterAll(() => unregisterMipBias());

describe("the mip-bias plugin's shader (guard)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: every material texture read is biased by ${MIP_BIAS_UNIFORM}, and no lookup is`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const m = pbr("biased", scene);
        const raw = (await shaderText(m)).fragment;
        const text = noSpace(raw);
        // Babylon ends each "!"-pattern replacement with a newline; the read's statement must end before it, as a line
        // holding only ";" is dropped on WebGL2 and the next declaration fails to compile ("'albedoOpacityOut' : syntax error").
        expect(raw).not.toMatch(/mycoMipBias\)\s*\n\s*;/);
        // A read inside a call (`perturbNormal(TBN,TEXRD(bumpSampler,…).xyz,…)`) has no statement end in its match: Babylon
        // writes an unmatched group as "undefined", which broke every bump-mapped PBR shader in both languages.
        expect(raw).not.toContain("undefined");
        expect(text).toContain(language === "glsl" ? "perturbNormal(TBN,texture(bumpSampler,vBumpUV+uvOffset,mycoMipBias).xyz" : "perturbNormal(TBN,textureSampleBias(bumpSampler,bumpSamplerSampler,fragmentInputs.vBumpUV+uvOffset,uniforms.mycoMipBias).xyz");
        const plain = language === "glsl" ? /\b(?:TEXRD|texture2D)\((\w+Sampler),/g : /\b(?:TEXRD|textureSample)\((\w+Sampler),/g;
        const biased = language === "glsl" ? /\btexture\((\w+Sampler),[^;()]+,mycoMipBias\)/g : /\btextureSampleBias\((\w+Sampler),\w+,[^;()]+,uniforms\.mycoMipBias\)/g;
        const plainNames = new Set([...text.matchAll(plain)].map((x) => x[1]!));
        const biasedNames = new Set([...text.matchAll(biased)].map((x) => x[1]!));
        // No material sampler is read unbiased anywhere.
        for (const name of BIASED_SAMPLERS) expect(plainNames.has(name), `${name} read unbiased`).toBe(false);
        // The main ones are there, biased (the rest are behind defines the text still holds).
        for (const name of ["albedoSampler", "bumpSampler", "emissiveSampler", "reflectivitySampler", "metallicReflectanceSampler", "microSurfaceSampler", "ambientSampler", "opacitySampler", "detailSampler", "clearCoatSampler", "sheenSampler"])
          expect(biasedNames.has(name), `${name} not biased`).toBe(true);
        // Only material samplers are biased.
        for (const name of biasedNames) expect(BIASED_SAMPLERS).toContain(name);
        // Lookups stay as they were.
        for (const name of LOOKUPS) expect(biasedNames.has(name)).toBe(false);
        expect(text).toMatch(language === "glsl" ? /TEXRD\(lightmapSampler,/ : /TEXRD\(lightmapSampler,lightmapSamplerSampler,/);
        expect(text).toMatch(language === "glsl" ? /texture2D\(environmentBrdfSampler,/ : /textureSample\(environmentBrdfSampler,/);
        // Babylon's parallax loop reads the normal map's height: biased with it.
        expect(text).toContain(language === "glsl" ? "texture(bumpSampler,texCoord+vCurrOffset,mycoMipBias)" : "textureSampleBias(bumpSampler,bumpSamplerSampler,texCoord+vCurrOffset,uniforms.mycoMipBias)");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  it("is on every PBR material made after registering, and not before", async () => {
    unregisterMipBias();
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const before = pbr("before", scene);
      expect(noSpace((await shaderText(before)).fragment)).not.toContain("mycoMipBias");
      registerMipBias();
      const after = pbr("after", scene);
      expect(after.pluginManager?.getPlugin("MycoMipBias")).toBeInstanceOf(MycoMipBiasPlugin);
      expect(noSpace((await shaderText(after)).fragment)).toContain("mycoMipBias");
    } finally {
      scene.dispose();
      engine.dispose();
      registerMipBias();
    }
  });
});

describe("the bias each draw binds", () => {
  it("is its scene's, 0 until set, any value, and per scene", () => {
    const engine = nullEngine("glsl");
    const a = new Scene(engine);
    const b = new Scene(engine);
    try {
      expect(mipBiasOf(a)).toBe(0);
      setMipBias(a, -1.585);
      expect(mipBiasOf(a)).toBe(-1.585);
      expect(mipBiasOf(b)).toBe(0);
      setMipBias(a, Number.NaN);
      expect(mipBiasOf(a)).toBe(0);
      const m = pbr("bound", a);
      const plugin = m.pluginManager!.getPlugin("MycoMipBias") as MycoMipBiasPlugin;
      const written: [string, number][] = [];
      const ubo = { updateFloat: (name: string, v: number) => void written.push([name, v]) } as unknown as UniformBuffer;
      for (const bias of [-2.585, -1, 0, 0.5]) {
        setMipBias(a, bias);
        plugin.hardBindForSubMesh(ubo, a);
      }
      expect(written).toEqual([
        [MIP_BIAS_UNIFORM, -2.585],
        [MIP_BIAS_UNIFORM, -1],
        [MIP_BIAS_UNIFORM, 0],
        [MIP_BIAS_UNIFORM, 0.5],
      ]);
    } finally {
      a.dispose();
      b.dispose();
      engine.dispose();
    }
  });
});
