/**
 * The `eye` built-in shader on Babylon's PBR material (ADR 0691 §4): a Myco material plugin (the shared base, ADR 0225)
 * beside the skin plugin, which shades the sclera with a lighter scattering profile.
 *
 * An eye material is three things on one PBR material:
 * - **the skin plugin** (`skinMaterial.ts`, `setSkin`) with the sclera's profile: the eye joins the scene's skin
 *   (`SkinScene`), so its profile goes in the frame's table and its draws count as skin drawn for the subsurface pass;
 *   on the tier without the pass it is shaded pre-integrated, as skin is;
 * - **Babylon's clear coat** as the cornea: a separate smooth specular layer over the whole eye (the tear film covers
 *   the sclera too), at `corneaRoughness` and `corneaIOR`, set by `setEye`;
 * - **this plugin**, which refracts the view at the cornea onto the iris (`render/eyeShading.ts`) and paints the eye.
 *
 * Where the code goes (`pbrInjection.ts`, ADR 0222, and Babylon's named points):
 * - `CUSTOM_FRAGMENT_DEFINITIONS`: the eye maths in the material's language (with the per-pixel globals) and the maps;
 * - `CUSTOM_FRAGMENT_MAIN_BEGIN` (uniform control flow, for the screen derivatives): `mycoEyeResolve` from the mesh UV,
 *   the interpolated normal and the view: the refracted UV, the iris texture's UV, the iris mask, the limbal ring and
 *   the caustic's direction. An eye shader graph resolves again after its eye outputs (its plugin comes later);
 * - `CUSTOM_FRAGMENT_BEFORE_LIGHTS` (after the albedo block and a graph's base colour, before anything reads the
 *   albedo): the albedo times the sclera map (mesh UV) or the iris map (refracted), by the iris mask, then mixed to the
 *   limbal ring's colour;
 * - `directDiffuse`, at layer 1 (the skin plugin holds the point at layer 0): each light's diffuse times the caustic;
 * - `CUSTOM_FRAGMENT_MAIN_END` (after the skin plugin's): on the iris, the diffuse target gets no profile, so the
 *   subsurface pass blurs only the sclera.
 *
 * Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { defaultMaterialSettings, type MaterialSettings } from "../../scene/material";
import { EYE_SHADING } from "../eyeShading";
import { linearColor3 } from "./linearColor";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections, type PbrLanguage } from "./pbrInjection";
import { subsurfaceFragmentOutput } from "./subsurfaceOutput";

/** An eye material's values (ADR 0691 §4), as the shader takes them: the ring colour linear. */
export interface EyeParams {
  /** UV units around the pupil (UV 0.5, 0.5). */
  irisRadius: number;
  /** Millimetres behind the cornea's apex. */
  irisDepth: number;
  pupilScale: number;
  corneaIOR: number;
  corneaRoughness: number;
  /** Iris radii either side of the limbus. */
  limbalRingWidth: number;
  limbalRingColor: readonly [number, number, number];
}

/** The plugin's name on a material. */
export const EYE_PLUGIN = "MycoEye";

/** An eye material asset's settings as the plugin takes them: the ring colour made linear. */
export function eyeParams(s: Pick<MaterialSettings, "irisRadius" | "irisDepth" | "pupilScale" | "corneaIOR" | "corneaRoughness" | "limbalRingWidth" | "limbalRingColor">): EyeParams {
  const c = linearColor3(s.limbalRingColor);
  return { irisRadius: s.irisRadius, irisDepth: s.irisDepth, pupilScale: s.pupilScale, corneaIOR: s.corneaIOR, corneaRoughness: s.corneaRoughness, limbalRingWidth: s.limbalRingWidth, limbalRingColor: [c.r, c.g, c.b] };
}

/** The eye shader's defaults (`defaultMaterialSettings("eye")`). */
export const DEFAULT_EYE_PARAMS: Readonly<EyeParams> = eyeParams(defaultMaterialSettings("eye"));

class EyeDefines extends MaterialDefines {
  MYCO_EYE = false;
  MYCO_EYE_IRISMAP = false;
  MYCO_EYE_IRIS_GAMMA = false;
  MYCO_EYE_SCLERAMAP = false;
  MYCO_EYE_SCLERA_GAMMA = false;
}

const IRIS_SAMPLER = "mycoEyeIrisMap";
const SCLERA_SAMPLER = "mycoEyeScleraMap";

/** Language-specific spellings of the glue. */
interface Glue {
  sampler: (name: string) => string;
  sample: (name: string, uv: string) => string;
  uniform: (name: string) => string;
  normal: string;
  position: string;
  uv: string;
  eye: string;
  dx: string;
  dy: string;
  let: (type: string, name: string) => string;
  vec3: string;
}

