/**
 * Shader graph materials on the Babylon backend (ADR 0047, 0049, 0075 stage 4). A graph compiled to
 * WGSL (`compileShaderGraph(graph)`) is spliced into Babylon's PBR material
 * by a material plugin, so graphs keep Babylon's lights, shadows, environment and the frame graph's
 * effects. Lit and physical graphs set the surface (base colour, alpha, metalness, roughness,
 * emission, normal); unlit graphs draw their colour directly.
 *
 * Where the code goes in Babylon's PBR WGSL shaders:
 * - vertex: the graph's declarations at CUSTOM_VERTEX_DEFINITIONS; its inputs (`mycoVPos`,
 *   `mycoVNormal`, `mycoVUv`), body, offset and varyings just before `worldPos` is computed;
 * - fragment: declarations at CUSTOM_FRAGMENT_DEFINITIONS, the body at the start of `main`, base
 *   colour and alpha (and the alpha clip, below) at CUSTOM_FRAGMENT_UPDATE_ALPHA, metalness and roughness
 *   into `reflectivityBlock`'s first argument, the normal just before the albedo block, emission
 *   before the final colour is composed;
 * - physical graphs (ADR 0052): each layer the graph uses is switched on in the material
 *   (`enablePhysicalLayers`) and its uniform reads in the fragment shader are replaced by the graph's
 *   values (`physicalPoints`): clear coat and its roughness, sheen colour and roughness,
 *   transmission (thin glass, ADR 0764: blended, the transmission lowering the alpha per pixel), IOR (F0),
 *   iridescence, and specular intensity (the F0 factor).
 * - hair graphs (ADR 0691 §3): the material is a hair material (`setHair`, the hair plugin's lobes in every light), and
 *   the graph's tangent, shift, roughnesses and transmission replace the plugin's values just before the lights (this
 *   plugin's code comes after the hair plugin's at that point); the alpha clip tests against the hair threshold (hashed
 *   with TAA), after the graph's alpha.
 * - skin graphs (ADR 0691 §2): the material is a skin material (`setSkin`, with the graph's inline scattering profile
 *   for the subsurface pass), and the graph's scattering, second lobe and specular strength replace the plugin's values
 *   just before the lights; translucency and thickness replace the sub-surface block's reads (translucency compiled in
 *   when the graph uses it).
 * - eye graphs (ADR 0691 §4): the material is an eye material (the skin plugin for the sclera, as skin graphs, and the
 *   eye plugin with the cornea's clear coat, from the output node's inline values). The graph's eye outputs come first
 *   (their lines, the prelude), then the eye resolves from them (`eyeResolveCode`: the iris UV, depth, cornea IOR and
 *   ring width per pixel), and every UV read of the rest of the graph reads the refracted UV inside the cornea
 *   (`mycoEyeUv`): its textures refract with the view. The eye plugin then mixes the limbal ring into the base colour,
 *   adds the caustic per light and keeps the iris out of the subsurface pass.
 * - diffusion profiles (ADR 0785 §5.2): a skin or eye graph whose output node names a Diffusion Profile draws with the
 *   profile (its distances per material, its texturing, transmission and shading power) in place of the inline
 *   scattering; the graph's Scattering Color and Radius then no longer set the pre-integrated distances.
 * - subsurface graphs (ADR 0785 §5.2): the material is a `subsurface` material (`setSubsurface`: the skin plugin without
 *   the dual lobe) with the output node's profile (the built-in Skin profile without one) and mode; a connected
 *   Subsurface Mask sets the mask per pixel, a connected Thickness scales the profile's thickness range. The profile's
 *   `ior` sets F0 (its factor on Babylon's 0.04), as the built-in shader does.
 *
 * The alpha clip (ADR 0760 §2) is a cut-out edge, as a mask material's alpha test is: the material has the cut-out plugin
 * in `clip` mode (`cutout.ts`), and the clip is its `cutoutClipCode` at the graph's threshold (which can vary per pixel):
 * hashed around it under TAA, alpha to coverage under MSAA, else the plain test. Hair graphs test against the hair
 * threshold instead (above); sprite graphs (2D art, ADR 0415) and transparent ones (blended) keep the plain test.
 * Textures whose samples the Alpha output reads (`alphaTextures`) load with coverage-preserving mips at the clip's
 * threshold when it is the same for every pixel (`alphaClipValue`: the inline value, or a float property's value for
 * this material; a hair graph without a clip, the hair threshold), as a mask material's colour does (ADR 0760 §1, Unity's
 * per-texture "preserve coverage"); a threshold that varies per pixel, or a linear (data) texture, loads as before.
 *
 * Shadows: a graph with a vertex offset, or whose alpha shapes its shadow (a clip, hair, or a transparent graph with
 * `depthPrepass`: `shadowReadsAlpha`), gives its material a `ShadowDepthWrapper`, so shadow maps draw the displaced
 * mesh with the surface's holes. The wrapper is standalone over a second, unlit PBR material carrying the graph's
 * vertex code and, where the alpha counts, its body, alpha and clip (no other surface code); Babylon splices its
 * shadow-map code into that material's shaders: plain, cascaded and point-light (cube) maps alike. The clip there is
 * the plain test at the graph's threshold (ADR 0779 §3), and a `depthPrepass` surface's dither reads the graph's alpha
 * (ADR 0779 M1 wave 3). Other graphs draw their shadows with Babylon's own shadow shader.
 *
 * Graphs are WebGPU only (they compile to WGSL alone, ADR 0081): on the WebGL2 fallback the plugin
 * turns itself off and the material draws as plain PBR (with plain shadows), with one warning from the
 * renderer. The GLSL path here is for hand-written shader assets that ship GLSL (ADR 0106).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { propertyOverride, type GraphValue } from "../../scene/shaderGraph";
import { useEngineLightFalloff, useSpecularAntiAliasing } from "./enginePbr";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { setHair, type HairParams } from "./hairMaterial";
import { cutoutClipCode, setCutout } from "./cutout";
import { fixedRule, resolveSurface } from "../surfaceRules";
import { stampSurface } from "./queues";
import { attachRefraction } from "./refraction";
import { applySurface, setSurfaceRule } from "./surfaceState";
import { markShadowMoves } from "./movingShadows";
import { DEFAULT_SKIN_PARAMS, setSkin } from "./skinMaterial";
import { setSubsurface } from "./subsurfaceMaterial";
import { resolveDiffusionProfile } from "../diffusionProfiles";
import { readAsset } from "../materialResolution";
import { iorF0 } from "../subsurface";
import { SKIN_DIFFUSION_PROFILE } from "../../scene/diffusionProfile";
import { onceWarner } from "../../core/onceWarnings";
import { DEFAULT_EYE_PARAMS, eyeResolveCode, setEye } from "./eyeMaterial";
import type { PbrCode, PbrPoint } from "./pbrInjection";
import { SLOTS, type SlotCode, type SlotContribution, type SlotName, type SlotText } from "../feature/slots";
import { DEFAULT_RIG, DEFAULT_SUN_TOWARD } from "./defaultRig";
import { allKeywordDefines, keywordDefines, type KeywordValue } from "../../scene/shaderKeywords";
import { srgbToLinear } from "../../core/colorSpace";
import { linearColor, SHARED_UNIFORMS, type CompiledShaderGraph, type CompiledUniform, type EyeInput, type HairInput, type PhysicalInput, type SkinInput } from "../shaderGraph/compile";
import { normalizeAssetPath } from "../../scene/assetPath";

/** Values every graph material reads, owned by the renderer and updated each frame. */
export interface GraphShared {
  time: number;
  resolution: [number, number];
  /** The main light for Main Light nodes (`BabylonLighting.mainLight`); previews without one get the default rig's sun (ADR 0277). */
  mainLight?: { readonly direction: readonly number[]; readonly color: readonly number[] };
}

