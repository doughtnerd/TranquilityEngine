/**
 * The many-lights pass in lit materials (ADR 0783 §1, T19): every PBR material carries this plugin, which compiles in
 * for an opaque draw by a camera the pass lights (`setManyLightsView`, the pass's task, `manyLightsTask.ts`). With it
 * the draw takes the local lights from the pass's two textures instead of Babylon's clustered loop.
 *
 * - **What compiles out:** the clustered container's light (Babylon's `CLUSTLIGHT{X}`, the one scene light that holds
 *   every point and spot light the rig clusters, `lighting.ts`), whole: the `lightSkip` point (`pbrInjection.ts`) joins
 *   `defined(CLUSTLIGHT{X}) && defined(MYCO_MANY_LIGHTS)` to the `#if` that opens the light's body, so its colour, its
 *   cluster walk, its totals and every plugin's per-light code are gone, while its uniforms and textures stay declared
 *   and bound (Babylon's light lists stop at the first light that isn't defined, so `LIGHT{X}` itself stays on). The
 *   other lights (the sun, area lights, shadow-mapped and IES lights the pass doesn't hold) are Babylon's, as before.
 *   While the pass runs, every light in the container is fed to it (`manyLightsFeed.ts`).
 * - **Fed scene lights** (ADR 0785 T20, `MYCO_ML_FED{X}`): a point or spot light with a cookie is a scene light of its
 *   own (the container can't carry a cookie) that the pass holds too, cookie and all (`setManyLightsFed`). A draw with
 *   the pass compiles light {X}'s body out when the draw's mesh has such a light at index {X} of its `lightSources`
 *   (`MYCO_ML_FED0` … `MYCO_ML_FED7`, its materials' `maxSimultaneousLights`), so the light isn't counted twice;
 *   blended draws keep it, with its forward cookie. The set changing marks the materials dirty.
 * - **What goes in:** at the `lightTotals` point, once every light is summed, the pass's diffuse (irradiance without
 *   albedo, shadowed) is added to `diffuseBase` and its specular (shadowed GGX radiance) to `specularBase`, read at the
 *   fragment's pixel: Babylon then applies albedo, the lighting intensity and ambient occlusion as it does to every
 *   light. Both are linear and not pre-exposed (ADR 0707: the scene colour isn't either).
 * - **Which draws:** opaque draws of the geometry pass's queues (`drawTakesPart(…, "contactShadows")`: the pass's surface
 *   is the geometry pass's), not the geometry pass itself, by a camera with the pass, of materials without a lobe the
 *   pass doesn't shade. Blended draws, probes, planar views and cameras without the pass keep Babylon's clustered loop.
 *   Each render pass keeps its own defines (Babylon's draw wrapper per pass), so a probe's draw of the same mesh
 *   compiles without it.
 * - **Extra lobes: the ratio** (§1's second row, `MYCO_MANY_LIGHTS_RATIO`). A material with a lobe the pass doesn't
 *   shade (clear coat, sheen, anisotropy, iridescence, translucency) keeps the container's light in Babylon's loop, and
 *   that light's `shadow` is multiplied by the pass's shadow ratio (shadowed over unshadowed luminance of the pixel's
 *   samples, in the diffuse texture's alpha, decision D53) at the `lightShadow` point (`manyLightsRatioPerLight`, which
 *   the contact-shadow plugin, owner of the point, appends). Babylon multiplies every lobe of the light by `shadow`
 *   (diffuse, specular, clear coat, sheen, transmission), so the container's lights are shadowed on every lobe by the
 *   same average visibility: Heitz, Hill and McGuire, "Combining Analytic Direct Illumination and Stochastic Shadows"
 *   (I3D 2018), the record's "stochastic shadows only" path. The whole light takes the ratio, not only the extra lobes:
 *   those lobes change the base layer per light too (clear coat's 1 − F over it, the anisotropic and iridescent GGX), so
 *   the pass's isotropic base lighting would be the wrong base for them. The built-in shaders that replace a light's
 *   lobes (T30) take the same path: hair (`MYCO_HAIR`, Marschner's R, TRT and TT), the eye (`MYCO_EYE`, the caustic
 *   over the iris, under its clear-coat cornea) and skin when its lobes differ from the base layer per light
 *   (`MYCO_SKIN_PREINTEGRATED`, `MYCO_SKIN_DUAL`, `MYCO_SSS_POWER`; skin on the subsurface pass with one lobe is the
 *   base layer's and takes the pass). Their plugins come before this one, so their defines are set when it reads them.
 * - **Blended draws: the froxel ratio** (§7, T29; `MYCO_MANY_LIGHTS_FROXEL`). A draw that doesn't read the pass's
 *   textures (the transparent queues: no geometry-pass depth) by a camera whose pass samples a froxel volume for its fog
 *   (`setManyLightsFroxels`, volumetric fog's task) keeps the container's light in Babylon's loop, its `shadow` multiplied
 *   by the volume's ratio at the fragment's world position (`MANY_LIGHTS_FROXEL`: the fog's projection and slice
 *   distribution, blended between the volume's two nearest slices): a froxel wide, but smoke, glass and particles go
 *   dark in an alley's shade. Without volumetric fog there is no volume and they stay unshadowed, as before.
 *
 * Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ManyLightsVolume } from "../manyLights/index";
import { drawsGeometryOnly } from "./geometryOnly";
import { MANY_LIGHTS_FROXEL, MANY_LIGHTS_FROXELS as FROXELS } from "./manyLightsFroxel";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { drawTakesPart } from "./queues";

/** The textures a camera's draws read: the pass's outputs as the renderer's textures. */
export interface ManyLightsViewTextures {
  readonly diffuse: BaseTexture;
  readonly specular: BaseTexture;
}

