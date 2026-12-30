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
 * compile `MYCO_VOLUMETRIC_FOG`, which reads the camera's integrated froxel atlas (`fog/froxelLookup.ts`) instead of the
 * analytic fog, analytic only beyond the grid.
 *
 * The fog maths is written once in KSL (ADR 0250), in `render/fog/analyticFog.ts`, and compiled to WGSL and GLSL for both.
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
import { FOG_MEDIA_UNIFORMS, FOG_VOLUME_VEC4S, fogMediaShader } from "../fog/analyticFog";
import { FROXEL_ATLAS, FROXEL_LOOKUP_UNIFORMS, VOLUMETRIC_OFF, VOLUMETRIC_VIEW_FLOATS } from "../fog/froxelLookup";
import type { SlotContribution } from "../feature/slots";
import type { ShaderSource } from "../shaderSource/shaderSource";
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
    const definitions = (wgsl: boolean) => (wgsl ? ATLAS_WGSL : ATLAS_GLSL) + fogMediaShader().text(wgsl ? "wgsl" : "glsl", { declarations: "omit" });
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

/** @internal A camera's volumetric lookup this frame: its integrated atlas and packed uniforms (`FROXEL_LOOKUP_UNIFORMS` in order). */
export interface VolumetricViewState {
  texture: ThinTexture;
  data: Float32Array;
}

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
  return { source: fogMediaShader(), uniforms: [...FOG_MEDIA_UNIFORMS, ...FROXEL_LOOKUP_UNIFORMS], samplers: [FROXEL_ATLAS] };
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
