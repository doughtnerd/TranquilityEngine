// ADR 0784 §6 (T41): dynamic GI's receivers. For an opaque draw by a camera the screen gather lights, the environment's
// irradiance becomes `giDiffuse` and its radiance `giSpecular`, read at the fragment's pixel, in WGSL and GLSL; the
// probe volumes compile out under it and planar reflections still mix over it. Other cameras and blended draws keep
// Babylon's.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it, vi } from "vitest";
import { giLightsAnyCamera, giOutputsPending, giView, setGiPlanned, setGiView } from "../render/babylon/giMaterial";
import "../render/babylon/planarReceiver";
import { setProbeVolumes } from "../render/babylon/probeVolumePlugin";
import { nullEngine, shaderText } from "./pbrShaderSource";

describe("dynamic GI in lit materials (ADR 0784 §6)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: replaces the environment's irradiance and radiance with the gather's, last, for a camera with the gather`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        const probe = new TargetCamera("probe", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const volume = new Texture("volume.png", scene);
        setProbeVolumes(scene, 1, new Float32Array(48), [volume]);
        const box = CreateBox("box", { size: 1 }, scene);
        expect((await shaderText(new PBRMaterial("off", scene), box)).defines).not.toContain("MYCO_GI");

        const diffuse = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        const specular = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        // ADR 0821: the camera's plan has the gather: its draws compile it in before the gather's first output exists
        // (they read black until then), and the output arriving changes no material.
        setGiPlanned(scene, camera, true);
        expect((await shaderText(new PBRMaterial("planned", scene), box)).defines).toMatch(/^#define MYCO_GI\b/m);
        expect(giLightsAnyCamera(scene)).toBe(true);
        expect(giOutputsPending(scene)).toBe(1); // what a load's lighting phase waits for
        const dirtied = vi.spyOn(scene, "markAllMaterialsAsDirty");
        setGiView(scene, camera, { diffuse, specular });
        expect(dirtied).not.toHaveBeenCalled();
        dirtied.mockRestore();
        expect(giOutputsPending(scene)).toBe(0);
        expect(giView(scene, camera)?.specular).toBe(specular);
        expect(giView(scene, probe)).toBeNull();
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toMatch(/^#define MYCO_GI\b/m);
        const f = on.fragment;
        const load = language === "wgsl" ? "textureLoad" : "texelFetch";
        const intensity = language === "wgsl" ? "uniforms.vLightingIntensity.z" : "vLightingIntensity.z";
        expect(f).toContain(language === "wgsl" ? "var mycoGiDiffuse: texture_2d<f32>;" : "uniform sampler2D mycoGiDiffuse;");
        // Irradiance: once, right after Babylon's declaration; the probe volumes' replacement, which Babylon puts after
        // it, compiles out with the gather (their samplers too).
        const irradiance = `finalIrradiance = ${load}(mycoGiDiffuse`;
        expect(f.split(irradiance)).toHaveLength(2);
        const declared = f.search(language === "wgsl" ? /var\s+finalIrradiance\s*:\s*vec3f\s*=\s*reflectionOut\.environmentIrradiance;/ : /vec3\s+finalIrradiance\s*=\s*reflectionOut\.environmentIrradiance;/);
        expect(declared).toBeGreaterThan(-1);
        expect(f.match(language === "wgsl" ? /var\s+finalIrradiance\b/g : /vec3\s+finalIrradiance\b/g)).toHaveLength(1);
        const gi = f.indexOf(irradiance);
        expect(gi).toBeGreaterThan(declared);
        expect(f.slice(gi, f.indexOf("\n", gi))).toContain(`/ max(${intensity}, 1e-4)`);
        const volumes = f.indexOf("finalIrradiance = mycoProbeIrradiance(");
        expect(volumes).toBeGreaterThan(-1);
        expect(f.slice(f.lastIndexOf("#if", volumes), volumes)).toContain("!defined(MYCO_GI)");
        expect(f).toContain(`#if defined(MYCO_PV1) && !defined(MYCO_LIGHTMAP) && !defined(MYCO_GI)\n${language === "wgsl" ? "var mycoPV0Sampler" : "uniform highp sampler3D mycoPV0"}`);
        // Radiance: once, once Babylon's reflection block has sampled the environment, and before the planar
        // reflections mix their mirror image over it.
        const radiance = `reflectionOut.environmentRadiance = ${language === "wgsl" ? "vec4f" : "vec4"}(${load}(mycoGiSpecular`;
        expect(f.split(radiance)).toHaveLength(2);
        const r = f.indexOf(radiance);
        expect(r).toBeGreaterThan(f.indexOf("#define CUSTOM_REFLECTION"));
        expect(r).toBeLessThan(declared);
        expect(f.slice(r, f.indexOf("\n", r))).toContain(`/ max(${intensity}, 1e-4)`);
        expect(f.indexOf("#if defined(MYCO_PLANAR) && defined(REFLECTION)", r)).toBeGreaterThan(r);

        // A camera without the gather (a probe) and a blended draw keep Babylon's lighting.
        scene.activeCamera = probe;
        expect((await shaderText(new PBRMaterial("probe", scene), box)).defines).not.toContain("MYCO_GI");
        scene.activeCamera = camera;
        const blended = new PBRMaterial("blended", scene);
        blended.alpha = 0.5;
        blended.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        expect((await shaderText(blended, box)).defines).not.toContain("MYCO_GI");

        // The camera losing the gather compiles it out again.
        setGiPlanned(scene, camera, false);
        setGiView(scene, camera, null);
        expect(giView(scene, camera)).toBeNull();
        expect((await shaderText(new PBRMaterial("after", scene), box)).defines).not.toContain("MYCO_GI");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });

    it(`${language}: a clear coat reflects the gather's specular, not the cube, inside Babylon's clear coat block`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        const t = () => RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        setGiPlanned(scene, camera, true);
        setGiView(scene, camera, { diffuse: t(), specular: t() });
        const m = new PBRMaterial("coated", scene);
        m.clearCoat.isEnabled = true;
        const f = (await shaderText(m, CreateBox("box", { size: 1 }, scene))).fragment;
        const load = language === "wgsl" ? "textureLoad" : "texelFetch";
        const coat = `environmentClearCoatRadiance = ${language === "wgsl" ? "vec4f" : "vec4"}(${load}(mycoGiSpecular`;
        expect(f.split(coat)).toHaveLength(2);
        const at = f.indexOf(coat);
        // Inside the clear coat block, after Babylon sampled the cube for the coat and before its reflectance scales it.
        const block = f.lastIndexOf(language === "wgsl" ? "fn clearcoatBlock(" : "clearcoatOutParams clearcoatBlock(", at);
        expect(block).toBeGreaterThan(-1);
        expect(f.indexOf("environmentClearCoatRadiance", block)).toBeLessThan(at);
        expect(f.lastIndexOf("sampleReflectionTexture(", at)).toBeGreaterThan(block);
        expect(f.indexOf("outParams.finalClearCoatRadianceScaled=", at)).toBeGreaterThan(at);
        expect(f.slice(f.lastIndexOf("#ifdef", at), at)).toBe("#ifdef MYCO_GI\n");
        // The material's environment intensity is the block's parameter there (Babylon multiplies it in after).
        expect(f.slice(at, f.indexOf("\n", at))).toContain("/ max(vLightingIntensity.z, 1e-4)");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
