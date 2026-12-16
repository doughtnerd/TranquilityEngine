/**
 * Material assets (ADR 0043): `*.material.json` files a MeshRenderer draws with. They describe the
 * engine's default lit material (physically based: colour, metalness, roughness) or an unlit one.
 *
 * ```jsonc
 * {
 *   "format": "myco.material@1",
 *   "shader": "lit",                    // "lit" (default) | "unlit" | "physical" (ADR 0052) | "hair" | "skin" | "eye" (ADR 0691) | "subsurface" (ADR 0785) | "sprite-lit" | "sprite-unlit" (ADR 0399) | a shader graph's path (ADR 0047)
 *   "color": "#ffffffff",               // base colour, #rrggbb or #rrggbbaa; alpha < 1 is see-through
 *   "texture": "asset:textures/a.png",  // base colour texture, multiplied by color (default none)
 *   "tiling": [1, 1],                   // how often the textures repeat across the mesh (default once)
 *   "normalMap": "",                    // lit: tangent-space normal map (default none)
 *   "normalScale": 1,                   // lit: the normal map's strength
 *   "emissionMap": "", "emissionIntensity": 1,     // lit: emission texture (times emission) and a multiplier (HDR glow)
 *   "metalRoughMap": "",                // lit: roughness in green, metalness in blue (glTF's layout), times the factors
 *   "occlusionMap": "", "occlusionStrength": 1,    // lit: ambient occlusion in red
 *   "alphaMode": "auto", "alphaCutoff": 0.5,       // the surface (ADR 0779 §3): "auto" (blend when color alpha < 1) | "opaque" | "blend" | "cutout" (cut out
 *                                       // below alphaCutoff; older files' "mask" reads as "cutout")
 *   "blendMode": "alpha",               // blended surfaces: "alpha" (default) | "premultiplied" | "additive" | "multiply"
 *   "depthPrepass": false,              // blended surfaces: pixels at or above alphaCutoff get scene depth, SSAO and shadows
 *   "backThenFront": false,            // blended surfaces (ADR 0785 §7): draw back faces, then front faces; not with depthPrepass
 *   "renderPriority": 0,                // a whole number −128…127: sorts within the surface's queue before distance (higher later)
 *   "reactive": 0,                      // 0 … 1 (ADR 0780 §1.4): how much the temporal upscaler trusts this frame here (animated textures)
 *   "metalness": 0,                     // lit: 0 (default) … 1
 *   "roughness": 0.5,                   // lit: 0 (mirror) … 1 (default 0.5)
 *   "emission": "#000000",              // lit: light the surface gives off (default none)
 *   "clearcoat": 0, "clearcoatRoughness": 0,        // physical only: 0 … 1 (defaults 0, 0)
 *   "sheen": 0, "sheenColor": "#ffffff", "sheenRoughness": 1, // physical only
 *   "transmission": 0, "thickness": 0, "ior": 1.5,  // physical only: glass; thickness >= 0, ior 1 … 2.333
 *   "iridescence": 0, "iridescenceIOR": 1.3,        // physical only: 0 … 1, 1 … 2.333
 *   "anisotropy": 0, "anisotropyRotation": 0,       // physical only: 0 … 1, degrees
 *   "specularIntensity": 1, "specularColor": "#ffffff", // physical only: 0 … 1
 *   "attenuationColor": "#ffffff", "attenuationDistance": 0, // physical only: glass tint reached after that many metres (0: none)
 *   "iridescenceThicknessMin": 100, "iridescenceThicknessMax": 400, // physical only: film thickness range, nanometres
 *   "clearcoatMap": "", "clearcoatNormalMap": "", "clearcoatNormalScale": 1, … // physical only: each layer's texture (ADR 0118, MATERIAL_MAPS)
 *   "heightMap": "",                    // lit and physical (ADR 0691 §1): height in red (white high), drawn with parallax
 *   "heightScale": 0.05,                // lit and physical: how far the deepest height shifts the UVs at a grazing view, in UV units
 *   "parallax": "occlusion",            // lit and physical: "off" | "offset" | "occlusion" (the default; applies only with a heightMap)
 *   "flowMap": "",                      // hair only (ADR 0691): strand direction in tangent space (RG, 0.5 = none); default the mesh tangent
 *   "primaryShift": -0.1, "secondaryShift": 0.1,    // hair only: the R and TRT highlights' shift along the strand, -1 … 1
 *   "primaryRoughness": 0.3, "secondaryRoughness": 0.5, // hair only: the R and TRT highlights' roughness, 0 … 1
 *   "transmission": 0.5, "rimTint": "#ffffff",      // hair: backlit glow (TT) 0 … 1 (hair's default 0.5) and its tint
 *   "scatteringColor": "#d1593a", "scatteringRadius": 3, // skin only (ADR 0691 §2): how far R, G, B scatter (a tint) and the radius in mm
 *   "translucency": 0, "thicknessMap": "",          // skin: light through thin parts 0 … 1; thickness in green (glTF's layout)
 *   "curvatureMap": "", "specularMap": "",          // skin: curvature in red (0 … 1 = 0 … 0.5 per mm) for the fallback; specular strength in red
 *   "specularIntensity": 0.7, "secondaryRoughness": 0.6, "lobeMix": 0.15, // skin: F0 0.04 × this; the second, rougher lobe and its share
 *   "irisTexture": "", "scleraTexture": "",         // eye only (ADR 0691 §4): the iris (its edge the limbus) and the whole eye's white, colour
 *   "irisRadius": 0.15, "irisDepth": 2.5,           // eye: the iris's radius in UV (around the pupil at UV 0.5, 0.5); the iris plane's depth behind the cornea, mm
 *   "pupilScale": 1, "corneaIOR": 1.376, "corneaRoughness": 0.02, // eye: > 1 widens the pupil; the cornea's index of refraction and roughness
 *   "limbalRingWidth": 0.1, "limbalRingColor": "#1f1712", // eye: the dark band at the iris's edge, in iris radii either side, and its colour
 *                                       // eye: the sclera scatters as skin does, with eye defaults "scatteringColor": "#e6b0a0", "scatteringRadius": 1
 *   "diffusionProfile": "",             // skin, eye (the sclera) and subsurface (ADR 0785 §5.2): a profile asset (*.diffusion.json) or
 *                                       // "builtin:diffusion/skin" | "…/foliage" | "…/wax"; empty: skin's inline scattering, subsurface's the Skin profile
 *   "subsurfaceMask": 1, "subsurfaceMaskMap": "", // subsurface only: how much of the blur applies, 0 … 1, times the map's red
 *   "subsurfaceMode": "scatter",        // subsurface only: "scatter" (blurred, with the profile's transmission) | "transmission" (no blur)
 *   "doubleSided": false,               // draw back faces too (default false)
 *   "fog": true,                        // take the World's Fog (default true; false for glows, ADR 0071)
 *   "properties": { "Tint": "#ff0000" }, // shader graph and shader asset materials: values for the shader's properties
 *   "keywords": { "RIM": true },         // shader graph and shader asset materials: keyword values (ADR 0106)
 *   "instancing": "auto"                 // "auto" (default) | "thin" | "off": how renderers batch (ADR 0108)
 * }
 * ```
 *
 * A material whose shader is a shader graph or a hand-written shader asset (`*.shader.json`, ADR 0106) draws with it; the fixed fields (colour,
 * texture, metalness…) don't apply to it, and `properties` override the graph's defaults by name.
 */