/** Uniforms the WGSL Main Light helpers read (`nodes.ts`), bound from `GraphShared.mainLight`. */
export const MAIN_LIGHT_UNIFORMS = { direction: "uMycoMainLightDir", color: "uMycoMainLightColor" } as const;

/**
 * Load a texture asset; `linear` asks for data (normal maps) rather than sRGB colour; `cutoff`, for a colour texture whose
 * alpha the graph clips there, asks for mips that keep its coverage (ADR 0760).
 */
export type LoadGraphTexture = (path: string, linear: boolean, cutoff?: number) => Promise<BaseTexture>;

/** A graph material and how to change its property values without recompiling (ADR 0049). */
export interface BabylonGraphMaterial {
  material: PBRMaterial;
  compiled: CompiledShaderGraph;
  /** Its uniform values and textures (what the plugin binds). */
  state: GraphState;
  /** The property values it was made with (a material's, over the graph's defaults). */
  properties: Record<string, GraphValue>;
  setProperties(values: Record<string, GraphValue>): void;
  /** Keyword values (ADR 0106): each combination is its own variant (Babylon defines), compiled once and shared. */
  keywords: Record<string, KeywordValue>;
  setKeywords(values: Record<string, KeywordValue>): void;
  dispose(): void;
}

const UBO_SIZE ={ float: 1, vec2: 2, vec3: 3, vec4: 4 } as const;

/**
 * A world-space tangent frame from screen derivatives, for tangent-space graph normals. The crosses
 * are in left-handed order (ADR 0164): screen x × screen y points away from the viewer.
 */
const TANGENT_FRAME = /* wgsl */ `
fn mycoBabylonTangentFrame(n: vec3f, p: vec3f, uv: vec2f) -> mat3x3f {
  let dp1 = dpdx(p);
  let dp2 = dpdy(p);
  let duv1 = dpdx(uv);
  let duv2 = dpdy(uv);
  let dp2perp = cross(n, dp2);
  let dp1perp = cross(dp1, n);
  let t = dp2perp * duv1.x + dp1perp * duv2.x;
  let b = dp2perp * duv1.y + dp1perp * duv2.y;
  let invmax = inverseSqrt(max(max(dot(t, t), dot(b, b)), 1e-12));
  return mat3x3f(t * invmax, b * invmax, n);
}
`;

/** A property's value for a uniform, as numbers (linear for colours): the material's override if it suits the type, else the graph's default. */
function uniformNumbers(u: CompiledUniform, overrides: Record<string, GraphValue>): number[] {
  const own = u.property && u.propertyType ? propertyOverride(u.propertyType, overrides[u.property]) : null;
  if (u.propertyType === "color" && Array.isArray(own)) return [srgbToLinear(own[0]!), srgbToLinear(own[1]!), srgbToLinear(own[2]!), own[3] ?? 1];
  const v: GraphValue = own ?? u.value;
  if (u.propertyType === "color") return linearColor(String(v));
  if (u.type === "float") return [typeof v === "number" ? v : 0];
  const a = Array.isArray(v) ? v : [];
  const n = UBO_SIZE[u.type as keyof typeof UBO_SIZE] ?? 4;
  return Array.from({ length: n }, (_, i) => a[i] ?? 0);
}

/** The texture path a texture uniform reads ("" for white). */
function texturePath(u: CompiledUniform, overrides: Record<string, GraphValue>): string {
  const own = u.property ? overrides[u.property] : undefined;
  const v = typeof own === "string" ? own : u.value;
  return typeof v === "string" ? normalizeAssetPath(v) : "";
}

/**
 * @internal Whether a graph reads the mesh's UVs (a UV node, or anything defaulting to them). Babylon's
 * PBR material binds the UV attribute only when the material itself needs it (a texture), so without
 * asking, `mycoVUv` read zero: a UV-driven graph with no texture drew flat (the ripple sample).
 */
function graphUsesUv(c: CompiledShaderGraph): boolean {
  return /\bmycoVUv\b/.test(`${c.vertex.body}\n${c.vertex.varyings}\n${c.vertex.offset ?? ""}`);
}

/** Whether graph code reads `mycoVColor` (the Particle Color node). */
const usesColor = (...code: string[]): boolean => /\bmycoVColor\b/.test(code.join("\n"));

/**
 * `mycoVColor` in the vertex stage: the vertex colour times the per-instance colour (Babylon defines
 * VERTEXCOLOR for a mesh with a colour buffer, INSTANCESCOLOR for a thin-instance "color" buffer),
 * white when the mesh has neither.
 */
const VERTEX_COLOR_VERTEX = [
  "var mycoVColor: vec4f = vec4f(1.0);",
  "#ifdef VERTEXCOLOR",
  "mycoVColor = mycoVColor * vertexInputs.color;",
  "#endif",
  "#if defined(INSTANCESCOLOR) && defined(INSTANCES)",
  "mycoVColor = mycoVColor * vertexInputs.instanceColor;",
  "#endif",
];

/** `mycoVColor` in the fragment stage: Babylon's `vColor` varying (vertex times instance colour), else white. */
const FRAGMENT_COLOR = [
  "#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)",
  "let mycoVColor: vec4f = fragmentInputs.vColor;",
  "#else",
  "let mycoVColor: vec4f = vec4f(1.0);",
  "#endif",
  "",
].join("\n");

/** A language's code for one stage of a graph, by slot, in the order the slots go to Babylon (`SlotContribution`'s text). */
type SlotTexts = { [slot in SlotName]?: SlotText };

/**
 * @internal Where a compiled graph's WGSL goes in Babylon's PBR shaders, by slot (ADR 0827 §6.2: the named points of
 * `pbrInjection.ts` are slots by the same names, the whole-stage points `vertex.*` and `fragment.*`; see the file's header).
 */
