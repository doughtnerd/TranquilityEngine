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
 * - `finalDiffuse`: the environment's specular mixed with a second prefiltered read at the second roughness;
 * - `CUSTOM_FRAGMENT_MAIN_END` (with the subsurface pass): `subsurfaceFragmentOutput` writes the pixel's diffuse light
 *   before albedo (Babylon's irradiance over the albedo) and its profile id into the render pass's diffuse target.
 *
 * Translucency is Babylon's diffuse transmission (`subSurface.isTranslucencyEnabled`, `translucency` its intensity, the
 * thickness map in green, tinted by the scattering colour), as light from behind only: `directDiffuse` and
 * `TRANSLUCENCY` keep the whole front diffuse and leave out the environment seen through the skin.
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
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { SubsurfaceQuality } from "../../core/graphics";
import { defaultMaterialSettings, type MaterialSettings } from "../../scene/material";
import { Graphics } from "../Graphics";
import { SKIN_SHADING } from "../skinShading";
import { bakePreintegratedSkin, PREINTEGRATED_MAX_CURVATURE, SUBSURFACE_SAMPLES, SubsurfaceProfileTable, type SubsurfaceFrameInput, type SubsurfaceProfile } from "../subsurface";
import { shaderSource } from "../shaderSource/shaderSource";
import { linearColor3 } from "./linearColor";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections, type PbrLanguage } from "./pbrInjection";
import { SUBSURFACE_DEFINE, subsurfaceFragmentOutput } from "./subsurfaceOutput";

/** A skin material's values (ADR 0691 §2), as the shader takes them: the scattering colour linear. */
export interface SkinParams {
  scatteringColor: readonly [number, number, number];
  /** Millimetres. */
  scatteringRadius: number;
  translucency: number;
  secondaryRoughness: number;
  lobeMix: number;
}

/** The plugin's name on a material. */
export const SKIN_PLUGIN = "MycoSkin";

/** A skin material asset's settings as the plugin takes them: the scattering colour made linear. */
export function skinParams(s: Pick<MaterialSettings, "scatteringColor" | "scatteringRadius" | "translucency" | "secondaryRoughness" | "lobeMix">): SkinParams {
  const c = linearColor3(s.scatteringColor);
  return { scatteringColor: [c.r, c.g, c.b], scatteringRadius: s.scatteringRadius, translucency: s.translucency, secondaryRoughness: s.secondaryRoughness, lobeMix: s.lobeMix };
}

/** The skin shader's defaults (`defaultMaterialSettings("skin")`). */
export const DEFAULT_SKIN_PARAMS: Readonly<SkinParams> = skinParams(defaultMaterialSettings("skin"));

class SkinDefines extends MaterialDefines {
  MYCO_SKIN = false;
  [SUBSURFACE_DEFINE] = false;
  MYCO_SKIN_PREINTEGRATED = false;
  MYCO_SKIN_SPECMAP = false;
  MYCO_SKIN_CURVMAP = false;
}

/** Whether the tier runs the subsurface pass (else skin is shaded pre-integrated). */
const scattered = (): boolean => Graphics.tier.subsurface !== "off";

const LUT_SAMPLER = "mycoSkinLut";
const SPEC_SAMPLER = "mycoSkinSpecular";
const CURV_SAMPLER = "mycoSkinCurvature";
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
    GLOBALS.text(language),
    SKIN_SHADING.text(language),
    `#ifdef MYCO_SKIN_PREINTEGRATED\n${g.sampler(LUT_SAMPLER)}\n${preintegrated(language)}\n#endif`,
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
    "#ifdef MYCO_SKIN",
    "mycoSkinWhole = 1.0;",
    `mycoSkinD = ${g.uniform("mycoSkinScatter")}.xyz;`,
    `mycoSkinLobe = ${g.uniform("mycoSkinLobes")}.xy;`,
    "#ifdef MYCO_SKIN_SPECMAP",
    `mycoSkinSpec = ${g.sample(SPEC_SAMPLER)}.r;`,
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
  "#ifdef MYCO_SKIN",
  "info.specular = info.specular * mycoSkinLobeFactor(max(dot(N, preInfo.H), 0.0), preInfo.NdotL, preInfo.NdotV, preInfo.roughness, mycoSkinLobe.x, mycoSkinLobe.y);",
  "#endif",
].join("\n");

