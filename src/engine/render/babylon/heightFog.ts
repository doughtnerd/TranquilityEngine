/**
 * Height fog on the Babylon backend (ADR 0110, 0071's open question): fog that is thick near the
 * ground and thins with height, added after Babylon's distance fog in every PBR material (built-in,
 * physical, shader graph, sprites, water). Exponential height fog: density `d · e^(−falloff · (y − base))`,
 * integrated along the view ray from the camera to the pixel, so looking down into a valley fogs more
 * than looking across it, and the amount is `1 − e^(−integral)`.
 *
 * The plugin is registered for every PBR material once this module loads; it compiles in only where the
 * scene has height fog (`setHeightFog`) and the mesh takes fog (`applyFog`, a material's `"fog": false`).
 * Turning it on or off recompiles lit materials once, like distance fog; its values are uniforms.
 *
 * The plugin also goes on standard materials (the unlit particle material, ADR 0126). Custom
 * `ShaderMaterial`s (kernel particle draws) fog through the hook at the end of this file:
 * `heightFogShader` for the code and `useHeightFog` to keep a material's define and uniforms in step.
 *
 * Fog volumes (ADR 0672) ride the same plugin and hook: ellipsoids of fog whose optical depth along the ray
 * has a closed form, set per frame with `setFogVolumes` (the fog feature chooses them, `render/fogVolumes.ts`)
 * and compiled in with their own define, `MYCO_FOG_VOLUMES`, applied after height fog.
 *
 * Emissive draws over a fogged image (additive decals, ADR 0785 §6.8) take the fog as a factor only
 * (`setFogTransmittanceOnly`, `MYCO_FOG_TRANSMITTANCE_ONLY`): attenuated, no fog colour added.
 *
 * Volumetric fog (ADR 0675) rides them too: while it is on (`setVolumetricFogOn`, the volumetric fog module), opaque
 * surfaces skip their own fog (its apply pass fogs them from the scene depth) and transparent ones and custom shaders
 * compile `MYCO_VOLUMETRIC_FOG`, which reads the camera's integrated froxel atlas (`froxelLookup.ts`) instead of the
 * analytic fog, analytic only beyond the grid.
 *
 * The fog maths is written once in KSL (ADR 0250) and compiled to WGSL and GLSL for both.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { FOG_VOLUME_MAX } from "../fogVolumes";
import type { SlotContribution } from "../feature/slots";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { FROXEL_ATLAS, FROXEL_LOOKUP, FROXEL_LOOKUP_UNIFORMS } from "./froxelLookup";
import { compiledWith } from "./effectDefines";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { drawTakesPart, materialTakesPart } from "./queues";
import { sceneOrigin } from "./sceneRenderSpace";

/** A scene's height fog: off, or its values (colour linear). */
export interface HeightFogState {
  on: boolean;
  density: number;
  base: number;
  falloff: number;
  /** The fog's colour lit by everything but the sun's lobe (linear). */
  color: [number, number, number];
  /**
   * ADR 0726: the sun's share of a lit fog's colour as an isotropic medium would scatter it (linear; 0 without one), the
   * direction towards the sun, and the Fog's anisotropy: the fog scatters it through a Henyey–Greenstein lobe, as
   * Unreal's height fog's directional inscattering, so it glows towards the sun.
   */
  sun?: [number, number, number];
  sunDirection?: [number, number, number];
  anisotropy?: number;
}

const states = new WeakMap<Scene, HeightFogState>();

/** How many vec4s each fog volume takes in `mycoFogVolumes` (the matrix's three rows, colour and density, falloff). */
export const FOG_VOLUME_VEC4S = 5;

/** One fog volume for the shaders (ADR 0672): its world-to-unit-sphere matrix's rows and its look (colour linear). */
export interface FogVolumeState {
  /** The three rows of the world-to-unit-sphere matrix, 12 numbers (row i: `x_i = row · (p, 1)`). */
  rows: ArrayLike<number>;
  density: number;
  falloff: number;
  color: [number, number, number];
}

/** A scene's fog volumes as the shaders read them: how many, and their packed vec4s. */
interface VolumesState {
  count: number;
  data: Float32Array;
}

const volumeStates = new WeakMap<Scene, VolumesState>();

/**
 * @internal Set a scene's fog volumes (the fog feature, each frame; at most `FOG_VOLUME_MAX`, already
 * chosen). Going from none to some, or back, marks the scene's materials dirty so they compile the
 * volumes in or out; otherwise only uniforms change. `light` (ADR 0701, the Fog's `lit` colour mode) tints their colours.
 */
export function setFogVolumes(scene: Scene, volumes: readonly FogVolumeState[], light: ArrayLike<number> | null = null): void {
  let s = volumeStates.get(scene);
  if (!s) volumeStates.set(scene, (s = { count: 0, data: new Float32Array(FOG_VOLUME_MAX * FOG_VOLUME_VEC4S * 4) }));
  const was = fogVolumesCompiled(scene);
  const n = Math.min(FOG_VOLUME_MAX, volumes.length);
  const d = s.data;
  d.fill(0);
  for (let i = 0; i < n; i++) {
    const v = volumes[i]!, o = i * FOG_VOLUME_VEC4S * 4;
    for (let k = 0; k < 12; k++) d[o + k] = v.rows[k]!;
    d[o + 12] = v.color[0] * (light ? light[0]! : 1);
    d[o + 13] = v.color[1] * (light ? light[1]! : 1);
    d[o + 14] = v.color[2] * (light ? light[2]! : 1);
    d[o + 15] = Math.max(0, v.density);
    d[o + 16] = Math.min(1, Math.max(0, v.falloff));
  }
  s.count = n;
  if (was !== fogVolumesCompiled(scene)) {
    scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
    for (const m of shaderUsers.get(scene) ?? []) syncDefines(m, scene);
  }
}

