/**
 * Baked lightmaps in Babylon's PBR materials (ADR 0690 §7): `MycoLightmapPlugin` replaces a lightmapped mesh's diffuse
 * ambient light (the environment's irradiance, and the light probe volumes' that `probeVolumePlugin.ts` puts there) with
 * its lightmap, sampled at UV2 moved into its atlas by a per-instance scale-offset. Specular (reflection probes, SSR)
 * is untouched, and so are real-time lights.
 *
 * - **Where it goes:** the `irradiance` point (`pbrInjection.ts`, ADR 0222), just after `finalIrradiance` takes the
 *   environment's irradiance, so energy conservation, albedo and ambient occlusion scale it as they scale the
 *   environment's. The probe volumes' code there compiles out on lightmapped meshes (`!defined(MYCO_LIGHTMAP)`), so
 *   the two never both run and the order Babylon puts them in doesn't matter. Babylon only reaches the point with an
 *   environment (`REFLECTION`): the engine's scenes always have one (the studio default or the World's).
 * - **On which materials:** PBR ones (built-in lit and physical, lit graphs), given the plugin the first time a
 *   lightmapped batch draws them (`markLightmapSource`), each part of a multi-material.
 * - **Its defines, per mesh:** `MYCO_LIGHTMAP` for lightmapped batch sources that have UV2 (`markLightmapSource`;
 *   Babylon then binds `uv2`: the plugin asks for UVs, `_needUVs`), `MYCO_LIGHTMAP_DIR` when the atlas is directional.
 *   So one material compiles a lightmapped variant only for lightmapped meshes.
 * - **What it reads:** `mycoLightmapST` per instance (`[sx, sy, ox, oy]`): an `InstancedMesh`'s instanced buffer (auto
 *   batches), a thin-instance buffer (thin batches) or the mesh's own instanced buffer value (a mesh drawn alone,
 *   which Babylon then draws as one instance). The atlas textures are bound per mesh at every draw
 *   (`hardBindForSubMesh`), since meshes of one material and one effect sample different atlases.
 * - **Terrain** (ADR 0808, `markTerrainLightmapSource`): a terrain's patch meshes draw with the terrain plugin's
 *   heightmap UV (`vMycoTerrain.xy`, `terrain/terrainMaterial.ts`) as their lightmap UV, with no UV2, and their one
 *   scale-offset in the uniform `mycoLightmapTerrainST` (`MYCO_LIGHTMAP_TERRAIN`): every patch of a terrain shares it.
 * - **Decoding:** RGBD with Babylon's approximate gamma (`render/lightmaps/rgbd.ts` writes it), the direction as
 *   `render/lightmaps/directional.ts` encodes it, both sampled at level 0 (lightmaps have no mips).
 *
 * Not public API (ADR 0010).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Vector4 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.registerInstancedBuffer
import "./instancedBufferGuard"; // its per-pass WebGPU buffers follow the array when it grows
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstanceSetBuffer
import type { Scene } from "@babylonjs/core/scene.js";
import type { LightmapAtlas } from "../lightmaps/worldLightmaps";
import { drawsGeometryOnly } from "./geometryOnly";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { compiledWith } from "./effectDefines";
import { pbrInjections } from "./pbrInjection";
import { RegisterClass } from "@babylonjs/core/Misc/typeStore.js";

/** The per-instance attribute (and instanced-buffer kind) holding each instance's `[sx, sy, ox, oy]`. */
export const LIGHTMAP_ST_ATTRIBUTE = "mycoLightmapST";
/** The plugin's name on a material. */
const PLUGIN_NAME = "MycoLightmap";
/** After the probe volumes (205); before the probe blend (210) and the crossfade (220). Order at the point doesn't matter (see above). */
const PRIORITY = 206;
const LIGHT_SAMPLER = "mycoLightmap";
const DIR_SAMPLER = "mycoLightmapDir";