function graphSlotTexts(c: CompiledShaderGraph, shaderType: string): SlotTexts {
  if (shaderType === "vertex") {
    const v = c.vertex;
    return {
      "vertex.definitions": v.declarations,
      // Before the world position's computation, so the offset moves the vertex first (ADR 0222).
      worldPosition: { before: [
        // The position before the offset: the compiler's varyings add the offset themselves.
        "let mycoVPos: vec3f = positionUpdated;",
        "#ifdef NORMAL",
        "let mycoVNormal: vec3f = normalUpdated;",
        "#else",
        "let mycoVNormal: vec3f = vec3f(0.0, 1.0, 0.0);",
        "#endif",
        "#ifdef UV1",
        "let mycoVUv: vec2f = uvUpdated;",
        "#else",
        "let mycoVUv: vec2f = vec2f(0.0);",
        "#endif",
        ...(usesColor(v.body, v.varyings, v.offset ?? "") ? VERTEX_COLOR_VERTEX : []),
        v.body,
        v.offset ? `positionUpdated = positionUpdated + (${v.offset});` : "",
      ].join("\n"), after: v.varyings },
    };
  }
  const f = c.fragment;
  if (c.target.startsWith("sprite-")) return spriteGraphCode(c);
  let definitions = `${f.declarations}\n${f.normal || f.physical?.clearcoatNormal ? TANGENT_FRAME : ""}`;
  let begin = f.eye
    ? `${usesColor(f.eye.prelude, f.body) ? FRAGMENT_COLOR : ""}${f.eye.prelude}\n${eyeGraphResolve(f.eye.outputs)}\n${f.body.replaceAll(GRAPH_UV, "mycoEyeUv")}`
    : `${usesColor(f.body) ? FRAGMENT_COLOR : ""}${f.body}`;
  const code: SlotTexts = {
    "fragment.definitions": definitions,
    "fragment.begin": begin,
    "fragment.alpha": [`surfaceAlbedo = ${f.baseColor};`, `alpha = ${f.alpha};`, f.hair ? hairGraphClip(f.alphaClip) : f.alphaClip ? (clipsAsCutout(c) ? cutoutClipCode("wgsl", f.alphaClip) : `if (alpha < ${f.alphaClip}) { discard; }`) : "", graphGlass(f.physical?.transmission), graphRefraction(f.refraction)].join("\n"),
  };
  if (f.hair) code["fragment.beforeLights"] = hairGraphCode(f.hair);
  if (f.skin) code["fragment.beforeLights"] = skinGraphCode(f.skin.outputs, !!f.skin.diffusionProfile);
  if (f.subsurface?.mask) code["fragment.beforeLights"] = `mycoSssMaskValue = clamp(${f.subsurface.mask}, 0.0, 1.0);`;
  if (f.decal) {
    definitions += `\n${DECAL_GRAPH_GLOBALS}`;
    begin += `\n${decalGraphValues(f.decal, f.emission)}`;
    code["fragment.definitions"] = definitions;
    code["fragment.begin"] = begin;
  }
  if (c.target === "lit" || c.target === "physical" || c.target === "hair" || c.target === "skin" || c.target === "eye" || c.target === "subsurface" || c.target === "decal") {
    const points: { [P in PbrPoint]?: PbrCode } = {};
    const ior = f.physical?.ior;
    if (f.metalness || f.roughness || ior) {
      // vReflectivityColor holds metallic, roughness, IOR and F0 in the metallic workflow; a physical
      // graph's IOR replaces the last two (F0 as Babylon derives it: ((ior - 1) / (ior + 1))², against air).
      const iorF0 = ior ? `${ior}, pow((${ior} - 1.0) / (${ior} + 1.0), 2.0)` : "uniforms.vReflectivityColor.zw";
      points.reflectivity = `vec4f(${f.metalness ?? "uniforms.vReflectivityColor.x"}, ${f.roughness ?? "uniforms.vReflectivityColor.y"}, ${iorF0})`;
    }
    if (f.emission) code["fragment.beforeFinalColor"] = `finalEmissive = ${f.emission};`;
    if (f.normal) points.albedoBlock = `normalW = normalize(mycoBabylonTangentFrame(normalW, fragmentInputs.vPositionW, fragmentInputs.vMycoUv) * (${f.normal}));`;
    if (f.physical) Object.assign(points, physicalPoints(f.physical));
    if (f.skin?.translucent) {
      // Babylon's translucency intensity (y) and, with no thickness map, its thickness (the parameters' y).
      points.subSurfaceIntensity = `vec3f(uniforms.vSubSurfaceIntensity.x, ${f.skin.outputs.translucency}, uniforms.vSubSurfaceIntensity.z)`;
      // With a profile (ADR 0785 §5.3), the Thickness is a share of its thickness range (Babylon's minimum and range).
      points.thicknessParam = f.skin.diffusionProfile ? profileThickness(f.skin.outputs.skinThickness) : `vec2f(0.0, ${f.skin.outputs.skinThickness})`;
    }
    if (f.subsurface?.thickness) points.thicknessParam = profileThickness(f.subsurface.thickness);
    Object.assign(code, points);
  }
  return code;
}

/**
 * A hair graph's alpha test (ADR 0691 §3), after its alpha: the hashed threshold with TAA, else the graph's clip (or the
 * material's cutoff). Babylon's own test runs earlier, on the albedo colour's alpha alone.
 */
/**
 * ADR 0785 §6.7: what a decal graph hands the decal plugin (`decals.ts`, under `MYCO_DECAL_GRAPH`): its opacities
 * (Base Color, Normal, Mask, Emission), its occlusion and its emission, set once its body has run.
 */
const DECAL_GRAPH_GLOBALS = "var<private> mycoDecalOpacity: vec4f = vec4f(1.0);\nvar<private> mycoDecalAo: f32 = 1.0;\nvar<private> mycoDecalEmission: vec3f = vec3f(0.0);";

function decalGraphValues(d: NonNullable<CompiledShaderGraph["fragment"]["decal"]>, emission: string | null): string {
  return [
    `mycoDecalOpacity = clamp(vec4f(${d.opacity.join(", ")}), vec4f(0.0), vec4f(1.0));`,
    `mycoDecalAo = clamp(${d.ao}, 0.0, 1.0);`,
    emission ? `mycoDecalEmission = ${emission};` : "",
  ].join("\n");
}

function hairGraphClip(clip: string | null): string {
  return ["#ifdef MYCO_HAIR_HASHED", "if (alpha < mycoHairCut) { discard; }", "#else", `if (alpha < ${clip ?? "mycoHairCut"}) { discard; }`, "#endif"].join("\n");
}

/**
 * A hair graph's values (ADR 0691 §3), over the hair plugin's just before the lights: the strand tangent from tangent
 * space (kept across the shaded normal), the shift added to both highlights' own, the roughnesses and transmission.
 */
function hairGraphCode(h: Record<HairInput, string>): string {
  return [
    "{",
    `var hairGT: vec3f = TBN * (${h.hairTangent});`,
    "hairGT = hairGT - normalW * dot(normalW, hairGT);",
    "mycoHairT = hairGT * inverseSqrt(max(dot(hairGT, hairGT), 0.00000001));",
    "}",
    `mycoHairShifts = mycoHairShifts + vec2f(${h.hairShift});`,
    `mycoHairRough = vec2f(${h.primaryRoughness}, ${h.secondaryRoughness});`,
    `mycoHairTT = ${h.hairTransmission};`,
  ].join("\n");
}

/**
 * A skin graph's values (ADR 0691 §2), over the skin plugin's just before the lights: the per-channel shape distances
 * (the scattering colour times the radius, in mm) the pre-integrated shading reads, the second lobe's roughness and
 * share, and the specular strength (F0's factor; the graph material's own factor is 1). With a diffusion profile
 * (`profiled`, ADR 0785 §5.2) the distances are the profile's, which the plugin binds: the graph leaves them.
 */
function skinGraphCode(s: Record<SkinInput, string>, profiled: boolean): string {
  return [
    ...(profiled ? [] : [`mycoSkinD = max((${s.scatteringColor}) * max(${s.scatteringRadius}, 0.0), vec3f(0.0001));`]),
    `mycoSkinLobe = vec2f(${s.skinSecondaryRoughness}, ${s.lobeMix});`,
    `mycoSkinSpec = ${s.skinSpecular};`,
  ].join("\n");
}

/** A graph's Thickness as a share of its profile's thickness range (ADR 0785 §5.3): Babylon's minimum plus the range times it. */
function profileThickness(thickness: string): string {
  return `vec2f(uniforms.vThicknessParam.x, uniforms.vThicknessParam.x + uniforms.vThicknessParam.y * (${thickness}))`;
}

/** How a graph reads the mesh's UV (the walker's `uv` built-in): an eye graph's body reads the refracted UV in its place. */
const GRAPH_UV = "fragmentInputs.vMycoUv";

/**
 * An eye graph's refraction (ADR 0691 §4), after its eye outputs: the eye resolved from the graph's iris UV, depth,
 * cornea IOR and ring width, with the material's iris radius and pupil scale.
 */
function eyeGraphResolve(e: Record<EyeInput, string>): string {
  return eyeResolveCode("wgsl", e.eyeIrisUv, `vec4f(uniforms.mycoEyeShape.x, ${e.irisDepth}, uniforms.mycoEyeShape.z, ${e.corneaIOR})`, e.limbalRing);
}

/**
 * A sprite graph's fragment code (ADR 0415) on the unlit 2D quad material: the graph's colour and alpha times the draw's
 * tint (the material's albedo colour) and vertex colours, which the graph's surface replaces. A Sprite Lit graph's normal
 * and mask go to private variables the 2D light plugin reads (`lights2DMaterial.ts`, `MYCO_L2D_GRAPH_*`); a Sprite
 * Custom Lit graph's 2D Light nodes call that plugin's functions, and the plugin then leaves the colour to the graph.
 */
