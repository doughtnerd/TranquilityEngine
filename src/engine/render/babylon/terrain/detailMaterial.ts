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
 * The camera, the time and the wind are the frame's, in world space, and the same for every detail draw of a pass: they are
 * view values (`mycoWind*`, `viewValues.ts`), so a detail's draw stays recorded from frame to frame (ADR 0735, 0737) and
 * only the view's block is written as they change. The shader takes an instance's origin into world space through the
 * mesh's (the terrain's) world matrix for its distance and gusts, and the wind into the terrain's space through its
 * inverse (a rotation and a uniform scale). The kind's own values (`mycoDetail*`) are the material's. WGSL on WebGPU,
 * GLSL on the WebGL2 fallback.
 *
 * **Motion vectors** (ADR 0685: TAA, motion blur) include the sway, as Unreal's world position offset does with its
 * previous frame's time: the view values keep last frame's camera, time and wind too (`mycoWindPrev*`, the pulse's in
 * `mycoWindPulse.y`), the vertex is placed with them as well (`mycoDetailPlace`, one function for both frames), and
 * Babylon's previous clip position takes that place instead of this frame's (`pbrInjection.ts` `previousPosition`).
 * Instances don't move: their previous matrices are their matrices (`detailDrawing.ts`), so the sway is all the motion.
 *
 * A copy of a detail material (`cloneMaterial`) keeps the plugin, with the kind's values (`copyOnto`).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { MycoMaterialPlugin } from "../mycoMaterialPlugin";
import { pbrInjections } from "../pbrInjection";

/** The per-instance attribute: random 0–1, colour noise 0–1, 0, 0. */
export const DETAIL_ATTRIBUTE = "mycoDetail";
/** The share of the tier's density left at a detail's far end. */
export const FAR_DENSITY = 0.35;

/** @internal What the camera and wind are this frame and were last frame, in world space: the view's values of every detail material. */
export interface DetailFrameState {
  /** Eye x, y, z and the time in seconds. */
  readonly eye: [number, number, number, number];
  /** Wind direction x, z (unit), strength (m/s), turbulence (0–1). */
  readonly wind: [number, number, number, number];
  /** Pulse frequency (Hz), last frame's pulse frequency, the render origin's x and z (ADR 0786 §3.2). */
  readonly windB: [number, number, number, number];
  /** Last frame's `eye` (where its motion vectors start). */
  readonly prevEye: [number, number, number, number];
  /** Last frame's `wind`. */
  readonly prevWind: [number, number, number, number];
}

/** @internal One detail kind's shader values. */
export interface DetailShaderState {
  readonly frame: DetailFrameState;
  /** Distance (metres), density (0–1), the far density share, the mesh's height (its units). */
  readonly a: [number, number, number, number];
  /** How much it sways (0–1), 0, 0, 0. */
  readonly b: [number, number, number, number];
  readonly healthy: [number, number, number, number];
  readonly dry: [number, number, number, number];
}

/** The kind's values, then the frame's (view values: their names match `viewValues.ts`'s `myco(…|Wind)\w*`). */
const UNIFORMS = ["mycoDetailA", "mycoDetailB", "mycoDetailHealthy", "mycoDetailDry", "mycoWindEye", "mycoWindDir", "mycoWindPulse", "mycoWindPrevEye", "mycoWindPrevDir"] as const;

// --- GLSL ---------------------------------------------------------------------------------------------------------

