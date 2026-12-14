/**
 * Volumetric clouds' shadows on lit surfaces (ADR 0723): every PBR material carries this plugin, which compiles in while
 * the scene's sun has a cloud shadow map (`setCloudShadow`, the lighting rig each frame) and the mesh receives shadows.
 * As Unreal's "cloud shadow on surface" and HDRP's cloud shadows, the sun's light on each surface is dimmed by the
 * clouds above that surface, so cloud shadows drift over the ground, rather than one value dimming the whole scene.
 *
 * - **The map:** the clouds' top-down shadow map (`BabylonClouds`, ADR 0689): the sunlight let through to each point of
 *   the ground in a square `extent` metres a side centred on (`x`, `z`), the camera when it was drawn.
 * - **Where a surface reads it:** a fragment at world P is on the sun's ray from the ground point
 *   G = P.xz − sun.xz · P.y / sun.y, so it reads the map at G (the ground is height 0, as the clouds' heights are).
 *   Outside the map it takes the shadow at the camera.
 * - **Where it multiplies:** at the `lightShadow` point (`pbrInjection.ts`) of the sun's light index only, so it darkens
 *   exactly what the sun's shadow map would. The contact-shadow plugin owns that point and appends this plugin's
 *   statement (`cloudShadowPerLight`).
 * - **Fog:** volumetric fog reads the map at each froxel along the same projection (`cloudShadowOf`, ADR 0728); analytic
 *   fog has no point to read it at, and `cloudShadowAtCamera` gives it the shadow at the camera (`fogLight.ts`).
 *
 * Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** @internal The clouds' shadow map for the sun this frame (ADR 0723). */
export interface CloudShadowMap {
  /** Sunlight let through to the ground, 0–1 in red. */
  readonly texture: BaseTexture;
  /** The world x and z of the map's centre (m). */
  readonly x: number;
  readonly z: number;
  /** Metres a side. */
  readonly extent: number;
  /** The light let through at the camera, eased (what fog and anything outside the map take). */
  readonly atCamera: number;
}

interface CloudShadowState {
  light: unknown;
  map: CloudShadowMap | null;
  /** The direction towards the sun this frame, from the light. */
  readonly sun: [number, number, number];
}

const states = new WeakMap<Scene, CloudShadowState>();

/**
 * @internal The lighting rig, each frame: the Babylon light that is the sky's sun, the clouds' shadow map on it, and
 * the direction towards the sun. Gaining or losing a map marks the scene's materials dirty so they compile the plugin
 * in or out; otherwise only the uniforms each draw writes change.
 */
export function setCloudShadow(scene: Scene, light: unknown, map: CloudShadowMap | null, towardSun: readonly number[] | null): void {
  let s = states.get(scene);
  if (!s) {
    if (!map) return;
    states.set(scene, (s = { light: null, map: null, sun: [0, 1, 0] }));
  }
  const on = !!map && !!light && !!towardSun;
  const was = !!s.map;
  s.light = on ? light : null;
  s.map = on ? map : null;
  if (on) {
    s.sun[0] = towardSun![0]!;
    s.sun[1] = towardSun![1]!;
    s.sun[2] = towardSun![2]!;
  }
  if (was !== on) scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
}

/**
 * @internal The clouds' shadow map on `light` this frame and the direction towards the sun, or null when `light` isn't
 * the cloud-shadowed sun. Volumetric fog reads the map per froxel (ADR 0728).
 */
export function cloudShadowOf(scene: Scene, light: unknown): { readonly map: CloudShadowMap; readonly sun: readonly number[] } | null {
  const s = states.get(scene);
  return s?.map && light && s.light === light ? { map: s.map, sun: s.sun } : null;
}

/** @internal How much of `light` the clouds let through at the camera: 1 unless it is the cloud-shadowed sun. */
export function cloudShadowAtCamera(scene: Scene, light: unknown): number {
  const s = states.get(scene);
  return s?.map && s.light === light ? s.map.atCamera : 1;
}

class CloudShadowDefines extends MaterialDefines {
  MYCO_CLOUD_SHADOW = false;
}

const MAP = "mycoCloudShadow";

