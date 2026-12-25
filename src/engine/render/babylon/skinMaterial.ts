/**
 * The `skin` built-in shader on Babylon's PBR material (ADR 0691 §2): a Myco material plugin (the shared base, ADR
 * 0225) that splits skin's diffuse light out for the subsurface pass, or shades it pre-integrated without the pass, and
 * gives it a second, rougher specular lobe.
 *
 * Where the code goes (`pbrInjection.ts`, ADR 0222, and Babylon's named points):
 * - `CUSTOM_FRAGMENT_DEFINITIONS`: the skin lobes (`render/skinShading.ts`), the per-pixel globals the lighting reads
 *   (shape distances, the second lobe, the specular strength, the curvature), the maps, and the pre-integrated lookup;
 * - `CUSTOM_FRAGMENT_MAIN_BEGIN`: the globals from the uniforms and maps, and the curvature (the curvature map, or the
 *   screen-space `fwidth(N) / fwidth(P)` of the interpolated normal, in 1/mm). A skin shader graph (the `skin` target)
 *   writes the same globals later, before the lights (its plugin comes after this one);
 * - `reflectanceFactors`: the F0 factor times the specular map's red (`specularIntensity` is Babylon's F0 factor,
 *   0.04 × it), so the direct and the environment's specular both follow the map;
 * - `directDiffuse` (without the subsurface pass): each light's diffuse through the pre-integrated lookup at its
 *   unclamped N·L and the pixel's curvature, per channel scaled by the profile's shape distance;
 * - `directSpecular`: each light's specular times the dual-lobe factor;
 * - `finalDiffuse`: the environment's specular mixed with a second prefiltered read at the second roughness (not under
 *   dynamic GI's gather, `MYCO_GI`, whose specular serves both lobes and whose diffuse is Babylon's irradiance, ADR 0784 §6);
 * - `CUSTOM_FRAGMENT_MAIN_END` (with the subsurface pass): `subsurfaceFragmentOutput` writes the pixel's diffuse light
 *   before albedo (Babylon's irradiance over the albedo) and its profile id into the render pass's diffuse target.
 *
 * Translucency is Babylon's diffuse transmission (`subSurface.isTranslucencyEnabled`, `translucency` its intensity, the
 * thickness map in green, tinted by the scattering colour), as light from behind only: `directDiffuse` and
 * `TRANSLUCENCY` keep the whole front diffuse and leave out the environment seen through the skin. A `thick` profile
 * (ADR 0785 §5.3) takes the thickness from the lights' shadow maps (`MYCO_SSS_THICK`, `skinThickTransmissionPerLight`, at
 * `lightShadow` through the contact-shadow plugin, which owns that point; on WebGL2 only from PCSS maps and cubes).
 *
 * **The frame's profiles and visibility** (`SkinScene`, one per Babylon scene): every live skin plugin registers
 * itself, and its profile goes in the scene's `SubsurfaceProfileTable` (rebuilt only when a profile changes), which
 * hands each plugin its id. Each draw of a skin material records the scene's frame id (`hardBindForSubMesh`, one
 * assignment), so before a frame the renderer asks `subsurfaceFrame` whether skin drew in the last rendered frame (a
 * frame the graph skipped while rebuilding keeps the last answer) and gets the frame's `SubsurfaceFrameInput` or null.
 * Nothing allocates per frame.
 *
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { SubsurfaceQuality } from "../../core/graphics";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { defaultMaterialSettings, type MaterialSettings, type SubsurfaceMode } from "../../scene/material";
import { Graphics } from "../Graphics";
import type { SlotContribution } from "../feature/slots";
import { SKIN_SHADING } from "../skinShading";
import { THICK_TRANSMISSION_RULES } from "../thickTransmission";
import {
  anonymousDiffusionProfile,
  bakePreintegratedSkin,
  packDiffusionProfileRow,
  PREINTEGRATED_MAX_CURVATURE,
  SUBSURFACE_PROFILE_ROW_FLOATS,
  SUBSURFACE_SAMPLES,
  SubsurfaceProfileTable,
  type DiffusionProfile,
  type SubsurfaceFrameInput,
  type SubsurfaceMember,
  type SubsurfaceScene,
} from "../subsurface";
import { shaderSource } from "../shaderSource/shaderSource";
import { linearColor3 } from "./linearColor";
import { compiledWith } from "./effectDefines";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import type { PbrLanguage } from "./pbrInjection";
import { SUBSURFACE_DEFINE, subsurfaceFragmentOutput } from "./subsurfaceOutput";
import { virtualShadowMaterialState } from "./virtualShadowMaterial";

/**
 * What the `subsurface` shader (ADR 0785 §5.2, `subsurfaceMaterial.ts`) changes on the plugin: no dual lobe, the
 * subsurface mask (0–1, times the mask map's red when there is one), and whether it scatters (blurred by the pass, with
 * the profile's transmission) or only transmits (no blur, no pre-integration).
 */
export interface SubsurfaceShading {
  mask: number;
  /** A graph computes the mask per pixel (`mycoSssMaskValue`, after the plugin sets it from `mask`): the mask compiles in. */
  perPixel?: boolean;
  mode: SubsurfaceMode;
}

/** A skin material's values (ADR 0691 §2), as the shader takes them: the scattering colour linear. */
export interface SkinParams {
  scatteringColor: readonly [number, number, number];
  /** Millimetres. */
  scatteringRadius: number;
  translucency: number;
  secondaryRoughness: number;
  lobeMix: number;
  /**
   * ADR 0785 §5.2: the material's diffusion profile (an asset, resolved), or null or absent: the inline scattering
   * colour and radius as an anonymous profile, with ADR 0691's translucency, so the material renders as before profiles.
   */
  profile?: DiffusionProfile | null;
  /** The `subsurface` shader's shading; absent or null for skin and the eye's sclera (dual lobe, always scattered). */
  subsurface?: SubsurfaceShading | null;
}

/** The plugin's name on a material. */
export const SKIN_PLUGIN = "MycoSkin";

/** A skin material asset's settings as the plugin takes them: the scattering colour made linear; `profile` resolved. */
export function skinParams(s: Pick<MaterialSettings, "scatteringColor" | "scatteringRadius" | "translucency" | "secondaryRoughness" | "lobeMix">, profile: DiffusionProfile | null = null): SkinParams {
  const c = linearColor3(s.scatteringColor);
  return { scatteringColor: [c.r, c.g, c.b], scatteringRadius: s.scatteringRadius, translucency: s.translucency, secondaryRoughness: s.secondaryRoughness, lobeMix: s.lobeMix, profile };
}

/** The skin shader's defaults (`defaultMaterialSettings("skin")`). */
export const DEFAULT_SKIN_PARAMS: Readonly<SkinParams> = skinParams(defaultMaterialSettings("skin"));

class SkinDefines extends MaterialDefines {
  MYCO_SKIN = false;
  [SUBSURFACE_DEFINE] = false;
  MYCO_SKIN_PREINTEGRATED = false;
  MYCO_SKIN_SPECMAP = false;
  MYCO_SKIN_CURVMAP = false;
  /** Skin's second, rougher specular lobe (off for the `subsurface` shader). */
  MYCO_SKIN_DUAL = false;
  /** ADR 0785 §5.3: the profile's `prePostScatter` texturing: √albedo before and after the blur. */
  MYCO_SSS_PREPOST = false;
  /** ADR 0785 §5.1: the profile's diffuse shading power isn't 1. */
  MYCO_SSS_POWER = false;
  /** ADR 0785 §5.2: the `subsurface` shader's mask (a value below 1 or a map). */
  MYCO_SSS_MASK = false;
  /**
   * ADR 0785 §5.3: the profile's `thick` transmission takes its thickness from the lights' shadow maps
   * (`skinThickTransmissionPerLight`; WebGL2 reads PCSS maps and cubes only).
   */
  MYCO_SSS_THICK = false;
  MYCO_SSS_MASKMAP = false;
}

