// ADR 0691 §4: the eye shader on Babylon's PBR material. Reads the shader text Babylon compiles for an eye material
// (ADR 0225) in both languages: the eye resolved at the top of main from the screen derivatives, the iris and sclera
// maps and the limbal ring in the albedo before the lights, the caustic in every light of both loops beside skin's lobes
// (each light still summed once), the cornea as Babylon's clear coat, and the iris kept out of the subsurface pass's
// diffuse target. Then the eye's skin (the sclera's profile in the scene's table, its draws counting as skin drawn), the
// material settings, copies and overrides.
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { Color } from "../core/math";
import { Graphics } from "../render/Graphics";
import { applyBuiltinSettings, builtinTextureSlots } from "../render/babylon/builtinMaterials";
import { DEFAULT_EYE_PARAMS, eyePlugin, setEye, setEyeIrisTexture, setEyeScleraTexture, type EyeParams } from "../render/babylon/eyeMaterial";
import { cloneMaterial } from "../render/babylon/materialClone";
import { applyBuiltinOverrides } from "../render/babylon/materialOverrides";
import { DEFAULT_SKIN_PARAMS, setSkin, skinPlugin, subsurfaceScene, subsurfaceFrame } from "../render/babylon/skinMaterial";
import { SUBSURFACE_DEFINE } from "../render/babylon/subsurfaceOutput";
import { defaultMaterialSettings } from "../scene/material";
import { nullEngine, shaderText } from "./pbrShaderSource";

const PARAMS: EyeParams = { ...DEFAULT_EYE_PARAMS, limbalRingColor: [...DEFAULT_EYE_PARAMS.limbalRingColor] };
const count = (text: string, re: RegExp): number => [...text.matchAll(re)].length;
const defined = (defines: string, name: string): boolean => new RegExp(`#define ${name}\\b`).test(defines);

afterEach(() => Graphics._apply("High"));

/** A texture a NullEngine counts as loaded (it never uploads one). */
function readyTexture(scene: Scene): RawTexture {
  const t = RawTexture.CreateRGBATexture(new Uint8Array([200, 128, 128, 255]), 1, 1, scene);
  t.getInternalTexture()!.isReady = true;
  return t;
}

/** An eye material as `applyBuiltinSettings` makes one: the sclera's skin plugin and the eye plugin. */
const makeEye = (m: PBRMaterial) => {
  setSkin(m, { ...DEFAULT_SKIN_PARAMS, scatteringRadius: 1 });
  setEye(m, PARAMS);
};