/**
 * A camera's froxel volume as blended draws read it (T29): the volume (`ManyLightsVolume`), its texture, and volumetric
 * fog's lookup floats for the camera (`heightFog.ts`'s `VOLUMETRIC_VIEW_FLOATS`: info, grid, the view's rows,
 * projection terms), read at each draw.
 */
export interface ManyLightsFroxels {
  readonly texture: BaseTexture;
  readonly volume: ManyLightsVolume;
  readonly lookup: Float32Array;
}

interface SceneState {
  readonly cameras: Map<Camera, ManyLightsViewTextures>;
  /** ADR 0821: the cameras whose plan has the pass (`setManyLightsPlanned`). */
  readonly planned: Set<Camera>;
  readonly froxels: Map<Camera, ManyLightsFroxels>;
  placeholder: RawTexture | null;
  /** The rig feeds the pass every lit area light (`setManyLightsAreas`). */
  areas: boolean;
  /** ADR 0785 T20: the fed scene lights (`setManyLightsFed`), Babylon lights. */
  readonly fed: Set<unknown>;
}

const states = new WeakMap<Scene, SceneState>();

function stateOf(scene: Scene): SceneState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { cameras: new Map(), planned: new Set(), froxels: new Map(), placeholder: null, areas: false, fed: new Set() }));
  return s;
}

/**
 * @internal The pass's task: `camera`'s draws read `textures` from now on (null: the camera has no output any more).
 * They are bound at every draw, so this changes no material: whether a draw compiles the pass in follows the camera's
 * plan (`setManyLightsPlanned`, ADR 0821).
 */
export function setManyLightsView(scene: Scene, camera: Camera, textures: ManyLightsViewTextures | null): void {
  if (!textures && !states.has(scene)) return;
  const s = stateOf(scene);
  if (textures) s.cameras.set(camera, textures);
  else s.cameras.delete(camera);
}

/**
 * @internal The frame graph, each frame (ADR 0821): whether `camera`'s pass plan has the pass. Its draws compile the
 * pass in from then on, by the plan and not by whether the pass has produced anything yet: until its first output they
 * read black with a ratio of 1 (`placeholder`). So a material has one variant for the camera from the first frame. A
 * change marks the scene's materials dirty.
 */
