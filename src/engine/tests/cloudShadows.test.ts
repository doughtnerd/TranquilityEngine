// ADR 0723: volumetric clouds' shadow map on lit materials, through the PBR plugin's compiled shader.
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { cloudShadowAtCamera, setCloudShadow } from "../render/babylon/cloudShadowMaterial";
// The contact-shadow plugin owns the per-light shadow point and carries the cloud statement, as the lighting rig loads it.
import { setContactShadowLights } from "../render/babylon/contactShadowMaterial";
import { nullEngine, shaderText } from "./pbrShaderSource";

describe("cloud shadows on lit materials (ADR 0723)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`multiply the sun's shadow by the map read above each surface in ${language}, compiled in only while the sun has a map`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const sun = new DirectionalLight("sun", new Vector3(-0.9, -0.4, 0), scene);
        const box = CreateBox("box", { size: 1 }, scene);
        box.receiveShadows = true;
        expect((await shaderText(new PBRMaterial("off", scene), box)).defines).not.toContain("MYCO_CLOUD_SHADOW");

        const texture = RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 128, 255]), 1, 1, scene);
        setCloudShadow(scene, sun, { texture, x: 10, z: -20, extent: 16000, atCamera: 0.6 }, [0.9, 0.4, 0]);
        const on = await shaderText(new PBRMaterial("on", scene), box);
        expect(on.defines).toContain("#define MYCO_CLOUD_SHADOW");
        const f = on.fragment;
        // Read once before the lights, at the ground point under the surface along the sun's ray.
        const read = f.indexOf("mycoCloudLit =");
        expect(read).toBeGreaterThan(0);
        expect(f).toContain(language === "wgsl" ? "fragmentInputs.vPositionW.xz - uniforms.mycoCloudSun.xy" : "vPositionW.xz - mycoCloudSun.xy");
        // Only the sun's light index takes it, just before Babylon adds that light's shadow to the totals.
        const at = f.indexOf("shadow *= mycoCloudLit;");
        expect(at).toBeGreaterThan(read);
        // Other factors on the same light (many lights' ratio) may sit between, nothing else.
        const between = f.slice(at, at + f.slice(at).search(/aggShadow\s*\+=\s*shadow/));
        for (const line of between.split("\n").slice(1)) {
          if (line.trim()) expect(line).toMatch(/^\s*#|shadow\s*\*=/);
        }
        expect(f).toContain(language === "wgsl" ? "uniforms.mycoCloudMap.w" : "mycoCloudMap.w");
        // With contact shadows on too, the light loop is still there once (Babylon joins two plugins' code for one point).
        setContactShadowLights(scene, [sun], 1);
        const both = (await shaderText(new PBRMaterial("both", scene), box)).fragment;
        expect([...both.matchAll(/#ifdef\s+SHADOWCSMDEBUG0\b/g)].length).toBe([...f.matchAll(/#ifdef\s+SHADOWCSMDEBUG0\b/g)].length);
        expect(both).toContain("mycoContactFactor(");
        expect(both).toContain("shadow *= mycoCloudLit;");
        setContactShadowLights(scene, [], 0);

        // Fog and the other readers of the light take the shadow at the camera; other lights none.
        expect(cloudShadowAtCamera(scene, sun)).toBe(0.6);
        expect(cloudShadowAtCamera(scene, {})).toBe(1);

        setCloudShadow(scene, null, null, null);
        expect(cloudShadowAtCamera(scene, sun)).toBe(1);
        expect((await shaderText(new PBRMaterial("again", scene), box)).defines).not.toContain("MYCO_CLOUD_SHADOW");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