import { Color } from "../core/math";
import { isShaderAssetPath } from "./shaderAsset";
import { isShaderGraphPath, type GraphValue } from "./shaderGraph";
import { parseKeywordValues, type KeywordValue } from "./shaderKeywords";
import { checkFormat } from "../core/formatHeader";
import { formatJson } from "../core/jsonText";
import { defaultSurfaceAuthoring, parseSurfaceAuthoring, writeSurfaceAuthoring, type SurfaceAuthoring } from "./surfaceSettings";

export const MATERIAL_FORMAT = "myco.material@1";
export const MATERIAL_SUFFIX = ".material.json";

/** True for a material asset path. */
export const isMaterialPath = (path: string): boolean => path.toLowerCase().endsWith(MATERIAL_SUFFIX);

/**
 * `lit`, `unlit`, `physical`, the 2D sprite shaders `sprite-lit` and `sprite-unlit` (ADR 0399: for layered 2D draws;
 * a mesh draws them unlit), or the path of a shader graph or shader asset (`asset:shaders/water.shadergraph.json`, `asset:shaders/rim.shader.json`).
 */
export type MaterialShader = "lit" | "unlit" | "physical" | "hair" | "skin" | "eye" | "subsurface" | "sprite-lit" | "sprite-unlit" | (string & {});

/** The built-in shaders (everything but a shader graph or shader asset path). */
export const BUILTIN_SHADERS = ["lit", "unlit", "physical", "hair", "skin", "eye", "subsurface", "sprite-lit", "sprite-unlit"] as const;

/**
 * How a `subsurface` material's light goes under its surface (ADR 0785 §5.2): `scatter` blurs it by its diffusion
 * profile (marble, wax, jade) and transmits light as the profile says; `transmission` only transmits (HDRP's Translucent
 * material: leaves, ears, candles' thin parts), with no blur, so it costs nothing in the subsurface pass.
 */
export type SubsurfaceMode = "scatter" | "transmission";
export const SUBSURFACE_MODES: readonly SubsurfaceMode[] = ["scatter", "transmission"];

/** The built-in shaders that take a diffusion profile (ADR 0785 §5.2): skin, the eye's sclera, and `subsurface`. */
export const takesDiffusionProfile = (shader: string): boolean => shader === "skin" || shader === "eye" || shader === "subsurface";

/** Whether a shader is one of the 2D sprite shaders (ADR 0399). */
export const isSpriteShader = (shader: string): shader is "sprite-lit" | "sprite-unlit" => shader === "sprite-lit" || shader === "sprite-unlit";

/** Whether a built-in shader draws a mesh unlit: `unlit`, and the sprite shaders (meant for 2D draws). */
export const isUnlitShader = (shader: string): boolean => shader === "unlit" || isSpriteShader(shader);

/** The shader graph or shader asset a material draws with, or null for the built-in shaders. */
export const materialGraph = (settings: Pick<MaterialSettings, "shader">): string | null => ((BUILTIN_SHADERS as readonly string[]).includes(settings.shader) ? null : settings.shader);