/** Whether the scene has fog volumes. */
export function fogVolumesOn(scene: Scene): boolean {
  return (volumeStates.get(scene)?.count ?? 0) > 0;
}

/**
 * Whether fogged draws compile fog volumes in (`MYCO_FOG_VOLUMES`): while the scene has any, and also while it has height
 * fog or volumetric fog, with none, so the first volume to appear (a spawned fog cloud) or the last to leave the view
 * changes no shader. Compiling them in made every transparent material compile again at once, a stall of seconds the
 * first time; with no volumes the shader's loop ends at once.
 */
function fogVolumesCompiled(scene: Scene): boolean {
  return fogVolumesOn(scene) || heightFogOn(scene) || volumetricFogOn(scene);
}

/**
 * @internal Set a scene's height fog (the renderer's `syncFog`). Turning it on or off marks the scene's
 * materials dirty so they compile it in or out; changing values only updates uniforms.
 */
export function setHeightFog(scene: Scene, next: HeightFogState): void {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { on: false, density: 0, base: 0, falloff: 0, color: [1, 1, 1], sun: [0, 0, 0], sunDirection: [0, 1, 0], anisotropy: 0 }));
  const toggled = s.on !== next.on;
  s.on = next.on;
  s.density = next.density;
  s.base = next.base - sceneOrigin(scene).y; // ADR 0786 §3.2: the base height in render space, as fragments are
  s.falloff = next.falloff;
  s.color[0] = next.color[0];
  s.color[1] = next.color[1];
  s.color[2] = next.color[2];
  for (let i = 0; i < 3; i++) {
    s.sun![i] = next.sun?.[i] ?? 0;
    s.sunDirection![i] = next.sunDirection?.[i] ?? (i === 1 ? 1 : 0);
  }
  s.anisotropy = Math.min(0.9, Math.max(-0.9, next.anisotropy ?? 0));
  if (toggled) {
    scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
    for (const m of shaderUsers.get(scene) ?? []) syncDefines(m, scene);
  }
}

/** Whether the scene has height fog on (custom draws compile it in only then). */
export function heightFogOn(scene: Scene): boolean {
  return !!states.get(scene)?.on;
}

/**
 * Height fog's density and its amount along a segment, compiled in only with the define. The density at a point,
 * `d · e^(−falloff · (y − base))` (the exponent capped at 8, so points far below the base, such as froxels under the
 * sea, don't overflow), is written once: the froxel passes evaluate it per froxel (ADR 0675), and the
 * analytic amount integrates it in closed form from the segment's start.
 */