function spriteGraphCode(c: CompiledShaderGraph): SlotTexts {
  const f = c.fragment;
  return {
    "fragment.definitions": [f.declarations, "var<private> mycoSpriteN: vec3f = vec3f(0.0, 0.0, 1.0);", "var<private> mycoSpriteMask: vec4f = vec4f(1.0);"].join("\n"),
    "fragment.begin": `${usesColor(f.body) ? FRAGMENT_COLOR : ""}${f.body}`,
    "fragment.alpha": [
      `surfaceAlbedo = (${f.baseColor}) * uniforms.vAlbedoColor.rgb;`,
      `alpha = (${f.alpha}) * uniforms.vAlbedoColor.a;`,
      "#ifdef VERTEXCOLOR",
      "surfaceAlbedo = surfaceAlbedo * fragmentInputs.vColor.rgb;",
      "#ifdef VERTEXALPHA",
      "alpha = alpha * fragmentInputs.vColor.a;",
      "#endif",
      "#endif",
      f.alphaClip ? `if (alpha < ${f.alphaClip}) { discard; }` : "",
      f.normal ? `mycoSpriteN = normalize(${f.normal});` : "",
      f.mask ? `mycoSpriteMask = ${f.mask};` : "",
    ].join("\n"),
  };
}

/**
 * A physical graph's layers (ADR 0052) in Babylon's PBR fragment shader. Each layer's
 * uniform is read inside `main` (where the graph's `mOut_*` locals live), so the plugin replaces those
 * reads with the graph's values; `createGraphMaterial` switches the layers on so Babylon compiles
 * them in (ADR 0222: the points are `pbrInjection.ts`'s).
 */
/**
 * A graph's glass (ADR 0764): its Transmission, per pixel, is the share of what is behind that shows through, so it
 * lowers the alpha after the graph's own alpha and clip (the clip tests the authored opacity, as Unity's does).
 */
function graphGlass(transmission: string | undefined): string {
  return transmission ? `alpha = alpha * (1.0 - clamp(${transmission}, 0.0, 1.0));` : "";
}

/** ADR 0779 §2 step 8: the Refraction output's offset, which the refraction (`refraction.ts`) adds to its own. */
function graphRefraction(offset: string | null | undefined): string {
  return offset ? `#ifdef MYCO_REFRACTION\nmycoRefractionOffset = ${offset};\n#endif` : "";
}

function physicalPoints(p: Partial<Record<PhysicalInput, string>>): { [P in PbrPoint]?: string } {
  const points: { [P in PbrPoint]?: string } = {};
  // Clear coat: (intensity, roughness); the iridescence block reads it too.
  if (p.clearcoat) points.clearcoatParams = `vec2f(${p.clearcoat}, ${p.clearcoatRoughness ?? "0.0"})`;
  // The clear coat's own normal (ADR 0118): the block starts from the normal it's handed (no clear coat bump map on graphs).
  if (p.clearcoatNormal) points.clearcoatNormal = `normalize(mycoBabylonTangentFrame(geometricNormalW, fragmentInputs.vPositionW, fragmentInputs.vMycoUv) * (${p.clearcoatNormal}))`;
  // Sheen: (linear colour, intensity) and its roughness (SHEEN_ROUGHNESS: the material's roughness is set).
  if (p.sheenColor) {
    points.sheenColor = `vec4f(${p.sheenColor}, 1.0)`;
    if (p.sheenRoughness) points.sheenRoughness = p.sheenRoughness;
  }
  // Transmission is thin glass (ADR 0764), the alpha's (`graphGlass`), not Babylon's refraction: that refracts the
  // environment probe, so a graph's glass showed the sky instead of what is behind it.
  // The refraction's IOR (y holds 1 / IOR); the surface's F0 is set at the reflectivity block.
  if (p.ior) points.refractionInfos = `vec4f(uniforms.vRefractionInfos.x, 1.0 / ${p.ior}, uniforms.vRefractionInfos.zw)`;
  // Iridescence: (intensity, IOR, minimum and maximum thickness); the graph sets the intensity.
  // The film's thickness (ADR 0118) as both ends of the range: with no thickness map Babylon uses the maximum.
  if (p.iridescence) {
    const t = p.iridescenceThickness;
    points.iridescenceParams = t ? `vec4f(${p.iridescence}, uniforms.vIridescenceParams.y, ${t}, ${t})` : `vec4f(${p.iridescence}, uniforms.vIridescenceParams.yzw)`;
  }
  // Anisotropy (ADR 0118): (direction in tangent space, strength).
  if (p.anisotropy) points.anisotropy = `vec3f(${p.anisotropyDirection ?? "vec2f(1.0, 0.0)"}, ${p.anisotropy})`;
  // Specular colour and intensity are the metallic workflow's reflectance factors (F0 tint, and its factor in alpha).
  if (p.specularIntensity || p.specularColor)
    points.reflectanceFactors = `vec4f(${p.specularColor ?? "uniforms.vMetallicReflectanceFactors.rgb"}, ${p.specularIntensity ?? "uniforms.vMetallicReflectanceFactors.a"})`;
  return points;
}

/**
 * Whether a graph's alpha shapes its shadow (ADR 0779 §3, §4): it clips (a cut-out, hair, or a transparent graph's own
 * clip), or it is transparent with `depthPrepass` (cast dithered by its alpha). Godot's shadow and depth passes run the
 * material's own shader, alpha scissor included (`scene_forward_clustered.glsl:1348-1360`, every mode but material capture; surface flags
 * `render_forward_clustered.cpp:4331-4341`), so the shadow has the holes the surface has. Babylon's own shadow shader reads only an albedo texture's alpha, which a graph
 * doesn't set, so such a graph draws its shadow with its own alpha code (`graphShadowDepth`). Not sprites (2D art casts
 * no shadow) or eyes (their UVs come from the eye plugin, which the shadow material doesn't have).
 */
function shadowReadsAlpha(c: CompiledShaderGraph, clip: string | null = c.fragment.alphaClip): boolean {
  if (c.target.startsWith("sprite-") || c.target === "eye") return false;
  // A transparent surface casts only with `depthPrepass` (ADR 0779 §4); its clip then shapes the shadow too.
  if (c.surface === "transparent" && c.target !== "hair") return !!c.depthPrepass;
  return !!clip || !!c.fragment.hair;
}

/**
 * The clip a graph's shadow tests (ADR 0779 §3: shadow maps test at the plain threshold, not hashed, since the sun's
 * cascades keep still casters between frames, ADR 0741): the graph's clip, or a hair graph's threshold without one.
 */
function shadowClip(c: CompiledShaderGraph, clip: string | null): string {
  const at = clip ?? (c.fragment.hair ? fl(HAIR_GRAPH.alphaCutoff) : null);
  return at ? `if (alpha < ${at}) { discard; }` : "";
}

/** A number as a shader float literal. */
const fl = (n: number): string => (Number.isInteger(n) ? `${n}.0` : `${n}`);

/**
 * @internal The graph's code in the shadow-depth material: the vertex code as the material draws it; on the fragment
 * side the declarations its varyings and textures need, and, where its alpha shapes the shadow (`shadowReadsAlpha`), the
 * graph's body, alpha and plain clip at the same points as the drawing material's, so the shadow has the surface's
 * holes and a `depthPrepass` surface's dither reads the graph's alpha (Babylon's soft transparent shadow reads `alpha`).
 * No other surface code runs in the shadow pass.
 */
function graphShadowSlotTexts(c: CompiledShaderGraph, shaderType: string): SlotTexts {
  if (shaderType === "vertex") return graphSlotTexts(c, "vertex");
  const f = c.fragment;
  if (!shadowReadsAlpha(c)) return { "fragment.definitions": f.declarations };
  return {
    "fragment.definitions": f.declarations,
    "fragment.begin": `${usesColor(f.body) ? FRAGMENT_COLOR : ""}${f.body}`,
    "fragment.alpha": [`surfaceAlbedo = ${f.baseColor};`, `alpha = ${f.alpha};`, shadowClip(c, f.alphaClip)].join("\n"),
  };
}