const graphOfRaw = new WeakMap<object, string | null>();

/**
 * The shader graph a material asset's JSON names (`materialGraph` of its parsed settings), or null:
 * none, or JSON that doesn't parse. Cached per JSON object, since `Assets.json` hands out the same
 * object until the file changes: the renderers ask for every MeshRenderer every frame.
 */
export function materialGraphOfJson(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  let graph = graphOfRaw.get(raw);
  if (graph === undefined) {
    try {
      graph = materialGraph(parseMaterial(raw).settings);
    } catch {
      graph = null;
    }
    graphOfRaw.set(raw, graph);
  }
  return graph;
}

/**
 * The texture slots of the built-in shaders beyond `texture` and `normalMap` (ADR 0118), with glTF's
 * channel layout so a model's materials extract without loss. `srgb`: a colour texture (the rest are data).
 */
export const MATERIAL_MAPS = [
  { key: "emissionMap", label: "Emission Map", shader: "lit", srgb: true },
  { key: "metalRoughMap", label: "Metal/Rough Map", shader: "lit", srgb: false },
  { key: "occlusionMap", label: "Occlusion Map", shader: "lit", srgb: false },
  { key: "clearcoatMap", label: "Clearcoat Map", shader: "physical", group: "Clearcoat", srgb: false },
  { key: "clearcoatRoughnessMap", label: "Clearcoat Roughness Map", shader: "physical", group: "Clearcoat", srgb: false },
  { key: "clearcoatNormalMap", label: "Clearcoat Normal Map", shader: "physical", group: "Clearcoat", srgb: false },
  { key: "sheenColorMap", label: "Sheen Color Map", shader: "physical", group: "Sheen", srgb: true },
  { key: "sheenRoughnessMap", label: "Sheen Roughness Map", shader: "physical", group: "Sheen", srgb: false },
  { key: "transmissionMap", label: "Transmission Map", shader: "physical", group: "Transmission", srgb: false },
  { key: "thicknessMap", label: "Thickness Map", shader: "physical", group: "Transmission", srgb: false },
  { key: "iridescenceMap", label: "Iridescence Map", shader: "physical", group: "Iridescence", srgb: false },
  { key: "iridescenceThicknessMap", label: "Iridescence Thickness Map", shader: "physical", group: "Iridescence", srgb: false },
  { key: "anisotropyMap", label: "Anisotropy Map", shader: "physical", group: "Anisotropy", srgb: false },
  { key: "specularIntensityMap", label: "Specular Intensity Map", shader: "physical", group: "Specular", srgb: false },
  { key: "specularColorMap", label: "Specular Color Map", shader: "physical", group: "Specular", srgb: true },
  { key: "flowMap", label: "Flow Map", shader: "hair", group: "Hair", srgb: false },
  { key: "specularMap", label: "Specular Map", shader: "skin", group: "Skin", srgb: false },
  { key: "curvatureMap", label: "Curvature Map", shader: "skin", group: "Skin", srgb: false },
  { key: "heightMap", label: "Height Map", shader: "lit", group: "Parallax", srgb: false },
  { key: "irisTexture", label: "Iris Texture", shader: "eye", group: "Eye", srgb: true },
  { key: "scleraTexture", label: "Sclera Texture", shader: "eye", group: "Eye", srgb: true },
  { key: "subsurfaceMaskMap", label: "Subsurface Mask Map", shader: "subsurface", group: "Subsurface", srgb: false },
] as const satisfies readonly { key: string; label: string; shader: "lit" | "physical" | "hair" | "skin" | "eye" | "subsurface"; group?: string; srgb: boolean }[];
export type MaterialMapKey = (typeof MATERIAL_MAPS)[number]["key"];

/**
 * How a lit or physical material draws its height map (ADR 0691 §1): not at all, by a single offset along the view, or
 * by parallax occlusion mapping (ray-marched, steps by tier).
 */
export type MaterialParallax = "off" | "offset" | "occlusion";
export const MATERIAL_PARALLAX_MODES: readonly MaterialParallax[] = ["off", "offset", "occlusion"];

/** The built-in shaders that draw a height map with parallax (ADR 0691 §1). */
const PARALLAX_SHADERS: readonly string[] = ["lit", "physical"];

/**
 * How a material draws parallax (ADR 0691 §1): its `parallax` when its shader takes a height map and it has one,
 * else `off`. `parallax` defaults to `occlusion`, so a lit material with a height map draws occlusion unless told not to.
 */
export const parallaxMode = (settings: Pick<MaterialSettings, "shader" | "heightMap" | "parallax">): MaterialParallax =>
  PARALLAX_SHADERS.includes(settings.shader) && settings.heightMap ? settings.parallax : "off";

/**
 * How a material's alpha is used, its surface (ADR 0779 §3): `auto` blends when the colour's alpha is below 1 (ADR 0043);
 * `cutout` cuts out below `alphaCutoff` and stays opaque in every pass. Older files' `mask` reads as `cutout`.
 */
export type MaterialAlphaMode = "auto" | "opaque" | "blend" | "cutout";
export const MATERIAL_ALPHA_MODES: readonly MaterialAlphaMode[] = ["auto", "opaque", "blend", "cutout"];

