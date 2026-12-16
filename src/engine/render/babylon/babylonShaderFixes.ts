/**
 * Fixes for bugs in Babylon's shipped PBR shaders, applied to every PBR material as a material plugin (ADR 0222's
 * regular-expression patches, ADR 0225's plugin base). Each fix names the Babylon version it was found in; when an
 * upgrade fixes it upstream the pattern stops matching and the plugin's test fails, so the fix can be removed.
 *
 * - **Sheen with clustered lights (Babylon 9.32, GLSL and WGSL).** `computeClusteredLighting` in
 *   `pbrClusteredLightingFunctions` passes `normalW` to `computeSheenLighting`, but `normalW` isn't in scope there
 *   (the function takes the normal as `N`), so any material with sheen failed to compile in a scene with clustered
 *   lights, and the frame graph never became ready. The unrolled loop's call (`lightFragment`) is right and isn't
 *   touched: it passes `AARoughnessFactors.x`, the clustered one `AARoughnessFactor`.
 * - **Iridescence with area lights (Babylon 9.32, WGSL).** `preLightingInfo` in `pbrDirectLightingSetupFunctions` has
 *   no comma after its `iridescenceIntensity` member, so with an area light in the scene (`AREALIGHTUSED`, whose
 *   members follow it) any material with iridescence failed to parse ("expected '}' for struct declaration") and drew
 *   nothing. WGSL takes a trailing comma, so the member always gets one.
 *
 * - **The output clamp (ADR 0707, Babylon 9.32, GLSL and WGSL).** `pbrBlockImageProcessing` clamps the lit colour at 30
 *   (relative HDR). In a scene lit in physical units (ADR 0686) that flattened every surface brighter than 30 nits to
 *   one colour. The clamp is raised to `HDR_OUTPUT_MAX`, the top of half-float range (the scene colour's format), as
 *   Unreal and HDRP keep scene colour finite: a sun glint on calm water reaches about 10⁷ nits, which a half-float
 *   target stores as +Inf, and every later `c / (1 + c)` (TAA, the tonemap) turns into NaN, drawn black.
 *
 * - **Clustered lights out of reach (ADR 0744, Babylon 9.32, GLSL and WGSL).** The clustered loop lit a pixel with every
 *   light of its screen tile and depth slice, near or not: a whole BRDF for a light whose falloff is then zero. The loop
 *   now reads the light's place and range first and skips one that doesn't reach the pixel, as Unreal's and HDRP's do.
 *   With glTF falloff (the engine's) the result is the same; the other falloffs, which don't end at the range, are left.
 * - **The sun's soft shadow with nothing in the way (ADR 0744, Babylon 9.32, GLSL and WGSL).** The cascades' PCSS took its
 *   32 filter samples even when its blocker search found no blocker, then returned 1. It returns right after the search,
 *   as Babylon's PCSS for a single map does (in WGSL the filter's samples then name their mip, the map's only one: an
 *   implicit one isn't allowed after a return that depends on the pixel).
 * - **Reflections over a blended surface (ADR 0778, Babylon 9.32, GLSL and WGSL).** `pbrBlockFinalLitComponents` raises a
 *   blended pixel's alpha by its reflections' luminance squared, which in nits makes any reflecting glass opaque. The
 *   reflections are added over the see-through instead (`OVER_ALPHA` below).
 *
 * Not public API (ADR 0010).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** The clustered loop's sheen call, as Babylon 9.32 ships it in both languages, and its fix. */
const CLUSTERED_SHEEN = "!computeSheenLighting\\(preInfo,normalW,sheenOut\\.sheenColor,specularEnvironmentR90,AARoughnessFactor,";
const CLUSTERED_SHEEN_FIXED = "computeSheenLighting(preInfo,N,sheenOut.sheenColor,specularEnvironmentR90,AARoughnessFactor,";
/** `preLightingInfo`'s iridescence member as Babylon 9.32 ships it in WGSL (no comma), and its fix. */
// Only the member, which ends its `#ifdef IRIDESCENCE` block: the other declarations of the name take a value or a comma.
const IRIDESCENCE_MEMBER = "!iridescenceIntensity: f32(?=\\s*#endif)";
const IRIDESCENCE_MEMBER_FIXED = "iridescenceIntensity: f32,";

/** Where the clustered loop reads a light, in each language, and the same after skipping a light out of reach. */
const CLUSTERED_LIGHT_WGSL = "!let light=getClusteredLight\\(lightDataTexture,batchOffset\\+maskOffset\\+trailing\\);";
const CLUSTERED_LIGHT_WGSL_IN_REACH = `let mycoLight=batchOffset+maskOffset+trailing;
#ifdef USEGLTFLIGHTFALLOFF
let mycoToLight=textureLoad(lightDataTexture,vec2u(0,mycoLight),0).xyz-posW;
if (dot(mycoToLight,mycoToLight)*textureLoad(lightDataTexture,vec2u(4,mycoLight),0).y>=1.0) {continue;}
#endif
let light=getClusteredLight(lightDataTexture,mycoLight);`;
const CLUSTERED_LIGHT_GLSL = "!ClusteredLight light=getClusteredLight\\(lightDataTexture,batchOffset\\+maskOffset\\+position\\);";
const CLUSTERED_LIGHT_GLSL_IN_REACH = `int mycoLight=batchOffset+maskOffset+position;
#ifdef USEGLTFLIGHTFALLOFF
vec3 mycoToLight=texelFetch(lightDataTexture,ivec2(0,mycoLight),0).xyz-posW;
if (dot(mycoToLight,mycoToLight)*texelFetch(lightDataTexture,ivec2(4,mycoLight),0).y>=1.0) {continue;}
#endif
ClusteredLight light=getClusteredLight(lightDataTexture,mycoLight);`;