/**
 * @internal Where a shader asset's GLSL (ADR 0106, WebGL2) goes in Babylon's GLSL PBR shaders: the same
 * points as `graphCustomCode`'s, spelled as the GLSL shaders spell them.
 */
function glslSlotTexts(c: CompiledShaderGraph, shaderType: string, depth = false): SlotTexts {
  const g = c.glsl;
  if (!g) return {};
  if (shaderType === "vertex") {
    const v = g.vertex;
    return {
      "vertex.definitions": v.declarations,
      worldPosition: { before: [
        "vec3 mycoVPos = positionUpdated;",
        "#ifdef NORMAL",
        "vec3 mycoVNormal = normalUpdated;",
        "#else",
        "vec3 mycoVNormal = vec3(0.0, 1.0, 0.0);",
        "#endif",
        "#ifdef UV1",
        "vec2 mycoVUv = uvUpdated;",
        "#else",
        "vec2 mycoVUv = vec2(0.0);",
        "#endif",
        v.body,
        v.offset ? `positionUpdated = positionUpdated + (${v.offset});` : "",
      ].join("\n"), after: v.varyings },
    };
  }
  const f = g.fragment;
  if (depth) {
    // As `graphShadowSlotTexts`: the body, alpha and plain clip where the alpha shapes the shadow.
    if (!shadowReadsAlpha(c, f.alphaClip)) return { "fragment.definitions": f.declarations };
    return { "fragment.definitions": f.declarations, "fragment.begin": f.body, "fragment.alpha": [`surfaceAlbedo = ${f.baseColor};`, `alpha = ${f.alpha};`, shadowClip(c, f.alphaClip)].join("\n") };
  }
  const code: SlotTexts = {
    "fragment.definitions": f.declarations,
    "fragment.begin": f.body,
    // A cutout shader asset (ADR 0779 §3) clips at its `alphaClip`, the cut-out edge as a graph's (ADR 0760 §2).
    "fragment.alpha": [`surfaceAlbedo = ${f.baseColor};`, `alpha = ${f.alpha};`, f.alphaClip ? (clipsAsCutout(c) ? cutoutClipCode("glsl", f.alphaClip) : `if (alpha < ${f.alphaClip}) { discard; }`) : ""].join("\n"),
  };
  if (c.target === "lit" || c.target === "physical") {
    const points: { [P in PbrPoint]?: PbrCode } = {};
    if (f.metalness || f.roughness) points.reflectivity = `vec4(${f.metalness ?? "vReflectivityColor.x"}, ${f.roughness ?? "vReflectivityColor.y"}, vReflectivityColor.zw)`;
    if (f.emission) code["fragment.beforeFinalColor"] = `finalEmissive = ${f.emission};`;
    if (f.normal) points.albedoBlock = `normalW = normalize(mycoBabylonTangentFrame(normalW, vPositionW, vMycoUv) * (${f.normal}));`;
    Object.assign(code, points);
  }
  return code;
}

/**
 * @internal Names Babylon's injected shadow-map vertex code reads, remapped to the PBR vertex shader's. In WGSL the
 * world normal is the varying `vertexOutputs.vNormalW` (`worldPos` is already a `var` of that name); in GLSL the
 * varying is `vNormalW` itself, so nothing is remapped (the WGSL name broke every GLSL shadow-depth shader on WebGL2).
 */
export function shadowRemappedVariables(scene: Scene): string[] | undefined {
  return scene.getEngine().isWebGPU ? ["vNormalW", "vertexOutputs.vNormalW"] : undefined;
}

/** A graph material's values: each uniform's numbers and each texture slot's texture, refreshed by `setProperties`. */
export interface GraphState {
  numbers: Map<string, number[]>;
  textures: Map<string, BaseTexture>;
  /** The keyword defines that are on (ADR 0106). */
  defines: Set<string>;
}

/** Whether the plugin can draw a compiled graph in a shading language: graphs in WGSL; shader assets in what they ship (ADR 0106). */
function graphSupports(c: CompiledShaderGraph, language: ShaderLanguage): boolean {
  return language === ShaderLanguage.WGSL ? !c.noWgsl : language === ShaderLanguage.GLSL && !!c.glsl;
}

/** Materials (and their copies) drawing a decal graph that emits light (ADR 0785 §6.8, `decalGraphEmits`). */
const emittingDecals = new WeakSet<Material>();

/**
 * @internal Whether `material` draws a decal graph that emits light (its compiled `decal.emits`): an alpha decal of it
 * draws a second, emissive copy at step 5 (ADR 0785 §6.8, `decals.ts`).
 */
export function decalGraphEmits(material: Material): boolean {
  return emittingDecals.has(material);
}

/** The material plugin carrying one compiled graph or shader asset (WGSL, and GLSL for shader assets that ship it). */
class MycoGraphPlugin extends MycoMaterialPlugin {
  constructor(
    material: PBRMaterial,
    private readonly compiled: CompiledShaderGraph,
    private readonly shared: GraphShared,
    private readonly state: GraphState,
    /** The shadow-depth material's plugin: vertex code only (`graphShadowCustomCode`). */
    private readonly depth = false,
  ) {
    // A define per graph, so materials with different graphs never share a compiled program (Babylon
    // caches effects by defines, not by plugin code: the depth variant needs a define of its own too).
    // ADR 0785 §6.7: a decal graph's opacities and occlusion, which the decal plugin's DBuffer writes read (`decals.ts`).
    super(material, "MycoGraph", 200, { [`MYCO_GRAPH_${depth ? "DEPTH_" : ""}${compiled.key.replace(/[^A-Za-z0-9_]/g, "_")}`]: true, ...(compiled.fragment.decal && !depth ? { MYCO_DECAL_GRAPH: true } : {}), ...Object.fromEntries(allKeywordDefines(compiled.keywords ?? []).map((d) => [d, false])) });
    this.register();
    if (compiled.fragment.decal?.emits && !depth) emittingDecals.add(material);
  }

  override getClassName(): string {
    return "MycoGraphPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return graphSupports(this.compiled, shaderLanguage);
  }

  /** Keyword defines (ADR 0106): each combination is a distinct effect, cached by Babylon's engine. */
  override prepareDefines(defines: MaterialDefines): void {
    for (const d of allKeywordDefines(this.compiled.keywords ?? [])) defines[d] = this.state.defines.has(d);
  }

  /** After a keyword change: Babylon re-evaluates the defines (and picks or compiles that variant) on the next draw. */
  keywordsChanged(): void {
    this.markAllDefinesAsDirty();
    for (const twin of this.twins) twin.keywordsChanged();
  }

  /** The plugins of this material's copies, which read the same values and keywords. */
  private readonly twins: MycoGraphPlugin[] = [];

  /**
   * A copy of the material (`cloneMaterial`: a terrain detail's, with its wind plugin) draws the same graph: a twin that
   * shares the compiled graph and the material's values, so property, texture and keyword changes reach it too.
   */
  override copyOnto(material: Material): void {
    if (!(material instanceof PBRMaterial) || this.depth) return;
    const twin = new MycoGraphPlugin(material, this.compiled, this.shared, this.state);
    this.twins.push(twin);
    material.onDisposeObservable.addOnce(() => this.twins.splice(this.twins.indexOf(twin), 1));
  }

  /** Ask for the mesh's UVs when the graph reads them (`graphUsesUv`); Babylon then defines UV1. */
  override prepareDefinesBeforeAttributes(defines: MaterialDefines): void {
    if ((this.usesUv ??= graphUsesUv(this.compiled))) defines._needUVs = true;
  }