for (const language of ["wgsl", "glsl"] as const) {
  describe(`eye materials (ADR 0691 §4), ${language}`, () => {
    const wgsl = language === "wgsl";

    /** The shader text of an eye material (`setup`), drawn plainly or as the opaque render pass draws it with the subsurface pass. */
    async function eyeText(setup: (m: PBRMaterial, scene: Scene) => void = makeEye, diffusePass = false) {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      const id = engine.createRenderPassId("eye test");
      if (diffusePass) {
        const configuration = MaterialHelperGeometryRendering.CreateConfiguration(id);
        configuration.defines["PREPASS_COLOR_INDEX"] = 0;
        configuration.defines["PREPASS_IRRADIANCE_INDEX"] = 1;
        MaterialHelperGeometryRendering._PrepareConfiguration(id, [0, 1], [0]);
      }
      const previous = engine.currentRenderPassId;
      engine.currentRenderPassId = id;
      try {
        const m = new PBRMaterial("eye", scene);
        setup(m, scene);
        return await shaderText(m);
      } finally {
        engine.currentRenderPassId = previous;
        if (diffusePass) MaterialHelperGeometryRendering.DeleteConfiguration(id);
        scene.dispose();
        engine.dispose();
      }
    }

    it("resolves the eye at the top of main from the mesh UV and the screen derivatives, with the cornea as clear coat", async () => {
      const text = await eyeText();
      for (const name of ["MYCO_EYE", "MYCO_SKIN", "MAINUV1", "CLEARCOAT"]) expect(defined(text.defines, name)).toBe(true);
      const call = wgsl
        ? "mycoEyeResolve(eyeUv, normalize(fragmentInputs.vNormalW), normalize(scene.vEyePosition.xyz - eyeP), dpdx(eyeP), dpdy(eyeP), dpdx(eyeUv), dpdy(eyeUv), uniforms.mycoEyeShape, uniforms.mycoEyeLimbus.w);"
        : "mycoEyeResolve(eyeUv, normalize(vNormalW), normalize(vEyePosition.xyz - eyeP), dFdx(eyeP), dFdy(eyeP), dFdx(eyeUv), dFdy(eyeUv), mycoEyeShape, mycoEyeLimbus.w);";
      const at = text.fragment.indexOf(call);
      expect(at).toBeGreaterThan(0);
      expect(text.fragment.indexOf(wgsl ? "var eyeUv: vec2f = fragmentInputs.vMainUV1;" : "vec2 eyeUv = vMainUV1;")).toBeLessThan(at);
      expect(at).toBeLessThan(text.fragment.search(/albedoOpacityOut\s*=\s*albedoOpacityBlock\(/));
      expect(count(text.fragment, wgsl ? /fn mycoEyeResolve\(/g : /void mycoEyeResolve\(/g)).toBe(1);
      expect(text.fragment).toContain(wgsl ? "var<private> mycoEyeUv: vec2f;" : "vec2 mycoEyeUv;");
    });

    it("paints the albedo from the sclera and refracted iris maps and the limbal ring, before the reflectivity reads it", async () => {
      const text = await eyeText((m, scene) => {
        makeEye(m);
        setEyeIrisTexture(m, readyTexture(scene));
        setEyeScleraTexture(m, readyTexture(scene));
      });
      for (const name of ["MYCO_EYE_IRISMAP", "MYCO_EYE_SCLERAMAP", "MYCO_EYE_IRIS_GAMMA"]) expect(defined(text.defines, name)).toBe(true);
      const iris = text.fragment.indexOf(wgsl ? "eyeIrisC = textureSample(mycoEyeIrisMap, mycoEyeIrisMapSampler, mycoEyeIris).rgb;" : "eyeIrisC = texture(mycoEyeIrisMap, mycoEyeIris).rgb;");
      const sclera = text.fragment.indexOf(wgsl ? "eyeScleraC = textureSample(mycoEyeScleraMap, mycoEyeScleraMapSampler, fragmentInputs.vMainUV1).rgb;" : "eyeScleraC = texture(mycoEyeScleraMap, vMainUV1).rgb;");
      const mix = text.fragment.indexOf("surfaceAlbedo = surfaceAlbedo * mix(eyeScleraC, eyeIrisC, mycoEyeMask);");
      const ring = text.fragment.indexOf(`surfaceAlbedo = mix(surfaceAlbedo, ${wgsl ? "uniforms." : ""}mycoEyeLimbus.rgb, mycoEyeRing);`);
      expect(iris).toBeGreaterThan(text.fragment.search(/var surfaceAlbedo|vec3 surfaceAlbedo/));
      expect(sclera).toBeGreaterThan(0);
      expect(mix).toBeGreaterThan(Math.max(iris, sclera));
      expect(ring).toBeGreaterThan(mix);
      expect(ring).toBeLessThan(text.fragment.search(/reflectivityOut\s*=\s*reflectivityBlock\(/));
      expect(text.fragment).toContain(wgsl ? "eyeIrisC = toLinearSpaceVec3(eyeIrisC);" : "eyeIrisC = toLinearSpace(eyeIrisC);");
    });

    it("puts the caustic in every light of both loops after skin's code, each light still summed once", async () => {
      const plain = await eyeText(() => undefined);
      const eye = await eyeText();
      const lights = count(eye.fragment, /aggShadow\s*\+=\s*shadow\s*;/g);
      expect(lights).toBe(4);
      const clustered = wgsl ? lights : 1;
      const caustic = /info\.diffuse = info\.diffuse \* mycoEyeCaustic\(mycoEyeDir, preInfo\.L, N\);/g;
      expect(count(eye.fragment, caustic)).toBe(lights + clustered);
      // Skin's lobes are still there, once per light, and no light is added twice.
      expect(count(eye.fragment, /info\.specular = info\.specular \* mycoSkinLobeFactor\(/g)).toBe(lights + clustered);
      for (const re of [/diffuseBase\s*\+=\s*info\.diffuse\s*\*\s*shadow\s*;/g, /specularBase\s*\+=\s*info\.specular\s*\*\s*shadow\s*;/g, /result\.diffuse\s*\+=\s*info\.diffuse/g]) expect(count(eye.fragment, re)).toBe(count(plain.fragment, re));
      // In each block, skin's diffuse code comes first, then the caustic, then Babylon's sum.
      const first = eye.fragment.search(caustic);
      expect(eye.fragment.lastIndexOf("mycoSkinPreintegrated(preInfo.NdotLUnclamped", first)).toBeGreaterThan(-1);
    });

    it("with the subsurface pass, keeps the iris out of the diffuse target after skin writes its profile", async () => {
      Graphics._apply("High");
      const text = await eyeText(undefined, true);
      expect(defined(text.defines, SUBSURFACE_DEFINE)).toBe(true);
      const skin = text.fragment.indexOf(wgsl ? "fragmentOutputs.fragData1 = vec4f((irradiance / max(surfaceAlbedo, vec3f(0.0001))), 2.0 + (uniforms.mycoSkinScatter.w));" : "WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4((irradiance / max(surfaceAlbedo, vec3(0.0001))), 2.0 + (mycoSkinScatter.w)));");
      const guard = text.fragment.indexOf("if (mycoEyeMask > 0.5) {", skin);
      const iris = text.fragment.indexOf(wgsl ? "fragmentOutputs.fragData1 = vec4f((vec3f(0.0)), 2.0 + (-2.0));" : "WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4((vec3(0.0)), 2.0 + (-2.0)));", guard);
      expect(skin).toBeGreaterThan(0);
      expect(guard).toBeGreaterThan(skin);
      expect(iris).toBeGreaterThan(guard);
    });

    it("compiles with the eye's defines and clear coat off once a material stops being an eye", async () => {
      const off = await eyeText((m) => {
        makeEye(m);
        setEye(m, null);
        setSkin(m, null);
      });
      for (const name of ["MYCO_EYE", "MYCO_SKIN", "CLEARCOAT"]) expect(defined(off.defines, name)).toBe(false);
    });
  });
}

describe("the eye's sclera in the scene's skin (ADR 0691 §4)", () => {
  it("puts the sclera's profile in the table and counts an eye's draws as skin drawn for the subsurface pass", async () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const camera = new FreeCamera("view", new Vector3(0, 0, -5), scene);
      camera.setTarget(Vector3.Zero());
      const ball = CreateSphere("eye", { diameter: 0.024 }, scene);
      const m = new PBRMaterial("eye", scene);
      applyBuiltinSettings(m, defaultMaterialSettings("eye"));
      ball.material = m;
      expect(subsurfaceScene(scene).size).toBe(1);
      expect(skinPlugin(m)!.profile.multiplier).toBe(1);
      for (let tries = 0; !m.isReadyForSubMesh(ball, ball.subMeshes[0]); tries++) {
        if (tries > 200) throw new Error("never ready");
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(subsurfaceFrame(scene, "medium")?.drawn).toBe(false);
      scene.render();
      expect(subsurfaceFrame(scene, "medium")).toMatchObject({ samples: 21, drawn: true });
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});

describe("eye material settings on Babylon (ADR 0691 §4)", () => {
  it("applies an eye asset's settings: the eye and skin plugins, the cornea's clear coat, and the maps' slots", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const m = new PBRMaterial("m", scene);
      const s = { ...defaultMaterialSettings("eye"), irisRadius: 0.12, irisDepth: 3, pupilScale: 1.5, corneaIOR: 1.4, corneaRoughness: 0.05, limbalRingWidth: 0.2, limbalRingColor: Color.from("#ff0000"), irisTexture: "textures/iris.png", scleraTexture: "textures/sclera.png" };
      applyBuiltinSettings(m, s);
      const p = eyePlugin(m)!;
      expect(p.values).toEqual({ irisRadius: 0.12, irisDepth: 3, pupilScale: 1.5, corneaIOR: 1.4, corneaRoughness: 0.05, limbalRingWidth: 0.2, limbalRingColor: [1, 0, 0] });
      expect(skinPlugin(m)).not.toBeNull();
      expect(m.metallicF0Factor).toBe(0.7);
      expect(m.clearCoat.isEnabled).toBe(true);
      expect(m.clearCoat.intensity).toBe(1);
      expect(m.clearCoat.roughness).toBe(0.05);
      expect(m.clearCoat.indexOfRefraction).toBe(1.4);
      const slots = builtinTextureSlots(m, s);
      expect(slots.map((t) => t.image).sort()).toEqual(["textures/iris.png", "textures/sclera.png"]);
      for (const slot of slots) slot.apply(readyTexture(scene));
      expect(p.irisTexture).not.toBeNull();
      expect(p.scleraTexture).not.toBeNull();
      // Skin, then lit: the eye goes (and its cornea), then the skin.
      applyBuiltinSettings(m, defaultMaterialSettings("skin"));
      expect(eyePlugin(m)).toBeNull();
      expect(skinPlugin(m)).not.toBeNull();
      expect(m.clearCoat.isEnabled).toBe(false);
      applyBuiltinSettings(m, defaultMaterialSettings());
      expect(skinPlugin(m)).toBeNull();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });

  it("carries the eye to a renderer's copy, and takes the eye properties as overrides (ADR 0049)", () => {
    const engine = nullEngine("glsl");
    const scene = new Scene(engine);
    try {
      const base = new PBRMaterial("base", scene);
      applyBuiltinSettings(base, defaultMaterialSettings("eye"));
      const copy = cloneMaterial(base, "copy")!;
      const p = eyePlugin(copy.material)!;
      expect(p).not.toBeNull();
      expect(p.values).toEqual(eyePlugin(base)!.values);
      expect(skinPlugin(copy.material)).not.toBeNull();
      applyBuiltinOverrides(copy.material, base, { irisRadius: 0.1, irisDepth: 1.5, pupilScale: 2, corneaIOR: 1.33, corneaRoughness: 0.1, limbalRingWidth: 0.3, limbalRingColor: "#0000ff", scatteringRadius: 2 });
      expect(p.values).toEqual({ irisRadius: 0.1, irisDepth: 1.5, pupilScale: 2, corneaIOR: 1.33, corneaRoughness: 0.1, limbalRingWidth: 0.3, limbalRingColor: [0, 0, 1] });
      expect(copy.material.clearCoat.roughness).toBe(0.1);
      expect(copy.material.clearCoat.indexOfRefraction).toBe(1.33);
      expect(skinPlugin(copy.material)!.values.scatteringRadius).toBe(2);
      applyBuiltinOverrides(copy.material, base, {});
      expect(p.values).toEqual(eyePlugin(base)!.values);
      expect(copy.material.clearCoat.roughness).toBe(0.02);
      copy.dispose();
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
