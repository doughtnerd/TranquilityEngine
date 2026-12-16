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
 *   other lights (the sun, area lights, shadow-mapped and IES or cookie lights the pass doesn't hold) are Babylon's, as
 *   before. While the pass runs, every light in the container is fed to it (`manyLightsFeed.ts`).
 * - **What goes in:** at the `lightTotals` point, once every light is summed, the pass's diffuse (irradiance without
 *   albedo, shadowed) is added to `diffuseBase` and its specular (shadowed GGX radiance) to `specularBase`, read at the
 *   fragment's pixel: Babylon then applies albedo, the lighting intensity and ambient occlusion as it does to every
 *   light. Both are linear and not pre-exposed (ADR 0707: the scene colour isn't either).
 * - **Which draws:** opaque draws of the geometry pass's queues (`drawTakesPart(…, "contactShadows")`: the pass's surface
 *   is the geometry pass's), not the geometry pass itself, by a camera with the pass, of materials without a lobe the
 *   pass doesn't shade (clear coat, sheen, anisotropy, iridescence, translucency: those keep Babylon's clustered loop,
 *   as do blended draws, probes, planar views and cameras without the pass). Each render pass keeps its own defines
 *   (Babylon's draw wrapper per pass), so a probe's draw of the same mesh compiles without it.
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

/** The textures a camera's draws read: the pass's outputs as the renderer's textures. */
export interface ManyLightsViewTextures {
  readonly diffuse: BaseTexture;
  readonly specular: BaseTexture;
}

interface SceneState {
  readonly cameras: Map<Camera, ManyLightsViewTextures>;
  placeholder: RawTexture | null;
}

const states = new WeakMap<Scene, SceneState>();

function stateOf(scene: Scene): SceneState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { cameras: new Map(), placeholder: null }));
  return s;
}

/**
 * @internal The pass's task: `camera`'s draws read `textures` from now on (null: the camera has the pass no longer).
 * A camera gaining or losing the pass, or new textures, marks the scene's materials dirty so they compile it in or out.
 */
export function setManyLightsView(scene: Scene, camera: Camera, textures: ManyLightsViewTextures | null): void {
  const s = stateOf(scene);
  const was = s.cameras.get(camera);
  if (textures) s.cameras.set(camera, textures);
  else s.cameras.delete(camera);
  if (!!was !== !!textures) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/** @internal The textures `camera`'s draws read, or null: it has no pass. */
export function manyLightsView(scene: Scene, camera: Camera | null): ManyLightsViewTextures | null {
  return camera ? (states.get(scene)?.cameras.get(camera) ?? null) : null;
}

/** A black texel, for a draw compiled with the pass whose camera has lost it (until its defines are prepared again). */
function placeholder(scene: Scene, s: SceneState): RawTexture {
  if (!s.placeholder || s.placeholder.getScene() !== scene) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.manyLightsNone";
  }
  return s.placeholder;
}

/** Whether `material` has a lobe the pass doesn't shade (§1: wave 2 shades the base layer only). */
function extraLobes(material: Material): boolean {
  const m = material as PBRMaterial;
  return !!(m.clearCoat?.isEnabled || m.sheen?.isEnabled || m.anisotropy?.isEnabled || m.iridescence?.isEnabled || m.subSurface?.isTranslucencyEnabled);
}

class ManyLightsDefines extends MaterialDefines {
  MYCO_MANY_LIGHTS = false;
}

const DIFFUSE = "mycoManyLightsDiffuse";
const SPECULAR = "mycoManyLightsSpecular";

const WGSL_DEFINITIONS = `#ifdef MYCO_MANY_LIGHTS
var ${DIFFUSE}Sampler: sampler;
var ${DIFFUSE}: texture_2d<f32>;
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

const GLSL_DEFINITIONS = `#ifdef MYCO_MANY_LIGHTS
uniform sampler2D ${DIFFUSE};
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

/** The condition under which a light's body compiles out: the clustered container's, under the pass. */
const SKIP = "defined(CLUSTLIGHT{X}) && defined(MYCO_MANY_LIGHTS)";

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
    defines.MYCO_MANY_LIGHTS = !drawsGeometryOnly(scene) && manyLightsView(scene, scene.activeCamera) !== null && drawTakesPart(mesh, this._material, "contactShadows") && !extraLobes(this._material);
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_MANY_LIGHTS ? 2 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(DIFFUSE, SPECULAR);
  }

  /** Every draw: the camera's textures (a draw whose camera lost the pass reads black until it compiles without it). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!(subMesh?.materialDefines as ManyLightsDefines | null)?.MYCO_MANY_LIGHTS) return;
    const t = manyLightsView(scene, scene.activeCamera);
    const none = t ? null : placeholder(scene, stateOf(scene));
    ubo.setTexture(DIFFUSE, t ? t.diffuse : none);
    ubo.setTexture(SPECULAR, t ? t.specular : none);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS : GLSL_DEFINITIONS,
      ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { lightSkip: SKIP, lightTotals: wgsl ? WGSL_TOTALS : GLSL_TOTALS }),
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a camera has the pass).
const registerManyLights = (): void => RegisterMaterialPlugin("MycoManyLights", (material: Material) => (material instanceof PBRMaterial ? new MycoManyLightsPlugin(material) : null));
registerManyLights();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerManyLights);
