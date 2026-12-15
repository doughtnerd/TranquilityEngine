/**
 * `MycoWind` (ADR 0761 §3, §5): the vertex plugin of a terrain detail's material on the Babylon backend. A detail
 * instance is a thin instance (its matrix places it in the terrain's local space, its `mycoDetail` attribute carries a
 * random 0–1 and the healthy/dry colour noise), and the plugin, at `CUSTOM_VERTEX_UPDATE_POSITION` (before Babylon's
 * instancing and motion-vector maths, so depth, velocity and shadows see the same vertex):
 *
 * - **fades** the instance to nothing over the last fifth of its distance from the main camera, and **thins** it by its
 *   random against the tier's density, which falls with distance (Unreal's cull distance, Unity's detail distance);
 * - **bends** it along the wind by its vertex's height in the mesh, squared, × (the wind's strength + gusts from a
 *   scrolling noise of its place and the time, and the wind's pulse) × the detail's `wind`, keeping the blade about its
 *   length;
 * - **tints** it: the healthy and dry colours mixed by its noise value multiply the surface albedo
 *   (`CUSTOM_FRAGMENT_UPDATE_ALPHA`, as the terrain's own material replaces it).
 *
 * Everything is in the terrain's local space (the camera and wind are handed in there), so the plugin needs nothing of
 * the mesh's world matrix. WGSL on WebGPU, GLSL on the WebGL2 fallback.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { MycoMaterialPlugin } from "../mycoMaterialPlugin";

/** The per-instance attribute: random 0–1, colour noise 0–1, 0, 0. */
export const DETAIL_ATTRIBUTE = "mycoDetail";
/** The share of the tier's density left at a detail's far end. */
export const FAR_DENSITY = 0.35;

/** @internal What the camera and wind are this frame, in the terrain's local space: shared by a terrain's detail materials. */
export interface DetailFrameState {
  /** Eye x, y, z and the time in seconds. */
  readonly eye: [number, number, number, number];
  /** Wind direction x, z (unit), strength (m/s), turbulence (0–1). */
  readonly wind: [number, number, number, number];
  /** Pulse frequency (Hz), 0, 0, 0. */
  readonly windB: [number, number, number, number];
}

/** @internal One detail kind's shader values. */
export interface DetailShaderState {
  readonly frame: DetailFrameState;
  /** Distance (local metres), density (0–1), the far density share, the mesh's height (its units). */
  readonly a: [number, number, number, number];
  /** How much it sways (0–1), 0, 0, 0. */
  readonly b: [number, number, number, number];
  readonly healthy: [number, number, number, number];
  readonly dry: [number, number, number, number];
}

const UNIFORMS = ["mycoDetailA", "mycoDetailB", "mycoDetailHealthy", "mycoDetailDry", "mycoDetailEye", "mycoWind", "mycoWindB"] as const;

// --- GLSL ---------------------------------------------------------------------------------------------------------

const GLSL_VERTEX_DEFS = `
#ifdef INSTANCES
attribute vec4 ${DETAIL_ATTRIBUTE};
#endif
varying vec3 vMycoDetailTint;
float mycoDetailHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float mycoDetailNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mycoDetailHash(i), mycoDetailHash(i + vec2(1.0, 0.0)), u.x), mix(mycoDetailHash(i + vec2(0.0, 1.0)), mycoDetailHash(i + vec2(1.0, 1.0)), u.x), u.y);
}`;