const AMOUNT = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoHeightFog);
UNIFORM(KV4, mycoHeightFogColor);
UNIFORM(KV4, mycoHeightFogSun);
UNIFORM(KV4, mycoHeightFogSunDir);
#ifdef MYCO_HEIGHT_FOG
// ADR 0726: the fog's colour seen along eye -> p: its ambient-lit colour plus the sun's share through a Henyey-Greenstein
// lobe (mycoHeightFogSun: the share as isotropic, w the anisotropy), so it glows towards the sun.
FN(KV3, mycoHeightFogLit, KV3 p, KV3 eye) {
  VAR(KV3, v) = p - eye;
  VAR(KF, len) = max(length(v), 1e-4);
  VAR(KF, mu) = dot(v / len, UNI(mycoHeightFogSunDir).xyz);
  VAR(KF, g) = UNI(mycoHeightFogSun).w;
  VAR(KF, g2) = g * g;
  VAR(KF, lobe) = (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5);
  return UNI(mycoHeightFogColor).xyz + UNI(mycoHeightFogSun).xyz * lobe;
}
FN(KF, mycoHeightFogDensity, KV3 p) {
  return max(0.0, UNI(mycoHeightFog).x) * exp(-max(1e-4, UNI(mycoHeightFog).z) * max(0.0, p.y - UNI(mycoHeightFog).y));
}
FN(KF, mycoHeightFogAmount, KV3 p, KV3 eye) {
  VAR(KF, f) = max(1e-4, UNI(mycoHeightFog).z);
  VAR(KF, dy) = p.y - eye.y;
  VAR(KF, fd) = f * dy;
  VAR(KF, k) = 1.0;
  if (abs(fd) > 1e-4) { k = (1.0 - exp(-fd)) / fd; }
  VAR(KF, integral) = mycoHeightFogDensity(eye) * distance(p, eye) * k;
  return clamp(1.0 - exp(-integral), 0.0, 1.0);
}
#endif
`);

/**
 * Fog volumes (ADR 0672): each is `FOG_VOLUME_VEC4S` vec4s of `mycoFogVolumes`: the world-to-unit-sphere matrix's three
 * rows, (colour, density), (falloff, 0, 0, 0); `mycoFogVolumeInfo.x` is how many there are. A volume's unit-sphere point
 * and its density `density · (1 − falloff · r²)` inside are written once (`mycoFogVolumeUnit`, `mycoFogVolumeDensityAt`,
 * which the froxel passes evaluate per froxel, ADR 0675).
 *
 * `mycoFogVolumesAt` integrates them from `eye` to `p`: their colour (weighted by optical depth) in xyz and their amount
 * `1 − e^(−opticalDepth)` in w. In unit-sphere space the ray is `e + t·d` (t from 0 at the eye to 1 at the pixel), so
 * `r² = |e|² + 2t(e·d) + t²|d|²` and the density integrates over the segment inside the sphere `[t0, t1]` in closed form
 * (a cubic); times the ray's world length, since t measures it.
 */
const VOLUMES = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoFogVolumeInfo);
UNIFORM(KV4[${FOG_VOLUME_MAX * FOG_VOLUME_VEC4S}], mycoFogVolumes);
#ifdef MYCO_FOG_VOLUMES
FN(KV3, mycoFogVolumeUnit, KI b, KV3 p) {
  VAR(KV4, r0) = UNI(mycoFogVolumes)[b];
  VAR(KV4, r1) = UNI(mycoFogVolumes)[b + 1];
  VAR(KV4, r2) = UNI(mycoFogVolumes)[b + 2];
  return KV3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
}
FN(KV4, mycoFogVolumeDensityAt, KV3 p) {
  VAR(KF, sigma) = 0.0;
  VAR(KV3, col) = KV3(0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoFogVolumeInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${FOG_VOLUME_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KI, b) = i * ${FOG_VOLUME_VEC4S};
    VAR(KV3, q) = mycoFogVolumeUnit(b, p);
    VAR(KF, r2) = dot(q, q);
    if (r2 < 1.0) {
      VAR(KV4, cd) = UNI(mycoFogVolumes)[b + 3];
      VAR(KF, f) = clamp(UNI(mycoFogVolumes)[b + 4].x, 0.0, 1.0);
      VAR(KF, d) = max(0.0, cd.w) * max(0.0, 1.0 - f * r2);
      sigma = sigma + d;
      col = col + cd.xyz * d;
    }
  }
  return KV4(col.x, col.y, col.z, sigma);
}
FN(KV4, mycoFogVolumesAt, KV3 p, KV3 eye) {
  VAR(KF, len) = distance(p, eye);
  VAR(KF, tau) = 0.0;
  VAR(KV3, col) = KV3(0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoFogVolumeInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${FOG_VOLUME_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KI, b) = i * ${FOG_VOLUME_VEC4S};
    VAR(KV3, e) = mycoFogVolumeUnit(b, eye);
    VAR(KV3, d) = mycoFogVolumeUnit(b, p) - e;
    VAR(KF, a) = dot(d, d);
    VAR(KF, hb) = dot(e, d);
    VAR(KF, c0) = dot(e, e);
    VAR(KF, disc) = hb * hb - a * (c0 - 1.0);
    if (a > 1e-12 && disc > 0.0) {
      VAR(KF, sq) = sqrt(disc);
      VAR(KF, t0) = clamp((-hb - sq) / a, 0.0, 1.0);
      VAR(KF, t1) = clamp((-hb + sq) / a, 0.0, 1.0);
      if (t1 > t0) {
        VAR(KV4, cd) = UNI(mycoFogVolumes)[b + 3];
        VAR(KF, f) = clamp(UNI(mycoFogVolumes)[b + 4].x, 0.0, 1.0);
        VAR(KF, s1) = t1 - t0;
        VAR(KF, s2) = t1 * t1 - t0 * t0;
        VAR(KF, s3) = t1 * t1 * t1 - t0 * t0 * t0;
        VAR(KF, integral) = s1 * (1.0 - f * c0) - f * (hb * s2 + a * s3 / 3.0);
        VAR(KF, od) = max(0.0, cd.w) * len * max(0.0, integral);
        tau = tau + od;
        col = col + cd.xyz * od;
      }
    }
  }
  if (tau <= 0.0) { return KV4(0.0, 0.0, 0.0, 0.0); }
  return KV4(col.x / tau, col.y / tau, col.z / tau, 1.0 - exp(-tau));
}
#endif
`);

/**
 * The fog code every fogged draw shares. `mycoAnalyticFog(p, eye)` is the analytic fog along a segment as light added
 * (rgb) and transmittance (a): height fog, then fog volumes nearer the eye, each compiled in only with its define, so a
 * colour `c` behind it shows as `c · a + rgb`. `mycoApplyHeightFog` returns the fogged colour; `mycoHeightFogFactor` how
 * much fog covers the pixel (both kinds), for additive draws that fade towards black.
 *
 * With `MYCO_VOLUMETRIC_FOG` (ADR 0675: transparent surfaces while volumetric fog is on) both read the camera's
 * integrated froxel atlas at the fragment instead (`mycoVolumetricSegment`): within the grid its value, beyond it the far
 * slice's composed with the analytic fog from the grid's end to the fragment. A camera without a grid this frame
 * (`mycoVolInfo.x` 0) falls back to the analytic fog.
 */