/** A material asset's settings. */
export interface MaterialSettings extends Record<MaterialMapKey, string>, SurfaceAuthoring {
  shader: MaterialShader;
  /** Base colour; its alpha below 1 makes the material see-through. */
  color: Color;
  /** Base colour texture (`asset:` path), or empty for none. */
  texture: string;
  /** Texture repeats across the mesh's UVs, `[x, y]`. */
  tiling: [number, number];
  /** Tangent-space normal map (`asset:` path), or empty for none. Lit only. */
  normalMap: string;
  metalness: number;
  roughness: number;
  /** Emitted colour (black: none). Lit only. */
  emission: Color;
  /** Multiplies the emission (above 1 for HDR glow, as glTF's emissive strength). Lit only. */
  emissionIntensity: number;
  /** The normal map's strength. */
  normalScale: number;
  /** The occlusion map's strength, 0–1. */
  occlusionStrength: number;
  alphaMode: MaterialAlphaMode;
  /** `cutout` (and hair, and blended surfaces with `depthPrepass`): alpha below this is cut out. */
  alphaCutoff: number;
  /** The clearcoat normal map's strength. Physical only. */
  clearcoatNormalScale: number;
  /** Physical only: the colour light inside a transmissive volume turns after `attenuationDistance` metres (0: no tint). */
  attenuationColor: Color;
  attenuationDistance: number;
  /** Physical only: iridescence film thickness range in nanometres (the thickness map picks between them). */
  iridescenceThicknessMin: number;
  iridescenceThicknessMax: number;
  /** Physical only: clear lacquer layer strength, 0–1, and its roughness. */
  clearcoat: number;
  clearcoatRoughness: number;
  /** Physical only: cloth-like sheen strength 0–1, its tint and roughness. */
  sheen: number;
  sheenColor: Color;
  sheenRoughness: number;
  /** Physical only: how see-through (glass) 0–1, the volume's thickness (>= 0) and index of refraction (1–2.333). */
  transmission: number;
  thickness: number;
  ior: number;
  /** Physical only: thin-film rainbow 0–1 and the film's index of refraction (1–2.333). */
  iridescence: number;
  iridescenceIOR: number;
  /** Physical only: brushed-metal stretch 0–1 and its rotation in degrees. */
  anisotropy: number;
  anisotropyRotation: number;
  /** Physical only: strength 0–1 and tint of the specular reflection. */
  specularIntensity: number;
  specularColor: Color;
  /**
   * Hair only (ADR 0691): the primary (R, untinted) and secondary (TRT, tinted) highlights' shift along the strand
   * (the cuticle tilt, in radians of the longitudinal angle; R negative, TRT the other way) and roughness. Hair also
   * reads `transmission` (the backlit glow, TT; hair's default 0.5) and `alphaCutoff` (always cut out; hashed with TAA).
   */
  primaryShift: number;
  secondaryShift: number;
  primaryRoughness: number;
  secondaryRoughness: number;
  /** Hair only: tint of the backlit glow (TT). */
  rimTint: Color;
  /**
   * Skin only (ADR 0691 §2): how far each of red, green and blue scatters under the surface, as a tint (linear 0–1 per
   * channel times `scatteringRadius`), and that radius in millimetres. Skin also reads `specularIntensity` (skin's
   * default 0.7: F0 0.028), `secondaryRoughness` (its second specular lobe; skin's default 0.6), `thicknessMap` and
   * the skin maps (`specularMap`, `curvatureMap`).
   */
  scatteringColor: Color;
  scatteringRadius: number;
  /** Skin only: light through thin parts (Babylon's translucency, tinted by `scatteringColor`), 0–1. */
  translucency: number;
  /** Skin only: the second specular lobe's share, 0–1 (Unreal's dual-lobe skin specular). */
  lobeMix: number;
  /**
   * Skin, eye (its sclera) and subsurface (ADR 0785 §5.2): the diffusion profile asset (`*.diffusion.json`, or a built-in
   * `builtin:diffusion/…`). Empty: a skin or eye material scatters by its inline `scatteringColor` and
   * `scatteringRadius` (an anonymous profile, as before profiles); a subsurface material by the built-in Skin profile.
   * A profile's `ior` sets the material's F0 unless `specularIntensity` is away from the shader's default.
   */
  diffusionProfile: string;
  /** Subsurface only: how much of the blur applies, 0–1 (times `subsurfaceMaskMap`'s red). */
  subsurfaceMask: number;
  /** Subsurface only: scattered and transmitted, or transmitted only. */
  subsurfaceMode: SubsurfaceMode;
  /**
   * Eye only (ADR 0691 §4): the iris's radius in UV units around the pupil (UV 0.5, 0.5), 0–0.5; the depth of the iris
   * plane behind the cornea's apex in millimetres (the view refracts onto it); the pupil's scale (> 1 wider); the
   * cornea's index of refraction (1–2.333) and roughness (its clear coat), 0–1. The eye also reads the skin fields for
   * its sclera (with a lighter profile by default: `scatteringColor` #e6b0a0, `scatteringRadius` 1), and the
   * `irisTexture` and `scleraTexture` maps.
   */
  irisRadius: number;
  irisDepth: number;
  pupilScale: number;
  corneaIOR: number;
  corneaRoughness: number;
  /** Eye only: the limbal ring (the dark band at the iris's edge), its half-width in iris radii (0–1) and colour. */
  limbalRingWidth: number;
  limbalRingColor: Color;
  /**
   * Lit and physical (ADR 0691 §1): how far the deepest point of `heightMap` shifts the UVs, in UV units (Babylon's
   * parallax scale), and how the height map draws. `parallax` applies only with a height map (`parallaxMode`).
   */
  heightScale: number;
  parallax: MaterialParallax;
  doubleSided: boolean;
  /** Take the World's Fog (ADR 0071). */
  fog: boolean;
  /** Shader graph materials: values for the graph's properties, by name (the rest use the graph's defaults). */
  properties: Record<string, GraphValue>;
  /** Shader graph and shader asset materials: keyword values by name (the rest use their defaults, ADR 0106). */
  keywords: Record<string, KeywordValue>;
  /** How renderers drawing this material batch (ADR 0108): instanced (default), one thin-instance buffer, or one mesh each. */
  instancing: MaterialInstancing;
}