const GLUE: Record<PbrLanguage, Glue> = {
  wgsl: {
    sampler: (name) => `var ${name}Sampler: sampler;\nvar ${name}: texture_2d<f32>;`,
    sample: (name, uv) => `textureSample(${name}, ${name}Sampler, ${uv})`,
    uniform: (name) => `uniforms.${name}`,
    normal: "fragmentInputs.vNormalW",
    position: "fragmentInputs.vPositionW",
    uv: "fragmentInputs.vMainUV1",
    eye: "scene.vEyePosition.xyz",
    dx: "dpdx",
    dy: "dpdy",
    let: (type, name) => `var ${name}: ${type}f`,
    vec3: "vec3f",
  },
  glsl: {
    sampler: (name) => `uniform sampler2D ${name};`,
    sample: (name, uv) => `texture(${name}, ${uv})`,
    uniform: (name) => name,
    normal: "vNormalW",
    position: "vPositionW",
    uv: "vMainUV1",
    eye: "vEyePosition.xyz",
    dx: "dFdx",
    dy: "dFdy",
    let: (type, name) => `${type} ${name}`,
    vec3: "vec3",
  },
};

/**
 * The call that resolves the eye at a pixel (`mycoEyeResolve`), in `language`: `uv` the eye's UV (centre the pupil),
 * `shape` a vec4 (iris radius, depth in mm, pupil scale, cornea IOR) and `ring` the limbal ring's width. In uniform
 * control flow: it takes the screen derivatives of the position and the UV. Shared with eye shader graphs, which call it
 * with their outputs.
 */
export function eyeResolveCode(language: PbrLanguage, uv: string, shape: string, ring: string): string {
  const g = GLUE[language];
  return [
    "#ifdef NORMAL",
    "{",
    `${g.let("vec2", "eyeUv")} = ${uv};`,
    `${g.let("vec3", "eyeP")} = ${g.position};`,
    `mycoEyeResolve(eyeUv, normalize(${g.normal}), normalize(${g.eye} - eyeP), ${g.dx}(eyeP), ${g.dy}(eyeP), ${g.dx}(eyeUv), ${g.dy}(eyeUv), ${shape}, ${ring});`,
    "}",
    "#endif",
  ].join("\n");
}

/** The definitions: the maps and the eye maths (with its globals). */
function definitions(language: PbrLanguage): string {
  const g = GLUE[language];
  return [`#ifdef MYCO_EYE_IRISMAP\n${g.sampler(IRIS_SAMPLER)}\n#endif`, `#ifdef MYCO_EYE_SCLERAMAP\n${g.sampler(SCLERA_SAMPLER)}\n#endif`, EYE_SHADING.text(language)].join("\n");
}

/** The eye resolved from the mesh's UV and the material's values, at the top of `main`. */
function mainBegin(language: PbrLanguage): string {
  const g = GLUE[language];
  return ["#ifdef MYCO_EYE", eyeResolveCode(language, g.uv, g.uniform("mycoEyeShape"), `${g.uniform("mycoEyeLimbus")}.w`), "#endif"].join("\n");
}

/** One map's colour (linear: a texture in gamma space is converted), or white without the map. */
function mapColor(language: PbrLanguage, name: string, sampler: string, uv: string, define: string): string[] {
  const g = GLUE[language];
  return [
    `${g.let("vec3", name)} = ${g.vec3}(1.0);`,
    `#ifdef ${define}`,
    `${name} = ${g.sample(sampler, uv)}.rgb;`,
    `#ifdef ${define.replace("MAP", "")}_GAMMA`,
    // Babylon's WGSL `toLinearSpace` takes an f32; its vec3 overload is `toLinearSpaceVec3`.
    `${name} = ${language === "wgsl" ? "toLinearSpaceVec3" : "toLinearSpace"}(${name});`,
    "#endif",
    "#endif",
  ];
}

/** The eye's albedo: the sclera map or the refracted iris map by the iris mask, then the limbal ring. */
function beforeLights(language: PbrLanguage): string {
  const g = GLUE[language];
  return [
    "#ifdef MYCO_EYE",
    "{",
    ...mapColor(language, "eyeIrisC", IRIS_SAMPLER, "mycoEyeIris", "MYCO_EYE_IRISMAP"),
    ...mapColor(language, "eyeScleraC", SCLERA_SAMPLER, g.uv, "MYCO_EYE_SCLERAMAP"),
    "surfaceAlbedo = surfaceAlbedo * mix(eyeScleraC, eyeIrisC, mycoEyeMask);",
    `surfaceAlbedo = mix(surfaceAlbedo, ${g.uniform("mycoEyeLimbus")}.rgb, mycoEyeRing);`,
    "}",
    "#endif",
  ].join("\n");
}