/** Whether the tier runs the subsurface pass (else skin is shaded pre-integrated). */
const scattered = (): boolean => Graphics.tier.subsurface !== "off";

const LUT_SAMPLER = "mycoSkinLut";
const SPEC_SAMPLER = "mycoSkinSpecular";
const CURV_SAMPLER = "mycoSkinCurvature";
const MASK_SAMPLER = "mycoSssMaskMap";
/** The pre-integrated lookup's size: N·L across, curvature × shape distance down. */
const LUT_WIDTH = 64;
const LUT_HEIGHT = 32;

/** The per-pixel values the lighting reads: a private global each (the clustered loop has none of `main`'s locals). */
const GLOBALS = shaderSource(/* KSL */ `
GLOBAL(KV3, mycoSkinD);
GLOBAL(KV2, mycoSkinLobe);
GLOBAL(KF, mycoSkinSpec);
GLOBAL(KF, mycoSkinCurv);
GLOBAL(KF, mycoSkinWhole);
GLOBAL(KF, mycoSssMaskValue);
`);

/** Language-specific spellings of the glue. */
interface Glue {
  sampler: (name: string) => string;
  sample: (name: string) => string;
  uniform: (name: string) => string;
  normal: string;
  position: string;
  vec2: string;
  vec3: string;
  vec4: string;
  lut: (uv: string) => string;
}

const GLUE: Record<PbrLanguage, Glue> = {
  wgsl: {
    sampler: (name) => `var ${name}Sampler: sampler;\nvar ${name}: texture_2d<f32>;`,
    sample: (name) => `textureSample(${name}, ${name}Sampler, fragmentInputs.vMainUV1)`,
    uniform: (name) => `uniforms.${name}`,
    normal: "fragmentInputs.vNormalW",
    position: "fragmentInputs.vPositionW",
    vec2: "vec2f",
    vec3: "vec3f",
    vec4: "vec4f",
    lut: (uv) => `textureSampleLevel(${LUT_SAMPLER}, ${LUT_SAMPLER}Sampler, ${uv}, 0.0).r`,
  },
  glsl: {
    sampler: (name) => `uniform sampler2D ${name};`,
    sample: (name) => `texture(${name}, vMainUV1)`,
    uniform: (name) => name,
    normal: "vNormalW",
    position: "vPositionW",
    vec2: "vec2",
    vec3: "vec3",
    vec4: "vec4",
    lut: (uv) => `textureLod(${LUT_SAMPLER}, ${uv}, 0.0).r`,
  },
};

/**
 * The pre-integrated lookup per channel: across, N·L (−1…1); down, curvature × the channel's shape distance over the
 * lookup's range (the bake's profile has a 1 mm distance, and Penner's integral depends on curvature × distance alone).
 * Sampled at level 0: the clustered loop isn't uniform control flow.
 */
function preintegrated(language: PbrLanguage): string {
  const g = GLUE[language];
  const wgsl = language === "wgsl";
  const k = (1 / PREINTEGRATED_MAX_CURVATURE).toFixed(6);
  const body = [
    `${wgsl ? "let" : "float"} u = clamp(ndl * 0.5 + 0.5, 0.0, 1.0);`,
    `${wgsl ? "let" : "vec3"} v = clamp(curv * ${k} * mycoSkinD, ${g.vec3}(0.0), ${g.vec3}(1.0));`,
    `return ${g.vec3}(${g.lut(`${g.vec2}(u, v.r)`)}, ${g.lut(`${g.vec2}(u, v.g)`)}, ${g.lut(`${g.vec2}(u, v.b)`)});`,
  ].join("\n");
  return wgsl ? `fn mycoSkinPreintegrated(ndl: f32, curv: f32) -> vec3f {\n${body}\n}` : `vec3 mycoSkinPreintegrated(float ndl, float curv) {\n${body}\n}`;
}

/** The definitions: the maps, the globals, the lobes and the lookup. */
function definitions(language: PbrLanguage): string {
  const g = GLUE[language];
  return [
    `#ifdef MYCO_SKIN_SPECMAP\n${g.sampler(SPEC_SAMPLER)}\n#endif`,
    `#ifdef MYCO_SKIN_CURVMAP\n${g.sampler(CURV_SAMPLER)}\n#endif`,
    `#ifdef MYCO_SSS_MASKMAP\n${g.sampler(MASK_SAMPLER)}\n#endif`,
    GLOBALS.text(language),
    SKIN_SHADING.text(language),
    `#ifdef MYCO_SKIN_PREINTEGRATED\n${g.sampler(LUT_SAMPLER)}\n${preintegrated(language)}\n#endif`,
    `#ifdef MYCO_SSS_THICK\n${THICK_TRANSMISSION_RULES.text(language)}\n#endif`,
  ].join("\n");
}

/** The globals from the uniforms and maps, and the curvature, at the top of `main` (uniform control flow, for `fwidth`). */
function mainBegin(language: PbrLanguage): string {
  const g = GLUE[language];
  const max = PREINTEGRATED_MAX_CURVATURE.toFixed(6);
  return [
    "mycoSkinSpec = 1.0;", // read outside the skin define (the reflectance factors' point), so always set
    `mycoSkinD = ${g.vec3}(1.0);`,
    `mycoSkinLobe = ${g.vec2}(0.6, 0.0);`,
    "mycoSkinCurv = 0.0;",
    "mycoSkinWhole = 0.0;",
    "mycoSssMaskValue = 1.0;",
    "#ifdef MYCO_SKIN",
    "mycoSkinWhole = 1.0;",
    `mycoSkinD = ${g.uniform("mycoSkinScatter")}.xyz;`,
    `mycoSkinLobe = ${g.uniform("mycoSkinLobes")}.xy;`,
    "#ifdef MYCO_SKIN_SPECMAP",
    `mycoSkinSpec = ${g.sample(SPEC_SAMPLER)}.r;`,
    "#endif",
    "#ifdef MYCO_SSS_MASK",
    `mycoSssMaskValue = ${g.uniform("mycoSssParams")}.x;`,
    "#ifdef MYCO_SSS_MASKMAP",
    `mycoSssMaskValue = mycoSssMaskValue * ${g.sample(MASK_SAMPLER)}.r;`,
    "#endif",
    "#endif",
    "#ifdef MYCO_SKIN_PREINTEGRATED",
    "#ifdef MYCO_SKIN_CURVMAP",
    `mycoSkinCurv = ${g.sample(CURV_SAMPLER)}.r * ${max};`,
    "#elif defined(NORMAL)",
    `mycoSkinCurv = length(fwidth(${g.normal})) / max(length(fwidth(${g.position})) * 1000.0, 0.00000001);`,
    "#endif",
    "#endif",
    "#endif",
  ].join("\n");
}

/**
 * Each light's diffuse. Skin's translucency only adds light from behind (Babylon's diffuse transmission, past the
 * terminator), as Unreal's subsurface models do: Babylon's slab model also keeps only `1 − translucency` of the front's
 * diffuse, which left a face lit at 0.3 and red, so the front is Babylon's whole diffuse again. Pre-integrated (without
 * the subsurface pass): that diffuse scaled on the lit side (keeping its terms), the wrap past the terminator.
 */