const WGSL_DEFINITIONS = `#ifdef MYCO_CLOUD_SHADOW
var ${MAP}Sampler: sampler;
var ${MAP}: texture_2d<f32>;
#endif
`;
// mycoCloudMap: centre x, z, 1 / extent, the sun's light index; mycoCloudSun: sun.x / sun.y, sun.z / sun.y, the shadow
// at the camera, -.
const WGSL_BEFORE_LIGHTS = `#ifdef MYCO_CLOUD_SHADOW
let mycoCloudG = fragmentInputs.vPositionW.xz - uniforms.mycoCloudSun.xy * max(fragmentInputs.vPositionW.y, 0.0);
let mycoCloudUv = (mycoCloudG - uniforms.mycoCloudMap.xy) * uniforms.mycoCloudMap.z + 0.5;
let mycoCloudIn = all(mycoCloudUv > vec2f(0.0)) && all(mycoCloudUv < vec2f(1.0));
let mycoCloudLit = select(uniforms.mycoCloudSun.z, textureSampleLevel(${MAP}, ${MAP}Sampler, clamp(mycoCloudUv, vec2f(0.0), vec2f(1.0)), 0.0).r, mycoCloudIn);
#endif
`;


const GLSL_DEFINITIONS = `#ifdef MYCO_CLOUD_SHADOW
uniform sampler2D ${MAP};
#endif
`;
const GLSL_BEFORE_LIGHTS = `#ifdef MYCO_CLOUD_SHADOW
vec2 mycoCloudG = vPositionW.xz - mycoCloudSun.xy * max(vPositionW.y, 0.0);
vec2 mycoCloudUv = (mycoCloudG - mycoCloudMap.xy) * mycoCloudMap.z + 0.5;
bool mycoCloudIn = all(greaterThan(mycoCloudUv, vec2(0.0))) && all(lessThan(mycoCloudUv, vec2(1.0)));
float mycoCloudLit = mycoCloudIn ? textureLod(${MAP}, mycoCloudUv, 0.0).r : mycoCloudSun.z;
#endif
`;

/**
 * @internal Light {X}'s statement at the `lightShadow` point. Babylon joins the code plugins give for one injection
 * pattern, and that point's pattern re-states what it replaced, so a second plugin there duplicated the light loop: the
 * contact-shadow plugin, which owns the point, appends this (compiled out without `MYCO_CLOUD_SHADOW`).
 */
export function cloudShadowPerLight(language: "wgsl" | "glsl"): string {
  return language === "wgsl"
    ? "#ifdef MYCO_CLOUD_SHADOW\nif (abs(f32({X}) - uniforms.mycoCloudMap.w) < 0.5) { shadow *= mycoCloudLit; }\n#endif"
    : "#ifdef MYCO_CLOUD_SHADOW\nif (abs(float({X}) - mycoCloudMap.w) < 0.5) { shadow *= mycoCloudLit; }\n#endif";
}

/** @internal Cloud shadows on one PBR material (ADR 0723). */
export class MycoCloudShadowPlugin extends MycoMaterialPlugin {
  constructor(material: PBRMaterial) {
    super(material, "MycoCloudShadows", 239, new CloudShadowDefines());
    this.registerForExtraEvents = true; // `hardBindForSubMesh`, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoCloudShadowPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: CloudShadowDefines, scene: Scene, mesh: AbstractMesh): void {
    defines.MYCO_CLOUD_SHADOW = !drawsGeometryOnly(scene) && !!states.get(scene)?.map && mesh.receiveShadows;
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_CLOUD_SHADOW ? 1 : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(MAP);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; fragment: string } {
    return {
      ubo: [
        { name: "mycoCloudMap", size: 4, type: "vec4" },
        { name: "mycoCloudSun", size: 4, type: "vec4" },
      ],
      fragment: "",
    };
  }

  /** Every draw: the map, where it lies, and which of this mesh's light indices is the sun (-1: none). */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!(subMesh?.materialDefines as CloudShadowDefines | null)?.MYCO_CLOUD_SHADOW) return;
    const s = states.get(scene);
    const map = s?.map;
    if (!s || !map) return;
    const index = subMesh.getMesh().lightSources.indexOf(s.light as never);
    const sy = Math.max(s.sun[1], 0.02);
    ubo.updateFloat4("mycoCloudMap", map.x, map.z, 1 / map.extent, index);
    ubo.updateFloat4("mycoCloudSun", s.sun[0] / sy, s.sun[2] / sy, map.atCamera, 0);
    ubo.setTexture(MAP, map.texture);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS : GLSL_DEFINITIONS,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: wgsl ? WGSL_BEFORE_LIGHTS : GLSL_BEFORE_LIGHTS,
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene's sun has a cloud shadow map).
const registerCloudShadows = (): void => RegisterMaterialPlugin("MycoCloudShadows", (material: Material) => (material instanceof PBRMaterial ? new MycoCloudShadowPlugin(material) : null));
registerCloudShadows();
// Babylon drops every registered plugin when its last engine is disposed: register again after it does.
EngineStore.OnEnginesDisposedObservable.add(registerCloudShadows);
