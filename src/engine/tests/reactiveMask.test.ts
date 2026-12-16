// ADR 0780 §1.4: the reactive mask's composition channel (G), in the shader Babylon compiles in both languages: the
// materials' reactive from the geometry pass's linear motion blue, weighed 0 when the camera has none.
import { describe, expect, it } from "vitest";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { REACTIVE_MASK } from "../render/babylon/reactiveMask";

describe("the reactive mask's composition channel (G)", () => {
  it("is a texture and a weight of the pass", () => {
    expect(REACTIVE_MASK.samplers).toContain("reactiveCompositionSampler");
    expect(REACTIVE_MASK.uniforms).toContain("reactiveComposition");
  });

  for (const language of ["wgsl", "glsl"] as const) {
    it(`${language}: reads the blue of the composition texture at the viewport UV, weighed, into G`, () => {
      const store = language === "wgsl" ? ShaderStore.ShadersStoreWGSL : ShaderStore.ShadersStore;
      const text = store[`${REACTIVE_MASK.name}PixelShader`]!;
      const read = language === "wgsl" ? "textureSampleLevel(reactiveCompositionSampler, reactiveCompositionSamplerSampler, at, 0.0).z * uniforms.reactiveComposition.x" : "textureLod(reactiveCompositionSampler, at, 0.0).z * reactiveComposition.x";
      expect(text).toContain(`clamp(${read}, 0.0, 1.0)`);
      expect(text).toMatch(language === "wgsl" ? /vec4f\(r,\s*g,\s*0\.0,\s*1\.0\)/ : /vec4\(r,\s*g,\s*0\.0,\s*1\.0\)/);
      expect(text).not.toMatch(/vec4f?\(r,\s*0\.0,\s*0\.0,\s*1\.0\)/);
    });
  }
});
