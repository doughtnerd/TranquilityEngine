/**
 * Dynamic GI's receivers (ADR 0784 §6, T41): every PBR material carries this plugin, which compiles in for an opaque draw
 * by a camera the screen gather lights (`setGiView`, the gather's task, `giTask.ts`). With it the draw's environment
 * lighting is the gather's:
 * - at the `irradiance` point (`pbrInjection.ts`, layer 2), `finalIrradiance` becomes `giDiffuse` at the fragment's
 *   pixel (irradiance over π, the quantity Babylon's environment irradiance holds). Babylon puts a higher layer's code
 *   of an "after" point first, so the probe volumes' replacement (layer 1) compiles out under `MYCO_GI`
 *   (`probeVolumePlugin.ts`); the lightmap's (layer 0) is T29's (lightmaps inactive under GI);
 * - at the `probeReflection` point (layer 2), `reflectionOut.environmentRadiance` becomes `giSpecular` (incoming
 *   radiance for the pixel's lobe). Planar reflections (layer 1) still mix their mirror image over it; a probe copy's
 *   blend (layer 0, `probeBlend.ts`) compiles out under `MYCO_GI`;
 * - at the `clearcoatRadiance` point, the clear coat's `environmentClearCoatRadiance` (the eye's cornea, ADR 0691 §4, and
 *   any PBR clear coat) becomes `giSpecular` too, so a coat doesn't bring back the cube the gather replaced.
 * Babylon's energy conservation, albedo, ambient occlusion and environment BRDF then apply as they do to probes. Both are
 * divided by the material's environment intensity (`vLightingIntensity.z`), which Babylon multiplies them by after: the
 * gather already holds the sky at the scene's environment intensity (`giWorldTask.ts`), and its bounced light is not the
 * environment's to scale.
 *
 * - **Which draws:** as 0783's pass (`manyLightsMaterial.ts`): opaque draws of the geometry pass's queues
 *   (`drawTakesPart(…, "contactShadows")`), not the geometry pass itself, by a camera with the gather. Blended draws,
 *   probes, planar views and cameras without the gather keep the environment and the probe volumes (which GI's world
 *   probes feed, §5). Each render pass keeps its own defines.
 * - **The environment must be on** (`REFLECTION`): both points sit inside Babylon's reflection block, as the probe
 *   volumes' does. A scene without an environment texture keeps Babylon's lighting.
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
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { drawTakesPart } from "./queues";

/** A camera's gather outputs this frame. */
export interface GiViewTextures {
  readonly diffuse: BaseTexture;
  readonly specular: BaseTexture;
}

interface SceneState {
  readonly cameras: Map<Camera, GiViewTextures>;
  /** ADR 0821: the cameras whose plan has the gather (`setGiPlanned`). */
  readonly planned: Set<Camera>;
  placeholder: RawTexture | null;
}

const states = new WeakMap<Scene, SceneState>();

function stateOf(scene: Scene): SceneState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { cameras: new Map(), planned: new Set(), placeholder: null }));
  return s;
}

/**
 * @internal The gather's task (ADR 0784 T40): `camera`'s outputs this frame, or null (it has none any more). They are
 * bound at every draw, so this changes no material: whether a draw compiles the gather in follows the camera's plan
 * (`setGiPlanned`, ADR 0821).
 */
export function setGiView(scene: Scene, camera: Camera, textures: GiViewTextures | null): void {
  if (!textures && !states.has(scene)) return;
  const s = stateOf(scene);
  const had = s.cameras.get(camera);
  if (textures) {
    if (had && had.diffuse === textures.diffuse && had.specular === textures.specular) return;
    s.cameras.set(camera, textures);
  } else s.cameras.delete(camera);
}

/**
 * @internal The frame graph, each frame (ADR 0821): whether `camera`'s pass plan has the gather. Its draws compile the
 * gather in from then on, by the plan and not by whether the gather has produced anything yet: until its first output
 * they read black (`placeholder`). So a material has one variant for the camera from the first frame, as a surface's
 * shader under Unreal's Lumen doesn't depend on whether its data is ready. A change marks the scene's materials dirty.
 */
export function setGiPlanned(scene: Scene, camera: Camera, planned: boolean): void {
  if (!planned && !states.has(scene)) return;
  const s = stateOf(scene);
  if (s.planned.has(camera) === planned) return;
  if (planned) s.planned.add(camera);
  else s.planned.delete(camera);
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal How many cameras planned for the gather have no output from it yet (ADR 0821): a load's lighting phase
 * waits for them, as it waits for a probe's capture, since their surfaces read black meanwhile. Not a per-frame call.
 */
export function giOutputsPending(scene: Scene): number {
  const s = states.get(scene);
  let n = 0;
  if (s) for (const camera of s.planned) if (!s.cameras.has(camera)) n++;
  return n;
}

/** @internal Whether `camera`'s plan has the gather (`setGiPlanned`). */
export function giPlanned(scene: Scene, camera: Camera | null): boolean {
  return !!camera && (states.get(scene)?.planned.has(camera) ?? false);
}

/**
 * @internal Whether the gather lights any camera of `scene` now: its opaque surfaces take their reflections and ambient
 * light from it, not from a reflection probe's map (`GI_RADIANCE_WGSL` replaces the probe's radiance).
 */
export function giLightsAnyCamera(scene: Scene): boolean {
  return (states.get(scene)?.planned.size ?? 0) > 0;
}

/** @internal `camera`'s gather outputs, or null. */
export function giView(scene: Scene, camera: Camera | null): GiViewTextures | null {
  if (!camera) return null;
  return states.get(scene)?.cameras.get(camera) ?? null;
}

function placeholder(scene: Scene, s: SceneState): RawTexture {
  if (!s.placeholder || s.placeholder.getScene() !== scene) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.giNone";
  }
  return s.placeholder;
}