export type MaterialInstancing = "auto" | "thin" | "off";

/**
 * A material's defaults. Most fields default alike for every shader; with `shader` given, that shader's own defaults
 * where they differ (hair: `transmission` 0.5, its backlit glow; skin: `specularIntensity` 0.7 and `secondaryRoughness`
 * 0.6), and `shader` itself.
 */
export function defaultMaterialSettings(shader?: MaterialShader): MaterialSettings {
  const d = commonDefaults();
  if (shader === undefined) return d;
  d.shader = shader;
  if (shader === "hair") d.transmission = 0.5;
  if (shader === "skin" || shader === "eye") {
    d.specularIntensity = 0.7;
    d.secondaryRoughness = 0.6;
  }
  if (shader === "eye") {
    // The sclera's lighter profile (ADR 0691 §4): shorter, and less red, than skin's.
    d.scatteringColor = Color.from(EYE_SCATTERING_COLOR);
    d.scatteringRadius = 1;
  }
  return d;
}

/**
 * `settings` drawn with `shader` instead: every field still at the old shader's default takes the new shader's (hair's
 * `transmission`), the rest are kept. What the Inspector does when the shader changes.
 */
export function withShader(settings: MaterialSettings, shader: MaterialShader): MaterialSettings {
  const before = defaultMaterialSettings(settings.shader);
  const after = defaultMaterialSettings(shader);
  const out: MaterialSettings = { ...settings, shader };
  for (const key of SHADER_DEFAULT_KEYS) if (settings[key] === before[key]) out[key] = after[key];
  if (colorHex(settings.scatteringColor) === colorHex(before.scatteringColor)) out.scatteringColor = after.scatteringColor;
  return out;
}

const commonDefaults = (): MaterialSettings => ({
  ...(Object.fromEntries(MATERIAL_MAPS.map((m) => [m.key, ""])) as Record<MaterialMapKey, string>),
  emissionIntensity: 1,
  normalScale: 1,
  occlusionStrength: 1,
  alphaMode: "auto",
  alphaCutoff: 0.5,
  ...defaultSurfaceAuthoring(),
  clearcoatNormalScale: 1,
  attenuationColor: Color.white,
  attenuationDistance: 0,
  iridescenceThicknessMin: 100,
  iridescenceThicknessMax: 400,
  shader: "lit",
  color: Color.white,
  texture: "",
  tiling: [1, 1],
  normalMap: "",
  metalness: 0,
  roughness: 0.5,
  emission: Color.black,
  clearcoat: 0,
  clearcoatRoughness: 0,
  sheen: 0,
  sheenColor: Color.white,
  sheenRoughness: 1,
  transmission: 0,
  thickness: 0,
  ior: 1.5,
  iridescence: 0,
  iridescenceIOR: 1.3,
  anisotropy: 0,
  anisotropyRotation: 0,
  specularIntensity: 1,
  specularColor: Color.white,
  primaryShift: -0.1,
  secondaryShift: 0.1,
  primaryRoughness: 0.3,
  secondaryRoughness: 0.5,
  rimTint: Color.white,
  scatteringColor: Color.from("#d1593a"),
  scatteringRadius: 3,
  translucency: 0,
  lobeMix: 0.15,
  diffusionProfile: "",
  subsurfaceMask: 1,
  subsurfaceMode: "scatter",
  irisRadius: 0.15,
  irisDepth: 2.5,
  pupilScale: 1,
  corneaIOR: 1.376,
  corneaRoughness: 0.02,
  limbalRingWidth: 0.1,
  limbalRingColor: Color.from("#1f1712"),
  heightScale: 0.05,
  parallax: "occlusion",
  doubleSided: false,
  fog: true,
  properties: {},
  keywords: {},
  instancing: "auto",
});