const FOG = shaderSource(
  AMOUNT,
  VOLUMES,
  /* KSL */ `
FN(KV4, mycoAnalyticFog, KV3 p, KV3 eye) {
  VAR(KV4, r) = KV4(0.0, 0.0, 0.0, 1.0);
#ifdef MYCO_HEIGHT_FOG
  VAR(KF, h) = mycoHeightFogAmount(p, eye);
  VAR(KV3, hc) = mycoHeightFogLit(p, eye);
  r = KV4(hc.x * h, hc.y * h, hc.z * h, 1.0 - h);
#endif
#ifdef MYCO_FOG_VOLUMES
  VAR(KV4, v) = mycoFogVolumesAt(p, eye);
  VAR(KF, keep) = 1.0 - v.w;
  r = KV4(r.x * keep + v.x * v.w, r.y * keep + v.y * v.w, r.z * keep + v.z * v.w, r.w * keep);
#endif
  return r;
}
#ifdef MYCO_VOLUMETRIC_FOG
`,
  FROXEL_LOOKUP,
  /* KSL */ `
FN(KV4, mycoVolumetricSegment, KV3 p, KV3 eye) {
  VAR(KV3, v) = mycoFroxelToView(p, UNI(mycoVolView)[0], UNI(mycoVolView)[1], UNI(mycoVolView)[2]);
  VAR(KV2, uv) = mycoFroxelUv(v, UNI(mycoVolProj), UNI(mycoVolProj2));
  if (v.z <= UNI(mycoVolInfo).w) { return mycoFroxelIntegrated(uv, v.z); }
  VAR(KV4, g) = mycoFroxelIntegrated(uv, UNI(mycoVolInfo).w);
  VAR(KV4, a) = mycoAnalyticFog(p, mycoFroxelEnd(p, eye, v.z));
  return KV4(g.x + g.w * a.x, g.y + g.w * a.y, g.z + g.w * a.z, g.w * a.w);
}
#endif
FN(KV4, mycoFogSegment, KV3 p, KV3 eye) {
#ifdef MYCO_VOLUMETRIC_FOG
  if (UNI(mycoVolInfo).x > 0.5) { return mycoVolumetricSegment(p, eye); }
#endif
  return mycoAnalyticFog(p, eye);
}
FN(KF, mycoHeightFogFactor, KV3 p, KV3 eye) {
  return 1.0 - mycoFogSegment(p, eye).w;
}
FN(KV3, mycoApplyHeightFog, KV3 c, KV3 p, KV3 eye) {
  VAR(KV4, s) = mycoFogSegment(p, eye);
  return c * s.w + s.xyz;
}
// An emissive draw's light seen through fog (ADR 0785 §6.8): attenuated, with no fog light of its own. c is the light
// after Babylon's distance fog mixed fogColor in at factor f (c = mix(fogColor, own, f); fogColor 0 and f 1 without it).
FN(KV3, mycoFogTransmitOnly, KV3 c, KV3 fogColor, KF f, KV3 p, KV3 eye) {
  VAR(KV3, own) = max(c - fogColor * (1.0 - f), KV3(0.0));
  return own * mycoFogSegment(p, eye).w;
}
`,
);

/** The volumetric lookup's vec4 uniforms after the analytic ones (`FROXEL_LOOKUP_UNIFORMS`; `mycoVolView` is three). */
const VOLUMETRIC_UBO = [
  { name: "mycoVolInfo", size: 4, type: "vec4" },
  { name: "mycoVolGrid", size: 4, type: "vec4" },
  { name: "mycoVolView", size: 4, type: "vec4", arraySize: 3 },
  { name: "mycoVolProj", size: 4, type: "vec4" },
  { name: "mycoVolProj2", size: 4, type: "vec4" },
  { name: "mycoVolAtlas", size: 4, type: "vec4" },
];

class HeightFogDefines extends MaterialDefines {
  MYCO_HEIGHT_FOG = false;
  MYCO_FOG_VOLUMES = false;
  MYCO_VOLUMETRIC_FOG = false;
  MYCO_FOG_TRANSMITTANCE_ONLY = false;
}

/** PBR materials whose light the fog only attenuates (`setFogTransmittanceOnly`). */
const transmittanceOnly = new WeakSet<Material>();

/**
 * @internal Make `material`'s fog a factor only (ADR 0785 §6.8, `mycoFogTransmittanceOnly`): its light is attenuated by
 * the distance fog, the height fog and the fog volumes (or, with volumetric fog, by the apply pass where its draw takes
 * part in it) and no fog colour is added, so an additive decal fades into fog like a lit sign and never brightens or
 * darkens it. For emissive draws over an already-fogged image; PBR materials only.
 */
export function setFogTransmittanceOnly(material: Material, on: boolean): void {
  if (transmittanceOnly.has(material) === on) return;
  if (on) transmittanceOnly.add(material);
  else transmittanceOnly.delete(material);
  material.markAsDirty(16); // Material.MiscDirtyFlag
}