export function setManyLightsPlanned(scene: Scene, camera: Camera, planned: boolean): void {
  if (!planned && !states.has(scene)) return;
  const s = stateOf(scene);
  if (s.planned.has(camera) === planned) return;
  if (planned) s.planned.add(camera);
  else s.planned.delete(camera);
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal How many cameras planned for the pass have no output from it yet (ADR 0821): a load's lighting phase waits
 * for them, since their surfaces get no light from it meanwhile. Not a per-frame call.
 */
export function manyLightsOutputsPending(scene: Scene): number {
  const s = states.get(scene);
  let n = 0;
  if (s) for (const camera of s.planned) if (!s.cameras.has(camera)) n++;
  return n;
}

/** @internal Whether `camera`'s plan has the pass (`setManyLightsPlanned`). */
export function manyLightsPlanned(scene: Scene, camera: Camera | null): boolean {
  return !!camera && (states.get(scene)?.planned.has(camera) ?? false);
}

/**
 * @internal Volumetric fog's task (ADR 0783 T29): `camera`'s blended draws take the container's light × the froxel
 * ratio of `froxels` (null: no volume any more). Gaining or losing it marks the scene's materials dirty.
 */
export function setManyLightsFroxels(scene: Scene, camera: Camera, froxels: ManyLightsFroxels | null): void {
  if (!froxels && !states.has(scene)) return;
  const s = stateOf(scene);
  const was = s.froxels.get(camera);
  if (froxels) s.froxels.set(camera, froxels);
  else s.froxels.delete(camera);
  if (!!was !== !!froxels) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal The lighting rig (ADR 0783 T23): whether it feeds the pass every area light it lights this frame (it does
 * unless one can't be fed: a cookie, a restricted layer mask). While it does, opaque draws with the pass compile the
 * area lights out too, and extra-lobe draws shadow them by the ratio. A change marks the scene's materials dirty.
 */
export function setManyLightsAreas(scene: Scene, on: boolean): void {
  if (!on && !states.has(scene)) return;
  const s = stateOf(scene);
  if (s.areas === on) return;
  s.areas = on;
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal The lighting rig (ADR 0785 T20): the scene lights (Babylon lights, not the clustered container) the pass
 * holds as well, the point and spot lights with a cookie. Opaque draws with the pass compile their bodies out
 * (`MYCO_ML_FED{X}`). A change of the set marks the scene's materials dirty; the same set again changes nothing.
 */
export function setManyLightsFed(scene: Scene, lights: readonly unknown[]): void {
  if (lights.length === 0 && !states.has(scene)) return;
  const s = stateOf(scene);
  let same = s.fed.size === lights.length;
  for (let i = 0; same && i < lights.length; i++) same = s.fed.has(lights[i]);
  if (same) return;
  s.fed.clear();
  for (let i = 0; i < lights.length; i++) s.fed.add(lights[i]);
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/** @internal The textures `camera`'s draws read, or null: it has no pass. */
export function manyLightsView(scene: Scene, camera: Camera | null): ManyLightsViewTextures | null {
  return camera ? (states.get(scene)?.cameras.get(camera) ?? null) : null;
}

/**
 * @internal Whether any camera of `scene` runs the pass (its draws read the pass's textures): the lighting rig traces
 * shadow-casting lights only then, and gives them shadow maps otherwise (`lighting.ts`).
 */
export function anyManyLightsView(scene: Scene): boolean {
  return (states.get(scene)?.planned.size ?? 0) > 0;
}

/**
 * A black texel with a ratio of 1, for a draw compiled with the pass whose camera has lost it (until its defines are
 * prepared again): no lighting from the pass, and the container's light unshadowed.
 */
function placeholder(scene: Scene, s: SceneState): RawTexture {
  if (!s.placeholder || s.placeholder.getScene() !== scene) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.manyLightsNone";
  }
  return s.placeholder;
}

/**
 * The built-in shaders' defines that mean a light's lobes are their own (T30): hair, the eye, and skin's pre-integrated
 * diffuse, second specular lobe and diffuse shading power (`hairMaterial.ts`, `eyeMaterial.ts`, `skinMaterial.ts`).
 */
const OWN_LOBES = ["MYCO_HAIR", "MYCO_EYE", "MYCO_SKIN_PREINTEGRATED", "MYCO_SKIN_DUAL", "MYCO_SSS_POWER"] as const;

/**
 * Whether `material` has a lobe the pass doesn't shade (§1: the pass shades the isotropic base layer only): one of
 * Babylon's, or a built-in shader's own (`OWN_LOBES`, read from the draw's `defines`).
 */
function extraLobes(material: Material, defines: MaterialDefines): boolean {
  const m = material as PBRMaterial;
  if (m.clearCoat?.isEnabled || m.sheen?.isEnabled || m.anisotropy?.isEnabled || m.iridescence?.isEnabled || m.subSurface?.isTranslucencyEnabled) return true;
  const d = defines as unknown as Record<string, unknown>;
  for (let i = 0; i < OWN_LOBES.length; i++) if (d[OWN_LOBES[i]!] === true) return true;
  return false;
}

class ManyLightsDefines extends MaterialDefines {
  MYCO_MANY_LIGHTS = false;
  /** An extra-lobe material under the pass: the container's light keeps Babylon's loop, × the pass's shadow ratio. */
  MYCO_MANY_LIGHTS_RATIO = false;
  /** Under the pass (either form), the rig feeds it the area lights too (`setManyLightsAreas`). */
  MYCO_MANY_LIGHTS_AREAS = false;
  /** A blended draw by a camera with a froxel volume: the container's light × the froxel ratio (T29). */
  MYCO_MANY_LIGHTS_FROXEL = false;
  /** ADR 0785 T20: under the pass, the mesh's light {X} is a fed scene light (`setManyLightsFed`). */
  MYCO_ML_FED0 = false;
  MYCO_ML_FED1 = false;
  MYCO_ML_FED2 = false;
  MYCO_ML_FED3 = false;
  MYCO_ML_FED4 = false;
  MYCO_ML_FED5 = false;
  MYCO_ML_FED6 = false;
  MYCO_ML_FED7 = false;
}

/** The `MYCO_ML_FED{X}` defines, by light index. */
const FED_DEFINES = ["MYCO_ML_FED0", "MYCO_ML_FED1", "MYCO_ML_FED2", "MYCO_ML_FED3", "MYCO_ML_FED4", "MYCO_ML_FED5", "MYCO_ML_FED6", "MYCO_ML_FED7"] as const;

const DIFFUSE = "mycoManyLightsDiffuse";
const SPECULAR = "mycoManyLightsSpecular";
/** The froxel ratio's uniforms (vec4s), in `mycoManyFroxelRatio`'s argument order after the point. */
const FROXEL_UNIFORMS = ["mycoManyFroxelView0", "mycoManyFroxelView1", "mycoManyFroxelView2", "mycoManyFroxelProj", "mycoManyFroxelProj2", "mycoManyFroxelInfo", "mycoManyFroxelLayout", "mycoManyFroxelAtlas"] as const;

const FROXEL_WGSL = `#ifdef MYCO_MANY_LIGHTS_FROXEL
${MANY_LIGHTS_FROXEL.text("wgsl")}
#endif
`;
const FROXEL_GLSL = `#ifdef MYCO_MANY_LIGHTS_FROXEL
${MANY_LIGHTS_FROXEL.text("glsl")}
#endif
`;

const WGSL_DEFINITIONS = `#if defined(MYCO_MANY_LIGHTS) || defined(MYCO_MANY_LIGHTS_RATIO)
var ${DIFFUSE}Sampler: sampler;
var ${DIFFUSE}: texture_2d<f32>;
#endif
#ifdef MYCO_MANY_LIGHTS
var ${SPECULAR}Sampler: sampler;
var ${SPECULAR}: texture_2d<f32>;
#endif
`;
const WGSL_TOTALS = `#ifdef MYCO_MANY_LIGHTS
{
let mycoManyPixel = vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), vec2f(textureDimensions(${DIFFUSE})) - 1.0));
diffuseBase += textureLoad(${DIFFUSE}, mycoManyPixel, 0).rgb;
#ifdef SPECULARTERM
specularBase += textureLoad(${SPECULAR}, mycoManyPixel, 0).rgb;
#endif
}
#endif`;

const GLSL_DEFINITIONS = `#if defined(MYCO_MANY_LIGHTS) || defined(MYCO_MANY_LIGHTS_RATIO)
uniform sampler2D ${DIFFUSE};
#endif
#ifdef MYCO_MANY_LIGHTS
uniform sampler2D ${SPECULAR};
#endif
`;
const GLSL_TOTALS = `#ifdef MYCO_MANY_LIGHTS
{
ivec2 mycoManyPixel = clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${DIFFUSE}, 0) - 1);
diffuseBase += texelFetch(${DIFFUSE}, mycoManyPixel, 0).rgb;
#ifdef SPECULARTERM
specularBase += texelFetch(${SPECULAR}, mycoManyPixel, 0).rgb;
#endif
}
#endif`;

/** The ratio, read once before the lights at the fragment's pixel (an extra-lobe material under the pass). */
const WGSL_BEFORE_LIGHTS = `#ifdef MYCO_MANY_LIGHTS_RATIO
let mycoManyRatio = textureLoad(${DIFFUSE}, vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), vec2f(textureDimensions(${DIFFUSE})) - 1.0)), 0).a;
#endif
#ifdef MYCO_MANY_LIGHTS_FROXEL
let mycoManyRatio = mycoManyFroxelRatio(fragmentInputs.vPositionW, ${FROXEL_UNIFORMS.map((u) => `uniforms.${u}`).join(", ")});
#endif
`;
const GLSL_BEFORE_LIGHTS = `#ifdef MYCO_MANY_LIGHTS_RATIO
float mycoManyRatio = texelFetch(${DIFFUSE}, clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${DIFFUSE}, 0) - 1), 0).a;
#endif
#ifdef MYCO_MANY_LIGHTS_FROXEL
float mycoManyRatio = mycoManyFroxelRatio(vPositionW, ${FROXEL_UNIFORMS.join(", ")});
#endif
`;

/**
 * @internal Light {X}'s statement at the `lightShadow` point (ADR 0783 §1, the ratio for extra lobes; §7, the froxel
 * ratio for blended draws, T29): the container's light is shadowed by the pass's ratio. The contact-shadow plugin, which owns the point, appends it (Babylon would
 * duplicate the light loop for a second plugin's code there); compiled out without `MYCO_MANY_LIGHTS_RATIO`. The same
 * text in both languages.
 */
export function manyLightsRatioPerLight(): string {
  return [
    "#if defined(MYCO_MANY_LIGHTS_FROXEL) && defined(CLUSTLIGHT{X})",
    "shadow *= mycoManyRatio;",
    "#endif",
    "#if defined(MYCO_MANY_LIGHTS_RATIO) && defined(CLUSTLIGHT{X})",
    "shadow *= mycoManyRatio;",
    "#endif",
    "#if defined(MYCO_MANY_LIGHTS_RATIO) && defined(AREALIGHT{X}) && defined(MYCO_MANY_LIGHTS_AREAS)",
    "shadow *= mycoManyRatio;",
    "#endif",
    // ADR 0785 T20: a fed scene light (set only with the ratio or the froxel ratio once its body is in: under the pass
    // proper it compiles out).
    "#if defined(MYCO_ML_FED{X}) && !defined(MYCO_MANY_LIGHTS)",
    "shadow *= mycoManyRatio;",
    "#endif",
  ].join("\n");
}

/**
 * The condition under which a light's body compiles out: the clustered container's under the pass, an area light's
 * while the rig feeds the pass every area light (T23), and a fed scene light's (ADR 0785 T20).
 */
const SKIP = "defined(CLUSTLIGHT{X}) && defined(MYCO_MANY_LIGHTS) || defined(AREALIGHT{X}) && defined(MYCO_MANY_LIGHTS) && defined(MYCO_MANY_LIGHTS_AREAS) || defined(MYCO_MANY_LIGHTS) && defined(MYCO_ML_FED{X})";

/**
 * A blended draw's froxel ratio (T29): the camera's volume and the fog's lookup; a camera that lost its volume binds the
 * placeholder (a ratio of 1) until the draw compiles again.
 */
function bindFroxels(ubo: UniformBuffer, scene: Scene): void {
  const camera = scene.activeCamera;
  const s = stateOf(scene);
  const f = camera ? s.froxels.get(camera) : undefined;
  if (!f) {
    ubo.updateFloat4("mycoManyFroxelLayout", 1, 1, 1, 1);
    ubo.updateFloat4("mycoManyFroxelAtlas", 1, 1, 0, 0);
    ubo.setTexture(FROXELS, placeholder(scene, s));
    return;
  }
  const L = f.lookup, v = f.volume;
  ubo.updateFloat4("mycoManyFroxelView0", L[8]!, L[9]!, L[10]!, L[11]!);
  ubo.updateFloat4("mycoManyFroxelView1", L[12]!, L[13]!, L[14]!, L[15]!);
  ubo.updateFloat4("mycoManyFroxelView2", L[16]!, L[17]!, L[18]!, L[19]!);
  ubo.updateFloat4("mycoManyFroxelProj", L[20]!, L[21]!, L[22]!, L[23]!);
  ubo.updateFloat4("mycoManyFroxelProj2", L[24]!, L[25]!, L[26]!, L[27]!);
  ubo.updateFloat4("mycoManyFroxelInfo", L[1]!, L[2]!, L[3]!, 0);
  ubo.updateFloat4("mycoManyFroxelLayout", v.columns, v.rows, v.slices, v.tilesAcross);
  ubo.updateFloat4("mycoManyFroxelAtlas", v.width, v.height, 0, 0);
  ubo.setTexture(FROXELS, f.texture);
}

/** @internal The many-lights pass on one PBR material (ADR 0783 §1). */
export class MycoManyLightsPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoManyLights", 9000, new ManyLightsDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoManyLightsPlugin";
  }

  /** It binds the view's textures only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: ManyLightsDefines, scene: Scene, mesh: AbstractMesh): void {
    // ADR 0821: by the camera's plan, not by whether the pass has an output yet.
    const pass = !drawsGeometryOnly(scene) && manyLightsPlanned(scene, scene.activeCamera) && drawTakesPart(mesh, this._material, "contactShadows");
    const lobes = pass && extraLobes(this._material, defines);
    defines.MYCO_MANY_LIGHTS = pass && !lobes;
    defines.MYCO_MANY_LIGHTS_RATIO = lobes;
    defines.MYCO_MANY_LIGHTS_AREAS = pass && (states.get(scene)?.areas ?? false);
    // T29: a draw that doesn't read the textures, by a camera with the pass and a froxel volume.
    const camera = scene.activeCamera;
    defines.MYCO_MANY_LIGHTS_FROXEL = !pass && !drawsGeometryOnly(scene) && manyLightsPlanned(scene, camera) && !!states.get(scene)?.froxels.has(camera!) && !drawTakesPart(mesh, this._material, "contactShadows");
    // ADR 0785 T20: the mesh's fed scene lights, by their index in its light list (Babylon's `{X}`): compiled out under
    // the pass, shadowed by the ratio with extra lobes or by the froxel ratio when blended, as the container's light is.
    const fed = states.get(scene)?.fed;
    const sources = mesh.lightSources;
    const any = (pass || defines.MYCO_MANY_LIGHTS_FROXEL) && !!fed && fed.size > 0;
    for (let i = 0; i < FED_DEFINES.length; i++) defines[FED_DEFINES[i]!] = any && i < sources.length && fed!.has(sources[i]);
  }

  override fragmentTextures(defines: MaterialDefines): number {
    const d = defines as unknown as ManyLightsDefines;
    return d.MYCO_MANY_LIGHTS ? 2 : d.MYCO_MANY_LIGHTS_RATIO || d.MYCO_MANY_LIGHTS_FROXEL ? 1 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(DIFFUSE, SPECULAR, FROXELS);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return { ubo: FROXEL_UNIFORMS.map((name) => ({ name, size: 4, type: "vec4" })), fragment: "" };
  }

  /** Every draw: the camera's textures (a draw whose camera lost the pass reads black until it compiles without it). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    const d = subMesh?.materialDefines as ManyLightsDefines | null;
    if (d?.MYCO_MANY_LIGHTS_FROXEL) {
      bindFroxels(ubo, scene);
      return;
    }
    if (!d?.MYCO_MANY_LIGHTS && !d?.MYCO_MANY_LIGHTS_RATIO) return;
    const t = manyLightsView(scene, scene.activeCamera);
    // A camera that lost the pass: no lighting from it, and a ratio of 1 (unshadowed), until the draw compiles again.
    const none = t ? null : placeholder(scene, stateOf(scene));
    ubo.setTexture(DIFFUSE, t ? t.diffuse : none);
    if (d.MYCO_MANY_LIGHTS) ubo.setTexture(SPECULAR, t ? t.specular : none);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS + FROXEL_WGSL : GLSL_DEFINITIONS + FROXEL_GLSL,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: wgsl ? WGSL_BEFORE_LIGHTS : GLSL_BEFORE_LIGHTS,
      ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { lightSkip: SKIP, lightTotals: wgsl ? WGSL_TOTALS : GLSL_TOTALS }),
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a camera has the pass).
const registerManyLights = (): void => RegisterMaterialPlugin("MycoManyLights", (material: Material) => (material instanceof PBRMaterial ? new MycoManyLightsPlugin(material) : null));
registerManyLights();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerManyLights);