type PhysicalNumberKey = "clearcoat" | "clearcoatRoughness" | "sheen" | "sheenRoughness" | "transmission" | "thickness" | "ior" | "iridescence" | "iridescenceIOR" | "anisotropy" | "specularIntensity";
/** Numbers of ADR 0118 with their allowed range. */
const EXTRA_NUMBERS: readonly { key: "emissionIntensity" | "normalScale" | "occlusionStrength" | "alphaCutoff" | "clearcoatNormalScale" | "attenuationDistance" | "iridescenceThicknessMin" | "iridescenceThicknessMax" | "heightScale"; min: number; max: number; expected: string }[] = [
  { key: "emissionIntensity", min: 0, max: Infinity, expected: "a number of 0 or more" },
  { key: "normalScale", min: -Infinity, max: Infinity, expected: "a number" },
  { key: "occlusionStrength", min: 0, max: 1, expected: "a number from 0 to 1" },
  { key: "alphaCutoff", min: 0, max: 1, expected: "a number from 0 to 1" },
  { key: "clearcoatNormalScale", min: -Infinity, max: Infinity, expected: "a number" },
  { key: "attenuationDistance", min: 0, max: Infinity, expected: "a number of 0 or more (0: no tint)" },
  { key: "iridescenceThicknessMin", min: 0, max: Infinity, expected: "a number of nanometres" },
  { key: "iridescenceThicknessMax", min: 0, max: Infinity, expected: "a number of nanometres" },
  { key: "heightScale", min: 0, max: 1, expected: "a number from 0 to 1 (UV units)" },
];
const PHYSICAL_UNIT_KEYS: PhysicalNumberKey[] = ["clearcoat", "clearcoatRoughness", "sheen", "sheenRoughness", "transmission", "iridescence", "anisotropy", "specularIntensity"];
const PHYSICAL_NUMBER_KEYS: (PhysicalNumberKey | "anisotropyRotation")[] = [...PHYSICAL_UNIT_KEYS, "thickness", "ior", "iridescenceIOR", "anisotropyRotation"];
/** Hair's numbers (ADR 0691) with their allowed range. */
const HAIR_NUMBERS: readonly { key: "primaryShift" | "secondaryShift" | "primaryRoughness" | "secondaryRoughness"; min: number; max: number; expected: string }[] = [
  { key: "primaryShift", min: -1, max: 1, expected: "a number from -1 to 1" },
  { key: "secondaryShift", min: -1, max: 1, expected: "a number from -1 to 1" },
  { key: "primaryRoughness", min: 0, max: 1, expected: "a number from 0 to 1" },
  { key: "secondaryRoughness", min: 0, max: 1, expected: "a number from 0 to 1" },
];
/** Skin's own numbers (ADR 0691 §2) with their allowed range. */
const SKIN_NUMBERS: readonly { key: "scatteringRadius" | "translucency" | "lobeMix"; min: number; max: number; expected: string }[] = [
  { key: "scatteringRadius", min: 0, max: Infinity, expected: "a number of millimetres, 0 or more" },
  { key: "translucency", min: 0, max: 1, expected: "a number from 0 to 1" },
  { key: "lobeMix", min: 0, max: 1, expected: "a number from 0 to 1" },
];
/** The eye's numbers (ADR 0691 §4) with their allowed range. */
const EYE_NUMBERS: readonly { key: "irisRadius" | "irisDepth" | "pupilScale" | "corneaIOR" | "corneaRoughness" | "limbalRingWidth"; min: number; max: number; expected: string }[] = [
  { key: "irisRadius", min: 0, max: 0.5, expected: "a number from 0 to 0.5 (UV units)" },
  { key: "irisDepth", min: 0, max: Infinity, expected: "a number of millimetres, 0 or more" },
  { key: "pupilScale", min: 0.01, max: 100, expected: "a number above 0" },
  { key: "corneaIOR", min: 1, max: 2.333, expected: "a number from 1 to 2.333" },
  { key: "corneaRoughness", min: 0, max: 1, expected: "a number from 0 to 1" },
  { key: "limbalRingWidth", min: 0, max: 1, expected: "a number from 0 to 1" },
];
/** The eye's sclera scattering colour (ADR 0691 §4): a lighter profile than skin's. */
const EYE_SCATTERING_COLOR = "#e6b0a0";
/** The numeric fields whose default depends on the shader (`defaultMaterialSettings(shader)`); `scatteringColor` too. */
const SHADER_DEFAULT_KEYS = ["transmission", "specularIntensity", "secondaryRoughness", "scatteringRadius"] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * Read a material file's parsed JSON, with defaults for anything missing; bad values are skipped
 * and listed in `problems`. Throws for something that isn't a material of this format.
 */