/** The atlas sampler's declaration, in the plugin's code (its uniform buffer declares the uniforms, not the sampler). */
const ATLAS_WGSL = `#ifdef MYCO_VOLUMETRIC_FOG\nvar ${FROXEL_ATLAS}Sampler: sampler;\nvar ${FROXEL_ATLAS}: texture_2d<f32>;\n#endif\n`;
const ATLAS_GLSL = `#ifdef MYCO_VOLUMETRIC_FOG\nuniform sampler2D ${FROXEL_ATLAS};\n#endif\n`;

/** @internal Height fog, fog volumes and volumetric fog's lookup (ADR 0675) on one PBR or standard material. */
export class MycoHeightFogPlugin extends MycoMaterialPlugin {
  /** Standard materials fog `color` before Babylon's own fog; PBR ones `finalColor` at the end. */
  private readonly standard: boolean;

  override registerForExtraEvents = true;

  constructor(material: PBRMaterial | StandardMaterial) {
    super(material, "MycoHeightFog", 220, new HeightFogDefines());
    this.standard = material instanceof StandardMaterial;
    this.register();
  }

  override getClassName(): string {
    return "MycoHeightFogPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  /**
   * While volumetric fog is on (ADR 0675), opaque surfaces skip their own height fog and fog volumes (its apply pass fogs
   * them once, from the scene depth) and transparent ones read the froxel atlas; otherwise the analytic fog.
   */
  override prepareDefines(defines: HeightFogDefines, scene: Scene, mesh: AbstractMesh): void {
    const fogged = mesh.applyFog && !drawsGeometryOnly(scene);
    const volumetric = fogged && volumetricFogOn(scene);
    const skip = volumetric && drawTakesPart(mesh, this._material, "fogApply");
    defines.MYCO_HEIGHT_FOG = !skip && !!states.get(scene)?.on && fogged;
    defines.MYCO_FOG_VOLUMES = !skip && fogVolumesCompiled(scene) && fogged;
    defines.MYCO_VOLUMETRIC_FOG = volumetric && !skip;
    defines.MYCO_FOG_TRANSMITTANCE_ONLY = fogged && !this.standard && transmittanceOnly.has(this._material);
  }

  override fragmentTextures(defines: MaterialDefines): number {
    return (defines as unknown as Record<string, unknown>).MYCO_VOLUMETRIC_FOG ? 1 : 0;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string; arraySize?: number }[]; fragment: string } {
    return {
      ubo: [
        { name: "mycoHeightFog", size: 4, type: "vec4" },
        { name: "mycoHeightFogColor", size: 4, type: "vec4" },
        { name: "mycoHeightFogSun", size: 4, type: "vec4" },
        { name: "mycoHeightFogSunDir", size: 4, type: "vec4" },
        { name: "mycoFogVolumeInfo", size: 4, type: "vec4" },
        { name: "mycoFogVolumes", size: 4, type: "vec4", arraySize: FOG_VOLUME_MAX * FOG_VOLUME_VEC4S },
        ...VOLUMETRIC_UBO,
      ],
      fragment: "",
    };
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    const effect = subMesh?.effect;
    const s = states.get(scene);
    if (s?.on && compiledWith(effect, "MYCO_HEIGHT_FOG")) {
      ubo.updateFloat4("mycoHeightFog", s.density, s.base, s.falloff, 1);
      ubo.updateFloat4("mycoHeightFogColor", s.color[0], s.color[1], s.color[2], 1);
      ubo.updateFloat4("mycoHeightFogSun", s.sun![0], s.sun![1], s.sun![2], s.anisotropy!);
      ubo.updateFloat4("mycoHeightFogSunDir", s.sunDirection![0], s.sunDirection![1], s.sunDirection![2], 0);
    }
    const v = compiledWith(effect, "MYCO_FOG_VOLUMES") ? volumeStates.get(scene) : null;
    // The count every time, 0 too: the define stays on with no volumes (`fogVolumesCompiled`), and a stale count drew the last ones.
    ubo.updateFloat4("mycoFogVolumeInfo", v?.count ?? 0, 0, 0, 0);
    if (v && v.count > 0) ubo.updateFloatArray("mycoFogVolumes", v.data);
    // What the drawn effect was compiled with, not the current defines (`effectDefines.ts`): after volumetric fog turns
    // on or off (a tier switch) the previous effect draws until the new one compiles.
    if (compiledWith(effect, "MYCO_VOLUMETRIC_FOG")) {
      const d = volumetricView(scene, scene.activeCamera)?.data ?? VOLUMETRIC_OFF;
      ubo.updateFloat4("mycoVolInfo", d[0]!, d[1]!, d[2]!, d[3]!);
      ubo.updateFloat4("mycoVolGrid", d[4]!, d[5]!, d[6]!, d[7]!);
      ubo.updateFloatArray("mycoVolView", d.subarray(8, 20));
      ubo.updateFloat4("mycoVolProj", d[20]!, d[21]!, d[22]!, d[23]!);
      ubo.updateFloat4("mycoVolProj2", d[24]!, d[25]!, d[26]!, d[27]!);
      ubo.updateFloat4("mycoVolAtlas", d[28]!, d[29]!, d[30]!, d[31]!);
    }
  }