/** Each light's diffuse: the caustic, brighter on the iris's side away from the light. */
const DIRECT_DIFFUSE = "#ifdef MYCO_EYE\ninfo.diffuse = info.diffuse * mycoEyeCaustic(mycoEyeDir, preInfo.L, N);\n#endif";

/** On the iris, no profile in the diffuse target (alpha 0, as an empty pixel): the subsurface pass blurs the sclera alone. */
function mainEnd(language: PbrLanguage): string {
  const g = GLUE[language];
  return ["#ifdef MYCO_EYE", "if (mycoEyeMask > 0.5) {", subsurfaceFragmentOutput(language, `${g.vec3}(0.0)`, "-2.0"), "}", "#endif"].join("\n");
}

/** The plugin's code in one language, for Babylon's `getCustomCode`. */
export function eyeFragmentCode(language: PbrLanguage): { [point: string]: string } {
  return {
    CUSTOM_FRAGMENT_DEFINITIONS: definitions(language),
    CUSTOM_FRAGMENT_MAIN_BEGIN: mainBegin(language),
    CUSTOM_FRAGMENT_BEFORE_LIGHTS: beforeLights(language),
    CUSTOM_FRAGMENT_MAIN_END: mainEnd(language),
    // The skin plugin on the same material holds the lighting points at layer 0.
    ...pbrInjections(language, "fragment", { directDiffuse: DIRECT_DIFFUSE }, { layer: 1 }),
  };
}

/** Whether `t` holds gamma-space colour the shader must make linear (a hardware sRGB texture is linear when sampled). */
const gamma = (t: BaseTexture | null): boolean => !!t && t.gammaSpace && !t._texture?._useSRGBBuffer;

/** @internal The eye shader's plugin on one PBR material. */
export class MycoEyePlugin extends MycoMaterialPlugin {
  private params: EyeParams = { ...DEFAULT_EYE_PARAMS, limbalRingColor: [...DEFAULT_EYE_PARAMS.limbalRingColor] };
  private iris: BaseTexture | null = null;
  private sclera: BaseTexture | null = null;
  private on = true;

  constructor(material: Material) {
    super(material, EYE_PLUGIN, 195, new EyeDefines()); // after the skin plugin (190), before an eye graph's plugin (200)
    this.register();
  }

  override getClassName(): string {
    return "MycoEyePlugin";
  }

  /** The eye values, as the shader takes them. */
  get values(): Readonly<EyeParams> {
    return this.params;
  }

  /** Sets the values and the cornea (Babylon's clear coat). */
  set values(p: EyeParams) {
    this.params = { ...p, limbalRingColor: [...p.limbalRingColor] };
    if (this.on) this.applyCornea();
  }

  private applyCornea(): void {
    const c = (this._material as PBRMaterial).clearCoat;
    if (!c) return;
    c.isEnabled = true;
    c.intensity = 1;
    c.roughness = this.params.corneaRoughness;
    c.indexOfRefraction = this.params.corneaIOR;
  }

  /**
   * Whether the material draws as an eye. Babylon can't take a plugin off a material, so a material that stops being an
   * eye keeps the plugin with `MYCO_EYE` off (its code is then inert).
   */
  get eyeOn(): boolean {
    return this.on;
  }

  set eyeOn(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    if (on) this.applyCornea();
    this.markAllDefinesAsDirty();
  }

  /** The iris texture (colour; its edge the limbus), or null. */
  get irisTexture(): BaseTexture | null {
    return this.iris;
  }

  set irisTexture(t: BaseTexture | null) {
    if (t === this.iris) return;
    this.iris = t;
    this.markAllDefinesAsDirty();
  }

  /** The sclera texture (colour, across the whole eye's UV), or null. */
  get scleraTexture(): BaseTexture | null {
    return this.sclera;
  }

  set scleraTexture(t: BaseTexture | null) {
    if (t === this.sclera) return;
    this.sclera = t;
    this.markAllDefinesAsDirty();
  }

  override isReadyForSubMesh(): boolean {
    return (!this.iris || this.iris.isReady()) && (!this.sclera || this.sclera.isReady());
  }

  override prepareDefinesBeforeAttributes(defines: MaterialDefines): void {
    if (this.on) {
      defines._needUVs = true;
      defines["MAINUV1"] = true;
    }
  }

