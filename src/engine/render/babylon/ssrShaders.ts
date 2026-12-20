/**
 * Babylon's screen-space reflections without the ones nobody would see (ADR 0752), nor where a planar probe reflects
 * (ADR 0785 §1.4, T24). As Unreal's
 * (`r.SSR.MaxRoughness`), a surface rougher than `SSR_MAX_ROUGHNESS` keeps what its reflection probe gave it, and the
 * reflection fades in below that, whole at half of it. Where the reflection would weigh less than `LEAST_WEIGHT` of the
 * pixel none is traced either, and what weighs more is lowered to meet it, so there is no edge. Babylon 9.32 traced a
 * ray for every pixel of every material, up to 128 steps, and spread rough surfaces' over whatever was drawn near them.
 *
 * A planar probe's receiver (the geometry pass's flag in the normal's alpha, `render/geometryFlags.ts`) traces no ray and
 * keeps its colour in the combiner: the planar view is that pixel's reflection (exact, and complete off screen), so SSR
 * would only add a second copy of it. The combiner reads the normals under `SSR_BLEND_WITH_FRESNEL`, which the frame
 * always sets (`screenSpacePasses.ts`); without it Babylon binds no normals there, so the combiner can't tell.
 *
 * Importing this registers the two shaders before Babylon's own modules would (they leave a registered one alone).
 */
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { screenSpaceReflection2PixelShader } from "@babylonjs/core/Shaders/screenSpaceReflection2.fragment.js";
import { screenSpaceReflection2BlurCombinerPixelShader } from "@babylonjs/core/Shaders/screenSpaceReflection2BlurCombiner.fragment.js";
import { screenSpaceReflection2PixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/screenSpaceReflection2.fragment.js";
import { screenSpaceReflection2BlurCombinerPixelShaderWGSL } from "@babylonjs/core/ShadersWGSL/screenSpaceReflection2BlurCombiner.fragment.js";
import { GEOMETRY_FLAG_RULES } from "../geometryFlags";

/** The roughness from which surfaces take no screen-space reflections (Unreal's default). */
const SSR_MAX_ROUGHNESS = 0.6;
/** The share of a pixel a reflection must make up to be traced. */
const LEAST_WEIGHT = 0.02;

/** Babylon's test for a surface that reflects too little, where it starts a ray and where it blends the reflection in (both languages). */
const TOO_LITTLE = /if \((max\(reflectivity\.r,max\(reflectivity\.g,reflectivity\.b\)\)<=(?:uniforms\.)?reflectivityThreshold)\)/;
const TRACE = /(?=(?:var reflectionAttenuation: f32|float reflectionAttenuation)=1\.0;)/;
const BLEND = /(?=(?:var colorMultiplier: vec3f|vec3 colorMultiplier)=1\.0-reflectionMultiplier;)/;

/** Where both passes read the pixel's normal (the trace always; the combiner with Fresnel). */
const NORMAL_READ = /((?:var csNormal: vec3f|vec3 csNormal)=(?:texelFetch|textureLoad)\(normalSampler,(?:ivec2|vec2<i32>)\((?:input\.)?vUV\*texSize\),0\)\.xyz;)/;
/** The varying both declare, after which the planar test's function goes. */
const VARYING = /(varying vUV: vec2f;|varying vec2 vUV;)/;

/** `shader` leaving a planar probe's receivers alone: the trace writes nothing there, the combiner the image under it. */
function notPlanar(shader: string, combiner: boolean): string {
  const wgsl = shader.includes("vec3f");
  if (!NORMAL_READ.test(shader) || !VARYING.test(shader)) throw new Error("Babylon's screen-space reflection shaders changed: check ssrShaders.ts");
  const flags = wgsl ? "textureLoad(normalSampler,vec2<i32>(input.vUV*texSize),0).a" : "texelFetch(normalSampler,ivec2(vUV*texSize),0).a";
  const out = (value: string) => (wgsl ? `fragmentOutputs.color=${value};return fragmentOutputs;` : `gl_FragColor=${value};return;`);
  const leave = combiner
    ? `\n#ifdef SSR_OUTPUT_IS_GAMMA_SPACE\n${out(wgsl ? "vec4f(toGammaSpaceVec3(color.rgb),color.a)" : "vec4(toGammaSpace(color.rgb),color.a)")}\n#else\n${out("color")}\n#endif\n`
    : `\n#ifdef SSR_USE_BLUR\n${out(wgsl ? "vec4f(0.)" : "vec4(0.)")}\n#else\n${out("colorFull")}\n#endif\n`;
  return shader
    .replace(VARYING, (v: string) => `${v}\n${GEOMETRY_FLAG_RULES.text(wgsl ? "wgsl" : "glsl")}\n`)
    .replace(NORMAL_READ, (read: string) => `${read}\nif (mycoPlanarReceiverPixel(${flags})) {${leave}}\n`);
}

/** Babylon's weight for the reflection: Schlick's Fresnel towards white, whatever the surface's roughness (both languages). */
const SCHLICK = /fresnelSchlickGGX(?:Vec3)?\(max\(dot\(csNormal,-csViewDirection\),0\.0\),F0,\s*vec3f?\(1\.\)\)/;

/**
 * `shader` weighing the reflection as the material weighs its environment's: by the split-sum environment BRDF for the
 * surface's roughness (Karis's analytic fit, as Unreal's `EnvBRDFApprox` weighs SSR), not by Schlick's Fresnel alone.
 * Schlick's reaches 1 at grazing angles on every surface, so a rough apple's rim became a hard-edged copy of whatever
 * the ray hit (the ground beside a fruit stall), where its own shading reflects a little of a blurred environment.
 * Unreal also stops the reflection under 2% reflectance (its F90), as the material does.
 */
function weighedByRoughness(shader: string): string {
  const wgsl = shader.includes("vec3f");
  if (!SCHLICK.test(shader) || !VARYING.test(shader)) throw new Error("Babylon's screen-space reflection shaders changed: check ssrShaders.ts");
  const fn = wgsl
    ? "fn mycoSsrWeight(NoV: f32,F0: vec3f,roughness: f32)->vec3f {let r=roughness*vec4f(-1.0,-0.0275,-0.572,0.022)+vec4f(1.0,0.0425,1.04,-0.04);let a004=min(r.x*r.x,exp2(-9.28*NoV))*r.x+r.y;let AB=vec2f(-1.04,1.04)*a004+r.zw;return F0*AB.x+clamp(50.0*F0.g,0.0,1.0)*AB.y;}"
    : "vec3 mycoSsrWeight(float NoV,vec3 F0,float roughness) {vec4 r=roughness*vec4(-1.0,-0.0275,-0.572,0.022)+vec4(1.0,0.0425,1.04,-0.04);float a004=min(r.x*r.x,exp2(-9.28*NoV))*r.x+r.y;vec2 AB=vec2(-1.04,1.04)*a004+r.zw;return F0*AB.x+clamp(50.0*F0.g,0.0,1.0)*AB.y;}";
  return shader
    .replace(VARYING, (v: string) => `${v}\n${fn}\n`)
    .replace(SCHLICK, "mycoSsrWeight(max(dot(csNormal,-csViewDirection),0.0),F0,1.0-reflectivity.a)");
}

/** `shader` for smooth surfaces only. The geometry pass keeps a surface's smoothness in its reflectivity's alpha. */
function smoothOnly(shader: string): string {
  const least = (1 - SSR_MAX_ROUGHNESS).toFixed(3);
  const fade = `clamp((reflectivity.a-${least})/${(SSR_MAX_ROUGHNESS / 2).toFixed(3)},0.0,1.0)`;
  const wgsl = shader.includes("vec3f");
  const facing = "max(dot(csNormal,-csViewDirection),0.0)";
  const weight = `mycoSsrWeight(${facing},reflectivity.rgb,1.0-reflectivity.a)*${wgsl ? "uniforms." : ""}strength*${fade}`;
  const nothing = wgsl ? "{fragmentOutputs.color=vec4f(0.);return fragmentOutputs;}" : "{gl_FragColor=vec4(0.);return;}";
  const vec3 = wgsl ? "vec3f" : "vec3";
  if (!TOO_LITTLE.test(shader) || !BLEND.test(shader) || TRACE.test(shader) !== shader.includes("rayHasHit")) throw new Error("Babylon's screen-space reflection shaders changed: check ssrShaders.ts");
  return shader
    .replace(TOO_LITTLE, (_, test: string) => `if (${test} || reflectivity.a<=${least})`)
    .replace(BLEND, `reflectionMultiplier=max(reflectionMultiplier*${fade}-${vec3}(${LEAST_WEIGHT}),${vec3}(0.0))/${1 - LEAST_WEIGHT};`)
    .replace(TRACE, `#ifdef SSR_USE_BLUR\nif (all(${wgsl ? `${weight}<=vec3f(${LEAST_WEIGHT})` : `lessThanEqual(${weight},vec3(${LEAST_WEIGHT}))`})) ${nothing}\n#endif\n`);
}

ShaderStore.ShadersStore[screenSpaceReflection2PixelShader.name] = notPlanar(weighedByRoughness(smoothOnly(screenSpaceReflection2PixelShader.shader)), false);
ShaderStore.ShadersStore[screenSpaceReflection2BlurCombinerPixelShader.name] = notPlanar(weighedByRoughness(smoothOnly(screenSpaceReflection2BlurCombinerPixelShader.shader)), true);
ShaderStore.ShadersStoreWGSL[screenSpaceReflection2PixelShaderWGSL.name] = notPlanar(weighedByRoughness(smoothOnly(screenSpaceReflection2PixelShaderWGSL.shader)), false);
ShaderStore.ShadersStoreWGSL[screenSpaceReflection2BlurCombinerPixelShaderWGSL.name] = notPlanar(weighedByRoughness(smoothOnly(screenSpaceReflection2BlurCombinerPixelShaderWGSL.shader)), true);
