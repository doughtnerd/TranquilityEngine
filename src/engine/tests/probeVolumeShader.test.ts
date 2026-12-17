// ADR 0687 §1: light probe volumes in Babylon's PBR shaders, read from the text Babylon compiles (ADR 0225). With
// volumes, a PBR material compiles one 3D sampler per volume and replaces `finalIrradiance` (the environment's diffuse
// irradiance) right where Babylon sets it; without, it compiles none of it. ADR 0784 §7 (T47): while the volumes are
// GI's world probes (a dynamic source), it also normalises the reflection by them, after Babylon's irradiance.
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { probeVolumeCount, setProbeVolumes, setProbeVolumeSource } from "../render/babylon/probeVolumePlugin";
import type { ProbeVolumeSource } from "../render/probeVolume/selection";
import { nullEngine, shaderText } from "./pbrShaderSource";

/** Whether `{`/`}` and `(`/`)` balance in `code`. */
function balanced(code: string): boolean {
  let braces = 0, parens = 0;
  for (const ch of code) {
    if (ch === "{") braces++;
    else if (ch === "}") braces--;
    else if (ch === "(") parens++;
    else if (ch === ")") parens--;
    if (braces < 0 || parens < 0) return false;
  }
  return braces === 0 && parens === 0;
}

describe("light probe volumes in the PBR shader (ADR 0687)", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: samples as many volumes as the scene has and replaces the environment's diffuse irradiance`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        // Any ready texture stands for a volume's 3D texture (a NullEngine makes no 3D textures; its textures are ready at once).
        const volume = new Texture("volume.png", scene);
        setProbeVolumes(scene, 2, new Float32Array(48), [volume, volume]);
        expect(probeVolumeCount(scene)).toBe(2);
        const text = await shaderText(new PBRMaterial("lit", scene));
        expect(text.defines).toMatch(/^#define MYCO_PV1\b/m);
        expect(text.defines).toMatch(/^#define MYCO_PV2\b/m);
        expect(text.defines).not.toMatch(/MYCO_PV3/);
        const f = text.fragment;
        // One 3D texture per slot, each behind its define.
        for (let i = 0; i < 4; i++) {
          expect(f).toContain(language === "wgsl" ? `var mycoPV${i}: texture_3d<f32>;` : `uniform highp sampler3D mycoPV${i};`);
          expect(f).toContain(`#ifdef MYCO_PV${i + 1}`);
        }
        expect(f).toMatch(/mycoProbeVolumes/);
        // The replacement follows Babylon's own `finalIrradiance` declaration, once, after the functions it calls.
        const declared = f.search(language === "wgsl" ? /var\s+finalIrradiance\s*:\s*vec3f\s*=\s*reflectionOut\.environmentIrradiance;/ : /vec3\s+finalIrradiance\s*=\s*reflectionOut\.environmentIrradiance;/);
        expect(declared).toBeGreaterThan(-1);
        const applied = f.indexOf("finalIrradiance = mycoProbeIrradiance(finalIrradiance");
        expect(f.match(/finalIrradiance = mycoProbeIrradiance\(/g)).toHaveLength(1);
        expect(applied).toBeGreaterThan(declared);
        const defined = f.indexOf(language === "wgsl" ? "fn mycoProbeIrradiance(" : "vec3 mycoProbeIrradiance(");
        expect(defined).toBeGreaterThan(-1);
        expect(defined).toBeLessThan(declared);
        // The injected functions are whole: from the sampler declarations to the end of the blend.
        const start = f.indexOf(language === "wgsl" ? "fn mycoPVSample(" : "vec4 mycoPVSample(");
        const end = f.indexOf("return sum + left * environment;", start);
        expect(start).toBeGreaterThan(-1);
        expect(balanced(f.slice(start, f.indexOf("}", end) + 1))).toBe(true);
        // Derivative-free lookups: legal in the non-uniform control flow they run in.
        expect(f).toContain(language === "wgsl" ? "textureSampleLevel(t, s, uvw" : "textureLod(t, uvw");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });

    for (const ubo of [false, true]) {
      it(`${language}${ubo ? " (uniform buffers)" : ""}: normalises the reflection by GI's world probes while they are the volumes, not baked ones (ADR 0784 T47)`, async () => {
        const engine = nullEngine(language);
        if (ubo) Object.defineProperty(engine, "supportsUniformBuffers", { get: () => true });
        const scene = new Scene(engine);
        try {
          const volume = new Texture("volume.png", scene);
          setProbeVolumes(scene, 1, new Float32Array(48), [volume]);
          const material = new PBRMaterial("lit", scene);
          const baked = await shaderText(material);
          expect(baked.defines).toMatch(/^#define MYCO_PV1\b/m);
          expect(baked.defines).not.toMatch(/MYCO_PV_NORMALISE/);
          setProbeVolumeSource(scene, { kind: "dynamic", volumes: [], version: 0 } as unknown as ProbeVolumeSource<Texture>);
          // The same material recompiles when the source turns dynamic.
          const text = await shaderText(material);
          expect(text.defines).toMatch(/^#define MYCO_PV_NORMALISE\b/m);
          const f = text.fragment;
          const defined = f.indexOf(language === "wgsl" ? "fn mycoProbeNormalise(" : "float mycoProbeNormalise(");
          const declared = f.search(language === "wgsl" ? /var\s+finalIrradiance\s*:\s*vec3f\s*=\s*reflectionOut\.environmentIrradiance;/ : /vec3\s+finalIrradiance\s*=\s*reflectionOut\.environmentIrradiance;/);
          const applied = f.indexOf("mycoScale = mycoProbeNormalise(mycoProbeIrradiance(mycoCubeIrr");
          expect(defined).toBeGreaterThan(-1);
          expect(defined).toBeLessThan(declared);
          expect(applied).toBeGreaterThan(declared);
          expect(f.match(/reflectionOut\.environmentRadiance = vec4f?\(reflectionOut\.environmentRadiance\.rgb \* mycoScale/g)).toHaveLength(1);
          // Before Babylon reads the radiance into the final lit components, so the scale reaches the image.
          const read = f.search(language === "wgsl" ? /var\s+finalRadiance\s*:\s*vec3f\s*=\s*reflectionOut\.environmentRadiance\.rgb/ : /vec3\s+finalRadiance\s*=\s*reflectionOut\.environmentRadiance\.rgb/);
          expect(read).toBeGreaterThan(applied);
          // The cube's irradiance as Babylon spells it in main (its harmonics function, its colour and intensity).
          expect(f).toContain(language === "wgsl" ? "computeEnvironmentIrradiance(mycoCubeDir) * uniforms.vReflectionColor.rgb * uniforms.vReflectionInfos.x" : "computeEnvironmentIrradiance(mycoCubeDir) * vReflectionColor.rgb * vReflectionInfos.x");
          // The block is whole: from its opening brace (the line before the cube direction) to the brace before its #endif.
          expect(balanced(f.slice(f.lastIndexOf("{", f.lastIndexOf("mycoR = reflect(", applied)), f.indexOf("#endif", applied)))).toBe(true);
          setProbeVolumeSource(scene, null);
          expect((await shaderText(material)).defines).not.toMatch(/MYCO_PV_NORMALISE/);
        } finally {
          scene.dispose();
          engine.dispose();
        }
      });
    }

    it(`${language}: compiles none of it in a scene without volumes`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        setProbeVolumes(scene, 0, new Float32Array(48), []);
        const text = await shaderText(new PBRMaterial("plain", scene));
        expect(text.defines).not.toMatch(/MYCO_PV/);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }
});
