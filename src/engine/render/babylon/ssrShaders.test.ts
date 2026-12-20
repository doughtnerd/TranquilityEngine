// The screen-space reflection shaders this module registers in Babylon's shader store (both languages, the trace and
// the blur's combiner) weigh a reflection by the surface's roughness, as the material weighs its environment's.
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { describe, expect, it } from "vitest";
import "./ssrShaders";

const shaders = [
  ["GLSL trace", ShaderStore.ShadersStore["screenSpaceReflection2PixelShader"]],
  ["GLSL combiner", ShaderStore.ShadersStore["screenSpaceReflection2BlurCombinerPixelShader"]],
  ["WGSL trace", ShaderStore.ShadersStoreWGSL["screenSpaceReflection2PixelShader"]],
  ["WGSL combiner", ShaderStore.ShadersStoreWGSL["screenSpaceReflection2BlurCombinerPixelShader"]],
] as const;

describe("screen-space reflection shaders", () => {
  it.each(shaders)("%s weighs the reflection by the environment BRDF for the surface's roughness, not Schlick's Fresnel", (_, shader) => {
    expect(shader).toBeTypeOf("string");
    // Schlick towards white reached 1 at grazing angles on rough surfaces: a rough apple's rim mirrored the ground.
    expect(shader).not.toMatch(/fresnelSchlickGGX(Vec3)?\(max\(dot\(csNormal,-csViewDirection\),0\.0\),F0/);
    expect(shader).toContain("mycoSsrWeight(max(dot(csNormal,-csViewDirection),0.0),F0,1.0-reflectivity.a)");
    // Declared once, before its first use.
    expect(shader.split(/(?:fn |vec3 )mycoSsrWeight\(/).length).toBe(2);
    expect(shader.indexOf("mycoSsrWeight(")).toBeLessThan(shader.indexOf("mycoSsrWeight(max("));
  });

  it("weighs the blurred trace's early exit the same way", () => {
    for (const [, shader] of shaders.filter(([name]) => name.endsWith("trace"))) expect(shader).toMatch(/#ifdef SSR_USE_BLUR\s*if \(all\([^)]*mycoSsrWeight\(/);
  });
});