/** Lightmapped batch sources and the atlas each samples. */
const sources = new WeakMap<AbstractMesh, LightmapAtlas>();
/** Terrain patch meshes among them, and their scale-offset (ADR 0808). */
const terrainSources = new WeakMap<AbstractMesh, Float32Array>();
/**
 * Their materials: only these declare the terrain's scale-offset uniform. A uniform more in every PBR material's
 * buffer broke cluster draws (ADR 0781), which then drew without their albedo.
 */
const terrainMaterials = new WeakSet<Material>();
const TERRAIN_ST = "mycoLightmapTerrainST";
const NO_TERRAIN_ST = new Float32Array([1, 1, 0, 0]);

/** Atlases the warm-up draws with (ADR 0080): placeholder textures, flat or directional. */
export const WARM_LIGHTMAP_ATLASES: { readonly flat: LightmapAtlas; readonly directional: LightmapAtlas } = {
  flat: { scene: "", index: 0, width: 1, height: 1, lightUrl: "", directionUrl: null, filtering: "bilinear", scale: 1, generation: -1 },
  directional: { scene: "", index: 0, width: 1, height: 1, lightUrl: "", directionUrl: "", filtering: "bilinear", scale: 1, generation: -1 },
};

const warmScaled = new Map<string, LightmapAtlas>();

/** The warm-up's placeholder atlas for `variant` at RGBD scale `scale` (ADR 0080: the scale is part of the shader variant). */
export function warmLightmapAtlas(variant: "flat" | "directional", scale = 1): LightmapAtlas {
  if (scale === 1) return WARM_LIGHTMAP_ATLASES[variant];
  const key = `${variant}|${scale}`;
  let atlas = warmScaled.get(key);
  if (!atlas) warmScaled.set(key, (atlas = { ...WARM_LIGHTMAP_ATLASES[variant], scale }));
  return atlas;
}

class LightmapDefines extends MaterialDefines {
  MYCO_LIGHTMAP = false;
  MYCO_LIGHTMAP_DIR = false;
  MYCO_LIGHTMAP_TERRAIN = false;
  /** The atlas's RGBD `scale` (a power of two), a define like the direction flag, so it's per mesh with no uniform; false (not written) without a lightmap. */
  MYCO_LIGHTMAP_SCALE: number | false = false;
}

const GLSL_VERTEX_DEFINITIONS = `
#ifdef MYCO_LIGHTMAP
#ifndef MYCO_LIGHTMAP_TERRAIN
attribute vec4 ${LIGHTMAP_ST_ATTRIBUTE};
#endif
varying vec2 vMycoLightmapUV;
#endif
`;
const GLSL_VERTEX_END = `
#if defined(MYCO_LIGHTMAP) && defined(MYCO_LIGHTMAP_TERRAIN)
vMycoLightmapUV = vMycoTerrain.xy * ${TERRAIN_ST}.xy + ${TERRAIN_ST}.zw;
#elif defined(MYCO_LIGHTMAP)
vMycoLightmapUV = uv2Updated * ${LIGHTMAP_ST_ATTRIBUTE}.xy + ${LIGHTMAP_ST_ATTRIBUTE}.zw;
#endif
`;
const WGSL_VERTEX_DEFINITIONS = `
#ifdef MYCO_LIGHTMAP
#ifndef MYCO_LIGHTMAP_TERRAIN
attribute ${LIGHTMAP_ST_ATTRIBUTE}: vec4f;
#endif
varying vMycoLightmapUV: vec2f;
#endif
`;
const WGSL_VERTEX_END = `
#if defined(MYCO_LIGHTMAP) && defined(MYCO_LIGHTMAP_TERRAIN)
vertexOutputs.vMycoLightmapUV = vertexOutputs.vMycoTerrain.xy * uniforms.${TERRAIN_ST}.xy + uniforms.${TERRAIN_ST}.zw;
#elif defined(MYCO_LIGHTMAP)
vertexOutputs.vMycoLightmapUV = uv2Updated * vertexInputs.${LIGHTMAP_ST_ATTRIBUTE}.xy + vertexInputs.${LIGHTMAP_ST_ATTRIBUTE}.zw;
#endif
`;