export function parseMaterial(input: unknown, where = "material"): { settings: MaterialSettings; problems: string[] } {
  const settings = defaultMaterialSettings();
  const problems: string[] = [];
  const header = checkFormat(input, MATERIAL_FORMAT, where);
  if (!header.ok) throw new Error(header.message);
  const raw = header.fields;
  const bad = (key: string, expected: string) => problems.push(`${where}: "${key}" should be ${expected}; using the default.`);
  const color = (key: string, fallback: Color): Color => {
    const v = raw[key];
    if (v === undefined) return fallback;
    if (typeof v === "string" && HEX.test(v)) return Color.from(v);
    if (Array.isArray(v) && v.length >= 3 && v.length <= 4 && v.every((n) => typeof n === "number" && Number.isFinite(n))) return Color.from(v as number[]);
    bad(key, 'a colour such as "#ff8800"');
    return fallback;
  };
  const unit = (key: "metalness" | "roughness") => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v === "number" && v >= 0 && v <= 1) settings[key] = v;
    else bad(key, "a number from 0 to 1");
  };
  const ranged = (key: PhysicalNumberKey, min: number, max: number, expected: string) => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v === "number" && v >= min && v <= max) settings[key] = v;
    else bad(key, expected);
  };
  const path = (key: "texture" | "normalMap") => {
    const v = raw[key];
    if (v === undefined) return;
    if (typeof v === "string") settings[key] = v;
    else bad(key, "an asset path");
  };
  if (raw.shader !== undefined) {
    if ((BUILTIN_SHADERS as readonly unknown[]).includes(raw.shader) || (typeof raw.shader === "string" && (isShaderGraphPath(raw.shader) || isShaderAssetPath(raw.shader)))) settings.shader = raw.shader as MaterialShader;
    else bad("shader", '"lit", "unlit", "physical", "hair", "skin", "eye", "subsurface", "sprite-lit", "sprite-unlit", a shader graph (*.shadergraph.json) or a shader asset (*.shader.json)');
  }
  const shaderDefaults = defaultMaterialSettings(settings.shader);
  for (const key of SHADER_DEFAULT_KEYS) settings[key] = shaderDefaults[key];
  settings.scatteringColor = shaderDefaults.scatteringColor;
  if (raw.properties !== undefined) {
    if (isObject(raw.properties)) {
      for (const [name, v] of Object.entries(raw.properties)) {
        const ok = typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) || (Array.isArray(v) && v.length >= 2 && v.length <= 4 && v.every((n) => typeof n === "number" && Number.isFinite(n)));
        if (ok) settings.properties[name] = Array.isArray(v) ? [...v] : (v as GraphValue);
        else problems.push(`${where}: property "${name}" should be a number, 2–4 numbers, a colour or a texture path; using the graph's default.`);
      }
    } else bad("properties", "an object of property values by name");
  }
  settings.color = color("color", settings.color);
  settings.emission = color("emission", settings.emission);
  path("texture");
  path("normalMap");
  for (const { key } of MATERIAL_MAPS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === "string") settings[key] = v;
    else bad(key, "an asset path");
  }
  for (const { key, min, max, expected } of EXTRA_NUMBERS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) settings[key] = v;
    else bad(key, expected);
  }
  if (raw.alphaMode !== undefined) {
    // ADR 0779: "mask" was renamed "cutout"; older files still load, and are written "cutout" when saved.
    if (raw.alphaMode === "mask") settings.alphaMode = "cutout";
    else if ((MATERIAL_ALPHA_MODES as readonly unknown[]).includes(raw.alphaMode)) settings.alphaMode = raw.alphaMode as MaterialAlphaMode;
    else bad("alphaMode", '"auto", "opaque", "blend" or "cutout"');
  }
  parseSurfaceAuthoring(raw, where, problems, settings);
  settings.attenuationColor = color("attenuationColor", settings.attenuationColor);
  unit("metalness");
  unit("roughness");
  for (const key of PHYSICAL_UNIT_KEYS) ranged(key, 0, 1, "a number from 0 to 1");
  ranged("thickness", 0, Infinity, "a number of 0 or more");
  ranged("ior", 1, 2.333, "a number from 1 to 2.333");
  ranged("iridescenceIOR", 1, 2.333, "a number from 1 to 2.333");
  const anisotropyRotation = raw.anisotropyRotation;
  if (anisotropyRotation !== undefined) {
    if (typeof anisotropyRotation === "number" && Number.isFinite(anisotropyRotation)) settings.anisotropyRotation = anisotropyRotation;
    else bad("anisotropyRotation", "a number of degrees");
  }
  settings.sheenColor = color("sheenColor", settings.sheenColor);
  settings.specularColor = color("specularColor", settings.specularColor);
  for (const { key, min, max, expected } of HAIR_NUMBERS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) settings[key] = v;
    else bad(key, expected);
  }
  settings.rimTint = color("rimTint", settings.rimTint);
  for (const { key, min, max, expected } of SKIN_NUMBERS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) settings[key] = v;
    else bad(key, expected);
  }
  settings.scatteringColor = color("scatteringColor", settings.scatteringColor);
  if (raw.diffusionProfile !== undefined) {
    if (typeof raw.diffusionProfile === "string") settings.diffusionProfile = raw.diffusionProfile;
    else bad("diffusionProfile", 'a diffusion profile path (*.diffusion.json) or "builtin:diffusion/skin"');
  }
  if (raw.subsurfaceMask !== undefined) {
    const v = raw.subsurfaceMask;
    if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1) settings.subsurfaceMask = v;
    else bad("subsurfaceMask", "a number from 0 to 1");
  }
  if (raw.subsurfaceMode !== undefined) {
    if ((SUBSURFACE_MODES as readonly unknown[]).includes(raw.subsurfaceMode)) settings.subsurfaceMode = raw.subsurfaceMode as SubsurfaceMode;
    else bad("subsurfaceMode", '"scatter" or "transmission"');
  }
  for (const { key, min, max, expected } of EYE_NUMBERS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) settings[key] = v;
    else bad(key, expected);
  }
  settings.limbalRingColor = color("limbalRingColor", settings.limbalRingColor);
  if (raw.parallax !== undefined) {
    if ((MATERIAL_PARALLAX_MODES as readonly unknown[]).includes(raw.parallax)) settings.parallax = raw.parallax as MaterialParallax;
    else bad("parallax", '"off", "offset" or "occlusion"');
  }
  if (raw.tiling !== undefined) {
    const t = raw.tiling;
    if (Array.isArray(t) && t.length === 2 && t.every((n) => typeof n === "number" && Number.isFinite(n) && n !== 0)) settings.tiling = [t[0], t[1]];
    else bad("tiling", "[x, y], two non-zero numbers");
  }
  if (raw.fog !== undefined) {
    if (typeof raw.fog === "boolean") settings.fog = raw.fog;
    else bad("fog", "true or false");
  }
  if (raw.doubleSided !== undefined) {
    if (typeof raw.doubleSided === "boolean") settings.doubleSided = raw.doubleSided;
    else bad("doubleSided", "true or false");
  }
  settings.keywords = parseKeywordValues(raw.keywords, where, problems);
  if (raw.instancing !== undefined) {
    if (raw.instancing === "auto" || raw.instancing === "thin" || raw.instancing === "off") settings.instancing = raw.instancing;
    else bad("instancing", '"auto", "thin" or "off"');
  }
  return { settings, problems };
}