  private usesUv: boolean | undefined;

  /** The graph's uniforms and textures by name: a shader asset's are its properties' names, which no fixed list holds. */
  private names: Set<string> | undefined;

  /**
   * ADR 0821 (gap 27): the graph's own uniforms and textures are the material's values (`keptValues` states them).
   * The time, the resolution and the main light aren't: they are the view's, the same for every draw of a pass
   * (`viewValues.ts`), so a graph that animates writes them once a pass and its draws keep the rest.
   */
  override owns(name: string): boolean {
    return (this.names ??= new Set(this.compiled.uniforms.map((u) => u.name))).has(name);
  }

  /** ADR 0735: what a bind reads of the material: each property's numbers and each texture slot's texture. */
  override keptValues(put: (value: unknown) => void): void {
    const uniforms = this.compiled.uniforms;
    for (let i = 0; i < uniforms.length; i++) {
      const u = uniforms[i]!;
      if (u.type === "sampler2D") {
        const t = this.state.textures.get(u.name);
        put(t);
        put(t?._texture);
        continue;
      }
      const n = this.state.numbers.get(u.name);
      put(n?.[0]);
      if (u.type === "float") continue;
      put(n?.[1]);
      if (u.type === "vec2") continue;
      put(n?.[2]);
      if (u.type !== "vec3") put(n?.[3]);
    }
  }

  override bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    ubo.updateFloat(SHARED_UNIFORMS.time, this.shared.time);
    ubo.updateFloat2(SHARED_UNIFORMS.resolution, this.shared.resolution[0], this.shared.resolution[1]);
    const d = this.shared.mainLight?.direction ?? DEFAULT_SUN_TOWARD;
    const c = this.shared.mainLight?.color;
    ubo.updateFloat3(MAIN_LIGHT_UNIFORMS.direction, d[0], d[1], d[2]);
    const sun = DEFAULT_RIG.sun; // the default sun is white
    ubo.updateFloat3(MAIN_LIGHT_UNIFORMS.color, c ? c[0] : sun, c ? c[1] : sun, c ? c[2] : sun);
    for (const u of this.compiled.uniforms) {
      if (u.type === "sampler2D") {
        const t = this.state.textures.get(u.name);
        if (t) ubo.setTexture(u.name, t);
        continue;
      }
      const n = this.state.numbers.get(u.name) ?? [0, 0, 0, 0];
      if (u.type === "float") ubo.updateFloat(u.name, n[0] ?? 0);
      else if (u.type === "vec2") ubo.updateFloat2(u.name, n[0] ?? 0, n[1] ?? 0);
      else if (u.type === "vec3") ubo.updateFloat3(u.name, n[0] ?? 0, n[1] ?? 0, n[2] ?? 0);
      else ubo.updateFloat4(u.name, n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 0);
    }
  }

  override getActiveTextures(active: BaseTexture[]): void {
    active.push(...this.state.textures.values());
  }

  override hasTexture(texture: BaseTexture): boolean {
    return [...this.state.textures.values()].includes(texture);
  }

  /** The graph's code, uniforms and textures (ADR 0827 §6.2): the compiled graph does not change, so it is made once. */
  private contribution: SlotContribution | undefined;

  override slotContribution(): SlotContribution {
    return (this.contribution ??= graphContribution(this.name, this.compiled, this.depth));
  }
}

/** The uniform types of a compiled graph's uniforms (`CompiledUniform.type`) as a contribution has them. */
const UNIFORM_TYPE = { float: "f32", vec2: "vec2f", vec3: "vec3f", vec4: "vec4f" } as const;

/**
 * A compiled graph's contribution (ADR 0827 §6.2): its WGSL code, and its GLSL where it has some (shader assets), at the
 * slots Babylon's points are; the shared uniforms, then its properties; its textures. `depth`: the code of the shadow-depth
 * material, which draws the graph's vertex code and, where its alpha shapes the shadow, its alpha.
 */
function graphContribution(owner: string, c: CompiledShaderGraph, depth: boolean): SlotContribution {
  const wgsl: SlotTexts = { ...(depth ? graphShadowSlotTexts(c, "vertex") : graphSlotTexts(c, "vertex")), ...(depth ? graphShadowSlotTexts(c, "fragment") : graphSlotTexts(c, "fragment")) };
  const glsl: SlotTexts = c.glsl ? { ...glslSlotTexts(c, "vertex", depth), ...glslSlotTexts(c, "fragment", depth) } : {};
  const slots: SlotCode[] = [...new Set([...Object.keys(wgsl), ...Object.keys(glsl)])].map((name) => {
    const slot = name as SlotName;
    // The graph's emission is its own expression of the graph's per-pixel values, which a lighting slot reads as `params`.
    return { slot, wgsl: wgsl[slot] ?? null, glsl: glsl[slot] ?? null, ...(SLOTS[slot].half === "lighting" ? { reads: ["emissive", "params"] } : {}) };
  });
  return {
    owner,
    uniforms: [
      { name: SHARED_UNIFORMS.time, type: "f32" },
      { name: SHARED_UNIFORMS.resolution, type: "vec2f" },
      { name: MAIN_LIGHT_UNIFORMS.direction, type: "vec3f" },
      { name: MAIN_LIGHT_UNIFORMS.color, type: "vec3f" },
      ...c.uniforms.filter((u) => u.type !== "sampler2D").map((u) => ({ name: u.name, type: UNIFORM_TYPE[u.type as keyof typeof UNIFORM_TYPE] })),
    ],
    textures: c.uniforms.filter((u) => u.type === "sampler2D").map((u) => ({ name: u.name, dim: "2d" as const })),
    slots,
  };
}

/** A hair graph's material at the hair shader's defaults, which the graph's outputs replace (ADR 0691 §3). */
const HAIR_GRAPH: HairParams = { primaryShift: -0.1, secondaryShift: 0.1, primaryRoughness: 0.3, secondaryRoughness: 0.5, transmission: 0.5, alphaCutoff: 0.5, rimTint: [1, 1, 1] };

/**
 * Whether a graph's alpha clip is a cut-out edge (ADR 0760 §2): it clips, and isn't hair (its own threshold), a sprite
 * (2D art) or transparent (blended, its edge soft already; as Unity keeps alpha to mask off transparent surfaces).
 */
function clipsAsCutout(c: CompiledShaderGraph): boolean {
  return !!c.fragment.alphaClip && !c.fragment.hair && !c.target.startsWith("sprite-") && c.surface !== "transparent";
}

/**
 * The cutoff a graph's texture keeps its coverage at (ADR 0760 §1): for a texture the Alpha output reads, the clip's
 * threshold when it is the same for every pixel (the inline value, or the float property's value as `state` has it); for
 * a hair graph without a clip, the hair threshold. Undefined for every other texture, and for a threshold per pixel.
 */
function coverageCutoff(c: CompiledShaderGraph, texture: string, state: GraphState): number | undefined {
  const f = c.fragment;
  if (c.target.startsWith("sprite-") || !f.alphaTextures?.includes(texture)) return undefined;
  if (f.hair && !f.alphaClip) return HAIR_GRAPH.alphaCutoff;
  if (!f.alphaClip) return undefined;
  const v = f.alphaClipValue;
  const cutoff = typeof v === "number" ? v : typeof v === "string" ? state.numbers.get(v)?.[0] : undefined;
  return cutoff !== undefined && Number.isFinite(cutoff) && cutoff > 0 ? cutoff : undefined;
}

/**
 * A graph's or shader asset's surface (ADR 0779 §3) on its material, stamped. A transparent one blends with its blend
 * mode; a physical graph with transmission is thin glass (ADR 0764), transparent whatever its surface says. Opaque and
 * cutout graphs keep Babylon's transparency mode unset: they clip in their own code (`clipsAsCutout`), and Babylon's
 * alpha test would add a second test at its own cutoff. A hair graph is cut out whatever its surface says (ADR 0691 §3).
 */