function directDiffuse(language: PbrLanguage): string {
  const decl = language === "wgsl" ? "let skinPre: vec3f" : "vec3 skinPre";
  return [
    "#if defined(MYCO_SKIN) && defined(SS_TRANSLUCENCY) && !defined(SS_TRANSLUCENCY_LEGACY)",
    "info.diffuse = computeDiffuseLighting(preInfo, lightColor);",
    "#endif",
    "#ifdef MYCO_SKIN_PREINTEGRATED",
    `${decl} = mycoSkinPreintegrated(preInfo.NdotLUnclamped, mycoSkinCurv);`,
    "if (preInfo.NdotLUnclamped > 0.0) {",
    "info.diffuse = info.diffuse * skinPre / max(preInfo.NdotL, 0.0001);",
    "} else {",
    "info.diffuse = lightColor * skinPre * preInfo.attenuation;",
    "}",
    "#endif",
    // ADR 0785 §5.1: the profile's diffuse shading power, an exponent on N·L for strongly scattering surfaces.
    "#ifdef MYCO_SSS_POWER",
    `info.diffuse = info.diffuse * pow(max(preInfo.NdotL, 0.0001), ${GLUE[language].uniform("mycoSssParams")}.y - 1.0);`,
    "#endif",
  ].join("\n");
}

/**
 * The environment's diffuse: the whole front, as the lights' (`directDiffuse`), and none of the environment seen
 * through the skin (Babylon's `refractionIrradiance`, the sky behind a head tinted by the scattering colour, which
 * reddened every face under an open sky). Translucency is the lights' back-light alone.
 */
// One line each, read through the `mycoSkinWhole` global (1 for skin): preprocessor lines inside Babylon's expression
// broke the WGSL Babylon compiles.
const TRANSLUCENCY = {
  translucencyFront: "mix(1.0 - subSurfaceOut.translucencyIntensity, 1.0, mycoSkinWhole)",
  translucencyIrradiance: "subSurfaceOut.refractionIrradiance * (1.0 - mycoSkinWhole)",
};

/** Each light's specular: the material's lobe and the second, mixed. */
const DIRECT_SPECULAR = [
  "#ifdef MYCO_SKIN_DUAL",
  "info.specular = info.specular * mycoSkinLobeFactor(max(dot(N, preInfo.H), 0.0), preInfo.NdotL, preInfo.NdotV, preInfo.roughness, mycoSkinLobe.x, mycoSkinLobe.y);",
  "#endif",
].join("\n");

/** The environment's specular: Babylon's, mixed with a second read along the same reflection at the second roughness. */
function environment(language: PbrLanguage): string {
  const wgsl = language === "wgsl";
  const u = GLUE[language].uniform;
  return [
    // ADR 0784 §6: under dynamic GI's gather (`MYCO_GI`) the primary lobe's radiance is already the gather's specular, and
    // the cube's second read would bring the environment back: the gather's specular stands for both lobes.
    "#if defined(MYCO_SKIN_DUAL) && defined(REFLECTION) && !defined(MYCO_GI)",
    "{",
    ...(wgsl
      ? ["let skinCoords = createReflectionCoords(fragmentInputs.vPositionW, normalW", "#ifdef ANISOTROPIC", ", anisotropicOut", "#endif", ");"]
      : ["#ifdef REFLECTIONMAP_3D", "vec3 skinCoords;", "#else", "vec2 skinCoords;", "#endif", "vec4 skinEnv;", "createReflectionCoords(vPositionW, normalW,", "#ifdef ANISOTROPIC", "anisotropicOut,", "#endif", "skinCoords);"]),
    wgsl
      ? "let skinEnv: vec3f = sampleReflectionTexture(convertRoughnessToAverageSlope(mycoSkinLobe.x), uniforms.vReflectionMicrosurfaceInfos, uniforms.vReflectionInfos, uniforms.vReflectionColor"
      : "sampleReflectionTexture(convertRoughnessToAverageSlope(mycoSkinLobe.x), vReflectionMicrosurfaceInfos, vReflectionInfos, vReflectionColor",
    "#if defined(LODINREFLECTIONALPHA) && !defined(REFLECTIONMAP_SKYBOX)",
    ", NdotVUnclamped",
    "#endif",
    "#ifdef LINEARSPECULARREFLECTION",
    ", mycoSkinLobe.x",
    "#endif",
    wgsl ? ", reflectionSampler, reflectionSamplerSampler, skinCoords" : ", reflectionSampler, skinCoords",
    "#ifndef LODBASEDMICROSFURACE",
    wgsl ? ", reflectionLowSampler, reflectionLowSamplerSampler, reflectionHighSampler, reflectionHighSamplerSampler" : ", reflectionSamplerLow, reflectionSamplerHigh",
    "#endif",
    "#ifdef REALTIME_FILTERING",
    `, ${u("vReflectionFilteringInfo")}`,
    "#endif",
    wgsl ? ").rgb;" : ", skinEnv);",
    `finalRadianceScaled = mix(finalRadianceScaled, skinEnv${wgsl ? "" : ".rgb"} * colorSpecularEnvironmentReflectance * ${u("vLightingIntensity")}.z, mycoSkinLobe.y);`,
    "}",
    "#endif",
  ].join("\n");
}

/**
 * ADR 0785 §5.3: each of the mesh's first lights' row of the virtual maps' forward light records (−1: none, the sun, or a
 * light without maps this frame), whether the draw reads the mask or the lookup. Kept array: nothing made per draw.
 */
function bindThickRecords(ubo: UniformBuffer, scene: Scene, subMesh: SubMesh): void {
  const vsm = virtualShadowMaterialState(scene);
  thickRecords.fill(-1);
  if (vsm) {
    const sources = subMesh.getMesh().lightSources;
    const n = Math.min(sources.length, THICK_RECORD_LIGHTS);
    for (let i = 0; i < n; i++) if (sources[i] !== vsm.sun) thickRecords[i] = vsm.forwardLight(sources[i]);
  }
  ubo.updateFloat4("mycoThickRecords0", thickRecords[0]!, thickRecords[1]!, thickRecords[2]!, thickRecords[3]!);
  ubo.updateFloat4("mycoThickRecords1", thickRecords[4]!, thickRecords[5]!, thickRecords[6]!, thickRecords[7]!);
}

/** What `bindThickRecords` reads for `subMesh`, one `put` each (ADR 0735). */
function thickRecordValues(put: (value: unknown) => void, subMesh: SubMesh): void {
  const mesh = subMesh.getMesh();
  const vsm = virtualShadowMaterialState(mesh.getScene());
  put(!!vsm);
  if (!vsm) return;
  const sources = mesh.lightSources;
  const n = Math.min(sources.length, THICK_RECORD_LIGHTS);
  put(n);
  for (let i = 0; i < n; i++) put(sources[i] !== vsm.sun ? vsm.forwardLight(sources[i]) : -1);
}

/** The mesh's lights with a virtual-map record uniform for thick transmission (as the virtual shadows' slots, eight). */
const THICK_RECORD_LIGHTS = 8;
const thickRecords = new Float32Array(THICK_RECORD_LIGHTS);