const GLSL_FRAGMENT_DEFINITIONS = `
#ifdef MYCO_LIGHTMAP
varying vec2 vMycoLightmapUV;
uniform sampler2D ${LIGHT_SAMPLER};
#ifdef MYCO_LIGHTMAP_DIR
uniform sampler2D ${DIR_SAMPLER};
#endif
vec3 mycoLightmapIrradiance(vec2 uv, vec3 n) {
  vec4 rgbd = textureLod(${LIGHT_SAMPLER}, uv, 0.0);
  vec3 e = pow(rgbd.rgb, vec3(2.2)) / max(rgbd.a, 1.0 / 255.0) * float(MYCO_LIGHTMAP_SCALE);
#ifdef MYCO_LIGHTMAP_DIR
  vec4 d = textureLod(${DIR_SAMPLER}, uv, 0.0);
  e *= (dot(n, d.xyz * 2.0 - 1.0) * 0.5 + 0.5) / max(d.w, 1e-4);
#endif
  return e;
}
#endif
`;
const WGSL_FRAGMENT_DEFINITIONS = `
#ifdef MYCO_LIGHTMAP
varying vMycoLightmapUV: vec2f;
var ${LIGHT_SAMPLER}Sampler: sampler;
var ${LIGHT_SAMPLER}: texture_2d<f32>;
#ifdef MYCO_LIGHTMAP_DIR
var ${DIR_SAMPLER}Sampler: sampler;
var ${DIR_SAMPLER}: texture_2d<f32>;
#endif
fn mycoLightmapIrradiance(uv: vec2f, n: vec3f) -> vec3f {
  let rgbd = textureSampleLevel(${LIGHT_SAMPLER}, ${LIGHT_SAMPLER}Sampler, uv, 0.0);
  var e = pow(rgbd.rgb, vec3f(2.2)) / max(rgbd.a, 1.0 / 255.0) * f32(MYCO_LIGHTMAP_SCALE);
#ifdef MYCO_LIGHTMAP_DIR
  let d = textureSampleLevel(${DIR_SAMPLER}, ${DIR_SAMPLER}Sampler, uv, 0.0);
  e *= (dot(n, d.xyz * 2.0 - 1.0) * 0.5 + 0.5) / max(d.w, 1e-4);
#endif
  return e;
}
#endif
`;
const APPLY_GLSL = "#ifdef MYCO_LIGHTMAP\nfinalIrradiance = mycoLightmapIrradiance(vMycoLightmapUV, normalW);\n#endif";
const APPLY_WGSL = "#ifdef MYCO_LIGHTMAP\nfinalIrradiance = mycoLightmapIrradiance(fragmentInputs.vMycoLightmapUV, normalW);\n#endif";

/** One atlas's textures in one scene. */
interface AtlasTextures {
  readonly light: Texture | RawTexture;
  readonly direction: Texture | RawTexture | null;
}

const textures = new WeakMap<Scene, Map<LightmapAtlas, AtlasTextures>>();

/** A texture for a lightmap URL ("" is a 1 × 1 placeholder: black RGBD, or a flat direction). */
function makeTexture(scene: Scene, url: string, atlas: LightmapAtlas, direction: boolean): Texture | RawTexture {
  const sampling = atlas.filtering === "point" ? Constants.TEXTURE_NEAREST_SAMPLINGMODE : Constants.TEXTURE_BILINEAR_SAMPLINGMODE;
  const t = url
    ? new Texture(url, scene, { noMipmap: true, invertY: false, samplingMode: sampling })
    : RawTexture.CreateRGBATexture(direction ? new Uint8Array([128, 128, 128, 128]) : new Uint8Array([0, 0, 0, 255]), 1, 1, scene, false, false, sampling);
  t.name = `lightmap:${atlas.scene}:${direction ? "dir" : "light"}-${atlas.index}`;
  t.wrapU = t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  t.gammaSpace = false;
  return t;
}

