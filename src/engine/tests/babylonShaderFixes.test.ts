// The fixes for Babylon's shipped PBR shader bugs (render/babylon/babylonShaderFixes.ts), seen in the shader text a
// sheen material compiles, in both languages. When a Babylon upgrade fixes one upstream, its "before" check fails here.
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { pbr } from "../render/babylon/enginePbr";
import { nullEngine, shaderText } from "./pbrShaderSource";

const noSpace = (s: string): string => s.replace(/\s+/g, "");

describe("Babylon PBR shader fixes", () => {
  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: the clustered loop's sheen call uses its own normal N, and the unrolled loop's keeps normalW`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const m = pbr("sheen", scene);
        expect(m).toBeInstanceOf(PBRMaterial);
        m.sheen.isEnabled = true;
        const text = noSpace((await shaderText(m)).fragment);
        expect(text).toContain("computeSheenLighting(preInfo,N,sheenOut.sheenColor,specularEnvironmentR90,AARoughnessFactor,");
        expect(text).not.toContain("computeSheenLighting(preInfo,normalW,sheenOut.sheenColor,specularEnvironmentR90,AARoughnessFactor,");
        expect(text).toMatch(/computeSheenLighting\(preInfo,normalW,sheenOut\.sheenColor,specularEnvironmentR90,AARoughnessFactors\.x,/);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: the lit colour is clamped at half-float range, not 30 (ADR 0707)`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        scene.imageProcessingConfiguration.applyByPostProcess = true; // the frame graph's post passes do it: PBR only clamps
        const m = pbr("plain", scene);
        const text = noSpace((await shaderText(m)).fragment);
        const clamp = language === "glsl" ? "clamp(finalColor.rgb,0.," : "clamp(finalColor.rgb,vec3f(0.),vec3f(";
        expect(text).toContain(`${clamp}65000.0`);
        expect(text).not.toContain(`${clamp}30.0`);
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: the clustered loop skips a light that doesn't reach the pixel before it lights anything (ADR 0744)`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const text = noSpace((await shaderText(pbr("plain", scene))).fragment);
        const at = (s: string) => {
          expect(text).toContain(s);
          return text.indexOf(s);
        };
        const skip = at(">=1.0){continue;}");
        expect(skip).toBeLessThan(at("light=getClusteredLight(lightDataTexture,mycoLight);"));
        expect(text).not.toContain("getClusteredLight(lightDataTexture,batchOffset"); // every read goes through it
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: both PCSS filters return after a search that finds no blocker (ADR 0744)`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const text = noSpace((await shaderText(pbr("plain", scene))).fragment);
        const searches = text.split("avgBlockerDepth:f32=sumBlockerDepth/numBlocker").length + text.split("floatavgBlockerDepth=sumBlockerDepth/numBlocker").length - 2;
        expect(searches).toBe(2); // the cascades' and a single map's
        expect(text.match(/if\(numBlocker<1\.0\)\{return1\.0;\}(else\{)?(var|float)avgBlockerDepth/g)).toHaveLength(2);
        if (language === "wgsl") expect(text).not.toContain("textureSampleCompare(shadowTexture,shadowSampler,coords.xy,i32(coords.z),coords.w)");
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: a blended surface keeps its alpha and adds its reflections over the see-through (ADR 0778)`, async () => {
      const engine = nullEngine(language);
      const scene = new Scene(engine);
      try {
        const m = pbr("glass", scene);
        m.alpha = 0.1;
        m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        m.useRadianceOverAlpha = true;
        m.useSpecularOverAlpha = true;
        const text = noSpace((await shaderText(m)).fragment);
        expect(text).not.toContain("alpha=saturate(alpha+luminanceOverAlpha*luminanceOverAlpha);");
        const at = (s: string) => {
          expect(text).toContain(s);
          return text.indexOf(s);
        };
        const raised = at("luminanceOverAlpha=clamp(max(alpha,luminanceOverAlpha/60000.0),0.004,1.0);");
        expect(raised).toBeLessThan(at("finalSpecularScaled/=luminanceOverAlpha;"));
        expect(at("finalSpecularScaled/=luminanceOverAlpha;")).toBeLessThan(at("alpha=luminanceOverAlpha;"));
        // The divided terms are the ones the colour composition adds.
        expect(at("alpha=luminanceOverAlpha;")).toBeLessThan(text.lastIndexOf("finalSpecularScaled+"));
      } finally {
        scene.dispose();
        engine.dispose();
      }
    });
  }

  it("wgsl: preLightingInfo's iridescence member ends with a comma, so the area light's members after it parse", async () => {
    const engine = nullEngine("wgsl");
    const scene = new Scene(engine);
    try {
      const m = pbr("iridescent", scene);
      m.iridescence.isEnabled = true;
      const fragment = (await shaderText(m)).fragment;
      const struct = /struct preLightingInfo\s*\{[^}]*\}/.exec(fragment)?.[0] ?? "";
      expect(struct).toContain("areaLightDiffuse: vec3f");
      expect(noSpace(struct)).toContain("iridescenceIntensity:f32,");
      // The iridescence block's local of the same name is left as it is.
      expect(noSpace(fragment)).toContain("variridescenceIntensity:f32=iridescenceOut.iridescenceIntensity;");
    } finally {
      scene.dispose();
      engine.dispose();
    }
  });
});