/**
 * `mycoDetailPlace`: where an instance's vertex `mycoP` (mesh units) is drawn with the camera, time and wind of one frame
 * (`mycoEyeT`, `mycoWnd`, `mycoPulseHz`): `mycoOrigin` the instance's origin in render space, `mycoRenderO` the render
 * origin's x, z (the gusts and the pulse read the world place, `mycoOrigin.xz + mycoRenderO`, ADR 0786 §3.2), `mycoKind`/`mycoSwayK` the
 * kind's values, `mycoM` the terrain's world matrix and `mycoI0`–`mycoI2` the instance's.
 */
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
}
vec3 mycoDetailPlace(vec3 mycoP, vec3 mycoOrigin, vec2 mycoRenderO, vec4 mycoEyeT, vec4 mycoWnd, float mycoPulseHz, vec4 mycoAttrI, vec4 mycoKind, float mycoSwayK, mat4 mycoM, vec3 mycoI0, vec3 mycoI1, vec3 mycoI2) {
  float mycoFar = max(mycoKind.x, 1e-3);
  float mycoD = distance(mycoOrigin, mycoEyeT.xyz);
  float mycoFade = clamp((mycoFar - mycoD) / (0.2 * mycoFar), 0.0, 1.0);
  float mycoKeep = mycoKind.y * mix(1.0, mycoKind.z, smoothstep(0.25 * mycoFar, mycoFar, mycoD));
  float mycoThin = 1.0 - smoothstep(mycoKeep - 0.04, mycoKeep, mycoAttrI.x);
  float mycoH = max(mycoKind.w, 1e-3);
  float mycoT = clamp(mycoP.y / mycoH, 0.0, 1.0);
  vec2 mycoDir = mycoWnd.xy;
  float mycoTime = mycoEyeT.w;
  vec2 mycoAt = mycoOrigin.xz + mycoRenderO;
  float mycoGustN = mycoDetailNoise(mycoAt * 0.045 - mycoDir * mycoTime * (0.6 + 0.12 * mycoWnd.z));
  float mycoPulse = 0.5 + 0.5 * sin(6.2831853 * mycoPulseHz * mycoTime - dot(mycoAt, mycoDir) * 0.06);
  float mycoGust = mycoWnd.z * mycoWnd.w * ((mycoGustN * 2.0 - 1.0) * 0.8 + (mycoPulse - 0.5) * 0.6);
  float mycoFlutter = sin(mycoTime * (5.0 + 3.0 * mycoAttrI.x) + mycoAttrI.x * 40.0) * 0.12 * mycoWnd.z * mycoWnd.w;
  float mycoBend = clamp((mycoWnd.z + mycoGust + mycoFlutter) * 0.06, -0.3, 0.9) * mycoSwayK;
  vec3 mycoDirW = vec3(mycoDir.x, 0.0, mycoDir.y);
  vec3 mycoDirT = vec3(dot(mycoM[0].xyz, mycoDirW), dot(mycoM[1].xyz, mycoDirW), dot(mycoM[2].xyz, mycoDirW)) / max(dot(mycoM[0].xyz, mycoM[0].xyz), 1e-8);
  vec3 mycoDirM = vec3(dot(mycoI0, mycoDirT), dot(mycoI1, mycoDirT), dot(mycoI2, mycoDirT)) / max(length(mycoI1), 1e-4);
  vec3 mycoOff = mycoDirM * (mycoT * mycoT * mycoBend * mycoH);
  vec3 mycoQ = mycoP + mycoOff;
  mycoQ.y -= 0.5 * dot(mycoOff, mycoOff) / mycoH;
  return mycoQ * (mycoFade * mycoThin);
}`;

/** Last frame's place first (Babylon's motion vectors read it: `previousPosition`), from the unmoved vertex. */
const GLSL_VERTEX = `
vec3 mycoPrevPosition = positionUpdated;
#ifdef INSTANCES
{
  vec3 mycoO = (world * vec4(world3.xyz, 1.0)).xyz;
  mycoPrevPosition = mycoDetailPlace(positionUpdated, mycoO, mycoWindPulse.zw, mycoWindPrevEye, mycoWindPrevDir, mycoWindPulse.y, ${DETAIL_ATTRIBUTE}, mycoDetailA, mycoDetailB.x, world, world0.xyz, world1.xyz, world2.xyz);
  positionUpdated = mycoDetailPlace(positionUpdated, mycoO, mycoWindPulse.zw, mycoWindEye, mycoWindDir, mycoWindPulse.x, ${DETAIL_ATTRIBUTE}, mycoDetailA, mycoDetailB.x, world, world0.xyz, world1.xyz, world2.xyz);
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
}
fn mycoDetailPlace(mycoP: vec3f, mycoOrigin: vec3f, mycoRenderO: vec2f, mycoEyeT: vec4f, mycoWnd: vec4f, mycoPulseHz: f32, mycoAttrI: vec4f, mycoKind: vec4f, mycoSwayK: f32, mycoM: mat4x4f, mycoI0: vec3f, mycoI1: vec3f, mycoI2: vec3f) -> vec3f {
  let mycoFar = max(mycoKind.x, 1e-3);
  let mycoD = distance(mycoOrigin, mycoEyeT.xyz);
  let mycoFade = clamp((mycoFar - mycoD) / (0.2 * mycoFar), 0.0, 1.0);
  let mycoKeep = mycoKind.y * mix(1.0, mycoKind.z, smoothstep(0.25 * mycoFar, mycoFar, mycoD));
  let mycoThin = 1.0 - smoothstep(mycoKeep - 0.04, mycoKeep, mycoAttrI.x);
  let mycoH = max(mycoKind.w, 1e-3);
  let mycoT = clamp(mycoP.y / mycoH, 0.0, 1.0);
  let mycoDir = mycoWnd.xy;
  let mycoTime = mycoEyeT.w;
  let mycoAt = mycoOrigin.xz + mycoRenderO;
  let mycoGustN = mycoDetailNoise(mycoAt * 0.045 - mycoDir * mycoTime * (0.6 + 0.12 * mycoWnd.z));
  let mycoPulse = 0.5 + 0.5 * sin(6.2831853 * mycoPulseHz * mycoTime - dot(mycoAt, mycoDir) * 0.06);
  let mycoGust = mycoWnd.z * mycoWnd.w * ((mycoGustN * 2.0 - 1.0) * 0.8 + (mycoPulse - 0.5) * 0.6);
  let mycoFlutter = sin(mycoTime * (5.0 + 3.0 * mycoAttrI.x) + mycoAttrI.x * 40.0) * 0.12 * mycoWnd.z * mycoWnd.w;
  let mycoBend = clamp((mycoWnd.z + mycoGust + mycoFlutter) * 0.06, -0.3, 0.9) * mycoSwayK;
  let mycoDirW = vec3f(mycoDir.x, 0.0, mycoDir.y);
  let mycoDirT = vec3f(dot(mycoM[0].xyz, mycoDirW), dot(mycoM[1].xyz, mycoDirW), dot(mycoM[2].xyz, mycoDirW)) / max(dot(mycoM[0].xyz, mycoM[0].xyz), 1e-8);
  let mycoDirM = vec3f(dot(mycoI0, mycoDirT), dot(mycoI1, mycoDirT), dot(mycoI2, mycoDirT)) / max(length(mycoI1), 1e-4);
  let mycoOff = mycoDirM * (mycoT * mycoT * mycoBend * mycoH);
  var mycoQ = mycoP + mycoOff;
  mycoQ.y = mycoQ.y - 0.5 * dot(mycoOff, mycoOff) / mycoH;
  return mycoQ * (mycoFade * mycoThin);
}`;

const WGSL_VERTEX = `
var mycoPrevPosition: vec3f = positionUpdated;
#ifdef INSTANCES
{
  let mycoAttr = vertexInputs.${DETAIL_ATTRIBUTE};
#if defined(WORLD_UBO)
  let mycoWorld = mesh.world;
#else
  let mycoWorld = uniforms.world;
#endif
  let mycoO = (mycoWorld * vec4f(vertexInputs.world3.xyz, 1.0)).xyz;
  let mycoW0 = vertexInputs.world0.xyz;
  let mycoW1 = vertexInputs.world1.xyz;
  let mycoW2 = vertexInputs.world2.xyz;
  let mycoA = uniforms.mycoDetailA;
  let mycoSway = uniforms.mycoDetailB.x;
  mycoPrevPosition = mycoDetailPlace(positionUpdated, mycoO, uniforms.mycoWindPulse.zw, uniforms.mycoWindPrevEye, uniforms.mycoWindPrevDir, uniforms.mycoWindPulse.y, mycoAttr, mycoA, mycoSway, mycoWorld, mycoW0, mycoW1, mycoW2);
  positionUpdated = mycoDetailPlace(positionUpdated, mycoO, uniforms.mycoWindPulse.zw, uniforms.mycoWindEye, uniforms.mycoWindDir, uniforms.mycoWindPulse.x, mycoAttr, mycoA, mycoSway, mycoWorld, mycoW0, mycoW1, mycoW2);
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
      ...pbrInjections(glsl ? "glsl" : "wgsl", "vertex", { previousPosition: "mycoPrevPosition" }),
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

  /** A copy of the material sways as its kind does. */
  override copyOnto(material: Material): void {
    new MycoWindPlugin(material, this.state);
  }

  /** ADR 0735: the kind's values (the frame's camera, wind and time are the view's). */
  override keptValues(put: (value: unknown) => void): void {
    const s = this.state;
    for (const v of [s.a, s.b, s.healthy, s.dry]) for (const x of v) put(x);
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
    ubo.updateFloat4("mycoWindEye", f.eye[0], f.eye[1], f.eye[2], f.eye[3]);
    ubo.updateFloat4("mycoWindDir", f.wind[0], f.wind[1], f.wind[2], f.wind[3]);
    ubo.updateFloat4("mycoWindPulse", f.windB[0], f.windB[1], f.windB[2], f.windB[3]);
    ubo.updateFloat4("mycoWindPrevEye", f.prevEye[0], f.prevEye[1], f.prevEye[2], f.prevEye[3]);
    ubo.updateFloat4("mycoWindPrevDir", f.prevWind[0], f.prevWind[1], f.prevWind[2], f.prevWind[3]);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    return shaderLanguage === ShaderLanguage.WGSL || shaderLanguage === ShaderLanguage.GLSL ? detailCustomCode(shaderType, shaderLanguage) : null;
  }
}
