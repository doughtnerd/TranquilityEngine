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
 * The fog maths is written once in KSL (ADR 0250) and compiled to WGSL and GLSL for both.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { EngineStore } from "@babylonjs/core/Engines/engineStore.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { RegisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { FOG_VOLUME_MAX } from "../fogVolumes";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** A scene's height fog: off, or its values (colour linear). */
export interface HeightFogState {
  on: boolean;
  density: number;
  base: number;
  falloff: number;
  color: [number, number, number];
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
 * volumes in or out; otherwise only uniforms change.
 */
export function setFogVolumes(scene: Scene, volumes: readonly FogVolumeState[]): void {
  let s = volumeStates.get(scene);
  if (!s) volumeStates.set(scene, (s = { count: 0, data: new Float32Array(FOG_VOLUME_MAX * FOG_VOLUME_VEC4S * 4) }));
  const was = s.count > 0;
  const n = Math.min(FOG_VOLUME_MAX, volumes.length);
  const d = s.data;
  d.fill(0);
  for (let i = 0; i < n; i++) {
    const v = volumes[i]!, o = i * FOG_VOLUME_VEC4S * 4;
    for (let k = 0; k < 12; k++) d[o + k] = v.rows[k]!;
    d[o + 12] = v.color[0];
    d[o + 13] = v.color[1];
    d[o + 14] = v.color[2];
    d[o + 15] = Math.max(0, v.density);
    d[o + 16] = Math.min(1, Math.max(0, v.falloff));
  }
  s.count = n;
  if (was !== n > 0) {
    scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
    for (const m of shaderUsers.get(scene) ?? []) syncDefines(m, scene);
  }
}

/** Whether the scene has fog volumes (draws compile them in only then). */
export function fogVolumesOn(scene: Scene): boolean {
  return (volumeStates.get(scene)?.count ?? 0) > 0;
}

/**
 * @internal Set a scene's height fog (the renderer's `syncFog`). Turning it on or off marks the scene's
 * materials dirty so they compile it in or out; changing values only updates uniforms.
 */
export function setHeightFog(scene: Scene, next: HeightFogState): void {
  let s = states.get(scene);
  if (!s) states.set(scene, (s = { on: false, density: 0, base: 0, falloff: 0, color: [1, 1, 1] }));
  const toggled = s.on !== next.on;
  s.on = next.on;
  s.density = next.density;
  s.base = next.base;
  s.falloff = next.falloff;
  s.color[0] = next.color[0];
  s.color[1] = next.color[1];
  s.color[2] = next.color[2];
  if (toggled) {
    scene.markAllMaterialsAsDirty(16); // Material.MiscDirtyFlag
    for (const m of shaderUsers.get(scene) ?? []) syncDefines(m, scene);
  }
}

/** Whether the scene has height fog on (custom draws compile it in only then). */
export function heightFogOn(scene: Scene): boolean {
  return !!states.get(scene)?.on;
}

/** The fog amount along the ray from `eye` to `p`, compiled in only with the define. */
const AMOUNT = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoHeightFog);
UNIFORM(KV4, mycoHeightFogColor);
#ifdef MYCO_HEIGHT_FOG
FN(KF, mycoHeightFogAmount, KV3 p, KV3 eye) {
  VAR(KF, f) = max(1e-4, UNI(mycoHeightFog).z);
  VAR(KF, dy) = p.y - eye.y;
  VAR(KF, fd) = f * dy;
  VAR(KF, k) = 1.0;
  if (abs(fd) > 1e-4) { k = (1.0 - exp(-fd)) / fd; }
  VAR(KF, integral) = max(0.0, UNI(mycoHeightFog).x) * exp(-f * (eye.y - UNI(mycoHeightFog).y)) * distance(p, eye) * k;
  return clamp(1.0 - exp(-integral), 0.0, 1.0);
}
#endif
`);

/**
 * Fog volumes (ADR 0672) along the ray from `eye` to `p`: their colour (weighted by optical depth) in
 * xyz and their amount `1 − e^(−opticalDepth)` in w. Each volume is `FOG_VOLUME_VEC4S` vec4s of
 * `mycoFogVolumes`: the world-to-unit-sphere matrix's three rows, (colour, density), (falloff, 0, 0, 0);
 * `mycoFogVolumeInfo.x` is how many there are. In unit-sphere space the ray is `e + t·d` (t from 0 at the
 * eye to 1 at the pixel), so `r² = |e|² + 2t(e·d) + t²|d|²` and the density `density · (1 − falloff · r²)`
 * integrates over the segment inside the sphere `[t0, t1]` in closed form (a cubic); times the ray's
 * world length, since t measures it.
 */
const VOLUMES = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoFogVolumeInfo);
UNIFORM(KV4[${FOG_VOLUME_MAX * FOG_VOLUME_VEC4S}], mycoFogVolumes);
#ifdef MYCO_FOG_VOLUMES
FN(KV4, mycoFogVolumesAt, KV3 p, KV3 eye) {
  VAR(KF, len) = distance(p, eye);
  VAR(KF, tau) = 0.0;
  VAR(KV3, col) = KV3(0.0, 0.0, 0.0);
  VAR(KI, n) = KI(UNI(mycoFogVolumeInfo).x + 0.5);
  for (VAR(KI, i) = 0; i < ${FOG_VOLUME_MAX}; i++) {
    if (i >= n) { break; }
    VAR(KI, b) = i * ${FOG_VOLUME_VEC4S};
    VAR(KV4, r0) = UNI(mycoFogVolumes)[b];
    VAR(KV4, r1) = UNI(mycoFogVolumes)[b + 1];
    VAR(KV4, r2) = UNI(mycoFogVolumes)[b + 2];
    VAR(KV3, e) = KV3(dot(r0.xyz, eye) + r0.w, dot(r1.xyz, eye) + r1.w, dot(r2.xyz, eye) + r2.w);
    VAR(KV3, q) = KV3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
    VAR(KV3, d) = q - e;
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
 * The fog code every fogged draw shares: height fog then fog volumes, each compiled in only with its
 * define. `mycoApplyHeightFog` returns the fogged colour; `mycoHeightFogFactor` how much fog covers the
 * pixel (both kinds), for additive draws that fade towards black.
 */
const FOG = shaderSource(
  AMOUNT,
  VOLUMES,
  /* KSL */ `
