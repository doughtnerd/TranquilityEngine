/**
 * Screen-space ambient occlusion in lit materials on the Babylon backend (ADR 0719): every PBR material carries this
 * plugin, which compiles in while the scene's frame graph has an ambient occlusion pass (`setScreenAmbientOcclusion`,
 * set as the graph is built). Turning it on or off recompiles lit materials once.
 *
 * - **What it darkens:** indirect light only, as HDRP's and Unreal's SSAO: at the `finalDiffuse` point
 *   (`pbrInjection.ts`) it multiplies the ambient colour and the environment's diffuse irradiance by the occlusion, and
 *   the environment's specular by a specular occlusion worked out from it (Lagarde's approximation, which fades it
 *   toward 1 at grazing angles and on rough surfaces less than a flat multiply would). Direct light, emission and
 *   unlit materials (world-space UI) are untouched.
 * - **Opaque draws only:** the occlusion is computed from the opaque depth, so a blended surface would take the
 *   occlusion of what lies behind it; blended materials compile without it.
 * - **The texture:** the camera's `ambientOcclusionMask` (`sceneDepthRegistry.ts`), fetched at each draw and read at the
 *   fragment's place on screen (it is smaller than the target: AO runs at a fraction of the resolution). A draw into a
 *   target of another size (a probe, a half-res pass) or a camera without the pass gets a white texture.
 * - **The internal viewport** (ADR 0780 §2.2): under dynamic resolution the camera draws, and its occlusion is computed
 *   in, the same sub-rectangle of their targets (`camera.viewport`), so the fragment's place over the target's size is
 *   still its occlusion's UV; the read is held half an occlusion texel inside the sub-rectangle, off the stale texels
 *   beyond it.
 *
 * Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { ambientOcclusionMask } from "./sceneDepthRegistry";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { drawTakesPart } from "./queues";

interface AOState {
  on: boolean;
  placeholder: RawTexture | null;
}

const states = new WeakMap<Scene, AOState>();

function stateOf(scene: Scene): AOState {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { on: false, placeholder: null }));
  return s;
}

/**
 * @internal The frame graph, as it is built: whether any camera of `scene` has an ambient occlusion pass. A change marks
 * the scene's materials dirty so they compile the plugin in or out.
 */
export function setScreenAmbientOcclusion(scene: Scene, on: boolean): void {
  const s = stateOf(scene);
  if (s.on === on) return;
  s.on = on;
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/** A white texel: nothing occluded, for draws with no occlusion texture. */
function placeholder(scene: Scene, s: AOState): RawTexture {
  if (!s.placeholder) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    s.placeholder.name = "myco.ambientOcclusionNone";
  }
  return s.placeholder;
}

class AODefines extends MaterialDefines {
  MYCO_SSAO = false;
}

const TEX = "mycoSSAO";

/** Lagarde's specular occlusion from ambient occlusion (Moving Frostbite to PBR, 2014). */
const WGSL_DEFINITIONS = `#ifdef MYCO_SSAO
var ${TEX}Sampler: sampler;
var ${TEX}: texture_2d<f32>;
fn mycoSpecularOcclusion(NdotV: f32, ao: f32, roughness: f32) -> f32 {
  return clamp(pow(NdotV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
}
#endif
`;
const WGSL_APPLY = `#ifdef MYCO_SSAO
let mycoAO = textureSample(${TEX}, ${TEX}Sampler, min(fragmentInputs.position.xy * uniforms.mycoSSAOInfo.xy, uniforms.mycoSSAOInfo.zw)).r;
finalAmbient *= mycoAO;
#if defined(REFLECTION) && !defined(UNLIT)
finalIrradiance *= mycoAO;
finalRadianceScaled *= mycoSpecularOcclusion(clamp(dot(normalW, viewDirectionW), 0.0, 1.0), mycoAO, reflectivityOut.roughness);
#endif
#endif
`;
const GLSL_DEFINITIONS = `#ifdef MYCO_SSAO
uniform sampler2D ${TEX};
float mycoSpecularOcclusion(float NdotV, float ao, float roughness) {
  return clamp(pow(NdotV + ao, exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
}
#endif
`;
const GLSL_APPLY = `#ifdef MYCO_SSAO
float mycoAO = texture2D(${TEX}, min(gl_FragCoord.xy * mycoSSAOInfo.xy, mycoSSAOInfo.zw)).r;
finalAmbient *= mycoAO;
#if defined(REFLECTION) && !defined(UNLIT)
finalIrradiance *= mycoAO;
finalRadianceScaled *= mycoSpecularOcclusion(clamp(dot(normalW, viewDirectionW), 0.0, 1.0), mycoAO, reflectivityOut.roughness);
#endif
#endif
`;

/** @internal Screen-space ambient occlusion on one PBR material's indirect light (ADR 0719). */
export class MycoAmbientOcclusionPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoAmbientOcclusion", 241, new AODefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoAmbientOcclusionPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: AODefines, scene: Scene, mesh: AbstractMesh): void {
    defines.MYCO_SSAO = !drawsGeometryOnly(scene) && !!states.get(scene)?.on && drawTakesPart(mesh, this._material, "ssao");
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_SSAO ? 1 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(TEX);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return { ubo: [{ name: "mycoSSAOInfo", size: 4, type: "vec4" }], fragment: "" };
  }

  /** Every draw: the camera's occlusion when the draw is into the camera's full-size target, else a white texel. */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, engine: AbstractEngine, subMesh: SubMesh): void {
    if (!(subMesh?.materialDefines as AODefines | null)?.MYCO_SSAO) return;
    const camera = scene.activeCamera as TargetCamera | null;
    const mask = camera ? ambientOcclusionMask(scene, camera) : null;
    const w = engine.getRenderWidth(), h = engine.getRenderHeight();
    const fits = !!mask && mask.target.width === w && mask.target.height === h;
    // The fragment's pixel over the target's size: the occlusion's UV (it's sampled bilinearly, at its own size), held
    // half an occlusion texel inside the sub-rectangle the camera draws (its viewport, ADR 0780 §2.2).
    let maxU = 1, maxV = 1;
    if (fits && camera) {
      const size = mask.texture.getSize();
      const vp = camera.viewport;
      maxU = Math.min(1, vp.x + vp.width) - 0.5 / Math.max(1, size.width);
      maxV = Math.min(1, vp.y + vp.height) - 0.5 / Math.max(1, size.height);
    }
    ubo.updateFloat4("mycoSSAOInfo", 1 / Math.max(1, w), 1 / Math.max(1, h), maxU, maxV);
    ubo.setTexture(TEX, fits ? mask.texture : placeholder(scene, stateOf(scene)));
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS : GLSL_DEFINITIONS,
      ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { finalDiffuse: wgsl ? WGSL_APPLY : GLSL_APPLY }),
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has an AO pass).
const registerAmbientOcclusion = (): void => RegisterMaterialPlugin("MycoAmbientOcclusion", (material: Material) => (material instanceof PBRMaterial ? new MycoAmbientOcclusionPlugin(material) : null));
registerAmbientOcclusion();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerAmbientOcclusion);