  /** The atlas at every draw (Babylon calls this only with `registerForExtraEvents`): the camera drawing's, or the placeholder. */
  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!compiledWith(subMesh.effect, "MYCO_VOLUMETRIC_FOG")) return;
    ubo.setTexture(FROXEL_ATLAS, volumetricView(scene, scene.activeCamera)?.texture ?? volumetricPlaceholder(scene));
  }

  override slotContribution(): SlotContribution {
    const definitions = (wgsl: boolean) => (wgsl ? ATLAS_WGSL : ATLAS_GLSL) + FOG.text(wgsl ? "wgsl" : "glsl", { declarations: "omit" });
    const on = "#if defined(MYCO_HEIGHT_FOG) || defined(MYCO_FOG_VOLUMES) || defined(MYCO_VOLUMETRIC_FOG)\n";
    const textures = [{ name: FROXEL_ATLAS, dim: "2d" as const }];
    if (this.standard) {
      // Standard materials fog `color` before Babylon's own fog.
      return {
        owner: this.name,
        textures,
        slots: [
          { slot: "fragment.definitions", wgsl: definitions(true), glsl: definitions(false) },
          {
            slot: "fragment.beforeFog",
            wgsl: `${on}color = vec4f(mycoApplyHeightFog(color.rgb, fragmentInputs.vPositionW, scene.vEyePosition.xyz), color.a);\n#endif\n`,
            glsl: `${on}color.rgb = mycoApplyHeightFog(color.rgb, vPositionW, vEyePosition.xyz);\n#endif\n`,
          },
        ],
      };
    }
    // Transmittance only (ADR 0785 §6.8): Babylon's distance fog (`fogFragment`, before this point, its factor `fog`) is
    // taken back to its factor, and the other fogs' transmittance multiplies.
    const beforeOutput = (wgsl: boolean) => {
      const position = wgsl ? "fragmentInputs.vPositionW, scene.vEyePosition.xyz" : "vPositionW, vEyePosition.xyz";
      const v4 = wgsl ? "vec4f" : "vec4";
      const transmit = (fogColor: string, f: string) => `finalColor = ${v4}(mycoFogTransmitOnly(finalColor.rgb, ${fogColor}, ${f}, ${position}), finalColor.a);\n`;
      return (
        "#ifdef MYCO_FOG_TRANSMITTANCE_ONLY\n#ifdef FOG\n" +
        transmit(wgsl ? "uniforms.vFogColor" : "vFogColor", "fog") +
        "#else\n" +
        transmit(wgsl ? "vec3f(0.0)" : "vec3(0.0)", "1.0") +
        "#endif\n#else\n" +
        `${on}finalColor = ${v4}(mycoApplyHeightFog(finalColor.rgb, ${position}), finalColor.a);\n#endif\n` +
        "#endif\n"
      );
    };
    return {
      owner: this.name,
      textures,
      slots: [
        { slot: "fragment.definitions", wgsl: definitions(true), glsl: definitions(false) },
        { slot: "fragment.beforeOutput", wgsl: beforeOutput(true), glsl: beforeOutput(false) },
      ],
    };
  }
}

// Every PBR material made after this module loads carries the plugin (dormant until a scene has height fog).
const registerHeightFog = (): void =>
  RegisterMaterialPlugin("MycoHeightFog", (material: Material) => (material instanceof PBRMaterial || material instanceof StandardMaterial ? new MycoHeightFogPlugin(material) : null));
registerHeightFog();
// Babylon drops every registered plugin when its last engine is disposed (a World closing, a preview, a
// test): register again after it does, or engines made later would have no height fog.
EngineStore.OnEnginesDisposedObservable.add(registerHeightFog);

// --- volumetric fog's lookup state (ADR 0675) -------------------------------------------------------------------

/** Floats in a camera's packed lookup uniforms: info, grid, three view rows, the two projection vec4s, the textures' sizes. */
export const VOLUMETRIC_VIEW_FLOATS = 32;

/** @internal A camera's volumetric lookup this frame: its integrated atlas and packed uniforms (`FROXEL_LOOKUP_UNIFORMS` in order). */
export interface VolumetricViewState {
  texture: ThinTexture;
  data: Float32Array;
}

/** No grid: the lookup falls back to analytic fog. */
const VOLUMETRIC_OFF = new Float32Array(VOLUMETRIC_VIEW_FLOATS);
VOLUMETRIC_OFF.set([0, 1, 0.1, 1, 1, 1, 1, 1]);
VOLUMETRIC_OFF.set([1, 1, 1, 1], 28);

const volumetricScenes = new WeakMap<Scene, { on: boolean; views: Map<Camera, VolumetricViewState>; placeholder: RawTexture | null }>();

function volumetricState(scene: Scene): { on: boolean; views: Map<Camera, VolumetricViewState>; placeholder: RawTexture | null } {
  let s = volumetricScenes.get(scene);
  if (!s) volumetricScenes.set(scene, (s = { on: false, views: new Map(), placeholder: null }));
  return s;
}

/**
 * @internal Whether volumetric fog runs for `scene` (the volumetric fog module, `volumetricFog.ts`, each frame). Turning
 * it on or off recompiles lit materials once, as height fog does: opaque surfaces then leave their fog to the apply
 * pass, transparent ones and custom shaders read the froxel atlas.
 */