FN(KF, mycoHeightFogFactor, KV3 p, KV3 eye) {
  VAR(KF, clear) = 1.0;
#ifdef MYCO_HEIGHT_FOG
  clear = clear * (1.0 - mycoHeightFogAmount(p, eye));
#endif
#ifdef MYCO_FOG_VOLUMES
  clear = clear * (1.0 - mycoFogVolumesAt(p, eye).w);
#endif
  return 1.0 - clear;
}
FN(KV3, mycoApplyHeightFog, KV3 c, KV3 p, KV3 eye) {
  VAR(KV3, r) = c;
#ifdef MYCO_HEIGHT_FOG
  r = mix(r, UNI(mycoHeightFogColor).xyz, mycoHeightFogAmount(p, eye));
#endif
#ifdef MYCO_FOG_VOLUMES
  VAR(KV4, v) = mycoFogVolumesAt(p, eye);
  r = mix(r, v.xyz, v.w);
#endif
  return r;
}
`,
);

class HeightFogDefines extends MaterialDefines {
  MYCO_HEIGHT_FOG = false;
  MYCO_FOG_VOLUMES = false;
}

/** @internal Height fog and fog volumes on one PBR or standard material. */
export class MycoHeightFogPlugin extends MycoMaterialPlugin {
  /** Standard materials fog `color` before Babylon's own fog; PBR ones `finalColor` at the end. */
  private readonly standard: boolean;

  constructor(material: PBRMaterial | StandardMaterial) {
    super(material, "MycoHeightFog", 220, new HeightFogDefines());
    this.standard = material instanceof StandardMaterial;
    this.register();
  }

  override getClassName(): string {
    return "MycoHeightFogPlugin";
  }

  override prepareDefines(defines: HeightFogDefines, scene: Scene, mesh: AbstractMesh): void {
    defines.MYCO_HEIGHT_FOG = !!states.get(scene)?.on && mesh.applyFog;
    defines.MYCO_FOG_VOLUMES = fogVolumesOn(scene) && mesh.applyFog;
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string; arraySize?: number }[]; fragment: string } {
    return {
      ubo: [
        { name: "mycoHeightFog", size: 4, type: "vec4" },
        { name: "mycoHeightFogColor", size: 4, type: "vec4" },
        { name: "mycoFogVolumeInfo", size: 4, type: "vec4" },
        { name: "mycoFogVolumes", size: 4, type: "vec4", arraySize: FOG_VOLUME_MAX * FOG_VOLUME_VEC4S },
      ],
      fragment: "",
    };
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = states.get(scene);
    if (s?.on) {
      ubo.updateFloat4("mycoHeightFog", s.density, s.base, s.falloff, 1);
      ubo.updateFloat4("mycoHeightFogColor", s.color[0], s.color[1], s.color[2], 1);
    }
    const v = volumeStates.get(scene);
    if (v && v.count > 0) {
      ubo.updateFloat4("mycoFogVolumeInfo", v.count, 0, 0, 0);
      ubo.updateFloatArray("mycoFogVolumes", v.data);
    }
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    const definitions = FOG.text(wgsl ? "wgsl" : "glsl", { declarations: "omit" });
    const on = "#if defined(MYCO_HEIGHT_FOG) || defined(MYCO_FOG_VOLUMES)\n";
    if (this.standard) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: definitions,
        CUSTOM_FRAGMENT_BEFORE_FOG: wgsl
          ? `${on}color = vec4f(mycoApplyHeightFog(color.rgb, fragmentInputs.vPositionW, scene.vEyePosition.xyz), color.a);\n#endif\n`
          : `${on}color.rgb = mycoApplyHeightFog(color.rgb, vPositionW, vEyePosition.xyz);\n#endif\n`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: definitions,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: wgsl
        ? `${on}finalColor = vec4f(mycoApplyHeightFog(finalColor.rgb, fragmentInputs.vPositionW, scene.vEyePosition.xyz), finalColor.a);\n#endif\n`
        : `${on}finalColor = vec4(mycoApplyHeightFog(finalColor.rgb, vPositionW, vEyePosition.xyz), finalColor.a);\n#endif\n`,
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

