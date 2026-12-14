/**
 * Babylon's screen-space reflections without the ones nobody would see (ADR 0752). As Unreal's
 * (`r.SSR.MaxRoughness`), a surface rougher than `SSR_MAX_ROUGHNESS` keeps what its reflection probe gave it, and the
 * reflection fades in below that, whole at half of it. Where the reflection would weigh less than `LEAST_WEIGHT` of the
 * pixel none is traced either, and what weighs more is lowered to meet it, so there is no edge. Babylon 9.32 traced a
 * ray for every pixel of every material, up to 128 steps, and spread rough surfaces' over whatever was drawn near them.
 *
 * Importing this registers the two shaders before Babylon's own modules would (they leave a registered one alone).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { screenSpaceReflection2PixelShader } from "@babylonjs/core/Shaders/screenSpaceReflection2.fragment.js";
import { screenSpaceReflection2BlurCombinerPixelShader } from "@babylonjs/core/Shaders/screenSpaceReflection2BlurCombiner.fragment.js";
import { screenSpaceReflection2PixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/screenSpaceReflection2.fragment.js";
import { screenSpaceReflection2BlurCombinerPixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/screenSpaceReflection2BlurCombiner.fragment.js";

/** The roughness from which surfaces take no screen-space reflections (Unreal's default). */
const SSR_MAX_ROUGHNESS = 0.6;
/** The share of a pixel a reflection must make up to be traced. */
const LEAST_WEIGHT = 0.02;

/** Babylon's test for a surface that reflects too little, where it starts a ray and where it blends the reflection in (both languages). */
const TOO_LITTLE = /if \((max\(reflectivity\.r,max\(reflectivity\.g,reflectivity\.b\)\)<=(?:uniforms\.)?reflectivityThreshold)\)/;
const TRACE = /(?=(?:var reflectionAttenuation: f32|float reflectionAttenuation)=1\.0;)/;
const BLEND = /(?=(?:var colorMultiplier: vec3f|vec3 colorMultiplier)=1\.0-reflectionMultiplier;)/;

/** `shader` for smooth surfaces only. The geometry pass keeps a surface's smoothness in its reflectivity's alpha. */
function smoothOnly(shader: string): string {
  const least = (1 - SSR_MAX_ROUGHNESS).toFixed(3);
  const fade = `clamp((reflectivity.a-${least})/${(SSR_MAX_ROUGHNESS / 2).toFixed(3)},0.0,1.0)`;
  const wgsl = shader.includes("vec3f");
  const facing = "max(dot(csNormal,-csViewDirection),0.0)";
  const weight = wgsl ? `fresnelSchlickGGXVec3(${facing},reflectivity.rgb,vec3f(1.))*uniforms.strength*${fade}` : `fresnelSchlickGGX(${facing},reflectivity.rgb,vec3(1.))*strength*${fade}`;
  const nothing = wgsl ? "{fragmentOutputs.color=vec4f(0.);return fragmentOutputs;}" : "{gl_FragColor=vec4(0.);return;}";
  const vec3 = wgsl ? "vec3f" : "vec3";
  if (!TOO_LITTLE.test(shader) || !BLEND.test(shader) || TRACE.test(shader) !== shader.includes("rayHasHit")) throw new Error("Babylon's screen-space reflection shaders changed: check ssrShaders.ts");
  return shader
    .replace(TOO_LITTLE, (_, test: string) => `if (${test} || reflectivity.a<=${least})`)
    .replace(BLEND, `reflectionMultiplier=max(reflectionMultiplier*${fade}-${vec3}(${LEAST_WEIGHT}),${vec3}(0.0))/${1 - LEAST_WEIGHT};`)
    .replace(TRACE, `#ifdef SSR_USE_BLUR\nif (all(${wgsl ? `${weight}<=vec3f(${LEAST_WEIGHT})` : `lessThanEqual(${weight},vec3(${LEAST_WEIGHT}))`})) ${nothing}\n#endif\n`);
}

for (const { name, shader } of [screenSpaceReflection2PixelShader, screenSpaceReflection2BlurCombinerPixelShader]) ShaderStore.ShadersStore[name] = smoothOnly(shader);
for (const { name, shader } of [screenSpaceReflection2PixelShaderWGSL, screenSpaceReflection2BlurCombinerPixelShaderWGSL]) ShaderStore.ShadersStoreWGSL[name] = smoothOnly(shader);