export function setVolumetricFogOn(scene: Scene, on: boolean): void {
  const s = volumetricState(scene);
  if (s.on === on) return;
  s.on = on;
  if (!on) s.views.clear();
  scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
  for (const m of shaderUsers.get(scene) ?? []) syncDefines(m, scene);
}

/** Whether volumetric fog runs for the scene (ADR 0675). */
export function volumetricFogOn(scene: Scene): boolean {
  return !!volumetricScenes.get(scene)?.on;
}

/** @internal Set (or with null clear) a camera's lookup state for this frame (the volumetric fog module). */
export function setVolumetricView(scene: Scene, camera: Camera, view: VolumetricViewState | null): void {
  const s = volumetricState(scene);
  if (view) s.views.set(camera, view);
  else s.views.delete(camera);
}

function volumetricView(scene: Scene, camera: Camera | null): VolumetricViewState | null {
  return camera ? (volumetricScenes.get(scene)?.views.get(camera) ?? null) : null;
}

/**
 * The far end of `camera`'s froxel grid this frame, as a view depth (its lookup's `mycoVolInfo.w`), or 0 while it has
 * none (volumetric fog off, or a camera without the pass). What lies nearer is fogged by the grid: the apply pass fogs
 * the sky with the grid's far slice, so the sky's own height fog starts here (ADR 0779 M1 wave 3, `skySource.ts`).
 */
export function volumetricFogEnd(scene: Scene, camera: Camera | null): number {
  if (!volumetricFogOn(scene)) return 0;
  const d = volumetricView(scene, camera)?.data;
  return d && d[0]! > 0.5 ? d[3]! : 0;
}

/** A 1×1 atlas (no fog) bound where the camera drawing has no grid, so the declared sampler always has a texture. */
function volumetricPlaceholder(scene: Scene): RawTexture {
  const s = volumetricState(scene);
  if (!s.placeholder || s.placeholder.getScene() !== scene) {
    s.placeholder = RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 255]), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    s.placeholder.name = "myco.volumetricFog.placeholder";
  }
  return s.placeholder;
}

/**
 * @internal Bind the scene's analytic fog media to a froxel pass's effect (ADR 0675: the passes always compile height fog
 * and fog volumes in, so height fog that's off binds a zero density and no volumes a count of zero).
 */
export function bindFogMedia(effect: Effect, scene: Scene): void {
  const s = states.get(scene);
  if (s?.on) effect.setFloat4("mycoHeightFog", s.density, s.base, s.falloff, 1);
  else effect.setFloat4("mycoHeightFog", 0, 0, 1, 1);
  effect.setFloat4("mycoHeightFogColor", s?.color[0] ?? 1, s?.color[1] ?? 1, s?.color[2] ?? 1, 1);
  effect.setFloat4("mycoHeightFogSun", s?.sun?.[0] ?? 0, s?.sun?.[1] ?? 0, s?.sun?.[2] ?? 0, s?.anisotropy ?? 0);
  effect.setFloat4("mycoHeightFogSunDir", s?.sunDirection?.[0] ?? 0, s?.sunDirection?.[1] ?? 1, s?.sunDirection?.[2] ?? 0, 0);
  const v = volumeStates.get(scene);
  effect.setFloat4("mycoFogVolumeInfo", v?.count ?? 0, 0, 0, 0);
  if (v && v.count > 0) effect.setFloatArray4("mycoFogVolumes", v.data);
}

/** The analytic fog's uniforms, which a froxel pass binds with `bindFogMedia`. */
export const FOG_MEDIA_UNIFORMS: readonly string[] = Object.freeze(["mycoHeightFog", "mycoHeightFogColor", "mycoHeightFogSun", "mycoHeightFogSunDir", "mycoFogVolumeInfo", "mycoFogVolumes"]);

/**
 * @internal The fog code as a shader source (ADR 0250), for the froxel passes (ADR 0675): the density functions
 * (`mycoHeightFogDensity`, `mycoFogVolumeDensityAt`) and `mycoAnalyticFog` (the beyond-range term). Compile it with
 * `MYCO_HEIGHT_FOG` and `MYCO_FOG_VOLUMES` defined and bind with `bindFogMedia`.
 */
export function fogMediaShader(): ShaderSource {
  return FOG;
}

// --- the hook for custom shaders (ADR 0126) -----------------------------------------------------------------

/** ShaderMaterials using height fog, per scene, so turning it (or the fog volumes) on or off recompiles them. */
const shaderUsers = new WeakMap<Scene, Set<ShaderMaterial>>();
const HEIGHT_DEFINE = "#define MYCO_HEIGHT_FOG";
const VOLUMES_DEFINE = "#define MYCO_FOG_VOLUMES";
const VOLUMETRIC_DEFINE = "#define MYCO_VOLUMETRIC_FOG";
/** The three, in the order a ShaderMaterial lists them. */
const FOG_DEFINES = [HEIGHT_DEFINE, VOLUMES_DEFINE, VOLUMETRIC_DEFINE];

/** Add or remove `define` from a ShaderMaterial's defines; whether it changed. */
function setDefine(defines: string[], define: string, on: boolean): boolean {
  const i = defines.indexOf(define);
  if (on && i < 0) defines.push(define);
  else if (!on && i >= 0) defines.splice(i, 1);
  else return false;
  return true;
}