  override prepareDefines(defines: EyeDefines): void {
    defines.MYCO_EYE = this.on;
    defines.MYCO_EYE_IRISMAP = this.on && !!this.iris;
    defines.MYCO_EYE_IRIS_GAMMA = this.on && gamma(this.iris);
    defines.MYCO_EYE_SCLERAMAP = this.on && !!this.sclera;
    defines.MYCO_EYE_SCLERA_GAMMA = this.on && gamma(this.sclera);
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(IRIS_SAMPLER, SCLERA_SAMPLER);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return {
      ubo: [
        { name: "mycoEyeShape", size: 4, type: "vec4" },
        { name: "mycoEyeLimbus", size: 4, type: "vec4" },
      ],
      fragment: "",
    };
  }

  override bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine): void {
    const p = this.params;
    ubo.updateFloat4("mycoEyeShape", p.irisRadius, p.irisDepth, p.pupilScale, p.corneaIOR);
    ubo.updateFloat4("mycoEyeLimbus", p.limbalRingColor[0], p.limbalRingColor[1], p.limbalRingColor[2], p.limbalRingWidth);
    if (this.iris) ubo.setTexture(IRIS_SAMPLER, this.iris);
    if (this.sclera) ubo.setTexture(SCLERA_SAMPLER, this.sclera);
  }

  /** ADR 0735: what a bind reads of the material. */
  override keptValues(put: (value: unknown) => void): void {
    const p = this.params;
    put(this.on);
    put(p.irisRadius);
    put(p.irisDepth);
    put(p.pupilScale);
    put(p.corneaIOR);
    put(p.limbalRingColor[0]);
    put(p.limbalRingColor[1]);
    put(p.limbalRingColor[2]);
    put(p.limbalRingWidth);
    put(this.iris);
    put(this.iris?._texture);
    put(this.sclera);
    put(this.sclera?._texture);
  }

  override getActiveTextures(active: BaseTexture[]): void {
    if (this.iris) active.push(this.iris);
    if (this.sclera) active.push(this.sclera);
  }

  override hasTexture(texture: BaseTexture): boolean {
    return texture === this.iris || texture === this.sclera;
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return eyeFragmentCode(shaderLanguage === ShaderLanguage.WGSL ? "wgsl" : "glsl");
  }

  /** A clone's plugin (Babylon's `_clonePlugins`) takes the values and shares the maps. */
  override copyTo(plugin: MycoEyePlugin): void {
    plugin.eyeOn = this.on;
    plugin.values = this.params;
    plugin.irisTexture = this.iris;
    plugin.scleraTexture = this.sclera;
  }

  override serialize(): ReturnType<MycoMaterialPlugin["serialize"]> {
    return { ...super.serialize(), eye: { ...this.params, limbalRingColor: [...this.params.limbalRingColor] }, eyeOn: this.on };
  }

  override parse(source: { eye?: EyeParams; eyeOn?: boolean }, scene: Scene, rootUrl: string): void {
    super.parse(source, scene, rootUrl);
    if (source.eyeOn !== undefined) this.eyeOn = source.eyeOn;
    if (source.eye) this.values = source.eye;
  }
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`).
RegisterClass("BABYLON.MycoEyePlugin", MycoEyePlugin);

/** @internal The eye plugin on `m`, or null when `m` isn't an eye material. */
export function eyePlugin(m: Material): MycoEyePlugin | null {
  const p = m.pluginManager?.getPlugin<MycoEyePlugin>(EYE_PLUGIN);
  return p instanceof MycoEyePlugin && p.eyeOn ? p : null;
}

/**
 * @internal Make `m` an eye material with `params` (adding the plugin the first time; the cornea is Babylon's clear
 * coat), or not an eye again (null: the clear coat off). The sclera's skin plugin is the caller's (`setSkin`).
 */
export function setEye(m: PBRMaterial, params: EyeParams | null): void {
  const existing = m.pluginManager?.getPlugin<MycoEyePlugin>(EYE_PLUGIN) as MycoEyePlugin | null | undefined;
  if (!params) {
    if (existing?.eyeOn) {
      existing.eyeOn = false;
      m.clearCoat.isEnabled = false;
    }
    return;
  }
  const plugin = existing ?? new MycoEyePlugin(m);
  plugin.eyeOn = true;
  plugin.values = params;
}

/** @internal An eye material's iris texture. */
export function setEyeIrisTexture(m: PBRMaterial, tex: BaseTexture | null): void {
  const p = eyePlugin(m);
  if (p) p.irisTexture = tex;
}

/** @internal An eye material's sclera texture. */
export function setEyeScleraTexture(m: PBRMaterial, tex: BaseTexture | null): void {
  const p = eyePlugin(m);
  if (p) p.scleraTexture = tex;
}