/**
 * ADR 0785 §5.3, thick transmission: light `{X}`'s statement at the `lightShadow` point, which the contact-shadow plugin
 * owns and appends this to. Where the light's shadow map holds the pixel, the thickness is the distance from where the
 * light first met the object to the pixel (`thickTransmission.ts`' rules). The profile's transmittance at that thickness
 * (no thinner than its range's low end) is added to the transmitted light unshadowed, since the thickness already holds
 * what's between the light and the pixel: Babylon multiplies its own by `shadow`, which a back face facing away from the
 * light always is, so its share is zeroed. The statement runs first at the point, before the factors the other plugins
 * put on `shadow` or the light: the cloud shadows' (ADR 0723) it takes itself (the sun under a cloud transmits less); a
 * light cookie's (ADR 0785 §2.4) and contact shadows' (ADR 0688, screen-space detail the thickness already holds) it
 * leaves out. Elsewhere (no map, outside it, an exponential map) the thickness map's transmittance stays, shadowed as
 * Babylon does.
 *
 * WGSL (`thickWgsl`): a sun cascade (the cascade Babylon chose, PCF or PCSS), a plain directional or spot map (PCF or
 * PCSS: the depth attachment, read with `textureLoad`), a point light's cube (Poisson or unfiltered: the distance
 * metric), the sun's virtual shadow maps (ADR 0782, `mycoVsmSunDepths`, with the mask or the lookup) and a spot or point
 * light's virtual maps (`mycoVsmLocalDepths`, from its forward record: `mycoThickRecords0/1`, bound by the skin plugin
 * whichever the draw reads, since the virtual shadows' own slot uniforms hold mask slots when the mask fits).
 *
 * GLSL (`thickGlsl`, WebGL2): Babylon binds a PCF map only as `sampler2DShadow`/`sampler2DArrayShadow` (the depth
 * attachment with its compare mode on, which a WebGL2 texture holds as texture state: sampled through any other sampler
 * type its results are undefined, OpenGL ES 3.0 §3.8.16), and leaves the colour target holding the depth metric
 * unbound, so a PCF map can't say where the light first met the object: those lights keep the thickness map's. A PCSS
 * map is also bound as `depthTexture{X}`, its colour target with Babylon's metric (`shadowMapVertexMetric`:
 * `(±clip z + depthValues.x) / depthValues.y`, affine along the light's ray), so the cascades' and a plain map's read it
 * (`texelFetch`), as does a point light's cube (unchanged: the distance metric). WebGL2 has no virtual shadow maps.
 */
export function skinThickTransmissionPerLight(language: PbrLanguage = "wgsl", ubo = true): string {
  return language === "wgsl" ? thickWgsl() : thickGlsl(ubo);
}

function thickWgsl(): string {
  return `#if defined(MYCO_SSS_THICK) && defined(SS_TRANSLUCENCY) && !defined(SS_TRANSLUCENCY_LEGACY)
{
var mycoThickMap: f32 = -1.0;
#ifdef SHADOW{X}
#if defined(SHADOWCSM{X})
#if defined(SHADOWPCF{X}) || defined(SHADOWPCSS{X})
if (index{X} >= 0 && index{X} < SHADOWCSMNUM_CASCADES{X}) {
let mycoThickClip = vPositionFromLight{X}[index{X}];
let mycoThickSize = vec2f(textureDimensions(shadowTexture{X}));
let mycoThickUv = clamp(0.5 * mycoThickClip.xy / mycoThickClip.w + vec2f(0.5), vec2f(0.0), vec2f(1.0));
let mycoThickDepth = textureLoad(shadowTexture{X}, vec2i(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), index{X}, 0);
let mycoThickM = uniforms.lightMatrix{X}[index{X}];
let mycoThickGrad = dot(vec3f(mycoThickM[0].z, mycoThickM[1].z, mycoThickM[2].z), normalize(light{X}.vLightData.xyz));
if (abs(mycoThickGrad) > 0.0) {
mycoThickMap = mycoThickOrtho(mycoThickClip.z / mycoThickClip.w, mycoThickDepth, 1.0 / mycoThickGrad);
}
}
#endif
#elif defined(SHADOWCUBE{X})
#if !defined(SHADOWESM{X}) && !defined(SHADOWCLOSEESM{X})
{
var mycoThickDir = fragmentInputs.vPositionW - light{X}.vLightData.xyz;
let mycoThickAway = length(mycoThickDir);
mycoThickDir = normalize(mycoThickDir);
mycoThickDir.y = -mycoThickDir.y;
#ifndef SHADOWFLOAT
let mycoThickValue = unpack(textureSampleLevel(shadowTexture{X}, shadowTexture{X}Sampler, mycoThickDir, 0.0));
#else
let mycoThickValue = textureSampleLevel(shadowTexture{X}, shadowTexture{X}Sampler, mycoThickDir, 0.0).x;
#endif
mycoThickMap = mycoThickDistance(mycoThickAway, mycoThickValue, light{X}.depthValues);
}
#endif
#elif defined(SHADOWPCF{X}) || defined(SHADOWPCSS{X})
{
let mycoThickClip = fragmentInputs.vPositionFromLight{X};
let mycoThickUv = 0.5 * mycoThickClip.xy / mycoThickClip.w + vec2f(0.5);
if (mycoThickClip.w > 0.0 && all(mycoThickUv >= vec2f(0.0)) && all(mycoThickUv <= vec2f(1.0))) {
let mycoThickSize = vec2f(textureDimensions(shadowTexture{X}));
let mycoThickDepth = textureLoad(shadowTexture{X}, vec2i(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), 0);
#ifdef DIRLIGHT{X}
let mycoThickGrad = dot(vec3f(uniforms.lightMatrix{X}[0].z, uniforms.lightMatrix{X}[1].z, uniforms.lightMatrix{X}[2].z), normalize(light{X}.vLightData.xyz));
if (abs(mycoThickGrad) > 0.0) {
mycoThickMap = mycoThickOrtho(mycoThickClip.z / mycoThickClip.w, mycoThickDepth, 1.0 / mycoThickGrad);
}
#else
mycoThickMap = mycoThickPerspective(uniforms.lightMatrix{X} * vec4f(light{X}.vLightData.xyz, 1.0), mycoThickClip, mycoThickDepth, distance(fragmentInputs.vPositionW, light{X}.vLightData.xyz));
#endif
}
}
#endif
#endif
#ifdef MYCO_VSM_DIRECT
if (abs(f32({X}) - uniforms.mycoVsm.x) < 0.5) {
let mycoThickVsm = mycoVsmSunDepths(fragmentInputs.vPositionW, distance(scene.vEyePosition.xyz, fragmentInputs.vPositionW), uniforms.mycoVsmView, uniforms.mycoVsmPools);
if (mycoThickVsm.z > 0.0) {
mycoThickMap = mycoThickOrtho(mycoThickVsm.x, mycoThickVsm.y, mycoThickVsm.z);
}
}
if ({X} < ${THICK_RECORD_LIGHTS}) {
let mycoThickRecord = select(uniforms.mycoThickRecords1[{X} % 4], uniforms.mycoThickRecords0[{X} % 4], {X} < 4);
if (mycoThickRecord >= 0.0) {
let mycoThickLocal = mycoVsmLocalDepths(u32(mycoThickRecord), fragmentInputs.vPositionW, mycoVsmFootprint, uniforms.mycoVsm.z, uniforms.mycoVsmPools.zw);
if (mycoThickLocal.w >= 0.0) {
mycoThickMap = mycoThickPerspective(vec4f(0.0, 0.0, mycoThickLocal.x, mycoThickLocal.y), vec4f(0.0, 0.0, mycoThickLocal.z, 1.0), mycoThickLocal.w, distance(fragmentInputs.vPositionW, light{X}.vLightData.xyz));
}
}
}
#endif
let mycoThickness = mycoThickChoose(mycoThickMap, uniforms.vThicknessParam.x);
if (mycoThickness >= 0.0) {
var mycoThickT = transmittanceBRDF_Burley(uniforms.vTranslucencyColor.rgb, uniforms.vDiffusionDistance, mycoThickness) * subSurfaceOut.translucencyIntensity;
#ifdef MYCO_CLOUD_SHADOW
if (abs(f32({X}) - uniforms.mycoCloudMap.w) < 0.5) { mycoThickT *= mycoCloudLit; }
#endif
diffuseTransmissionBase += computeDiffuseTransmittedLighting(preInfo, diffuse{X}.rgb, mycoThickT);
info.diffuseTransmission = vec3f(0.0);
}
}
#endif`;
}

