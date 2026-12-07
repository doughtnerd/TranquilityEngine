// ADR 0687 §1: light probe volumes in Babylon's PBR shaders, read from the text Babylon compiles (ADR 0225). With
// volumes, a PBR material compiles one 3D sampler per volume and replaces `finalIrradiance` (the environment's diffuse
// irradiance) right where Babylon sets it; without, it compiles none of it.
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { probeVolumeCount, setProbeVolumes } from "../render/babylon/probeVolumePlugin";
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
