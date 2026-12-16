// ADR 0691 §2: the skin shader on Babylon's PBR material. Reads the shader text Babylon compiles for a skin material
// (ADR 0225) in both languages, with the subsurface pass (the diffuse target written after Babylon's irradiance, the
// profile id from the scene's table) and without it (pre-integrated lights); the dual-lobe specular as JavaScript from
// the KSL the plugin compiles; the scene's profile table and when the renderer's frame gets the subsurface pass; and
// the material settings and copies that carry skin.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { Graphics } from "../render/Graphics";
import { applyBuiltinSettings, builtinTextureSlots } from "../render/babylon/builtinMaterials";
import { cloneMaterial } from "../render/babylon/materialClone";
import { applyBuiltinOverrides } from "../render/babylon/materialOverrides";
import { DEFAULT_SKIN_PARAMS, setSkin, setSkinCurvatureMap, setSkinSpecularMap, skinPlugin, subsurfaceScene, subsurfaceFrame, type SkinParams } from "../render/babylon/skinMaterial";
import { SUBSURFACE_DEFINE } from "../render/babylon/subsurfaceOutput";
import { SKIN_SHADING } from "../render/skinShading";
import { defaultMaterialSettings } from "../scene/material";
import { nullEngine, shaderText } from "./pbrShaderSource";

const PARAMS: SkinParams = { ...DEFAULT_SKIN_PARAMS, scatteringColor: [...DEFAULT_SKIN_PARAMS.scatteringColor] };
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;
const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);

afterEach(() => Graphics._apply("High"));

/** A texture a NullEngine counts as loaded (it never uploads one). */
function readyTexture(scene: Scene): RawTexture {
  const t = RawTexture.CreateRGBATexture(new Uint8Array([200, 128, 128, 255]), 1, 1, scene);
  t.getInternalTexture()!.isReady = true;
  return t;
}