/**
 * The GLSL statement (see `skinThickTransmissionPerLight`): the metric's thickness, as the WGSL's. A sun's or plain
 * directional map is orthographic: the metric's change per metre along the light is the light matrix's z row on the
 * light's direction over `depthValues.y` (negated with a reversed depth buffer, `USE_REVERSE_DEPTHBUFFER`, which Babylon
 * defines in every shader). A spot light's is perspective, but its metric holds clip z before the divide, so it is
 * affine along the ray too: the perspective rule with w 1, the light's own metric where the ray starts.
 */
function thickGlsl(ubo: boolean): string {
  const light = (name: string): string => (ubo ? `light{X}.${name}` : `${name}{X}`);
  return `#if defined(MYCO_SSS_THICK) && defined(SS_TRANSLUCENCY) && !defined(SS_TRANSLUCENCY_LEGACY)
{
float mycoThickMap = -1.0;
#ifdef SHADOW{X}
#ifdef USE_REVERSE_DEPTHBUFFER
float mycoThickSign = -1.0;
#else
float mycoThickSign = 1.0;
#endif
#if defined(SHADOWCSM{X})
#if defined(SHADOWPCSS{X})
if (index{X} >= 0 && index{X} < SHADOWCSMNUM_CASCADES{X}) {
vec4 mycoThickClip = vPositionFromLight{X}[index{X}];
vec2 mycoThickSize = vec2(textureSize(depthTexture{X}, 0).xy);
vec2 mycoThickUv = clamp(0.5 * mycoThickClip.xy / mycoThickClip.w + vec2(0.5), vec2(0.0), vec2(1.0));
float mycoThickDepth = texelFetch(depthTexture{X}, ivec3(ivec2(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), index{X}), 0).r;
mat4 mycoThickM = lightMatrix{X}[index{X}];
float mycoThickGrad = mycoThickSign * dot(vec3(mycoThickM[0].z, mycoThickM[1].z, mycoThickM[2].z), normalize(${light("vLightData")}.xyz));
if (abs(mycoThickGrad) > 0.0) {
mycoThickMap = mycoThickOrtho(vDepthMetric{X}[index{X}], mycoThickDepth, ${light("depthValues")}.y / mycoThickGrad);
}
}
#endif
#elif defined(SHADOWCUBE{X})
#if !defined(SHADOWESM{X}) && !defined(SHADOWCLOSEESM{X})
{
vec3 mycoThickDir = vPositionW - ${light("vLightData")}.xyz;
float mycoThickAway = length(mycoThickDir);
mycoThickDir = normalize(mycoThickDir);
mycoThickDir.y = -mycoThickDir.y;
#ifndef SHADOWFLOAT
float mycoThickValue = unpack(textureLod(shadowTexture{X}, mycoThickDir, 0.0));
#else
float mycoThickValue = textureLod(shadowTexture{X}, mycoThickDir, 0.0).x;
#endif
mycoThickMap = mycoThickDistance(mycoThickAway, mycoThickValue, ${light("depthValues")});
}
#endif
#elif defined(SHADOWPCSS{X})
{
vec4 mycoThickClip = vPositionFromLight{X};
vec2 mycoThickUv = 0.5 * mycoThickClip.xy / mycoThickClip.w + vec2(0.5);
if (mycoThickClip.w > 0.0 && all(greaterThanEqual(mycoThickUv, vec2(0.0))) && all(lessThanEqual(mycoThickUv, vec2(1.0)))) {
vec2 mycoThickSize = vec2(textureSize(depthTexture{X}, 0));
float mycoThickDepth = texelFetch(depthTexture{X}, ivec2(min(mycoThickUv * mycoThickSize, mycoThickSize - 1.0)), 0).r;
#ifdef DIRLIGHT{X}
float mycoThickGrad = mycoThickSign * dot(vec3(lightMatrix{X}[0].z, lightMatrix{X}[1].z, lightMatrix{X}[2].z), normalize(${light("vLightData")}.xyz));
if (abs(mycoThickGrad) > 0.0) {
mycoThickMap = mycoThickOrtho(vDepthMetric{X}, mycoThickDepth, ${light("depthValues")}.y / mycoThickGrad);
}
#else
float mycoThickFrom = (mycoThickSign * (lightMatrix{X} * vec4(${light("vLightData")}.xyz, 1.0)).z + ${light("depthValues")}.x) / ${light("depthValues")}.y;
mycoThickMap = mycoThickPerspective(vec4(0.0, 0.0, mycoThickFrom, 1.0), vec4(0.0, 0.0, vDepthMetric{X}, 1.0), mycoThickDepth, distance(vPositionW, ${light("vLightData")}.xyz));
#endif
}
}
#endif
#endif
float mycoThickness = mycoThickChoose(mycoThickMap, vThicknessParam.x);
if (mycoThickness >= 0.0) {
vec3 mycoThickT = transmittanceBRDF_Burley(vTranslucencyColor.rgb, vDiffusionDistance, mycoThickness) * subSurfaceOut.translucencyIntensity;
#ifdef MYCO_CLOUD_SHADOW
if (abs(float({X}) - mycoCloudMap.w) < 0.5) { mycoThickT *= mycoCloudLit; }
#endif
diffuseTransmissionBase += computeDiffuseTransmittedLighting(preInfo, diffuse{X}.rgb, mycoThickT);
info.diffuseTransmission = vec3(0.0);
}
}
#endif`;
}

/** The plugin's code in one language, slot by slot (`slotContribution`). */
function skinCode(language: PbrLanguage) {
  const g = GLUE[language];
  return {
    definitions: definitions(language),
    begin: mainBegin(language),
    // The diffuse light before albedo: Babylon's irradiance (direct and environment diffuse, after albedo) over it; for a
    // `prePostScatter` profile, before √albedo (ADR 0785 §5.3: the pass multiplies by √albedo again after the blur).
    // With the `subsurface` shader's mask, the mask too.
    end: [
      "#ifdef MYCO_SSS_PREPOST",
      "#ifdef MYCO_SSS_MASK",
      subsurfaceFragmentOutput(language, `irradiance / max(sqrt(surfaceAlbedo), ${g.vec3}(0.0001))`, `${g.uniform("mycoSkinScatter")}.w`, "mycoSssMaskValue"),
      "#else",
      subsurfaceFragmentOutput(language, `irradiance / max(sqrt(surfaceAlbedo), ${g.vec3}(0.0001))`, `${g.uniform("mycoSkinScatter")}.w`),
      "#endif",
      "#else",
      "#ifdef MYCO_SSS_MASK",
      subsurfaceFragmentOutput(language, `irradiance / max(surfaceAlbedo, ${g.vec3}(0.0001))`, `${g.uniform("mycoSkinScatter")}.w`, "mycoSssMaskValue"),
      "#else",
      subsurfaceFragmentOutput(language, `irradiance / max(surfaceAlbedo, ${g.vec3}(0.0001))`, `${g.uniform("mycoSkinScatter")}.w`),
      "#endif",
      "#endif",
    ].join("\n"),
    reflectanceFactors: `${g.vec4}(${g.uniform("vMetallicReflectanceFactors")}.rgb, ${g.uniform("vMetallicReflectanceFactors")}.a * mycoSkinSpec)`,
    directDiffuse: directDiffuse(language),
    directSpecular: DIRECT_SPECULAR,
    finalDiffuse: environment(language),
  };
}