/** `#rrggbb`, or `#rrggbbaa` when not opaque. */
export function colorHex(c: Color): string {
  const a = Math.round(Math.min(1, Math.max(0, c.a)) * 255);
  return a === 255 ? c.toHex() : `${c.toHex()}${a.toString(16).padStart(2, "0")}`;
}

/** A material file's JSON: the format, then only what differs from the defaults. */
function materialJSON(settings: MaterialSettings): Record<string, unknown> {
  const d = defaultMaterialSettings(settings.shader);
  const out: Record<string, unknown> = { format: MATERIAL_FORMAT };
  if (settings.shader !== defaultMaterialSettings().shader) out.shader = settings.shader;
  if (colorHex(settings.color) !== colorHex(d.color)) out.color = colorHex(settings.color);
  if (settings.texture) out.texture = settings.texture;
  if (settings.tiling[0] !== 1 || settings.tiling[1] !== 1) out.tiling = [...settings.tiling];
  if (settings.normalMap) out.normalMap = settings.normalMap;
  if (settings.metalness !== d.metalness) out.metalness = settings.metalness;
  if (settings.roughness !== d.roughness) out.roughness = settings.roughness;
  if (colorHex(settings.emission) !== colorHex(d.emission)) out.emission = colorHex(settings.emission);
  for (const key of PHYSICAL_NUMBER_KEYS) if (settings[key] !== d[key]) out[key] = settings[key];
  if (colorHex(settings.sheenColor) !== colorHex(d.sheenColor)) out.sheenColor = colorHex(settings.sheenColor);
  if (colorHex(settings.specularColor) !== colorHex(d.specularColor)) out.specularColor = colorHex(settings.specularColor);
  for (const { key } of HAIR_NUMBERS) if (settings[key] !== d[key]) out[key] = settings[key];
  if (colorHex(settings.rimTint) !== colorHex(d.rimTint)) out.rimTint = colorHex(settings.rimTint);
  for (const { key } of SKIN_NUMBERS) if (settings[key] !== d[key]) out[key] = settings[key];
  if (colorHex(settings.scatteringColor) !== colorHex(d.scatteringColor)) out.scatteringColor = colorHex(settings.scatteringColor);
  if (settings.diffusionProfile) out.diffusionProfile = settings.diffusionProfile;
  if (settings.subsurfaceMask !== d.subsurfaceMask) out.subsurfaceMask = settings.subsurfaceMask;
  if (settings.subsurfaceMode !== d.subsurfaceMode) out.subsurfaceMode = settings.subsurfaceMode;
  for (const { key } of EYE_NUMBERS) if (settings[key] !== d[key]) out[key] = settings[key];
  if (colorHex(settings.limbalRingColor) !== colorHex(d.limbalRingColor)) out.limbalRingColor = colorHex(settings.limbalRingColor);
  for (const { key } of MATERIAL_MAPS) if (settings[key]) out[key] = settings[key];
  for (const { key } of EXTRA_NUMBERS) if (settings[key] !== d[key]) out[key] = settings[key];
  if (settings.alphaMode !== d.alphaMode) out.alphaMode = settings.alphaMode;
  writeSurfaceAuthoring(settings, out);
  if (settings.parallax !== d.parallax) out.parallax = settings.parallax;
  if (colorHex(settings.attenuationColor) !== colorHex(d.attenuationColor)) out.attenuationColor = colorHex(settings.attenuationColor);
  if (settings.doubleSided) out.doubleSided = true;
  if (!settings.fog) out.fog = false;
  if (Object.keys(settings.keywords).length) out.keywords = { ...settings.keywords };
  if (settings.instancing !== "auto") out.instancing = settings.instancing;
  if (Object.keys(settings.properties).length) out.properties = Object.fromEntries(Object.entries(settings.properties).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  return out;
}

/** Material file text: two-space JSON with number lists on one line. */
export function formatMaterial(settings: MaterialSettings): string {
  return formatJson(materialJSON(settings), { inlineArrays: "numbers" });
}