/**
 * Custom shaders are the transparent kind (kernel particle draws): with volumetric fog on they read the froxel atlas, so
 * the atlas's sampler joins the material's samplers while the define is on.
 */
function syncDefines(m: ShaderMaterial, scene: Scene): void {
  const defines = m.options.defines;
  // ADR 0675: while volumetric fog runs, an opaque draw (the render pass's opaque queue) is fogged by the apply pass, so
  // it compiles no fog of its own; a transparent one reads the grid.
  const on = volumetricFogOn(scene);
  const skip = on && materialTakesPart(m, "fogApply");
  // In one order whatever order they came on in: the defines are part of the shader's cache key, so another order is
  // another compile, and a variant the warm-up made (ADR 0080) wasn't found when a fog effect first drew in play.
  const want = FOG_DEFINES.filter((d) => (d === HEIGHT_DEFINE ? heightFogOn(scene) : d === VOLUMES_DEFINE ? fogVolumesCompiled(scene) : on) && !skip);
  const have = defines.filter((d) => FOG_DEFINES.includes(d));
  if (have.length === want.length && have.every((d, i) => d === want[i])) return;
  for (let i = defines.length - 1; i >= 0; i--) if (FOG_DEFINES.includes(defines[i]!)) defines.splice(i, 1);
  defines.push(...want);
  setDefine(m.options.samplers, FROXEL_ATLAS, want.includes(VOLUMETRIC_DEFINE));
  m.markDirty(true);
}

/**
 * Fog code for a custom shader's fragment stage, as a shader source (ADR 0250). Declare its text
 * (`source.text(dialect)`) at the top level (it declares its uniforms, the `uniforms` returned, the volumetric atlas
 * sampler, and `mycoApplyHeightFog`) and call `mycoApplyHeightFog(color.rgb, worldPos, eye)` (returns the fogged rgb),
 * or read the amount with `mycoHeightFogFactor(worldPos, eye)` (additive draws fade towards black instead
 * of the fog colour). Both include the scene's fog volumes (ADR 0672), and read the camera's volumetric fog while it is
 * on (ADR 0675). Without the scene's height fog, volumes and volumetric fog the defines are off and the function returns
 * its colour. Pair with `useHeightFog`, which adds the atlas's sampler (`samplers`) to the material while it's needed.
 */
export function heightFogShader(): { source: ShaderSource; uniforms: string[]; samplers: string[] } {
  return { source: FOG, uniforms: [...FOG_MEDIA_UNIFORMS, ...FROXEL_LOOKUP_UNIFORMS], samplers: [FROXEL_ATLAS] };
}

/**
 * Keep a ShaderMaterial (whose fragment uses `heightFogShader` and lists its uniforms) in step with
 * the scene's height fog, fog volumes and volumetric fog: the defines (and the atlas sampler) follow the scene, the
 * uniforms are set each time it binds. Returns a function that stops (also done when the material is disposed).
 */
export function useHeightFog(material: ShaderMaterial, scene: Scene): () => void {
  let set = shaderUsers.get(scene);
  if (!set) shaderUsers.set(scene, (set = new Set()));
  set.add(material);
  syncDefines(material, scene);
  const bound = material.onBindObservable.add(() => {
    const effect = material.getEffect();
    if (!effect) return;
    const s = states.get(scene);
    if (s?.on) {
      effect.setFloat4("mycoHeightFog", s.density, s.base, s.falloff, 1);
      effect.setFloat4("mycoHeightFogColor", s.color[0], s.color[1], s.color[2], 1);
      effect.setFloat4("mycoHeightFogSun", s.sun![0], s.sun![1], s.sun![2], s.anisotropy!);
      effect.setFloat4("mycoHeightFogSunDir", s.sunDirection![0], s.sunDirection![1], s.sunDirection![2], 0);
    }
    const v = volumeStates.get(scene);
    effect.setFloat4("mycoFogVolumeInfo", v?.count ?? 0, 0, 0, 0); // 0 too (see bindForSubMesh)
    if (v && v.count > 0) effect.setFloatArray4("mycoFogVolumes", v.data);
    if (compiledWith(effect, "MYCO_VOLUMETRIC_FOG")) {
      const view = volumetricView(scene, scene.activeCamera);
      const d = view?.data ?? VOLUMETRIC_OFF;
      effect.setFloat4("mycoVolInfo", d[0]!, d[1]!, d[2]!, d[3]!);
      effect.setFloat4("mycoVolGrid", d[4]!, d[5]!, d[6]!, d[7]!);
      effect.setFloatArray4("mycoVolView", d.subarray(8, 20));
      effect.setFloat4("mycoVolProj", d[20]!, d[21]!, d[22]!, d[23]!);
      effect.setFloat4("mycoVolProj2", d[24]!, d[25]!, d[26]!, d[27]!);
      effect.setFloat4("mycoVolAtlas", d[28]!, d[29]!, d[30]!, d[31]!);
      effect.setTexture(FROXEL_ATLAS, view?.texture ?? volumetricPlaceholder(scene));
    }
  });
  const stop = (): void => {
    set!.delete(material);
    material.onBindObservable.remove(bound);
  };
  material.onDisposeObservable.addOnce(stop);
  return stop;
}