/** The cascades' PCSS after its blocker search (a single map's returns there already, so it doesn't match), and its filter's sample. */
const BLOCKERS_WGSL = "!(?<=blockerDepth<depthMetric\\);\\}\\s*)var avgBlockerDepth";
const BLOCKERS_GLSL = "!(?<=numBlocker\\+\\+;\\}\\}\\s*)float avgBlockerDepth";
const NO_BLOCKER = "if (numBlocker<1.0) {return 1.0;}\n";
const PCSS_SAMPLE_WGSL = "!textureSampleCompare(?=\\(shadowTexture,shadowSampler,coords\\.xy,i32\\(coords\\.z\\),coords\\.w\\))";

/** The largest value a PBR surface writes per channel (ADR 0707): just under half-float's 65,504. */
const HDR_OUTPUT_MAX = 65000;
/** The output clamp's upper bound as Babylon 9.32 ships it (GLSL `clamp(finalColor.rgb,0.,30.0)`, WGSL with `vec3f(…)`). */
// A lookbehind, not a group: Babylon reads `$1` followed by digits as one group number.
const OUTPUT_CLAMP = "!(?<=clamp\\(finalColor\\.rgb,(?:vec3f\\()?0\\.\\)?,(?:vec3f\\()?)30\\.0";
const OUTPUT_CLAMP_FIXED = `${HDR_OUTPUT_MAX}.0`;

/**
 * Reflections over a blended surface (ADR 0778). Babylon raises a blended pixel's alpha by the square of its reflections'
 * luminance (`alpha=saturate(alpha+luminanceOverAlpha*luminanceOverAlpha)`), a rule for display-referred colour; in nits
 * any reflection at all makes the pixel opaque, so glass drew as a flat mirror of the probe. Instead the surface keeps its
 * own alpha and its reflections and highlights are divided by it, so the blend (src × alpha) adds them whole over the
 * see-through: Unity's "preserve specular lighting", premultiplied in effect. The alpha is raised only as far as a
 * reflection needs to stay under the output clamp (`HDR_OUTPUT_MAX`), and kept above a floor so the division stays finite.
 * The same text in both languages; `luminanceOverAlpha`, a mutable local, carries the new alpha.
 */
const OVER_ALPHA = "!alpha=saturate\\(alpha\\+luminanceOverAlpha\\*luminanceOverAlpha\\);";
const OVER_ALPHA_MIN = 0.004;
const OVER_ALPHA_FIXED = `luminanceOverAlpha=clamp(max(alpha,luminanceOverAlpha/${HDR_OUTPUT_MAX - 5000}.0),${OVER_ALPHA_MIN},1.0);
#if defined(REFLECTION) && defined(RADIANCEOVERALPHA)
finalRadianceScaled/=luminanceOverAlpha;
#if defined(CLEARCOAT)
clearcoatOut.finalClearCoatRadianceScaled/=luminanceOverAlpha;
#endif
#endif
#if defined(SPECULARTERM) && defined(SPECULAROVERALPHA)
finalSpecularScaled/=luminanceOverAlpha;
#endif
#if defined(CLEARCOAT) && defined(CLEARCOATOVERALPHA)
finalClearCoatScaled/=luminanceOverAlpha;
#endif
alpha=luminanceOverAlpha;`;

const FIXES = {
  [OVER_ALPHA]: OVER_ALPHA_FIXED,
  [CLUSTERED_LIGHT_WGSL]: CLUSTERED_LIGHT_WGSL_IN_REACH,
  [CLUSTERED_LIGHT_GLSL]: CLUSTERED_LIGHT_GLSL_IN_REACH,
  [BLOCKERS_WGSL]: `${NO_BLOCKER}var avgBlockerDepth`,
  [BLOCKERS_GLSL]: `${NO_BLOCKER}float avgBlockerDepth`,
  [PCSS_SAMPLE_WGSL]: "textureSampleCompareLevel",
  [CLUSTERED_SHEEN]: CLUSTERED_SHEEN_FIXED,
  [IRIDESCENCE_MEMBER]: IRIDESCENCE_MEMBER_FIXED,
  [OUTPUT_CLAMP]: OUTPUT_CLAMP_FIXED,
};

/** @internal The fixes, on every PBR material. No defines, uniforms or samplers: only code replacements. */
export class MycoBabylonShaderFixes extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoBabylonShaderFixes", 10, {});
    this.register();
  }

  override getClassName(): string {
    return "MycoBabylonShaderFixes";
  }

  /** It binds nothing (ADR 0735). */
  override keptValues(): void {}

  override getCustomCode(shaderType: string): { [point: string]: string } | null {
    return shaderType === "fragment" ? FIXES : null;
  }
}

const registerFixes = (): void => RegisterMaterialPlugin("MycoBabylonShaderFixes", (material: Material) => (material instanceof PBRMaterial ? new MycoBabylonShaderFixes(material) : null));
registerFixes();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerFixes);
