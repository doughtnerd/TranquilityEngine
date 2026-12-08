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