/** @internal The textures of `atlas` in `scene`, made on first use. */
export function lightmapTextures(scene: Scene, atlas: LightmapAtlas): AtlasTextures {
  let perScene = textures.get(scene);
  if (!perScene) textures.set(scene, (perScene = new Map()));
  let t = perScene.get(atlas);
  if (!t) {
    t = { light: makeTexture(scene, atlas.lightUrl, atlas, false), direction: atlas.directionUrl === null ? null : makeTexture(scene, atlas.directionUrl, atlas, true) };
    perScene.set(atlas, t);
  }
  return t;
}

/** @internal Dispose the scene's atlas textures read before asset generation `generation` (a newer bake replaced them). */
export function releaseLightmapTextures(scene: Scene, generation: number): void {
  const perScene = textures.get(scene);
  if (!perScene) return;
  for (const [atlas, t] of perScene) {
    if (atlas.generation < 0 || atlas.generation >= generation) continue;
    t.light.dispose();
    t.direction?.dispose();
    perScene.delete(atlas);
  }
}

/** @internal The lightmap plugin (ADR 0690 §7). */
export class MycoLightmapPlugin extends MycoMaterialPlugin {
  /** Babylon calls `hardBindForSubMesh` (the atlas, at every draw) only on plugins that ask for its extra events. */
  override registerForExtraEvents = true;

  constructor(material: PBRBaseMaterial) {
    super(material, PLUGIN_NAME, PRIORITY, new LightmapDefines());
    this.register();
  }

  override getClassName(): string {
    return "MycoLightmapPlugin";
  }

  /**
   * ADR 0735: the mesh's atlas, and a terrain's scale-offset, are all it binds. Meshes share materials across atlases,
   * so a kept draw binds its atlas too; its scale-offset is in the values it keeps (a new one is a new stamp).
   */
  override keptValues(put: (value: unknown) => void, subMesh: SubMesh): void {
    const mesh = subMesh.getRenderingMesh();
    const atlas = sources.get(mesh);
    put(atlas);
    if (!atlas) return;
    const st = terrainSources.get(mesh);
    if (st) for (const v of st) put(v);
    const t = lightmapTextures(mesh.getScene(), atlas);
    put(t.light._texture);
    put(t.direction?._texture);
  }

  override bindKept(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    this.bindAtlas(ubo, scene, subMesh);
  }

  /** Whether `mesh` draws with a lightmap: a lightmapped source with UV2, in a pass that is lit, while lightmaps are read. */
  private static lit(mesh: AbstractMesh): LightmapAtlas | null {
    const atlas = sources.get(mesh);
    if (!atlas) return null;
    const scene = mesh.getScene();
    return !inactive.has(scene) && !drawsGeometryOnly(scene) && (terrainSources.has(mesh) || mesh.isVerticesDataPresent("uv2")) ? atlas : null;
  }

  override prepareDefinesBeforeAttributes(defines: LightmapDefines, _scene: Scene, mesh: AbstractMesh): void {
    // Babylon binds `uv2` (and defines UV2) only when something asks for UVs.
    if (MycoLightmapPlugin.lit(mesh) && !terrainSources.has(mesh)) defines._needUVs = true;
  }

  override prepareDefines(defines: LightmapDefines, _scene: Scene, mesh: AbstractMesh): void {
    const atlas = MycoLightmapPlugin.lit(mesh);
    defines.MYCO_LIGHTMAP = !!atlas;
    defines.MYCO_LIGHTMAP_DIR = !!atlas && atlas.directionUrl !== null;
    defines.MYCO_LIGHTMAP_SCALE = atlas ? atlas.scale : false;
    defines.MYCO_LIGHTMAP_TERRAIN = !!atlas && terrainSources.has(mesh);
  }

  override getAttributes(attributes: string[], _scene: Scene, mesh: AbstractMesh): void {
    if (MycoLightmapPlugin.lit(mesh) && !terrainSources.has(mesh)) attributes.push(LIGHTMAP_ST_ATTRIBUTE);
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[]; vertex: string } {
    return { ubo: terrainMaterials.has(this._material) ? [{ name: TERRAIN_ST, size: 4, type: "vec4" }] : [], vertex: "" };
  }