// --- the hook for custom shaders (ADR 0126) -----------------------------------------------------------------

/** ShaderMaterials using height fog, per scene, so turning it (or the fog volumes) on or off recompiles them. */
const shaderUsers = new WeakMap<Scene, Set<ShaderMaterial>>();
const HEIGHT_DEFINE = "#define MYCO_HEIGHT_FOG";
const VOLUMES_DEFINE = "#define MYCO_FOG_VOLUMES";

/** Add or remove `define` from a ShaderMaterial's defines; whether it changed. */
function setDefine(defines: string[], define: string, on: boolean): boolean {
  const i = defines.indexOf(define);
  if (on && i < 0) defines.push(define);
  else if (!on && i >= 0) defines.splice(i, 1);
  else return false;
  return true;
}

function syncDefines(m: ShaderMaterial, scene: Scene): void {
  const defines = m.options.defines;
  const height = setDefine(defines, HEIGHT_DEFINE, heightFogOn(scene));
  const volumes = setDefine(defines, VOLUMES_DEFINE, fogVolumesOn(scene));
  if (height || volumes) m.markDirty(true);
}

/**
 * Fog code for a custom shader's fragment stage, as a shader source (ADR 0250). Declare its text
 * (`source.text(dialect)`) at the top level (it declares its uniforms, the `uniforms` returned, and
 * `mycoApplyHeightFog`) and call `mycoApplyHeightFog(color.rgb, worldPos, eye)` (returns the fogged rgb),
 * or read the amount with `mycoHeightFogFactor(worldPos, eye)` (additive draws fade towards black instead
 * of the fog colour). Both include the scene's fog volumes (ADR 0672). Without the scene's height fog and
 * volumes the defines are off and the function returns its colour. Pair with `useHeightFog`.
 */
export function heightFogShader(): { source: ShaderSource; uniforms: string[] } {
  return { source: FOG, uniforms: ["mycoHeightFog", "mycoHeightFogColor", "mycoFogVolumeInfo", "mycoFogVolumes"] };
}

/**
 * Keep a ShaderMaterial (whose fragment uses `heightFogShader` and lists its uniforms) in step with
 * the scene's height fog and fog volumes: the defines follow the scene, the uniforms are set each time
 * it binds. Returns a function that stops (also done when the material is disposed).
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
    }
    const v = volumeStates.get(scene);
    if (v && v.count > 0) {
      effect.setFloat4("mycoFogVolumeInfo", v.count, 0, 0, 0);
      effect.setFloatArray4("mycoFogVolumes", v.data);
    }
  });
  const stop = (): void => {
    set!.delete(material);
    material.onBindObservable.remove(bound);
  };
  material.onDisposeObservable.addOnce(stop);
  return stop;
}