class GiDefines extends MaterialDefines {
  MYCO_GI = false;
}

const DIFFUSE = "mycoGiDiffuse";
const SPECULAR = "mycoGiSpecular";

const WGSL_DEFINITIONS = `#ifdef MYCO_GI
var ${DIFFUSE}Sampler: sampler;
var ${DIFFUSE}: texture_2d<f32>;
var ${SPECULAR}Sampler: sampler;
var ${SPECULAR}: texture_2d<f32>;
#endif
`;
const GLSL_DEFINITIONS = `#ifdef MYCO_GI
uniform sampler2D ${DIFFUSE};
uniform sampler2D ${SPECULAR};
#endif
`;

/** @internal The `irradiance` point's code (layer 2). */
export const GI_IRRADIANCE_WGSL = `#ifdef MYCO_GI
finalIrradiance = textureLoad(${DIFFUSE}, vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), vec2f(textureDimensions(${DIFFUSE})) - 1.0)), 0).rgb / max(uniforms.vLightingIntensity.z, 1e-4);
#endif`;
export const GI_IRRADIANCE_GLSL = `#ifdef MYCO_GI
finalIrradiance = texelFetch(${DIFFUSE}, clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${DIFFUSE}, 0) - 1), 0).rgb / max(vLightingIntensity.z, 1e-4);
#endif`;
/** @internal The `probeReflection` point's code (layer 2). */
export const GI_RADIANCE_WGSL = `#ifdef MYCO_GI
reflectionOut.environmentRadiance = vec4f(textureLoad(${SPECULAR}, vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), vec2f(textureDimensions(${SPECULAR})) - 1.0)), 0).rgb / max(uniforms.vLightingIntensity.z, 1e-4), reflectionOut.environmentRadiance.a);
#endif`;
export const GI_RADIANCE_GLSL = `#ifdef MYCO_GI
reflectionOut.environmentRadiance = vec4(texelFetch(${SPECULAR}, clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${SPECULAR}, 0) - 1), 0).rgb / max(vLightingIntensity.z, 1e-4), reflectionOut.environmentRadiance.a);
#endif`;
/**
 * The `clearcoatRadiance` point's code: a clear coat (the eye's cornea, a car's paint) reflects the gather's
 * specular too, not the cube. The gather traced the base layer's lobe (the geometry pass keeps one roughness), so a
 * smooth coat over a rough base reflects the base's blur: the coat's own lobe isn't traced (see ADR 0784's as-built).
 * It runs inside Babylon's `clearcoatBlock`, which takes the lighting intensity as a parameter.
 */
const GI_CLEARCOAT_WGSL = `#ifdef MYCO_GI
environmentClearCoatRadiance = vec4f(textureLoad(${SPECULAR}, vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), vec2f(textureDimensions(${SPECULAR})) - 1.0)), 0).rgb / max(vLightingIntensity.z, 1e-4), environmentClearCoatRadiance.a);
#endif`;
const GI_CLEARCOAT_GLSL = `#ifdef MYCO_GI
environmentClearCoatRadiance = vec4(texelFetch(${SPECULAR}, clamp(ivec2(gl_FragCoord.xy), ivec2(0), textureSize(${SPECULAR}, 0) - 1), 0).rgb / max(vLightingIntensity.z, 1e-4), environmentClearCoatRadiance.a);
#endif`;

/** @internal Dynamic GI's receiver on one PBR material (ADR 0784 §6). */
export class MycoGiPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoGi", 9010, new GiDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoGiPlugin";
  }

  /** It binds the view's textures only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: GiDefines, scene: Scene, mesh: AbstractMesh): void {
    // ADR 0821: by the camera's plan, not by whether the gather has an output yet.
    defines.MYCO_GI = !drawsGeometryOnly(scene) && giPlanned(scene, scene.activeCamera) && drawTakesPart(mesh, this._material, "contactShadows");
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as GiDefines).MYCO_GI ? 2 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(DIFFUSE, SPECULAR);
  }

  /** Every draw: the camera's outputs (a draw whose camera lost the gather reads black until it compiles without it). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    const d = subMesh?.materialDefines as GiDefines | null;
    if (!d?.MYCO_GI) return;
    const t = giView(scene, scene.activeCamera);
    const none = t ? null : placeholder(scene, stateOf(scene));
    ubo.setTexture(DIFFUSE, t ? t.diffuse : none);
    ubo.setTexture(SPECULAR, t ? t.specular : none);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const lang = wgsl ? "wgsl" : "glsl";
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS : GLSL_DEFINITIONS,
      ...pbrInjections(lang, "fragment", { irradiance: wgsl ? GI_IRRADIANCE_WGSL : GI_IRRADIANCE_GLSL }, { layer: 2 }),
      ...pbrInjections(lang, "fragment", { probeReflection: wgsl ? GI_RADIANCE_WGSL : GI_RADIANCE_GLSL }, { layer: 2 }),
      ...pbrInjections(lang, "fragment", { clearcoatRadiance: wgsl ? GI_CLEARCOAT_WGSL : GI_CLEARCOAT_GLSL }),
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a camera has the gather).
const registerGi = (): void => RegisterMaterialPlugin("MycoGi", (material: Material) => (material instanceof PBRMaterial ? new MycoGiPlugin(material) : null));
registerGi();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerGi);