  override fragmentTextures(defines: MaterialDefines): number {
    const d = defines as unknown as Record<string, unknown>;
    return d.MYCO_LIGHTMAP ? (d.MYCO_LIGHTMAP_DIR ? 2 : 1) : 0;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push(LIGHT_SAMPLER, DIR_SAMPLER);
  }

  override isReadyForSubMesh(_defines: MaterialDefines, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): boolean {
    const atlas = MycoLightmapPlugin.lit(subMesh.getRenderingMesh());
    if (!atlas) return true;
    const t = lightmapTextures(scene, atlas);
    return t.light.isReady() && (!t.direction || t.direction.isReady());
  }

  /** The draw's atlas textures; false when its effect reads none. */
  private bindAtlas(ubo: UniformBuffer, scene: Scene, subMesh: SubMesh): boolean {
    // Bind what the drawn effect declares, not what the mesh or the defines say now: while a new variant compiles,
    // Babylon draws with the previous effect (shader hot-swapping) though the defines already describe the new one, and
    // a WebGPU bind group that lacks a texture its shader declares fails the whole draw.
    const effect = subMesh.effect;
    if (!compiledWith(effect, "MYCO_LIGHTMAP")) return false;
    const dir = compiledWith(effect, "MYCO_LIGHTMAP_DIR");
    const atlas = MycoLightmapPlugin.lit(subMesh.getRenderingMesh()) ?? (dir ? WARM_LIGHTMAP_ATLASES.directional : WARM_LIGHTMAP_ATLASES.flat);
    const t = lightmapTextures(scene, atlas);
    ubo.setTexture(LIGHT_SAMPLER, t.light);
    if (dir) ubo.setTexture(DIR_SAMPLER, t.direction ?? lightmapTextures(scene, WARM_LIGHTMAP_ATLASES.directional).direction!);
    return true;
  }

  override hardBindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh): void {
    if (!this.bindAtlas(ubo, scene, subMesh)) return;
    // A terrain's scale-offset, at every draw bound in full: terrains sharing a material have their own. It is one of the
    // draw's own values (`viewValues.ts`), so a kept draw has it already.
    if (compiledWith(subMesh.effect, "MYCO_LIGHTMAP_TERRAIN")) {
      const st = terrainSources.get(subMesh.getRenderingMesh()) ?? NO_TERRAIN_ST;
      ubo.updateFloat4(TERRAIN_ST, st[0]!, st[1]!, st[2]!, st[3]!);
    }
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    if (shaderType === "vertex") return { CUSTOM_VERTEX_DEFINITIONS: wgsl ? WGSL_VERTEX_DEFINITIONS : GLSL_VERTEX_DEFINITIONS, CUSTOM_VERTEX_MAIN_END: wgsl ? WGSL_VERTEX_END : GLSL_VERTEX_END };
    if (shaderType !== "fragment") return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_FRAGMENT_DEFINITIONS : GLSL_FRAGMENT_DEFINITIONS,
      ...pbrInjections(wgsl ? "wgsl" : "glsl", "fragment", { irradiance: wgsl ? APPLY_WGSL : APPLY_GLSL }), // ADR 0222
    };
  }
}

/** Scenes whose lightmaps aren't read (ADR 0784 §8: dynamic GI lights them). */
const inactive = new WeakSet<Scene>();

/**
 * ADR 0784 §8: whether `scene`'s lightmaps are read. Dynamic GI sets them inactive while it lights the world (its
 * diffuse replaces the bake's), and active again when it stops (a tier change, `indirectLighting: "baked"`): every
 * material is marked dirty, so its effect drops or regains `MYCO_LIGHTMAP` with no rebuild of the batches. A no-op
 * when nothing changes.
 */
export function setLightmapsInactive(scene: Scene, value: boolean): void {
  if (inactive.has(scene) === value) return;
  if (value) inactive.add(scene);
  else inactive.delete(scene);
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_AllDirtyFlag);
}

/** Whether `scene`'s lightmaps are inactive (`setLightmapsInactive`). */
export function lightmapsInactive(scene: Scene): boolean {
  return inactive.has(scene);
}