const GLSL_VERTEX = `
#ifdef INSTANCES
{
  vec3 mycoO = world3.xyz;
  float mycoFar = max(mycoDetailA.x, 1e-3);
  float mycoD = distance(mycoO, mycoDetailEye.xyz);
  float mycoFade = clamp((mycoFar - mycoD) / (0.2 * mycoFar), 0.0, 1.0);
  float mycoKeep = mycoDetailA.y * mix(1.0, mycoDetailA.z, smoothstep(0.25 * mycoFar, mycoFar, mycoD));
  float mycoThin = 1.0 - smoothstep(mycoKeep - 0.04, mycoKeep, ${DETAIL_ATTRIBUTE}.x);
  float mycoH = max(mycoDetailA.w, 1e-3);
  float mycoT = clamp(positionUpdated.y / mycoH, 0.0, 1.0);
  vec2 mycoDir = mycoWind.xy;
  float mycoTime = mycoDetailEye.w;
  float mycoGustN = mycoDetailNoise(mycoO.xz * 0.045 - mycoDir * mycoTime * (0.6 + 0.12 * mycoWind.z));
  float mycoPulse = 0.5 + 0.5 * sin(6.2831853 * mycoWindB.x * mycoTime - dot(mycoO.xz, mycoDir) * 0.06);
  float mycoGust = mycoWind.z * mycoWind.w * ((mycoGustN * 2.0 - 1.0) * 0.8 + (mycoPulse - 0.5) * 0.6);
  float mycoFlutter = sin(mycoTime * (5.0 + 3.0 * ${DETAIL_ATTRIBUTE}.x) + ${DETAIL_ATTRIBUTE}.x * 40.0) * 0.12 * mycoWind.z * mycoWind.w;
  float mycoBend = clamp((mycoWind.z + mycoGust + mycoFlutter) * 0.06, -0.3, 0.9) * mycoDetailB.x;
  vec3 mycoDirW = vec3(mycoDir.x, 0.0, mycoDir.y);
  vec3 mycoDirM = vec3(dot(world0.xyz, mycoDirW), dot(world1.xyz, mycoDirW), dot(world2.xyz, mycoDirW)) / max(length(world1.xyz), 1e-4);
  vec3 mycoOff = mycoDirM * (mycoT * mycoT * mycoBend * mycoH);
  positionUpdated = positionUpdated + mycoOff;
  positionUpdated.y -= 0.5 * dot(mycoOff, mycoOff) / mycoH;
  positionUpdated *= mycoFade * mycoThin;
  vMycoDetailTint = mix(mycoDetailHealthy.rgb, mycoDetailDry.rgb, ${DETAIL_ATTRIBUTE}.y);
}
#else
  vMycoDetailTint = mycoDetailHealthy.rgb;
#endif
`;

// --- WGSL ---------------------------------------------------------------------------------------------------------

const WGSL_VERTEX_DEFS = `
#ifdef INSTANCES
attribute ${DETAIL_ATTRIBUTE}: vec4f;
#endif
varying vMycoDetailTint: vec3f;
fn mycoDetailHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn mycoDetailNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mycoDetailHash(i), mycoDetailHash(i + vec2f(1.0, 0.0)), u.x), mix(mycoDetailHash(i + vec2f(0.0, 1.0)), mycoDetailHash(i + vec2f(1.0, 1.0)), u.x), u.y);
}`;

const WGSL_VERTEX = `
#ifdef INSTANCES
{
  let mycoAttr = vertexInputs.${DETAIL_ATTRIBUTE};
  let mycoW0 = vertexInputs.world0.xyz;
  let mycoW1 = vertexInputs.world1.xyz;
  let mycoW2 = vertexInputs.world2.xyz;
  let mycoO = vertexInputs.world3.xyz;
  let mycoA = uniforms.mycoDetailA;
  let mycoEye = uniforms.mycoDetailEye;
  let mycoWnd = uniforms.mycoWind;
  let mycoFar = max(mycoA.x, 1e-3);
  let mycoD = distance(mycoO, mycoEye.xyz);
  let mycoFade = clamp((mycoFar - mycoD) / (0.2 * mycoFar), 0.0, 1.0);
  let mycoKeep = mycoA.y * mix(1.0, mycoA.z, smoothstep(0.25 * mycoFar, mycoFar, mycoD));
  let mycoThin = 1.0 - smoothstep(mycoKeep - 0.04, mycoKeep, mycoAttr.x);
  let mycoH = max(mycoA.w, 1e-3);
  let mycoT = clamp(positionUpdated.y / mycoH, 0.0, 1.0);
  let mycoDir = mycoWnd.xy;
  let mycoTime = mycoEye.w;
  let mycoGustN = mycoDetailNoise(mycoO.xz * 0.045 - mycoDir * mycoTime * (0.6 + 0.12 * mycoWnd.z));
  let mycoPulse = 0.5 + 0.5 * sin(6.2831853 * uniforms.mycoWindB.x * mycoTime - dot(mycoO.xz, mycoDir) * 0.06);
  let mycoGust = mycoWnd.z * mycoWnd.w * ((mycoGustN * 2.0 - 1.0) * 0.8 + (mycoPulse - 0.5) * 0.6);
  let mycoFlutter = sin(mycoTime * (5.0 + 3.0 * mycoAttr.x) + mycoAttr.x * 40.0) * 0.12 * mycoWnd.z * mycoWnd.w;
  let mycoBend = clamp((mycoWnd.z + mycoGust + mycoFlutter) * 0.06, -0.3, 0.9) * uniforms.mycoDetailB.x;
  let mycoDirW = vec3f(mycoDir.x, 0.0, mycoDir.y);
  let mycoDirM = vec3f(dot(mycoW0, mycoDirW), dot(mycoW1, mycoDirW), dot(mycoW2, mycoDirW)) / max(length(mycoW1), 1e-4);
  let mycoOff = mycoDirM * (mycoT * mycoT * mycoBend * mycoH);
  positionUpdated = positionUpdated + mycoOff;
  positionUpdated.y = positionUpdated.y - 0.5 * dot(mycoOff, mycoOff) / mycoH;
  positionUpdated = positionUpdated * (mycoFade * mycoThin);
  vertexOutputs.vMycoDetailTint = mix(uniforms.mycoDetailHealthy.rgb, uniforms.mycoDetailDry.rgb, mycoAttr.y);
}
#else
  vertexOutputs.vMycoDetailTint = uniforms.mycoDetailHealthy.rgb;
#endif
`;