function applyGraphSurface(material: PBRMaterial, c: CompiledShaderGraph): void {
  const kind = c.target === "hair" ? "cutout" : c.surface;
  const rule = fixedRule(kind, c.blendMode, c.depthPrepass, c.renderPriority, c.backThenFront ?? false, c.reactive);
  setSurfaceRule(material, rule);
  const glass = c.target === "physical" && !!c.fragment.physical?.transmission;
  // ADR 0779 §2 step 8: a connected Refraction output reads the scene colour behind the surface: transmissive.
  const surface = resolveSurface(rule, { alpha: 1, glass, transmissive: !!c.fragment.refraction });
  if (surface.kind === "transparent") applySurface(material, surface);
  else stampSurface(material, surface);
  if (surface.transmissive) attachRefraction(material, false);
}

const whiteCache = new WeakMap<Scene, RawTexture>();

/** A 1×1 white texture: what an empty texture slot reads. */
function white(scene: Scene): RawTexture {
  let t = whiteCache.get(scene);
  if (!t || t.getScene() !== scene) {
    t = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    whiteCache.set(scene, t);
  }
  return t;
}

/** Problems with graphs' diffusion profiles, shown once each. */
const warnProfile = onceWarner({ prefix: "[myco] " });

/**
 * A graph's Diffusion Profile (ADR 0785 §5.2) resolved through the project's files (the compiled graph lists the file
 * as a dependency, so an edit rebuilds the material); with `fallback`, the built-in Skin profile when it names none or
 * one that can't be used, else null.
 */
function graphProfile(ref: string, where: string, fallback: boolean) {
  const { resolved, problems } = resolveDiffusionProfile(ref, readAsset, where);
  for (const p of problems) warnProfile(p, p);
  return resolved ?? (fallback ? resolveDiffusionProfile(SKIN_DIFFUSION_PROFILE, readAsset).resolved : null);
}

/**
 * A Babylon material for a graph compiled to WGSL. `overrides` are a material's property values;
 * `loadTexture` fetches texture assets (slots read white until they load).
 */
export function createGraphMaterial(scene: Scene, name: string, c: CompiledShaderGraph, overrides: Record<string, GraphValue>, shared: GraphShared, loadTexture: LoadGraphTexture): BabylonGraphMaterial {
  const material = new PBRMaterial(name, scene);
  material.maxSimultaneousLights = 8;
  useEngineLightFalloff(material);
  useSpecularAntiAliasing(material);
  material.albedoColor.set(1, 1, 1);
  material.metallic = 0;
  material.roughness = 1;
  material.unlit = c.target === "unlit" || c.target.startsWith("sprite-"); // 2D draws light by the 2D light plugin (ADR 0415)
  material.backFaceCulling = !c.doubleSided;
  material.twoSidedLighting = c.doubleSided;
  if (c.target === "physical") enablePhysicalLayers(material, c.fragment.physical ?? {});
  // A hair graph is a hair material (ADR 0691 §3): the plugin at the hair shader's defaults, which the graph's outputs replace.
  if (c.target === "hair") setHair(material, HAIR_GRAPH);
  // A skin graph is a skin material (ADR 0691 §2): its profile from the graph's inline scattering, its values replaced by the graph's.
  const skin = c.fragment.skin;
  // With a Diffusion Profile (ADR 0785 §5.2), the profile's in place of the inline scattering.
  if ((c.target === "skin" || c.target === "eye") && skin) {
    const profile = graphProfile(skin.diffusionProfile ?? "", name, false);
    setSkin(material, { ...DEFAULT_SKIN_PARAMS, scatteringColor: skin.profile.color, scatteringRadius: skin.profile.radius, translucency: skin.translucent ? 1 : 0, profile: profile?.profile ?? null });
  }
  // A subsurface graph is a `subsurface` material (ADR 0785 §5.2): its profile (Skin's without one), mode and mask; F0 from the profile's ior.
  const subsurface = c.fragment.subsurface;
  if (c.target === "subsurface" && subsurface) {
    const profile = graphProfile(subsurface.diffusionProfile, name, true)!;
    setSubsurface(material, { profile: profile.profile, mask: subsurface.mask ? 1 : subsurface.maskValue, mode: subsurface.mode, perPixel: !!subsurface.mask });
    material.metallicF0Factor = iorF0(profile.asset.ior) / iorF0(material.indexOfRefraction);
  }
  // An eye graph is an eye material too (ADR 0691 §4): its cornea and refraction from the output node's inline values.
  const eye = c.fragment.eye;
  if (c.target === "eye" && eye) setEye(material, { ...DEFAULT_EYE_PARAMS, irisDepth: eye.inline.irisDepth, corneaIOR: eye.inline.corneaIOR, limbalRingWidth: eye.inline.limbalRing });
  applyGraphSurface(material, c); // after hair, which is cut out whatever the graph says
  const state: GraphState = { numbers: new Map(), textures: new Map(), defines: new Set() };
  // Babylon refuses a plugin for a language it can't draw: graphs on the WebGL2 fallback (and shader
  // assets without GLSL there, or without WGSL on WebGPU) draw plain PBR.
  const supported = graphSupports(c, material.shaderLanguage);
  const plugin = supported ? new MycoGraphPlugin(material, c, shared, state) : null;
  // ADR 0760 §2: the graph's clip is a cut-out edge (`cutoutClipCode`), whose globals and defines the cut-out plugin has.
  if (plugin && clipsAsCutout(c)) setCutout(material, true, "clip");
  const offset = material.shaderLanguage === ShaderLanguage.GLSL ? c.glsl?.vertex.offset : c.vertex.offset;
  // Its own shadow-depth material where the shadow needs the graph's code: its vertex offset, or its alpha (`shadowReadsAlpha`).
  const shadowAlpha = shadowReadsAlpha(c, material.shaderLanguage === ShaderLanguage.GLSL ? (c.glsl?.fragment.alphaClip ?? null) : c.fragment.alphaClip);
  const shadow = supported && (offset || shadowAlpha) ? graphShadowDepth(scene, name, c, shared, state, material, shadowAlpha) : null;
  let disposed = false;
  /** Each texture slot's load: its path, and the cutoff its mips keep coverage at (ADR 0760), if any. */
  const slotLoads = new Map<string, { path: string; cutoff: number | undefined }>();
  const apply = (values: Record<string, GraphValue>) => {
    // The numbers first: a texture's cutoff can be a float property's value.
    for (const u of c.uniforms) if (u.type !== "sampler2D") state.numbers.set(u.name, uniformNumbers(u, values));
    for (const u of c.uniforms) {
      if (u.type !== "sampler2D") continue;
      const path = texturePath(u, values);
      const cutoff = u.linear ? undefined : coverageCutoff(c, u.name, state);
      const was = slotLoads.get(u.name);
      if (was?.path === path && was.cutoff === cutoff && state.textures.has(u.name)) continue;
      const slot = { path, cutoff };
      slotLoads.set(u.name, slot);
      // Another image reads white until it loads; the same image at another cutoff keeps the old copy meanwhile.
      if (was?.path !== path || !state.textures.has(u.name)) state.textures.set(u.name, white(scene));
      if (!path) continue;
      loadTexture(path, !!u.linear, cutoff)
        .then((t) => {
          if (disposed || slotLoads.get(u.name) !== slot) return;
          state.textures.set(u.name, t);
        })
        .catch((err) => console.error(`[myco] shader graph texture "${path}" failed to load:`, err));
    }
  };
  apply(overrides);
  const result: BabylonGraphMaterial = {
    material,
    state,
    compiled: c,
    properties: { ...overrides },
    setProperties(values) {
      result.properties = { ...values };
      apply(values);
    },
    keywords: {},
    setKeywords(values) {
      result.keywords = { ...values };
      const on = keywordDefines(c.keywords ?? [], values);
      if (on.length === state.defines.size && on.every((d) => state.defines.has(d))) return;
      state.defines.clear();
      for (const d of on) state.defines.add(d);
      plugin?.keywordsChanged();
      shadow?.plugin.keywordsChanged();
    },
    dispose() {
      disposed = true;
      shadow?.wrapper.dispose();
      shadow?.depth.dispose();
      material.dispose();
    },
  };
  return result;
}

