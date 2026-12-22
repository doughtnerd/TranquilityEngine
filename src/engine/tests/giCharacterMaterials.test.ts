// ADR 0784 §6: dynamic GI in the character materials (hair, skin, eye; ADR 0691). Their diffuse is Babylon's irradiance,
// which the gather replaces (`giMaterial.ts`); their own environment specular, which reads the environment's cube again
// at `finalDiffuse`, reads the gather's specular instead under `MYCO_GI`, in WGSL and GLSL; so does the eye's cornea, Babylon's
// clear coat (`pbrInjection.ts`'s `clearcoatRadiance`).
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_EYE_PARAMS, setEye } from "../render/babylon/eyeMaterial";
import { setGiPlanned, setGiView } from "../render/babylon/giMaterial";
import { setHair } from "../render/babylon/hairMaterial";
import { DEFAULT_SKIN_PARAMS, setSkin } from "../render/babylon/skinMaterial";
import { nullEngine, shaderText, type ShaderText } from "./pbrShaderSource";

/** The material's shader text for a camera the gather lights. */
async function underGi(language: "wgsl" | "glsl", setup: (m: PBRMaterial) => void): Promise<ShaderText> {
  const engine = nullEngine(language);
  const scene = new Scene(engine);
  try {
    const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
    scene.activeCamera = camera;
    const t = () => RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
    setGiPlanned(scene, camera, true);
    setGiView(scene, camera, { diffuse: t(), specular: t() });
    const m = new PBRMaterial("character", scene);
    setup(m);
    return await shaderText(m, CreateBox("box", { size: 1 }, scene));
  } finally {
    scene.dispose();
    engine.dispose();
  }
}

describe("dynamic GI in hair, skin and eye materials (ADR 0784 §6)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: hair's two highlights read the gather's specular instead of sampling the cube`, async () => {
      const text = await underGi(language, (m) => setHair(m, { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] }));
      expect(text.defines).toMatch(/^#define MYCO_GI\b/m);
      expect(text.defines).toMatch(/^#define MYCO_HAIR\b/m);
      const f = text.fragment;
      const block = f.indexOf("#if defined(MYCO_HAIR) && defined(REFLECTION) && defined(ANISOTROPIC)");
      const gi = f.indexOf("#ifdef MYCO_GI", block);
      const read = f.indexOf(language === "wgsl" ? "let hairEnvR: vec3f = reflectionOut.environmentRadiance.rgb;" : "hairEnvR = reflectionOut.environmentRadiance;", gi);
      const cube = f.indexOf("sampleReflectionTexture(convertRoughnessToAverageSlope(mycoHairRough.x)", gi);
      const otherwise = f.indexOf("#else", gi);
      const sum = f.indexOf("finalRadianceScaled = (hairEnvR", gi);
      expect(block).toBeGreaterThan(-1);
      expect(gi).toBeGreaterThan(block);
      expect(read).toBeGreaterThan(gi);
      expect(read).toBeLessThan(otherwise);
      expect(cube).toBeGreaterThan(otherwise);
      expect(f.indexOf("#endif", cube)).toBeLessThan(sum);
      // The gather's radiance is Babylon's, after the GI plugin replaced it and before hair reads it.
      expect(f.indexOf("reflectionOut.environmentRadiance = " + (language === "wgsl" ? "vec4f" : "vec4") + "(" + (language === "wgsl" ? "textureLoad" : "texelFetch") + "(mycoGiSpecular")).toBeLessThan(read);
    });

    it(`${language}: the eye's cornea (Babylon's clear coat) reflects the gather's specular instead of the cube`, async () => {
      const text = await underGi(language, (m) => {
        setSkin(m, { ...DEFAULT_SKIN_PARAMS, scatteringRadius: 1 });
        setEye(m, { ...DEFAULT_EYE_PARAMS, limbalRingColor: [...DEFAULT_EYE_PARAMS.limbalRingColor] });
      });
      expect(text.defines).toMatch(/^#define MYCO_GI\b/m);
      expect(text.defines).toMatch(/^#define CLEARCOAT\b/m);
      const f = text.fragment;
      const coat = f.indexOf(`environmentClearCoatRadiance = ${language === "wgsl" ? "vec4f(textureLoad" : "vec4(texelFetch"}(mycoGiSpecular`);
      expect(coat).toBeGreaterThan(f.lastIndexOf("sampleReflectionTexture(", coat));
      expect(f.lastIndexOf("clearCoatReflectionCoords", coat)).toBeGreaterThan(-1);
      expect(f.indexOf("outParams.finalClearCoatRadianceScaled=", coat)).toBeGreaterThan(coat);
    });

    for (const [name, setup] of [
      ["skin", (m: PBRMaterial) => setSkin(m, { ...DEFAULT_SKIN_PARAMS, scatteringColor: [...DEFAULT_SKIN_PARAMS.scatteringColor] })],
      // As `applyBuiltinSettings` makes an eye: the sclera's skin plugin and the eye plugin.
      [
        "eye",
        (m: PBRMaterial) => {
          setSkin(m, { ...DEFAULT_SKIN_PARAMS, scatteringRadius: 1 });
          setEye(m, { ...DEFAULT_EYE_PARAMS, limbalRingColor: [...DEFAULT_EYE_PARAMS.limbalRingColor] });
        },
      ],
    ] as const) {
      it(`${language}: ${name}'s second specular lobe doesn't sample the cube under the gather`, async () => {
        const text = await underGi(language, setup);
        expect(text.defines).toMatch(/^#define MYCO_GI\b/m);
        const f = text.fragment;
        const second = f.indexOf("sampleReflectionTexture(convertRoughnessToAverageSlope(mycoSkinLobe.x)");
        expect(second).toBeGreaterThan(-1);
        const guard = f.lastIndexOf("#if defined(MYCO_SKIN_DUAL)", second);
        expect(guard).toBeGreaterThan(-1);
        expect(f.slice(guard, f.indexOf("\n", guard))).toBe("#if defined(MYCO_SKIN_DUAL) && defined(REFLECTION) && !defined(MYCO_GI)");
        // Still inside that #if: every #if opened since it is closed again.
        const between = f.slice(guard, second);
        expect((between.match(/^#if/gm) ?? []).length - (between.match(/^#endif/gm) ?? []).length).toBe(1);
      });
    }
  }
});