/** Whether a material can draw lightmaps: a PBR one, or a multi-material with at least one. */
export function canLightmap(material: Material): boolean {
  if (material instanceof MultiMaterial) return material.subMaterials.some((m) => !!m && canLightmap(m));
  return material instanceof PBRBaseMaterial;
}

/** Give a material (each PBR part of a multi-material) the lightmap plugin, once. */
export function addLightmap(material: Material): void {
  if (material instanceof MultiMaterial) {
    for (const m of material.subMaterials) if (m) addLightmap(m);
    return;
  }
  if (!(material instanceof PBRBaseMaterial) || material.pluginManager?.getPlugin(PLUGIN_NAME)) return;
  new MycoLightmapPlugin(material);
}

/**
 * Make `mesh` a lightmapped batch source sampling `atlas`: its material gets the plugin, its effects `MYCO_LIGHTMAP`,
 * and it reads `mycoLightmapST` per instance, from an instanced buffer (its `InstancedMesh`es', or its own value when
 * drawn alone: `setLightmapST`) or, given `thin`, from that thin-instance buffer (4 floats per instance, kept in step
 * with the matrix buffer by the caller).
 */
export function markLightmapSource(mesh: Mesh, atlas: LightmapAtlas, thin?: Float32Array): void {
  sources.set(mesh, atlas);
  if (mesh.material) addLightmap(mesh.material);
  if (thin) mesh.thinInstanceSetBuffer(LIGHTMAP_ST_ATTRIBUTE, thin, 4, false);
  else {
    mesh.registerInstancedBuffer(LIGHTMAP_ST_ATTRIBUTE, 4);
    // Babylon draws a lone mesh with instanced buffers as one instance of itself: give it a value until one is set.
    mesh.instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] = new Vector4(1, 1, 0, 0);
  }
}

/**
 * ADR 0808: make a terrain's patch mesh a lightmapped source sampling `atlas` at the terrain's heightmap UV times
 * `scaleOffset` (`[sx, sy, ox, oy]`), or (null) not lightmapped any more.
 */
export function markTerrainLightmapSource(mesh: Mesh, atlas: LightmapAtlas | null, scaleOffset: ArrayLike<number> | null): void {
  const was = sources.get(mesh), st = terrainSources.get(mesh);
  const same = was === (atlas ?? undefined) && (!atlas || (!!st && !!scaleOffset && [0, 1, 2, 3].every((i) => st[i] === scaleOffset[i])));
  if (same) return;
  if (atlas && scaleOffset) {
    sources.set(mesh, atlas);
    terrainSources.set(mesh, Float32Array.from([scaleOffset[0]!, scaleOffset[1]!, scaleOffset[2]!, scaleOffset[3]!]));
    if (mesh.material) {
      // Before the plugin, so its uniform buffer layout has the scale-offset.
      terrainMaterials.add(mesh.material);
      addLightmap(mesh.material);
    }
  } else {
    sources.delete(mesh);
    terrainSources.delete(mesh);
  }
  mesh.material?.markAsDirty(Constants.MATERIAL_AllDirtyFlag);
}

/** Set an instance's (or a lone mesh's) `[sx, sy, ox, oy]` in its instanced buffer: a vector of its own, as Babylon starts an instance with its source's. */
export function setLightmapST(mesh: AbstractMesh, st: ArrayLike<number>): void {
  if (mesh.instancedBuffers) mesh.instancedBuffers[LIGHTMAP_ST_ATTRIBUTE] = new Vector4(st[0]!, st[1]!, st[2]!, st[3]!);
}

/** The atlas a batch source samples, or null. */
export function lightmapAtlasOf(mesh: AbstractMesh): LightmapAtlas | null {
  return sources.get(mesh) ?? null;
}

// Babylon re-creates a material's plugins by class name when it clones the material (`Material._ParsePlugins`): a
// reflection probe's material copy (`probeCopy`) clones it. The plugin keeps no state of its own (it reads per-mesh maps).
RegisterClass("BABYLON.MycoLightmapPlugin", MycoLightmapPlugin);