/**
 * @internal Switch on the PBR layers a physical graph uses (ADR 0052), so Babylon compiles their code
 * in; the plugin then replaces the layers' uniform reads with the graph's values (`physicalPoints`).
 * The values set here are what Babylon binds, and only matter where the graph leaves one alone (the
 * iridescence IOR and thickness range stay Babylon's defaults, as built-in physical materials have them).
 */
function enablePhysicalLayers(material: PBRMaterial, p: Partial<Record<PhysicalInput, string>>): void {
  material.clearCoat.isEnabled = !!p.clearcoat;
  if (p.clearcoat) {
    material.clearCoat.intensity = 1;
    material.clearCoat.roughness = 0;
  }
  material.sheen.isEnabled = !!p.sheenColor;
  if (p.sheenColor) {
    material.sheen.intensity = 1;
    material.sheen.roughness = 1; // not null: Babylon defines SHEEN_ROUGHNESS and reads the roughness uniform
  }
  // Transmission is thin glass (ADR 0764), as the physical shader's: blended, with reflections and highlights kept over
  // the see-through; its alpha comes per pixel from the graph (`graphGlass`). Babylon's refraction stays off.
  material.subSurface.isRefractionEnabled = false;
  if (p.transmission) {
    material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    material.useRadianceOverAlpha = true;
    material.useSpecularOverAlpha = true;
  }
  material.iridescence.isEnabled = !!p.iridescence;
  if (p.iridescence) material.iridescence.intensity = 1;
  material.anisotropy.isEnabled = !!p.anisotropy;
  if (p.anisotropy) {
    material.anisotropy.intensity = 1;
    material.anisotropy.legacy = false;
  }
}

/**
 * A graph material's shadow-depth wrapper (graphs with a vertex offset, or whose alpha shapes the shadow): standalone over an unlit PBR
 * material with the graph's vertex code (and its alpha code, `alpha`), sharing the material's uniform values and textures. The
 * shadow generator draws with the wrapper's effect and binds this material, so its uniforms follow
 * the graph material's property changes and the shared time with no extra per-frame work.
 */
function graphShadowDepth(scene: Scene, name: string, c: CompiledShaderGraph, shared: GraphShared, state: GraphState, material: PBRMaterial, alpha: boolean): { depth: PBRMaterial; wrapper: ShadowDepthWrapper; plugin: MycoGraphPlugin } {
  const depth = new PBRMaterial(`${name}:shadow`, scene);
  depth.doNotSerialize = true;
  depth.unlit = true;
  depth.disableLighting = true;
  const plugin = new MycoGraphPlugin(depth, c, shared, state, true);
  const wrapper = new ShadowDepthWrapper(depth, scene, { standalone: true, remappedVariables: shadowRemappedVariables(scene) });
  shareShadowEffects(wrapper);
  material.shadowDepthWrapper = wrapper;
  // A shadow that changes with the time casts every frame (ADR 0741): moving vertices, or an alpha that reads the time.
  const timed = alpha ? [c.vertex, c.glsl?.vertex, c.fragment.body, c.fragment.alpha, c.fragment.alphaClip, c.glsl?.fragment] : [c.vertex, c.glsl?.vertex];
  if (JSON.stringify(timed).includes(SHARED_UNIFORMS.time)) markShadowMoves(material);
  return { depth, wrapper, plugin };
}

/** How a submesh draws into one shadow generator's map: a draw wrapper per render pass, one of them `mainDrawWrapper`. */
interface DepthEntry {
  drawWrapper: (DrawWrapper | undefined)[];
  mainDrawWrapper: DrawWrapper;
  depthDefines: string;
  token: string;
}

/**
 * Give back what an entry's draws hold on the GPU: their uniform slots and indirect arguments. Babylon drops entries
 * without it, so every new shadow generator (a quality tier switch, a resize) left a set behind. The effects
 * stay, shared through the engine's cache.
 */
function freeDraws(e: DepthEntry): void {
  for (const w of new Set([e.mainDrawWrapper, ...e.drawWrapper])) w?.drawContext?.dispose();
}

/** The parts of Babylon 9's `ShadowDepthWrapper` that `shareShadowEffects` works with. */
interface WrapperInternals {
  _scene: Scene;
  _subMeshToEffect: Map<SubMesh, [Effect, number]>;
  _subMeshToDepthWrapper: { mm: Map<SubMesh, Map<object, DepthEntry>>; set(subMesh: SubMesh, generator: object, params: DepthEntry): void };
  _deleteDepthWrapperEffect(subMesh: SubMesh): void;
  _makeEffect(subMesh: SubMesh, defines: string[], generator: object, passId: number): Effect | null;
}

/**
 * @internal Make a wrapper's submeshes share their shadow effects. Babylon gives each submesh and
 * shadow generator a random token, so it compiles a shadow program per mesh (a hitch for each new mesh,
 * which the warm-up can't prevent) and per shadow generator (the frame graph makes new ones when it
 * rebuilds, on a resize), and with `Effect.PersistentMode` keeps them all. The program follows from
 * the base material's effect and the generator's defines, so the token is the effect's id instead,
 * and the engine's effect cache hands every submesh the same program. Entries for disposed shadow
 * generators are dropped when a submesh meets a new one. Work only when a submesh meets a generator.
 * Whatever drops an entry frees what its draws held (`freeDraws`).
 */
export function shareShadowEffects(wrapper: ShadowDepthWrapper): void {
  const w = wrapper as unknown as WrapperInternals;
  const make = w._makeEffect;
  w._makeEffect = function (subMesh, defines, generator, passId) {
    const orig = w._subMeshToEffect.get(subMesh);
    const byGenerator = w._subMeshToDepthWrapper.mm.get(subMesh);
    if (orig && orig[0].isReady() && !byGenerator?.has(generator)) {
      for (const [g, entry] of byGenerator ?? []) {
        if ((g as { getShadowMap?(): unknown }).getShadowMap?.()) continue;
        freeDraws(entry);
        byGenerator!.delete(g);
      }
      // As Babylon makes the entry (`ShadowDepthWrapper._makeEffect`), with a token of our own.
      const main = new DrawWrapper(w._scene.getEngine());
      const defines0 = (subMesh as unknown as { _getDrawWrapper(id: number): DrawWrapper | undefined })._getDrawWrapper(orig[1])?.defines;
      main.defines = typeof defines0 === "string" ? null : (defines0 ?? null);
      const drawWrapper: DepthEntry["drawWrapper"] = [];
      drawWrapper[passId] = main;
      w._subMeshToDepthWrapper.set(subMesh, generator, { drawWrapper, mainDrawWrapper: main, depthDefines: "", token: `myco-graph-shadow-${orig[0].uniqueId}` });
    }
    return make.call(this, subMesh, defines, generator, passId);
  };
  const drop = w._deleteDepthWrapperEffect;
  w._deleteDepthWrapperEffect = function (subMesh) {
    w._subMeshToDepthWrapper.mm.get(subMesh)?.forEach(freeDraws);
    drop.call(this, subMesh);
  };
  const dispose = wrapper.dispose;
  wrapper.dispose = function () {
    for (const entries of w._subMeshToDepthWrapper.mm.values()) entries.forEach(freeDraws);
    w._subMeshToDepthWrapper.mm.clear();
    dispose.call(this);
  };
}