/** The plugin's code at Babylon's PBR injection points. */
function detailCustomCode(shaderType: string, language: ShaderLanguage): { [point: string]: string } {
  const glsl = language === ShaderLanguage.GLSL;
  if (shaderType === "vertex") {
    return {
      CUSTOM_VERTEX_DEFINITIONS: glsl ? GLSL_VERTEX_DEFS : WGSL_VERTEX_DEFS,
      CUSTOM_VERTEX_UPDATE_POSITION: glsl ? GLSL_VERTEX : WGSL_VERTEX,
    };
  }
  return glsl
    ? { CUSTOM_FRAGMENT_DEFINITIONS: "varying vec3 vMycoDetailTint;", CUSTOM_FRAGMENT_UPDATE_ALPHA: "surfaceAlbedo = surfaceAlbedo * vMycoDetailTint;" }
    : { CUSTOM_FRAGMENT_DEFINITIONS: "varying vMycoDetailTint: vec3f;", CUSTOM_FRAGMENT_UPDATE_ALPHA: "surfaceAlbedo = surfaceAlbedo * fragmentInputs.vMycoDetailTint;" };
}

/** @internal The detail plugin on one detail kind's material (the built-in grass's, or a model material's copy). */
export class MycoWindPlugin extends MycoMaterialPlugin {
  constructor(
    material: Material,
    private readonly state: DetailShaderState,
  ) {
    super(material, "MycoWind", 210, { MYCO_WIND: true });
    this.register();
  }

  override getClassName(): string {
    return "MycoWindPlugin";
  }

  /** ADR 0735: the kind's values and the frame's camera, wind and time. */
  override keptValues(put: (value: unknown) => void): void {
    const s = this.state;
    for (const v of [s.a, s.b, s.healthy, s.dry, s.frame.eye, s.frame.wind, s.frame.windB]) for (const x of v) put(x);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[] } {
    return { ubo: UNIFORMS.map((name) => ({ name, size: 4, type: "vec4" })) };
  }

  override getAttributes(attributes: string[]): void {
    attributes.push(DETAIL_ATTRIBUTE);
  }

  override bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = this.state, f = s.frame;
    ubo.updateFloat4("mycoDetailA", s.a[0], s.a[1], s.a[2], s.a[3]);
    ubo.updateFloat4("mycoDetailB", s.b[0], s.b[1], s.b[2], s.b[3]);
    ubo.updateFloat4("mycoDetailHealthy", s.healthy[0], s.healthy[1], s.healthy[2], s.healthy[3]);
    ubo.updateFloat4("mycoDetailDry", s.dry[0], s.dry[1], s.dry[2], s.dry[3]);
    ubo.updateFloat4("mycoDetailEye", f.eye[0], f.eye[1], f.eye[2], f.eye[3]);
    ubo.updateFloat4("mycoWind", f.wind[0], f.wind[1], f.wind[2], f.wind[3]);
    ubo.updateFloat4("mycoWindB", f.windB[0], f.windB[1], f.windB[2], f.windB[3]);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    return shaderLanguage === ShaderLanguage.WGSL || shaderLanguage === ShaderLanguage.GLSL ? detailCustomCode(shaderType, shaderLanguage) : null;
  }
}