/** The environment's specular: Babylon's, mixed with a second read along the same reflection at the second roughness. */
function environment(language: PbrLanguage): string {
  const wgsl = language === "wgsl";
  const u = GLUE[language].uniform;
  return [
    "#if defined(MYCO_SKIN) && defined(REFLECTION)",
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

/** The plugin's code in one language, for Babylon's `getCustomCode`. */
export function skinFragmentCode(language: PbrLanguage): { [point: string]: string } {
  const g = GLUE[language];
  return {
    CUSTOM_FRAGMENT_DEFINITIONS: definitions(language),
    CUSTOM_FRAGMENT_MAIN_BEGIN: mainBegin(language),
    // The diffuse light before albedo: Babylon's irradiance (direct and environment diffuse, after albedo) over it.
    CUSTOM_FRAGMENT_MAIN_END: subsurfaceFragmentOutput(language, `irradiance / max(surfaceAlbedo, ${g.vec3}(0.0001))`, `${g.uniform("mycoSkinScatter")}.w`),
    ...pbrInjections(language, "fragment", {
      reflectanceFactors: `${g.vec4}(${g.uniform("vMetallicReflectanceFactors")}.rgb, ${g.uniform("vMetallicReflectanceFactors")}.a * mycoSkinSpec)`,
      directDiffuse: directDiffuse(language),
      ...TRANSLUCENCY,
      directSpecular: DIRECT_SPECULAR,
      finalDiffuse: environment(language),
    }),
  };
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

// --- The scene's skin: profiles and visibility ------------------------------------------------------------------

/** A mutable `SubsurfaceFrameInput`: the one object a scene hands its frame each frame. */
interface FrameInput {
  samples: number;
  readonly profiles: SubsurfaceProfileTable;
  drawn: boolean;
}

/** @internal One Babylon scene's skin (ADR 0691 §2): its live skin plugins, their profile table, and when skin last drew. */
export class SkinScene {
  /** The profiles of the scene's skin materials; each plugin draws with its id. */
  readonly profiles = new SubsurfaceProfileTable();
  /** The scene's frame id when a skin material last drew (`hardBindForSubMesh`). */
  drawnFrame = -1;
  private readonly members = new Set<MycoSkinPlugin>();
  private dirty = false;
  private readonly input: FrameInput = { samples: 0, profiles: this.profiles, drawn: false };

  constructor(private readonly scene: Scene) {}

  /** Live skin plugins. */
  get size(): number {
    return this.members.size;
  }

  /** @internal A plugin started drawing as skin. */
  add(p: MycoSkinPlugin): void {
    this.members.add(p);
    this.dirty = true;
  }

  /** @internal A plugin stopped drawing as skin (or was disposed). */
  remove(p: MycoSkinPlugin): void {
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

const scenes = new WeakMap<Scene, SkinScene>();

/** @internal The scene's skin, made on first use. */
export function skinScene(scene: Scene): SkinScene {
  let s = scenes.get(scene);
  if (!s) scenes.set(scene, (s = new SkinScene(scene)));
  return s;
}

/**
 * @internal What the renderer hands `BabylonFrame.subsurface` before each frame (ADR 0691 §2): the samples and the
 * profiles while skin is visible and the tier runs the pass (`SkinScene.frame`), else null. Null for a scene that
 * never had skin, without making anything.
 */
export function subsurfaceFrame(scene: Scene, quality: SubsurfaceQuality, warming = false): SubsurfaceFrameInput | null {
  return scenes.get(scene)?.frame(quality, warming) ?? null;
}

// --- The plugin -------------------------------------------------------------------------------------------------

/** @internal The skin shader's plugin on one PBR material. */
export class MycoSkinPlugin extends MycoMaterialPlugin {
  private params: SkinParams = { ...DEFAULT_SKIN_PARAMS, scatteringColor: [...DEFAULT_SKIN_PARAMS.scatteringColor] };
  /** The profile the subsurface pass blurs this material with (the table reads it). */
  readonly profile: { color: [number, number, number]; radius: number } = { color: [...DEFAULT_SKIN_PARAMS.scatteringColor], radius: DEFAULT_SKIN_PARAMS.scatteringRadius };
  /** Its id in the scene's profile table. */
  profileId = 0;
  private spec: BaseTexture | null = null;
  private curv: BaseTexture | null = null;
  private on = true;
  /** Whether the program compiled for the subsurface pass (the tier can change under it). */
  private compiledScattered: boolean | null = null;
  private readonly skin: SkinScene;
  /** For `hardBindForSubMesh`, which Babylon calls on every draw (`bindForSubMesh` only when the material rebinds). */
  override registerForExtraEvents = true;

  constructor(material: Material) {
    super(material, SKIN_PLUGIN, 190, new SkinDefines()); // before a skin graph's plugin (200), which overrides its globals
    this.skin = skinScene(material.getScene());
    this.skin.add(this);
    this.register();
  }

  override getClassName(): string {
    return "MycoSkinPlugin";
  }

  /** The skin values, as the shader takes them. */
  get values(): Readonly<SkinParams> {
    return this.params;
  }

  /** Sets the values, the material's translucency (Babylon's, tinted by the scattering colour) and the profile. */
  set values(p: SkinParams) {
    this.params = { ...p, scatteringColor: [...p.scatteringColor] };
    const [r, g, b] = p.scatteringColor;
    if (r !== this.profile.color[0] || g !== this.profile.color[1] || b !== this.profile.color[2] || p.scatteringRadius !== this.profile.radius) {
      this.profile.color[0] = r;
      this.profile.color[1] = g;
      this.profile.color[2] = b;
      this.profile.radius = p.scatteringRadius;
      this.skin.changed();
    }
    if (this.on) this.applyTranslucency();
  }

  private applyTranslucency(): void {
    const m = this._material as PBRMaterial;
    const s = m.subSurface;
    if (!s) return;
    const [r, g, b] = this.params.scatteringColor;
    s.isTranslucencyEnabled = this.params.translucency > 0;
    s.translucencyIntensity = this.params.translucency;
    s.tintColor.set(r, g, b);
    s.diffusionDistance.set(Math.max(r, 0.001), Math.max(g, 0.001), Math.max(b, 0.001));
    s.minimumThickness = 0;
    s.maximumThickness = 1;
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
    if (on) this.skin.add(this);
    else this.skin.remove(this);
    this.markAllDefinesAsDirty();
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
    return (!this.spec || this.spec.isReady()) && (!this.curv || this.curv.isReady());
  }

  override prepareDefinesBeforeAttributes(defines: MaterialDefines): void {
    if (this.on && (this.spec || this.curv)) {
      defines._needUVs = true;
      defines["MAINUV1"] = true;
    }
  }

  override prepareDefines(defines: SkinDefines): void {
    const sss = (this.compiledScattered = this.on && scattered());
    defines.MYCO_SKIN = this.on;
    defines[SUBSURFACE_DEFINE] = sss;
    defines.MYCO_SKIN_PREINTEGRATED = this.on && !sss;
    defines.MYCO_SKIN_SPECMAP = this.on && !!this.spec;
    defines.MYCO_SKIN_CURVMAP = this.on && !sss && !!this.curv;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(LUT_SAMPLER, SPEC_SAMPLER, CURV_SAMPLER);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return {
      ubo: [
        { name: "mycoSkinScatter", size: 4, type: "vec4" },
        { name: "mycoSkinLobes", size: 4, type: "vec4" },
      ],
      fragment: "",
    };
  }

  override hardBindForSubMesh(_ubo: UniformBuffer, scene: Scene): void {
    if (this.on) this.skin.drawnFrame = scene.getFrameId();
  }

  override bindForSubMesh(ubo: UniformBuffer, _scene: Scene, engine: AbstractEngine): void {
    // A tier change that switches the subsurface pass switches the diffuse: compile that variant next.
    if (this.compiledScattered !== null && this.compiledScattered !== (this.on && scattered())) this.markAllDefinesAsDirty();
    const p = this.params;
    const radius = Math.max(0, p.scatteringRadius);
    const d = (c: number) => Math.max(1e-4, radius * Math.min(Math.max(c, 0), 1));
    ubo.updateFloat4("mycoSkinScatter", d(p.scatteringColor[0]), d(p.scatteringColor[1]), d(p.scatteringColor[2]), this.profileId);
    ubo.updateFloat4("mycoSkinLobes", p.secondaryRoughness, p.lobeMix, 0, 0);
    if (this.spec) ubo.setTexture(SPEC_SAMPLER, this.spec);
    if (this.curv) ubo.setTexture(CURV_SAMPLER, this.curv);
    if (this.compiledScattered === false && this.on) ubo.setTexture(LUT_SAMPLER, preintegratedLut(engine));
  }

  override getActiveTextures(active: BaseTexture[]): void {
    if (this.spec) active.push(this.spec);
    if (this.curv) active.push(this.curv);
  }

  override hasTexture(texture: BaseTexture): boolean {
    return texture === this.spec || texture === this.curv;
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return skinFragmentCode(shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl");
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) takes the values and shares the maps. */
  override copyTo(plugin: MycoSkinPlugin): void {
    plugin.skinOn = this.on;
    plugin.values = this.params;
    plugin.specularMap = this.spec;
    plugin.curvatureMap = this.curv;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), skin: { ...this.params, scatteringColor: [...this.params.scatteringColor] }, skinOn: this.on };
  }

  override parse(source: { skin?: SkinParams; skinOn?: boolean }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.skinOn !== undefined) this.skinOn = source.skinOn;
    if (source.skin) this.values = source.skin;
  }

  override dispose(forceDisposeTextures?: boolean): void {
    this.skin.remove(this);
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