/** What each lighting slot's code reads (`slots.ts`): the G-buffer's fields and the slot's own context. */
const READS = {
  directDiffuse: ["color", "atten", "ndl", "diffuse"],
  translucency: ["translucency"],
  translucencyIrradiance: ["transmitted"],
  directSpecular: ["normal_w", "roughness", "ndl", "specular"],
  finalDiffuse: ["normal_w", "pos_w", "env_radiance"],
};

/** The plugin's contribution: the same in every instance, so built once. */
let contribution: SlotContribution | null = null;
function skinContribution(): SlotContribution {
  if (contribution) return contribution;
  const w = skinCode("wgsl");
  const l = skinCode("glsl");
  return (contribution = {
    owner: SKIN_PLUGIN,
    uniforms: [
      { name: "mycoSkinScatter", type: "vec4f" },
      { name: "mycoSkinLobes", type: "vec4f" },
      { name: "mycoSssParams", type: "vec4f" },
      // ADR 0785 §5.3: each of the first eight lights' forward virtual-map record (−1: none), for thick transmission.
      { name: "mycoThickRecords0", type: "vec4f" },
      { name: "mycoThickRecords1", type: "vec4f" },
    ],
    textures: [
      { name: LUT_SAMPLER, dim: "2d" },
      { name: SPEC_SAMPLER, dim: "2d" },
      { name: CURV_SAMPLER, dim: "2d" },
      { name: MASK_SAMPLER, dim: "2d" },
    ],
    slots: [
      { slot: "fragment.definitions", wgsl: w.definitions, glsl: l.definitions },
      { slot: "fragment.begin", wgsl: w.begin, glsl: l.begin },
      { slot: "fragment.end", wgsl: w.end, glsl: l.end },
      { slot: "reflectanceFactors", wgsl: w.reflectanceFactors, glsl: l.reflectanceFactors },
      { slot: "directDiffuse", wgsl: w.directDiffuse, glsl: l.directDiffuse, reads: READS.directDiffuse },
      { slot: "translucencyFront", wgsl: TRANSLUCENCY.translucencyFront, reads: READS.translucency },
      { slot: "translucencyIrradiance", wgsl: TRANSLUCENCY.translucencyIrradiance, reads: READS.translucencyIrradiance },
      { slot: "directSpecular", wgsl: w.directSpecular, glsl: l.directSpecular, reads: READS.directSpecular },
      { slot: "finalDiffuse", wgsl: w.finalDiffuse, glsl: l.finalDiffuse, reads: READS.finalDiffuse },
    ],
  });
}

// --- The pre-integrated lookup ----------------------------------------------------------------------------------

const luts = new WeakMap<AbstractEngine, RawTexture>();

/**
 * The pre-integrated lookup (`bakePreintegratedSkin` for a 1 mm profile), baked once per engine into an 8-bit RGBA
 * texture, bilinear and clamped: every skin material's channels read it at their own curvature × distance.
 */
