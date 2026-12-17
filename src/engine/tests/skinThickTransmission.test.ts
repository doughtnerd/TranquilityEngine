// ADR 0785 §5.3: a `thick` diffusion profile's transmission takes its thickness from the lights' shadow maps on WebGPU
// (`MYCO_SSS_THICK`), per light at the `lightShadow` point, for a sun's cascades, a spot light's map and a point light's
// cube; WebGL2 and thin profiles keep the thickness map's. Reads the shader text Babylon compiles (ADR 0225).
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import "../render/babylon/contactShadowMaterial";
import { DEFAULT_SKIN_PARAMS, setSkin } from "../render/babylon/skinMaterial";
import { diffusionProfileOf } from "../render/subsurface";
import { builtinDiffusionProfile, FOLIAGE_DIFFUSION_PROFILE, WAX_DIFFUSION_PROFILE } from "../scene/diffusionProfile";
import { nullEngine, shaderText, type ShaderText } from "./pbrShaderSource";

const wax = diffusionProfileOf(builtinDiffusionProfile(WAX_DIFFUSION_PROFILE)!); // thick
const foliage = diffusionProfileOf(builtinDiffusionProfile(FOLIAGE_DIFFUSION_PROFILE)!); // thin

/**
 * A skin box with `profile`, lit by a sun (light 0), a spot (1) and a point light (2), each with a shadow map. The text's
 * `#if` blocks are unevaluated, so every light's statement holds every kind of map's branch (cascades among them: a
 * NullEngine can't make a cascaded generator); the defines say which one compiles (a NullEngine has no depth textures either, so its 2D maps fall back from PCF to
 * Poisson, which the statement leaves to the thickness map; the engine's are PCF or PCSS, `shadowPasses.ts`).
 */
async function lit(language: "wgsl" | "glsl", profile = wax): Promise<ShaderText> {
  const engine = nullEngine(language);
  // WebGPU always has uniform buffers (the statement reads `light{X}.…`, as Babylon's own light loop does there).
  if (language === "wgsl") Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
  const scene = new Scene(engine);
  try {
    const box = CreateBox("box", { size: 1 }, scene);
    box.receiveShadows = true;
    const sun = new DirectionalLight("sun", new Vector3(0, -1, 0.3), scene);
    const generators = [new ShadowGenerator(256, sun)];
    const spot = new SpotLight("spot", new Vector3(0, 3, 0), new Vector3(0, -1, 0), 1, 2, scene);
    generators.push(new ShadowGenerator(256, spot));
    for (const g of generators) g.usePercentageCloserFiltering = true;
    const point = new PointLight("point", new Vector3(2, 1, 0), scene);
    generators.push(new ShadowGenerator(256, point));
    generators[2]!.usePoissonSampling = true;
    for (const g of generators) g.addShadowCaster(box);
    const m = new PBRMaterial("skin", scene);
    setSkin(m, { ...DEFAULT_SKIN_PARAMS, translucency: 0.6, profile });
    return await shaderText(m, box);
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

const defined = (t: ShaderText, name: string): boolean => new RegExp(`^#define ${name}\\b`, "m").test(t.defines);

describe("skin's thick transmission from shadow maps (ADR 0785 §5.3)", () => {
  it("wgsl: each light reads its own map, between its shadow and Babylon's shadowed transmission", async () => {
    const t = await lit("wgsl");
    expect(defined(t, "MYCO_SSS_THICK")).toBe(true);
    expect(defined(t, "SS_TRANSLUCENCY")).toBe(true);
    for (const kind of ["SHADOW0", "SHADOW1", "SHADOW2", "SHADOWCUBE2"]) expect(defined(t, kind)).toBe(true);
    const f = t.fragment;
    expect(f).toMatch(/fn mycoThickPerspective\(/);
    // One statement per light, once its `shadow` is computed, before Babylon adds it to the totals and multiplies the
    // thin transmission by it.
    const choose = "let mycoThickness = mycoThickChoose(mycoThickMap, uniforms.vThicknessParam.x);";
    const at = [...f.matchAll(new RegExp(choose.replace(/[.()]/g, "\\$&"), "g"))].map((m) => m.index!);
    expect(at.length).toBe(4); // Babylon's loop text runs to the material's `maxSimultaneousLights`, 4
    at.forEach((mine, x) => {
      const computed = f.lastIndexOf(`light${x}.shadowsInfo.x`, mine);
      const totals = f.indexOf("aggShadow+=shadow;", mine);
      const babylons = f.indexOf("diffuseTransmissionBase+=info.diffuseTransmission*shadow;", mine);
      expect(computed).toBeGreaterThan(at[x - 1] ?? -1);
      expect(totals).toBeGreaterThan(mine);
      expect(babylons).toBeGreaterThan(totals);
      expect(babylons).toBeLessThan(at[x + 1] ?? f.length);
    });
    // A sun's cascade (the one Babylon chose) or plain map, the spot's perspective map, the point light's distance metric.
    expect(f).toContain("textureLoad(shadowTexture0, vec2i(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), index0, 0)");
    expect(f).toContain("mycoThickOrtho(mycoThickClip.z / mycoThickClip.w, mycoThickDepth, 1.0 / mycoThickGrad)");
    expect(f).toContain("mycoThickPerspective(uniforms.lightMatrix1 * vec4f(light1.vLightData.xyz, 1.0), mycoThickClip, mycoThickDepth, distance(fragmentInputs.vPositionW, light1.vLightData.xyz))");
    expect(f).toContain("mycoThickDistance(mycoThickAway, mycoThickValue, light2.depthValues)");
  });

  it("wgsl: a thin profile keeps the thickness map's", async () => {
    const t = await lit("wgsl", foliage);
    expect(defined(t, "SS_TRANSLUCENCY")).toBe(true);
    expect(defined(t, "MYCO_SSS_THICK")).toBe(false);
  });

  it("glsl: WebGL2 keeps the thickness map's (no shadow-map thickness code at all)", async () => {
    const t = await lit("glsl");
    expect(defined(t, "MYCO_SSS_THICK")).toBe(false);
    expect(t.fragment).not.toContain("mycoThick");
  });
});