for (const language of ["wgsl", "glsl"] as const) {
  describe(`skin materials (ADR 0691 §2), ${language}`, () => {
    /**
     * The shader text of a skin material (`setup`), drawn as the opaque render pass draws it with the subsurface pass
     * (`diffusePass`: a geometry-rendering configuration with the image at 0 and the diffuse target at 1) or plainly.
     */
    async function skinText(setup: (m: PBRMaterial, scene: Scene) => void = (m) => setSkin(m, PARAMS), diffusePass = false) {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      const id = engine.createRenderPassId("skin test");
      if (diffusePass) {
        const configuration = MaterialHelperGeometryRendering.CreateConfiguration(id);
        configuration.defines["PREPASS_COLOR_INDEX"] = 0;
        configuration.defines["PREPASS_IRRADIANCE_INDEX"] = 1;
        MaterialHelperGeometryRendering._PrepareConfiguration(id, [0, 1], [0]);
      }
      const previous = engine.currentRenderPassId;
      engine.currentRenderPassId = id;
      try {
        const m = new PBRMaterial("skin", scene);
        setup(m, scene);
        return await shaderText(m);
      } finally {
        engine.currentRenderPassId = previous;
        if (diffusePass) MaterialHelperGeometryRendering.DeleteConfiguration(id);
        scene.dispose();
        engine.dispose();
      }
    }

    const wgsl = language === "wgsl";

    it("with the subsurface pass, writes the diffuse light before albedo and the profile id after Babylon's irradiance", async () => {
      Graphics._apply("High");
      const text = await skinText(undefined, true);
      for (const name of ["PREPASS", "MYCO_SKIN", SUBSURFACE_DEFINE]) expect(defined(text.defines, name)).toBe(true);
      expect(defined(text.defines, "MYCO_SKIN_PREINTEGRATED")).toBe(false);
      expect(text.defines).toContain("#define PREPASS_IRRADIANCE_INDEX 1");
      const babylon = wgsl ? text.fragment.search(/fragData\[PREPASS_IRRADIANCE_INDEX\]\s*=\s*vec4f\(irradiance/) : text.fragment.search(/WRITE_GEOMETRY_FRAGMENT_OUTPUT\(PREPASS_IRRADIANCE_INDEX,vec4\(irradiance/);
      const skin = wgsl
        ? text.fragment.indexOf("#if PREPASS_IRRADIANCE_INDEX==1\nfragmentOutputs.fragData1 = vec4f((irradiance / max(surfaceAlbedo, vec3f(0.0001))), 2.0 + (uniforms.mycoSkinScatter.w));")
        : text.fragment.indexOf("WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4((irradiance / max(surfaceAlbedo, vec3(0.0001))), 2.0 + (mycoSkinScatter.w)));");
      expect(babylon).toBeGreaterThan(0);
      expect(skin).toBeGreaterThan(babylon);
      if (wgsl) expect(skin).toBeGreaterThan(text.fragment.lastIndexOf("fragmentOutputs.fragData1=fragData[1]"));
    });

    it("puts the second specular lobe in every light of both loops, and the specular map in F0's factor", async () => {
      const plain = await skinText(() => undefined);
      const skin = await skinText();
      expect(plain.fragment).not.toContain("mycoSkin");
      const lights = count(skin.fragment, /aggShadow\s*\+=\s*shadow\s*;/g);
      expect(lights).toBe(4);
      const clustered = wgsl ? lights : 1;
      expect(count(skin.fragment, /info\.specular = info\.specular \* mycoSkinLobeFactor\(max\(dot\(N, preInfo\.H\), 0\.0\), preInfo\.NdotL, preInfo\.NdotV, preInfo\.roughness, mycoSkinLobe\.x, mycoSkinLobe\.y\);/g)).toBe(lights + clustered);
      expect(count(skin.fragment, wgsl ? /fn mycoSkinLobeFactor\(/g : /float mycoSkinLobeFactor\(/g)).toBe(1);
      const factors = wgsl
        ? "var metallicReflectanceFactors: vec4f = vec4f(uniforms.vMetallicReflectanceFactors.rgb, uniforms.vMetallicReflectanceFactors.a * mycoSkinSpec);"
        : "vec4 metallicReflectanceFactors = vec4(vMetallicReflectanceFactors.rgb, vMetallicReflectanceFactors.a * mycoSkinSpec);";
      expect(skin.fragment).toContain(factors);
      expect(skin.fragment.indexOf("mycoSkinSpec = 1.0;")).toBeLessThan(skin.fragment.indexOf(factors));
      for (const re of [/diffuseBase\s*\+=\s*info\.diffuse\s*\*\s*shadow\s*;/g, /specularBase\s*\+=\s*info\.specular\s*\*\s*shadow\s*;/g]) expect(count(skin.fragment, re)).toBe(count(plain.fragment, re));
    });

    it("reads the environment a second time at the second roughness, after Babylon's radiance, before the final colour", async () => {
      const skin = await skinText();
      const env = skin.fragment.indexOf("convertRoughnessToAverageSlope(mycoSkinLobe.x)");
      expect(env).toBeGreaterThan(skin.fragment.search(/finalDiffuse\s*\*=\s*ambientOcclusionForDirectDiffuse/));
      expect(env).toBeLessThan(skin.fragment.search(/finalColor\s*[:=]/));
      expect(skin.fragment.slice(env)).toMatch(/finalRadianceScaled = mix\(finalRadianceScaled, skinEnv(\.rgb)? \* colorSpecularEnvironmentReflectance \* (uniforms\.)?vLightingIntensity\.z, mycoSkinLobe\.y\);/);
    });

    it("without the pass, shades each light pre-integrated from the baked lookup and screen-space curvature", async () => {
      Graphics._apply("Low");
      const text = await skinText();
      expect(defined(text.defines, "MYCO_SKIN_PREINTEGRATED")).toBe(true);
      expect(defined(text.defines, SUBSURFACE_DEFINE)).toBe(false);
      const lights = count(text.fragment, /aggShadow\s*\+=\s*shadow\s*;/g);
      expect(count(text.fragment, /= mycoSkinPreintegrated\(preInfo\.NdotLUnclamped, mycoSkinCurv\);/g)).toBe(lights + (wgsl ? lights : 1));
      expect(text.fragment).toContain(wgsl ? "var mycoSkinLut: texture_2d<f32>;" : "uniform sampler2D mycoSkinLut;");
      expect(text.fragment).toContain(wgsl ? "textureSampleLevel(mycoSkinLut, mycoSkinLutSampler" : "textureLod(mycoSkinLut");
      expect(text.fragment).toContain(wgsl ? "mycoSkinCurv = length(fwidth(fragmentInputs.vNormalW)) / max(length(fwidth(fragmentInputs.vPositionW)) * 1000.0" : "mycoSkinCurv = length(fwidth(vNormalW)) / max(length(fwidth(vPositionW)) * 1000.0");
      // The lookup is defined before the clustered loop calls it (GLSL has an order).
      if (!wgsl) expect(text.fragment.indexOf("vec3 mycoSkinPreintegrated(")).toBeLessThan(text.fragment.search(/lightingInfo computeClusteredLighting\(/));
    });

    it("keeps the whole front diffuse with translucency, which only adds light from behind (no environment through the skin)", async () => {
      for (const quality of ["High", "Low"] as const) {
        Graphics._apply(quality);
        const text = await skinText((m) => setSkin(m, { ...PARAMS, translucency: 0.7 }));
        expect(defined(text.defines, "SS_TRANSLUCENCY")).toBe(true);
        const lights = count(text.fragment, /aggShadow\s*\+=\s*shadow\s*;/g);
        // Each light in both loops (GLSL's clustered function is written once) gets Babylon's undimmed diffuse back.
        expect(count(text.fragment, /info\.diffuse = computeDiffuseLighting\(preInfo, lightColor\);/g)).toBe(lights + (wgsl ? lights : 1));
        expect(text.fragment).not.toMatch(/info\.diffuse = info\.diffuse \* \(1\.0 - subSurfaceOut\.translucencyIntensity\)/);
        // The environment's diffuse is left whole: Babylon's dimming and its transmitted irradiance are gone.
        expect(defined(text.defines, "MYCO_SKIN")).toBe(true);
        expect(text.fragment).toMatch(/finalIrradiance\*=\(mix\(1\.0 - subSurfaceOut\.translucencyIntensity, 1\.0, mycoSkinWhole\)\)\s*;/);
        expect(text.fragment).toMatch(/finalIrradiance\+=\(subSurfaceOut\.refractionIrradiance \* \(1\.0 - mycoSkinWhole\)\)\s*;/);
        expect(text.fragment).toMatch(/#ifdef MYCO_SKIN\s*mycoSkinWhole = 1\.0;/);
      }
    });

    it("samples the specular and curvature maps with the mesh's UVs", async () => {
      Graphics._apply("Low");
      const text = await skinText((m, scene) => {
        setSkin(m, PARAMS);
        setSkinSpecularMap(m, readyTexture(scene));
        setSkinCurvatureMap(m, readyTexture(scene));
      });
      for (const name of ["MYCO_SKIN_SPECMAP", "MYCO_SKIN_CURVMAP", "MAINUV1"]) expect(defined(text.defines, name)).toBe(true);
      expect(text.fragment).toContain(wgsl ? "mycoSkinSpec = textureSample(mycoSkinSpecular, mycoSkinSpecularSampler, fragmentInputs.vMainUV1).r;" : "mycoSkinSpec = texture(mycoSkinSpecular, vMainUV1).r;");
      expect(text.fragment).toContain(wgsl ? "mycoSkinCurv = textureSample(mycoSkinCurvature, mycoSkinCurvatureSampler, fragmentInputs.vMainUV1).r * 0.500000;" : "mycoSkinCurv = texture(mycoSkinCurvature, vMainUV1).r * 0.500000;");
    });

    it("compiles with the skin defines off once a material stops being skin", async () => {
      const off = await skinText((m) => {
        setSkin(m, { ...PARAMS, translucency: 0.5 });
        setSkin(m, null);
      });
      for (const name of ["MYCO_SKIN", SUBSURFACE_DEFINE, "MYCO_SKIN_PREINTEGRATED", "SS_TRANSLUCENCY"]) expect(defined(off.defines, name)).toBe(false);
    });
  });
}

describe("the dual-lobe specular (ADR 0691 §2), from the plugin's KSL", () => {
  const program = SKIN_SHADING.js();
  const ggx = program.fn("mycoSkinGgx") as (NdotH: number, NdotL: number, NdotV: number, r: number) => number;
  const factor = program.fn("mycoSkinLobeFactor") as (NdotH: number, NdotL: number, NdotV: number, r: number, r2: number, mix: number) => number;

  it("is GGX with height-correlated Smith visibility at Babylon's α = r² + 0.0005", () => {
    const reference = (h: number, l: number, v: number, r: number) => {
      const a = r * r + 0.0005, a2 = a * a;
      const d = h * h * (a2 - 1) + 1;
      const vis = 0.5 / (l * Math.sqrt(v * v * (1 - a2) + a2) + v * Math.sqrt(l * l * (1 - a2) + a2));
      return (a2 / (Math.PI * d * d)) * vis;
    };
    for (const [h, l, v, r] of [[1, 1, 1, 0.5], [0.9, 0.6, 0.8, 0.3], [0.5, 0.2, 0.9, 0.7]]) expect(ggx(h, l, v, r)).toBeCloseTo(reference(h, l, v, r), 4);
  });

  it("mixes the two lobes by lobeMix: Babylon's lobe alone at 0, the second's share otherwise", () => {
    expect(factor(0.95, 0.7, 0.8, 0.35, 0.6, 0)).toBeCloseTo(1, 6);
    expect(factor(0.95, 0.7, 0.8, 0.35, 0.35, 0.4)).toBeCloseTo(1, 6);
    const [h, l, v] = [0.97, 0.7, 0.8];
    const d1 = ggx(h, l, v, 0.35), d2 = ggx(h, l, v, 0.6);
    expect(factor(h, l, v, 0.35, 0.6, 0.15)).toBeCloseTo(0.85 + (0.15 * d2) / d1, 5);
    // At the highlight the rougher lobe is lower, off it higher: the second lobe widens the highlight.
    expect(factor(1, l, v, 0.35, 0.6, 0.15)).toBeLessThan(1);
    expect(factor(0.6, l, v, 0.35, 0.6, 0.15)).toBeGreaterThan(1);
  });
});

describe("the scene's skin: profiles and the subsurface pass (ADR 0691 §2)", () => {
  function sceneWithCamera() {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
    camera.setTarget(Vector3.Zero());
    return { engine, scene };
  }

  it("gives equal profiles one id and a new profile the next, and rebuilds the table when a skin material goes", () => {
    const { engine, scene } = sceneWithCamera();
    try {
      const a = new PBRMaterial("a", scene);
      const b = new PBRMaterial("b", scene);
      const c = new PBRMaterial("c", scene);
      setSkin(a, PARAMS);
      setSkin(b, { ...PARAMS, lobeMix: 0.4 }); // the same profile
      setSkin(c, { ...PARAMS, scatteringRadius: 6 });
      const skin = subsurfaceScene(scene);
      subsurfaceFrame(scene, "medium", true);
      expect(skin.profiles.count).toBe(2);
      expect([skinPlugin(a)!.profileId, skinPlugin(b)!.profileId, skinPlugin(c)!.profileId]).toEqual([0, 0, 1]);
      const data = skin.profiles.data;
      expect(data[16 + 3]).toBeCloseTo(2 * data[3], 4); // twice the radius, twice the filter radius (a row is 16 floats)
      const version = skin.profiles.version;
      subsurfaceFrame(scene, "medium", true);
      expect(skin.profiles.version).toBe(version); // unchanged: no rebuild
      a.dispose();
      b.dispose();
      subsurfaceFrame(scene, "medium", true);
      expect(skin.profiles.count).toBe(1);
      expect(skinPlugin(c)!.profileId).toBe(0);
      setSkin(c, null);
      expect(skin.size).toBe(0);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("hands the frame the pass while the scene has skin and the tier runs it, and the blur only while skin drew (ADR 0699)", async () => {
    const { engine, scene } = sceneWithCamera();
    try {
      expect(subsurfaceFrame(scene, "medium")).toBeNull(); // no skin ever
      const lit = CreateBox("lit", { size: 1 }, scene);
      lit.material = new PBRMaterial("lit", scene);
      const box = CreateBox("skin", { size: 1 }, scene);
      const m = new PBRMaterial("skin", scene);
      setSkin(m, PARAMS);
      box.material = m;
      for (let tries = 0; !m.isReadyForSubMesh(box, box.subMeshes[0]); tries++) {
        if (tries > 200) throw new Error("never ready");
        await new Promise((r) => setTimeout(r, 5));
      }
      // Not drawn yet: the targets are there (no material changes variant when it comes into view), the blur isn't.
      expect(subsurfaceFrame(scene, "medium")).toMatchObject({ samples: 21, drawn: false });
      expect(subsurfaceFrame(scene, "medium", true)?.drawn).toBe(true); // the warm-up draws a scene with skin, blur and all
      scene.render();
      const input = subsurfaceFrame(scene, "medium");
      expect(input).toMatchObject({ samples: 21, drawn: true });
      expect(input?.profiles).toBe(subsurfaceScene(scene).profiles);
      expect(subsurfaceFrame(scene, "low")?.samples).toBe(11);
      expect(subsurfaceFrame(scene, "off")).toBeNull(); // the pre-integrated tier runs no pass
      // A frame the graph skipped (a rebuild: no scene render) keeps the answer.
      expect(subsurfaceFrame(scene, "high")?.samples).toBe(32);
      // Out of view: the next rendered frame draws no skin; the pass stays, without its blur.
      box.position.z = -100;
      scene.render();
      expect(subsurfaceFrame(scene, "medium")).toMatchObject({ samples: 21, drawn: false });
      box.position.z = 0;
      scene.render();
      expect(subsurfaceFrame(scene, "medium")?.drawn).toBe(true);
      // No skin left: no pass.
      m.dispose();
      expect(subsurfaceFrame(scene, "medium")).toBeNull();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("skin material settings on Babylon (ADR 0691 §2)", () => {
  it("applies a skin asset's settings: the plugin with its profile, F0's factor, translucency and the thickness map's slot", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const m = new PBRMaterial("m", scene);
      const s = { ...defaultMaterialSettings("skin"), scatteringColor: Color.from("#ff0000"), scatteringRadius: 4, translucency: 0.3, lobeMix: 0.2, thicknessMap: "textures/t.png", specularMap: "textures/s.png", curvatureMap: "textures/c.png" };
      applyBuiltinSettings(m, s);
      const p = skinPlugin(m)!;
      expect(p.values).toMatchObject({ scatteringColor: [1, 0, 0], scatteringRadius: 4, translucency: 0.3, secondaryRoughness: 0.6, lobeMix: 0.2 });
      expect(m.metallicF0Factor).toBe(0.7);
      expect(m.subSurface.isTranslucencyEnabled).toBe(true);
      expect(m.subSurface.translucencyIntensity).toBe(0.3);
      expect(m.subSurface.tintColor.asArray()).toEqual([1, 0, 0]);
      expect(builtinTextureSlots(m, s).map((t) => t.image).sort()).toEqual(["textures/c.png", "textures/s.png", "textures/t.png"]);
      // The thickness slot goes to Babylon's translucency, the skin maps to the plugin.
      const slots = builtinTextureSlots(m, s);
      for (const slot of slots) slot.apply(readyTexture(scene));
      expect(m.subSurface.thicknessTexture).not.toBeNull();
      expect(p.specularMap).not.toBeNull();
      expect(p.curvatureMap).not.toBeNull();
      // Back to lit: no longer skin, no translucency.
      applyBuiltinSettings(m, defaultMaterialSettings());
      expect(skinPlugin(m)).toBeNull();
      expect(m.subSurface.isTranslucencyEnabled).toBe(false);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("carries skin to a renderer's copy, and takes the skin properties as overrides (ADR 0049)", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const base = new PBRMaterial("base", scene);
      applyBuiltinSettings(base, defaultMaterialSettings("skin"));
      const copy = cloneMaterial(base, "copy")!;
      const p = skinPlugin(copy.material)!;
      expect(p).not.toBeNull();
      expect(p.values).toEqual(skinPlugin(base)!.values);
      expect(subsurfaceScene(scene).size).toBe(2);
      applyBuiltinOverrides(copy.material, base, { scatteringColor: "#00ff00", scatteringRadius: 2, translucency: 0.5, lobeMix: 0.3, secondaryRoughness: 0.8, specularIntensity: 0.9 });
      expect(p.values).toMatchObject({ scatteringColor: [0, 1, 0], scatteringRadius: 2, translucency: 0.5, lobeMix: 0.3, secondaryRoughness: 0.8 });
      expect(copy.material.metallicF0Factor).toBe(0.9);
      expect(copy.material.subSurface.isTranslucencyEnabled).toBe(true);
      expect(p.profile).toMatchObject({ color: [0, 1, 0], multiplier: 2 });
      // Overrides taken back: the base's values again.
      applyBuiltinOverrides(copy.material, base, {});
      expect(p.values).toEqual(skinPlugin(base)!.values);
      expect(copy.material.subSurface.isTranslucencyEnabled).toBe(false);
      copy.dispose();
      expect(subsurfaceScene(scene).size).toBe(1);
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