function preintegratedLut(engine: AbstractEngine): RawTexture {
  let t = luts.get(engine);
  if (t && t.getInternalTexture()) return t;
  const baked = new Float32Array(LUT_WIDTH * LUT_HEIGHT * 4);
  bakePreintegratedSkin({ color: [1, 1, 1], radius: 1 }, LUT_WIDTH, LUT_HEIGHT, baked);
  const bytes = new Uint8Array(baked.length);
  for (let i = 0; i < baked.length; i++) bytes[i] = Math.round(Math.min(Math.max(baked[i], 0), 1) * 255);
  t = new RawTexture(bytes, LUT_WIDTH, LUT_HEIGHT, Constants.TEXTUREFORMAT_RGBA, engine, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
  t.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  t.name = "myco.skinPreintegrated";
  luts.set(engine, t);
  return t;
}

// --- The scene's subsurface materials: profiles and visibility ----------------------------------------------

/** A mutable `SubsurfaceFrameInput`: the one object a scene hands its frame each frame. */
interface FrameInput {
  samples: number;
  readonly profiles: SubsurfaceProfileTable;
  drawn: boolean;
}

/**
 * @internal One Babylon scene's subsurface materials (ADR 0691 §2, ADR 0785 §5.3: `SubsurfaceScene`): its live skin, eye and
 * scattering `subsurface` plugins, their profile table, and when one last drew.
 */
export class BabylonSubsurfaceScene implements SubsurfaceScene {
  /** The profiles of the scene's skin materials; each plugin draws with its id. */
  readonly profiles = new SubsurfaceProfileTable();
  /** The scene's frame id when a skin material last drew (`hardBindForSubMesh`). */
  drawnFrame = -1;
  private readonly members = new Set<SubsurfaceMember>();
  private dirty = false;
  private readonly input: FrameInput = { samples: 0, profiles: this.profiles, drawn: false };

  constructor(private readonly scene: Scene) {}

  /** Live skin plugins. */
  get size(): number {
    return this.members.size;
  }

  /** @internal A plugin started drawing as skin. */
  add(p: SubsurfaceMember): void {
    this.members.add(p);
    this.dirty = true;
  }

  /** @internal A plugin stopped drawing as skin (or was disposed). */
  remove(p: SubsurfaceMember): void {
    if (this.members.delete(p)) this.dirty = true;
  }

  /** @internal A plugin's profile changed. */
  changed(): void {
    this.dirty = true;
  }

  /**
   * The frame's subsurface input for a tier's `quality`, or null: the pass's targets are there while the scene has skin,
   * whether or not it's in view, as Unreal's GBuffer layout follows the project's settings and not what's on screen
   * (ADR 0699): every PBR material then draws one variant, not another each time a character enters or leaves the view.
   * `drawn`: skin drew in the scene's last rendered frame (or `warming`), so the blur runs. Rebuilds the profile table
   * first when a profile changed. Allocates nothing.
   */
  frame(quality: SubsurfaceQuality, warming: boolean): SubsurfaceFrameInput | null {
    if (this.dirty) {
      this.dirty = false;
      this.profiles.clear();
      for (const p of this.members) p.profileId = this.profiles.add(p.profile);
    }
    const samples = SUBSURFACE_SAMPLES[quality];
    if (!samples || this.members.size === 0) return null;
    // Before this frame's `scene.render`, the frame id is the last rendered frame's; skin drawn then recorded it.
    this.input.drawn = warming || this.drawnFrame >= this.scene.getFrameId();
    this.input.samples = samples;
    return this.input;
  }
}

const scenes = new WeakMap<Scene, BabylonSubsurfaceScene>();

/** @internal The scene's subsurface materials, made on first use. */
export function subsurfaceScene(scene: Scene): BabylonSubsurfaceScene {
  let s = scenes.get(scene);
  if (!s) scenes.set(scene, (s = new BabylonSubsurfaceScene(scene)));
  return s;
}

/**
 * @internal What the renderer hands `BabylonFrame.subsurface` before each frame (ADR 0691 §2): the samples and the
 * profiles while skin is visible and the tier runs the pass (`BabylonSubsurfaceScene.frame`), else null. Null for a scene that
 * never had skin, without making anything.
 */
export function subsurfaceFrame(scene: Scene, quality: SubsurfaceQuality, warming = false): SubsurfaceFrameInput | null {
  return scenes.get(scene)?.frame(quality, warming) ?? null;
}

// --- The plugin -------------------------------------------------------------------------------------------------

/** Millimetres to metres: profiles are in millimetres, the world's units in metres times a profile's world scale. */
const METRES_PER_MM = 0.001;

/**
 * @internal The skin shader's plugin on one PBR material; also the `subsurface` shader's (ADR 0785 §5.2) and the eye's
 * sclera's. A member of the scene's `BabylonSubsurfaceScene` while it scatters.
 */
export class MycoSkinPlugin extends MycoMaterialPlugin implements SubsurfaceMember {
  private params: SkinParams = { ...DEFAULT_SKIN_PARAMS, scatteringColor: [...DEFAULT_SKIN_PARAMS.scatteringColor] };
  /** The profile the subsurface pass blurs this material with (the table reads it): its asset's, or the anonymous one. */
  profile: DiffusionProfile = anonymousDiffusionProfile({ color: DEFAULT_SKIN_PARAMS.scatteringColor, radius: DEFAULT_SKIN_PARAMS.scatteringRadius });
  /** Its id in the scene's profile table. */
  profileId = 0;
  /** `profile`'s table row (`packDiffusionProfileRow`): its shape distances (mm), texturing, transmission, power. */
  private readonly row = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS);
  private readonly nextRow = new Float32Array(SUBSURFACE_PROFILE_ROW_FLOATS);
  private spec: BaseTexture | null = null;
  private curv: BaseTexture | null = null;
  private mask: BaseTexture | null = null;
  private on = true;
  /** Whether it is in the scene's subsurface materials (on, and scattering). */
  private joined = false;
  /** Whether the program compiled for the subsurface pass (the tier can change under it). */
  private compiledScattered: boolean | null = null;
  private readonly skin: BabylonSubsurfaceScene;
  /** For `hardBindForSubMesh`, which Babylon calls on every draw (`bindForSubMesh` only when the material rebinds). */
  override registerForExtraEvents = true;

  constructor(material: Material) {
    super(material, SKIN_PLUGIN, 190, new SkinDefines()); // before a skin graph's plugin (200), which overrides its globals
    this.skin = subsurfaceScene(material.getScene());
    packDiffusionProfileRow(this.profile, this.row, 0);
    this.join();
    this.register();
  }

  override getClassName(): string {
    return "MycoSkinPlugin";
  }

  /** Whether it scatters (skin, the sclera, a `subsurface` material in `scatter` mode): blurred by the pass. */
  private get scatters(): boolean {
    return this.params.subsurface?.mode !== "transmission";
  }

  /** Joins or leaves the scene's subsurface materials as `on` and the mode say. */
  private join(): void {
    const join = this.on && this.scatters;
    if (join === this.joined) return;
    this.joined = join;
    if (join) this.skin.add(this);
    else this.skin.remove(this);
  }

  /** The skin values, as the shader takes them. */
  get values(): Readonly<SkinParams> {
    return this.params;
  }

  /**
   * Sets the values, the profile (its asset's, or the inline scattering as an anonymous one), the material's
   * translucency (the profile's transmission, or ADR 0691's tinted by the scattering colour without an asset) and the
   * defines the profile and the `subsurface` shading choose.
   */
  set values(p: SkinParams) {
    const before = this.params;
    this.params = { ...p, scatteringColor: [...p.scatteringColor], subsurface: p.subsurface ? { ...p.subsurface } : null };
    const next = p.profile ?? anonymousDiffusionProfile({ color: [p.scatteringColor[0], p.scatteringColor[1], p.scatteringColor[2]], radius: p.scatteringRadius });
    packDiffusionProfileRow(next, this.nextRow, 0);
    let same = true;
    for (let k = 0; k < SUBSURFACE_PROFILE_ROW_FLOATS && same; k++) same = this.nextRow[k] === this.row[k];
    this.profile = next;
    if (!same) {
      this.row.set(this.nextRow);
      this.skin.changed();
    }
    this.join();
    const dualBefore = !before.subsurface;
    const maskOf = (s: SubsurfaceShading | null | undefined): boolean => !!s && (s.mask < 1 || !!s.perPixel);
    const maskBefore = maskOf(before.subsurface);
    if (!same || dualBefore !== !p.subsurface || maskBefore !== maskOf(p.subsurface) || before.subsurface?.mode !== p.subsurface?.mode) this.markAllDefinesAsDirty();
    if (this.on) this.applyTranslucency();
  }

  private applyTranslucency(): void {
    const m = this._material as PBRMaterial;
    const s = m.subSurface;
    if (!s) return;
    const profile = this.params.profile;
    if (!profile) {
      // ADR 0691: the inline scattering's translucency, as before profiles.
      const [r, g, b] = this.params.scatteringColor;
      s.isTranslucencyEnabled = this.params.translucency > 0;
      s.translucencyIntensity = this.params.translucency;
      s.tintColor.set(r, g, b);
      s.translucencyColor = null;
      s.diffusionDistance.set(Math.max(r, 0.001), Math.max(g, 0.001), Math.max(b, 0.001));
      s.minimumThickness = 0;
      s.maximumThickness = 1;
      return;
    }
    // ADR 0785 §5.3: the profile's transmission through Babylon's translucency. `thin` and `thick` both read the
    // thickness map remapped by the profile's thickness range (millimetres to world units by its world scale); `thick`
    // takes the shadow maps' thickness where a light has one (WGSL, `MYCO_SSS_THICK`). The skin shader keeps its
    // `translucency` as the strength; the `subsurface` shader transmits fully.
    const strength = this.params.subsurface ? 1 : this.params.translucency;
    const toWorld = METRES_PER_MM / (profile.worldScale > 0 ? profile.worldScale : 1);
    const row = this.row;
    s.isTranslucencyEnabled = profile.transmission !== "none" && strength > 0;
    s.translucencyIntensity = strength;
    s.tintColor.set(1, 1, 1);
    const t = profile.transmissionTint;
    if (s.translucencyColor) s.translucencyColor.set(t[0], t[1], t[2]);
    else s.translucencyColor = new Color3(t[0], t[1], t[2]);
    s.diffusionDistance.set(row[0] * METRES_PER_MM, row[1] * METRES_PER_MM, row[2] * METRES_PER_MM);
    s.minimumThickness = profile.thicknessRange[0] * toWorld;
    s.maximumThickness = Math.max(profile.thicknessRange[1], profile.thicknessRange[0]) * toWorld;
  }

  /**
   * Whether the material draws as skin. Babylon can't take a plugin off a material, so a material that stops being
   * skin keeps the plugin with `MYCO_SKIN` off (its code is then inert) and leaves the scene's skin.
   */
  get skinOn(): boolean {
    return this.on;
  }

  set skinOn(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.join();
    this.markAllDefinesAsDirty();
  }

  /** The `subsurface` shader's mask map (red), or null. */
  get maskMap(): BaseTexture | null {
    return this.mask;
  }

  set maskMap(t: BaseTexture | null) {
    if (t === this.mask) return;
    const had = !!this.mask;
    this.mask = t;
    if (had !== !!t) this.markAllDefinesAsDirty();
  }

  /** The specular map (strength in red), or null. */
  get specularMap(): BaseTexture | null {
    return this.spec;
  }

  set specularMap(t: BaseTexture | null) {
    if (t === this.spec) return;
    const had = !!this.spec;
    this.spec = t;
    if (had !== !!t) this.markAllDefinesAsDirty();
  }

  /** The curvature map (red 0–1: 0 to `PREINTEGRATED_MAX_CURVATURE` per mm), or null for screen-space curvature. */
  get curvatureMap(): BaseTexture | null {
    return this.curv;
  }

  set curvatureMap(t: BaseTexture | null) {
    if (t === this.curv) return;
    const had = !!this.curv;
    this.curv = t;
    if (had !== !!t) this.markAllDefinesAsDirty();
  }

  override isReadyForSubMesh(): boolean {
    return (!this.spec || this.spec.isReady()) && (!this.curv || this.curv.isReady()) && (!this.mask || this.mask.isReady());
  }

  /** Whether the `subsurface` shader's mask applies (a value below 1, or a map). */
  private get masked(): boolean {
    const s = this.params.subsurface;
    return !!s && (s.mask < 1 || !!s.perPixel || !!this.mask);
  }

  override prepareDefinesBeforeAttributes(defines: MaterialDefines): void {
    if (this.on && (this.spec || this.curv || (this.mask && this.params.subsurface))) {
      defines._needUVs = true;
      defines["MAINUV1"] = true;
    }
  }

  override prepareDefines(defines: SkinDefines): void {
    const scatters = this.on && this.scatters;
    const sss = (this.compiledScattered = scatters && scattered());
    defines.MYCO_SKIN = this.on;
    defines[SUBSURFACE_DEFINE] = sss;
    defines.MYCO_SKIN_PREINTEGRATED = scatters && !sss;
    defines.MYCO_SKIN_SPECMAP = this.on && !!this.spec;
    defines.MYCO_SKIN_CURVMAP = scatters && !sss && !!this.curv;
    defines.MYCO_SKIN_DUAL = this.on && !this.params.subsurface;
    defines.MYCO_SSS_PREPOST = sss && this.profile.texturingMode === "prePostScatter";
    defines.MYCO_SSS_POWER = this.on && this.profile.diffuseShadingPower !== 1;
    defines.MYCO_SSS_MASK = sss && this.masked;
    defines.MYCO_SSS_MASKMAP = sss && !!this.params.subsurface && !!this.mask;
    defines.MYCO_SSS_THICK = this.on && this.profile.transmission === "thick" && !!(this._material as PBRMaterial).subSurface?.isTranslucencyEnabled;
  }

  override hardBindForSubMesh(_ubo: UniformBuffer, scene: Scene): void {
    if (this.joined) this.skin.drawnFrame = scene.getFrameId();
  }

  /** A draw that isn't bound still tells the subsurface pass that skin drew this frame (ADR 0821, gap 27). */
  override keptDraw(_subMesh: SubMesh, scene: Scene): number {
    if (this.joined) this.skin.drawnFrame = scene.getFrameId();
    return 0;
  }

  /**
   * ADR 0735: what a bind reads of the material and the mesh. Whether the tier runs the subsurface pass is here because
   * a bind is where a change of it is noticed.
   */
  override keptValues(put: (value: unknown) => void, subMesh: SubMesh): void {
    const p = this.params, row = this.row;
    put(this.on);
    put(this.joined);
    put(this.compiledScattered);
    put(this.on && this.scatters && scattered());
    put(row[0]);
    put(row[1]);
    put(row[2]);
    put(this.profileId);
    put(p.secondaryRoughness);
    put(p.lobeMix);
    put(p.subsurface ? p.subsurface.mask : 1);
    put(this.profile.diffuseShadingPower);
    put(this.spec);
    put(this.spec?._texture);
    put(this.curv);
    put(this.curv?._texture);
    put(this.mask);
    put(this.mask?._texture);
    if (this.profile.transmission === "thick") thickRecordValues(put, subMesh);
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh?: SubMesh): void {
    // A tier change that switches the subsurface pass switches the diffuse: compile that variant next.
    const scatters = this.on && this.scatters;
    if (this.compiledScattered !== null && this.compiledScattered !== (scatters && scattered())) this.markAllDefinesAsDirty();
    const p = this.params;
    // The profile's shape distances (mm, ÷ its world scale): the inline radius × colour without an asset, as ADR 0691.
    const row = this.row;
    ubo.updateFloat4("mycoSkinScatter", row[0], row[1], row[2], this.profileId);
    ubo.updateFloat4("mycoSkinLobes", p.secondaryRoughness, p.lobeMix, 0, 0);
    ubo.updateFloat4("mycoSssParams", p.subsurface ? Math.min(Math.max(p.subsurface.mask, 0), 1) : 1, this.profile.diffuseShadingPower, 0, 0);
    if (this.spec) ubo.setTexture(SPEC_SAMPLER, this.spec);
    if (this.curv) ubo.setTexture(CURV_SAMPLER, this.curv);
    if (this.mask) ubo.setTexture(MASK_SAMPLER, this.mask);
    if (this.compiledScattered === false && scatters) ubo.setTexture(LUT_SAMPLER, preintegratedLut(engine));
    if (subMesh && compiledWith(subMesh.effect, "MYCO_SSS_THICK") && compiledWith(subMesh.effect, "MYCO_VSM_DIRECT")) bindThickRecords(ubo, scene, subMesh);
  }

  override getActiveTextures(active: BaseTexture[]): void {
    if (this.spec) active.push(this.spec);
    if (this.curv) active.push(this.curv);
    if (this.mask) active.push(this.mask);
  }

  override hasTexture(texture: BaseTexture): boolean {
    return texture === this.spec || texture === this.curv || texture === this.mask;
  }

  override slotContribution(): SlotContribution {
    return skinContribution();
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) takes the values and shares the maps. */
  override copyTo(plugin: MycoSkinPlugin): void {
    plugin.skinOn = this.on;
    plugin.values = this.params;
    plugin.specularMap = this.spec;
    plugin.curvatureMap = this.curv;
    plugin.maskMap = this.mask;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), skin: { ...this.params, scatteringColor: [...this.params.scatteringColor], subsurface: this.params.subsurface ? { ...this.params.subsurface } : null }, skinOn: this.on };
  }

  override parse(source: { skin?: SkinParams; skinOn?: boolean }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.skinOn !== undefined) this.skinOn = source.skinOn;
    if (source.skin) this.values = source.skin;
  }

  override dispose(forceDisposeTextures?: boolean): void {
    this.skin.remove(this);
    this.joined = false;
    super.dispose(forceDisposeTextures);
  }
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`).
RegisterClass("BABYLON.MycoSkinPlugin", MycoSkinPlugin);

/** @internal The skin plugin on `m`, or null when `m` isn't a skin material. */
export function skinPlugin(m: Material): MycoSkinPlugin | null {
  const p = m.pluginManager?.getPlugin<MycoSkinPlugin>(SKIN_PLUGIN);
  return p instanceof MycoSkinPlugin && p.skinOn ? p : null;
}

/** @internal Make `m` a skin material with `params` (adding the plugin the first time), or plain PBR again (null). */
export function setSkin(m: PBRMaterial, params: SkinParams | null): void {
  const existing = m.pluginManager?.getPlugin<MycoSkinPlugin>(SKIN_PLUGIN) as MycoSkinPlugin | null | undefined;
  if (!params) {
    if (existing?.skinOn) {
      existing.skinOn = false;
      m.subSurface.isTranslucencyEnabled = false;
    }
    return;
  }
  const plugin = existing ?? new MycoSkinPlugin(m);
  plugin.skinOn = true;
  plugin.values = params;
}

/** @internal A skin material's specular map (strength in red). */
export function setSkinSpecularMap(m: PBRMaterial, tex: BaseTexture | null): void {
  const p = skinPlugin(m);
  if (p) p.specularMap = tex;
}

/** @internal A skin material's curvature map (red), for the pre-integrated fallback. */
export function setSkinCurvatureMap(m: PBRMaterial, tex: BaseTexture | null): void {
  const p = skinPlugin(m);
  if (p) p.curvatureMap = tex;
}
