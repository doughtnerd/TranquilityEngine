/**
 * A material that hasn't changed is not bound again (ADR 0735), as Unity's SRP Batcher and Unreal's cached draws do it.
 *
 * Babylon 9.32 writes a WGSL material's values into one uniform block per shader, shared by every draw with it, so each
 * draw of each pass writes all its values again. Each draw's values already have a GPU buffer of their own (a slot per
 * draw context), which keeps them from frame to frame. So:
 *
 * - The first draw of a pass binds as Babylon does, which works out everything that belongs to the view: shadows, fog,
 *   probes, occlusion, jitter. Shaders whose view defines differ each have their own first draw.
 * - A later draw whose own values (`inputs`: everything Babylon reads from the material, its textures and the mesh) are
 *   those its buffer holds takes only the view's values from that first draw, and uploads only if they changed.
 *
 * Draws this can't vouch for bind as before: a shader with a uniform or texture whose owner isn't known here, a material
 * with a plugin that doesn't state its values (water, skin, graphs), moving or deformed meshes, and other lights than the first draw's.
 *
 * Relies on Babylon internals (`PBRBaseMaterial.bindForSubMesh`, `UniformBuffer`'s slots, the WebGPU contexts): re-check
 * on each Babylon upgrade. Imported for its effect by `enginePbr.ts`. Not public API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { MycoMaterialPlugin } from "./mycoMaterialPlugin";

// --- who owns a shader's values -------------------------------------------------------------------------------------

/** Values and textures of the view, the same for every draw with a shader in a pass. */
const VIEW_VALUES = /^(cameraInfo|vFog(Infos|Color)|previousViewProjection|taa_jitter|lightMatrix\d+|viewFrustumZ\d+|frustumLengths\d+|cascadeBlendFactor\d+|lightSizeUVCorrection\d+|depthCorrection\d+|penumbraDarkness\d+|myco(HeightFog|FogVolume|Vol|Cloud|ContactLights|SSAOInfo|ProbeVolumes|Overdraw|Decal)\w*)$/;
const VIEW_TEXTURES = /^(shadowTexture\d+|depthTexture\d+|areaLights\w+|lightDataTexture\d*|tileMaskTexture\d*|iesLightTexture\d*|projectionLightTexture\d*|myco(Vol|Cloud|Contact|SSAO|Froxel|PV\d|Decal)\w*)$/;
/** Values and textures `inputs` covers, and those of layers a steady material has off. */
const OWN_VALUES = /^(v(Albedo|BaseWeight|BaseDiffuseRoughness|Ambient|Opacity|Emissive|Lightmap|Reflectivity|MicroSurface|Bump|Metallic|Reflectance|Reflection|Spherical|TangentSpace|Lighting|Debug|ClearCoat|Iridescence|Anisotropy|Sheen|Refraction|Thickness|Tint|Translucency|SubSurface|Diffusion|Detail|TextureRepetition)\w*|(albedo|baseWeight|baseDiffuseRoughness|ambient|opacity|emissive|lightmap|reflectivity|microSurfaceSampler|metallicReflectance|reflectance|bump|reflection|clearCoat\w*|iridescence\w*|anisotropy|sheen\w*|refraction\w*|thickness|translucency\w*|detail)Matrix|baseWeight|baseDiffuseRoughness|pointSize|clearCoatColorAtDistance|scatteringDiffusionProfile|dispersion|previousWorld|mycoTerrain[AB]|mycoLayer\d+)$/;
const OWN_TEXTURES = /^(albedo|baseWeight|baseDiffuseRoughness|ambient|opacity|emissive|lightmap|reflectivity|metallicReflectance|reflectance|microSurface|bump|reflection|reflectionLow|reflectionHigh|environmentBrdf|irradiance|clearCoat\w*|sheen\w*|iridescence\w*|anisotropy)?Sampler(Low|High)?$|^myco(Lightmap(Dir)?|Height|Splat\d|Albedo|Normal)$/;
/** Babylon's own plugins, whose values `inputs` covers or are the view's. The engine's say so with `keptValues`. */
const BABYLON_PLUGINS = new Set(["PBRBRDF", "PBRClearCoat", "PBRIridescence", "PBRAnisotropic", "Sheen", "PBRSubSurface", "DetailMap", "TAAJitter"]);

// --- Babylon's internals --------------------------------------------------------------------------------------------

interface Buffer {
  uniqueId: number;
}
interface Uniforms {
  _bufferData: Float32Array;
  _uniformLocations: Record<string, number>;
  _uniformSizes: Record<string, number>;
  _uniformArraySizes: Record<string, { strideSize: number; arraySize: number } | undefined>;
  _buffers: [Buffer, Float32Array | undefined][];
  _slotByOwner: WeakMap<object, number>;
  _slotFrameId: number[];
  _slotGeneration: number[];
  _dataGeneration: number;
  _currentFrameId: number;
  _checkNewFrame(): void;
}
interface Pipeline {
  uniformBuffer?: Uniforms;
  shaderProcessingContext: { textureNames: string[] };
}
interface DrawContext {
  buffers: Record<string, Buffer | null>;
  setBuffer(name: string, buffer: Buffer | null): void;
}
interface MaterialContext {
  textures: Record<string, { texture: InternalTexture | null } | undefined>;
}
interface Gpu {
  isWebGPU: boolean;
  frameId: number;
  currentRenderPassId: number;
  _currentDrawContext: DrawContext | undefined;
  _currentMaterialContext: MaterialContext | undefined;
  _setInternalTexture(name: string, texture: InternalTexture | null): void;
  updateUniformBuffer(buffer: Buffer, values: Float32Array): void;
}
interface Textures {
  _albedoTexture: BaseTexture | null;
  _baseWeightTexture: BaseTexture | null;
  _baseDiffuseRoughnessTexture: BaseTexture | null;
  _ambientTexture: BaseTexture | null;
  _opacityTexture: BaseTexture | null;
  _emissiveTexture: BaseTexture | null;
  _lightmapTexture: BaseTexture | null;
  _metallicTexture: BaseTexture | null;
  _reflectivityTexture: BaseTexture | null;
  _metallicReflectanceTexture: BaseTexture | null;
  _reflectanceTexture: BaseTexture | null;
  _microSurfaceTexture: BaseTexture | null;
  _bumpTexture: BaseTexture | null;
  _environmentBRDFTexture: BaseTexture | null;
}
interface Internals extends Textures {
  _metallic: number | null;
  _roughness: number | null;
  _baseWeight: number;
  _baseDiffuseRoughness: number | null;
  _directIntensity: number;
  _emissiveIntensity: number;
  _environmentIntensity: number;
  _specularIntensity: number;
  _ambientTextureStrength: number;
  _ambientTextureImpactOnAnalyticalLights: number;
  _parallaxScaleBias: number;
  _microSurface: number;
  _metallicF0Factor: number;
  _invertNormalMapX: boolean;
  _invertNormalMapY: boolean;
  _disableBumpMap: boolean;
  _disableLighting: boolean;
  _albedoColor: Color3;
  _emissiveColor: Color3;
  _ambientColor: Color3;
  _reflectivityColor: Color3;
  _reflectionColor: Color3;
  _metallicReflectanceColor: Color3;
  _onBindObservable?: unknown;
  _vertexPullingMetadata?: unknown;
  _activeEffect: Effect;
  _uniformBuffer: UniformBuffer;
  _getReflectionTexture(): BaseTexture | null;
}

type Plugin = Pick<MycoMaterialPlugin, "name" | "keptValues" | "bindKept">;
const activePlugins = (material: PBRBaseMaterial): readonly Plugin[] | undefined => (material.pluginManager as unknown as { _activePlugins: Plugin[] } | undefined)?._activePlugins;

// --- a shader's plan ------------------------------------------------------------------------------------------------

/** What of a compiled shader's bindings belongs to the view. */
interface Plan {
  /** Its values: name, offset in the shader's block and size. */
  values: { name: string; offset: number; size: number }[];
  textures: string[];
  /** The defines that decide which view values a bind writes: shaders that share them are written the same ones. */
  view: string;
}
const plans = new WeakMap<Pipeline, Plan | null>();

/** Defines of the material and the mesh alone. */
const OWN_DEFINES = /^#define (MATERIALPLUGIN_|MAINUV|UV\d|SS_|SUBSURFACE|ALBEDO|GAMMA|AMBIENT|ALPHA|EMISSIVE|REFLECTIVITY|METALL|ROUGHNESS|BUMP|PARALLAX|INSTANCES|THIN_INSTANCES|TWOSIDED|VERTEX|CLEARCOAT|SHEEN|IRIDESCENCE|ANISOTROPIC|USESPHERICAL|USE_LOCAL_REFLECTIONMAP|USEGLTFLIGHTFALLOFF|USEPHYSICALLIGHTFALLOFF|SPECULARAA|MYCO_(PARALLAX|LIGHTMAP|RIBBON|LOD_FADE|SKIN|EYE|TERRAIN|SUBSURFACE|GRAPH|HAIR|WATER))/;

/** The shader's plan, or null when something it binds has no known owner. */
function planOf(effect: Effect, pipeline: Pipeline, uniforms: Uniforms): Plan | null {
  let plan = plans.get(pipeline);
  if (plan !== undefined) return plan;
  const view = effect.defines
    .split("\n")
    .filter((d) => d.startsWith("#define") && !OWN_DEFINES.test(d))
    .sort()
    .join();
  plan = { values: [], textures: [], view };
  for (const name in uniforms._uniformLocations) {
    if (OWN_VALUES.test(name)) continue;
    if (!VIEW_VALUES.test(name)) {
      plan = null;
      break;
    }
    const array = uniforms._uniformArraySizes[name];
    plan.values.push({ name, offset: uniforms._uniformLocations[name]!, size: array && array.arraySize > 0 ? array.strideSize * array.arraySize : uniforms._uniformSizes[name]! });
  }
  if (plan)
    for (const name of pipeline.shaderProcessingContext.textureNames) {
      if (OWN_TEXTURES.test(name)) continue;
      if (!VIEW_TEXTURES.test(name)) {
        plan = null;
        break;
      }
      plan.textures.push(name);
    }
  plans.set(pipeline, plan);
  return plan;
}

/** Where `to`'s view values are in the block of the shader `from`: (offset there, offset here, size), …; null when one isn't. */
type Copies = Int32Array | null;
const copies = new WeakMap<Pipeline, WeakMap<Pipeline, Copies>>();

function copiesBetween(from: Pipeline, to: Pipeline, plan: Plan): Copies {
  let of = copies.get(to);
  if (!of) copies.set(to, (of = new WeakMap()));
  let c = of.get(from);
  if (c !== undefined) return c;
  const there = from.uniformBuffer!;
  const list: number[] = [];
  c = null;
  for (const v of plan.values) {
    const offset = there._uniformLocations[v.name];
    if (offset === undefined || there._uniformSizes[v.name] !== to.uniformBuffer!._uniformSizes[v.name]) {
      of.set(from, null);
      return null;
    }
    list.push(offset, v.offset, v.size);
  }
  c = Int32Array.from(list);
  of.set(from, c);
  return c;
}

// --- a draw's own values --------------------------------------------------------------------------------------------

/** The values a draw was last bound with, being compared with the current ones and brought up to date. */
let held: unknown[] = [];
let at = 0;
let same = true;
const put = (v: unknown): void => {
  if (held[at] !== v) {
    held[at] = v;
    same = false;
  }
  at++;
};
const color = (c: Color3): void => {
  put(c.r);
  put(c.g);
  put(c.b);
};
const vector = (v: Vector3 | null | undefined): void => {
  put(v?.x);
  put(v?.y);
  put(v?.z);
};
const texture = (t: BaseTexture | null): void => {
  put(t);
  if (!t) return;
  put(t._texture);
  put(t.isReady());
  put(t.level);
  put(t.coordinatesIndex);
  put(t.getTextureMatrix().updateFlag);
  put(t.wrapU);
  put(t.wrapV);
  put(t.anisotropicFilteringLevel);
  put(t._texture?.samplingMode);
};

/** The fields of Babylon's optional layers that a bind reads. */
interface Layer {
  _texture: BaseTexture | null;
  _textureRoughness: BaseTexture | null;
  _bumpTexture: BaseTexture | null;
  _tintTexture: BaseTexture | null;
  _thicknessTexture: BaseTexture | null;
  _isTintEnabled: boolean;
  _roughness: number | null;
}

/** Puts everything a bind reads that isn't the view's. */
function inputs(material: PBRBaseMaterial, mesh: Mesh, world: Matrix, subMesh: SubMesh): void {
  const m = material as unknown as Internals;
  const scene = material.getScene();
  put(world.updateFlag);
  put(mesh.visibility);
  put(material.alpha);
  put(m._metallic);
  put(m._roughness);
  put(m._baseWeight);
  put(m._baseDiffuseRoughness);
  put(m._directIntensity);
  put(m._emissiveIntensity);
  put(m._environmentIntensity);
  put(m._specularIntensity);
  put(m._ambientTextureStrength);
  put(m._ambientTextureImpactOnAnalyticalLights);
  put(m._parallaxScaleBias);
  put(m._microSurface);
  put(m._metallicF0Factor);
  put(m._invertNormalMapX);
  put(m._invertNormalMapY);
  put(m._disableBumpMap);
  put(m._disableLighting);
  put(material.pointSize);
  put(material.debugLimit);
  put(material.debugFactor);
  put(material.subSurface._indexOfRefraction);
  for (const v of material.textureRepetitionHexTilingParams) put(v);
  color(m._albedoColor);
  color(m._emissiveColor);
  color(m._ambientColor);
  color(m._reflectivityColor);
  color(m._reflectionColor);
  color(m._metallicReflectanceColor);
  color(scene.ambientColor);
  put(scene.environmentIntensity);
  put(scene.iblIntensity);
  put(scene.texturesEnabled);
  put(scene.lightsEnabled);
  put(scene._mirroredCameraPosition);
  texture(m._albedoTexture);
  texture(m._baseWeightTexture);
  texture(m._baseDiffuseRoughnessTexture);
  texture(m._ambientTexture);
  texture(m._opacityTexture);
  texture(m._emissiveTexture);
  texture(m._lightmapTexture);
  texture(m._metallicTexture);
  texture(m._reflectivityTexture);
  texture(m._metallicReflectanceTexture);
  texture(m._reflectanceTexture);
  texture(m._microSurfaceTexture);
  texture(m._bumpTexture);
  texture(m._environmentBRDFTexture);
  const r = m._getReflectionTexture();
  texture(r);
  if (r) {
    const box = r as unknown as { boundingBoxPosition?: Vector3; boundingBoxSize?: Vector3 };
    put(r.getReflectionTextureMatrix().updateFlag);
    put(r.lodGenerationScale);
    put(r.lodGenerationOffset);
    vector(box.boundingBoxPosition);
    vector(box.boundingBoxSize);
    const p = r.sphericalPolynomial;
    if (p) for (const v of [p.x, p.y, p.z, p.xx, p.yy, p.zz, p.xy, p.yz, p.zx]) vector(v);
  }
  const { clearCoat, sheen, iridescence, anisotropy } = material;
  if (clearCoat.isEnabled) {
    const l = clearCoat as unknown as Layer;
    put(clearCoat.intensity);
    put(clearCoat.roughness);
    put(clearCoat.indexOfRefraction);
    put(l._isTintEnabled);
    color(clearCoat.tintColor);
    put(clearCoat.tintThickness);
    put(clearCoat.tintColorAtDistance);
    texture(l._texture);
    texture(l._textureRoughness);
    texture(l._bumpTexture);
    texture(l._tintTexture);
  }
  if (sheen.isEnabled) {
    const l = sheen as unknown as Layer;
    put(sheen.intensity);
    color(sheen.color);
    put(l._roughness);
    texture(l._texture);
    texture(l._textureRoughness);
  }
  if (iridescence.isEnabled) {
    const l = iridescence as unknown as Layer;
    put(iridescence.intensity);
    put(iridescence.indexOfRefraction);
    put(iridescence.minimumThickness);
    put(iridescence.maximumThickness);
    texture(l._texture);
    texture(l._thicknessTexture);
  }
  if (anisotropy.isEnabled) {
    put(anisotropy.intensity);
    put(anisotropy.direction.x);
    put(anisotropy.direction.y);
    texture((anisotropy as unknown as Layer)._texture);
  }
  const plugins = activePlugins(material);
  if (plugins) for (const plugin of plugins) plugin.keptValues?.(put, subMesh);
}

// --- binding --------------------------------------------------------------------------------------------------------

/** What a draw context was last bound with. */
interface Bound {
  effect: Effect;
  material: PBRBaseMaterial;
  mesh: Mesh;
  inputs: unknown[];
  count: number;
  /** Bound twice running with the same values, so last frame's world matrix is this one's. */
  settled: boolean;
}
/** A draw bound in full this pass, whose shader's block holds the view's values. */
interface Lead {
  frame: number;
  render: number;
  pass: number;
  camera: Camera | null;
  lights: unknown[];
  shadows: boolean;
  fog: boolean;
  pipeline: Pipeline;
  material: MaterialContext;
  buffers: [string, Buffer | null][];
}
const bound = new WeakMap<DrawContext, Bound>();
/** The pass's lead for each set of view defines, per scene. */
const leads = new WeakMap<Scene, Map<string, Lead>>();

/** Whether a bind of `material` on `mesh` writes only what `inputs` and the view cover, and changes no engine state. */
function plain(material: PBRBaseMaterial, mesh: Mesh, gpu: Gpu): boolean {
  const m = material as unknown as Internals;
  const scene = material.getScene();
  if (mesh.skeleton || mesh.morphTargetManager || mesh.bakedVertexAnimationManager) return false;
  if (m._onBindObservable || m._vertexPullingMetadata || material.disableDepthWrite || material.disableColorWrite || material.depthFunction !== 0 || material.realTimeFiltering) return false;
  if (material.detailMap.isEnabled) return false;
  const s = material.subSurface;
  if (s.isRefractionEnabled || s.isTranslucencyEnabled || s.isScatteringEnabled) return false;
  if (scene.useOrderIndependentTransparency || scene.prePassRenderer?.enabled) return false;
  if ((MaterialHelperGeometryRendering as unknown as { _Configurations: Record<number, { reverseCulling: boolean } | undefined> })._Configurations[gpu.currentRenderPassId]?.reverseCulling) return false;
  const plugins = activePlugins(material);
  if (plugins) for (const p of plugins) if (!p.keptValues && !BABYLON_PLUGINS.has(p.name)) return false;
  return true;
}

/** Whether `lead` was bound in this pass, under the lights and flags `mesh` has. */
function sameView(lead: Lead, scene: Scene, mesh: Mesh, gpu: Gpu): boolean {
  if (lead.frame !== gpu.frameId || lead.render !== scene.getRenderId() || lead.pass !== gpu.currentRenderPassId || lead.camera !== scene.activeCamera) return false;
  if (lead.shadows !== mesh.receiveShadows || lead.fog !== mesh.applyFog) return false;
  const lights = mesh.lightSources;
  if (lead.lights.length !== lights.length) return false;
  for (let i = 0; i < lights.length; i++) if (lead.lights[i] !== lights[i]) return false;
  return true;
}

/** Give the current draw its kept values and the view's new ones; false when it has to be bound. */
function keep(material: PBRBaseMaterial, mesh: Mesh, subMesh: SubMesh, effect: Effect, gpu: Gpu, draw: DrawContext, own: MaterialContext): boolean {
  const pipeline = effect.getPipelineContext() as unknown as Pipeline | null;
  const uniforms = pipeline?.uniformBuffer;
  const plan = uniforms && planOf(effect, pipeline, uniforms);
  if (!plan) return false;
  const scene = material.getScene();
  const lead = leads.get(scene)?.get(plan.view);
  if (!lead || !sameView(lead, scene, mesh, gpu)) return false;
  const copy = copiesBetween(lead.pipeline, pipeline, plan);
  if (!copy) return false;
  for (const name of plan.textures) if (!lead.material.textures[name]?.texture) return false;

  uniforms._checkNewFrame();
  const slot = uniforms._slotByOwner.get(draw);
  const values = slot === undefined ? undefined : uniforms._buffers[slot]![1];
  // Drawn already this frame: the GPU hasn't read those values yet, so Babylon gives this draw another buffer.
  if (slot === undefined || !values || uniforms._slotFrameId[slot] === uniforms._currentFrameId) return false;
  const from = lead.pipeline.uniformBuffer!._bufferData;
  let changed = false;
  for (let c = 0; c < copy.length; c += 3) {
    const a = copy[c]!, b = copy[c + 1]!, size = copy[c + 2]!;
    for (let i = 0; i < size; i++)
      if (values[b + i] !== from[a + i]) {
        values[b + i] = from[a + i]!;
        changed = true;
      }
  }
  if (changed) gpu.updateUniformBuffer(uniforms._buffers[slot]![0], values);
  uniforms._slotFrameId[slot] = uniforms._currentFrameId;
  uniforms._slotGeneration[slot] = uniforms._dataGeneration; // the slot is up to date: nothing to flush at the draw

  for (const name of plan.textures) {
    const t = lead.material.textures[name]!.texture;
    if (own.textures[name]?.texture !== t) gpu._setInternalTexture(name, t);
  }
  for (const [name, buffer] of lead.buffers) draw.setBuffer(name, buffer);
  const plugins = activePlugins(material);
  if (plugins)
    for (const plugin of plugins)
      if (plugin.bindKept) {
        const ubo = (material as unknown as Internals)._uniformBuffer;
        ubo.bindToEffect(effect, "Material");
        plugin.bindKept(ubo, scene, scene.getEngine(), subMesh);
      }
  (material as unknown as Internals)._activeEffect = effect;
  return true;
}

/** Note that the draw just bound in full has this pass's view values, unless another draw leads already. */
function lead(material: PBRBaseMaterial, mesh: Mesh, effect: Effect, gpu: Gpu, draw: DrawContext, own: MaterialContext): void {
  const pipeline = effect.getPipelineContext() as unknown as Pipeline | null;
  const uniforms = pipeline?.uniformBuffer;
  const plan = uniforms && planOf(effect, pipeline, uniforms);
  if (!plan) return;
  const scene = material.getScene();
  let all = leads.get(scene);
  if (!all) leads.set(scene, (all = new Map()));
  let l = all.get(plan.view);
  if (l && sameView(l, scene, mesh, gpu)) return;
  if (!l) all.set(plan.view, (l = { frame: 0, render: 0, pass: 0, camera: null, lights: [], shadows: false, fog: false, pipeline, material: own, buffers: [] }));
  l.frame = gpu.frameId;
  l.render = scene.getRenderId();
  l.pass = gpu.currentRenderPassId;
  l.camera = scene.activeCamera;
  l.shadows = mesh.receiveShadows;
  l.fog = mesh.applyFog;
  l.pipeline = pipeline;
  l.material = own;
  const lights = mesh.lightSources;
  l.lights.length = lights.length;
  for (let i = 0; i < lights.length; i++) l.lights[i] = lights[i];
  l.buffers.length = 0;
  for (const name in draw.buffers) if (name !== "Mesh" && name !== "LeftOver" && name !== "Internals") l.buffers.push([name, draw.buffers[name]!]);
}

/** Whether the draw's values are those it was last bound with, twice running; brings the record up to date. */
function unchanged(material: PBRBaseMaterial, mesh: Mesh, subMesh: SubMesh, world: Matrix, effect: Effect, draw: DrawContext, own: MaterialContext): boolean {
  let was = bound.get(draw);
  if (!was) bound.set(draw, (was = { effect, material, mesh, inputs: [], count: 0, settled: false }));
  same = was.effect === effect && was.material === material && was.mesh === mesh;
  held = was.inputs;
  at = 0;
  put(own.textures); // a reset or replaced context has lost its textures
  inputs(material, mesh, world, subMesh);
  if (was.count !== at) same = false;
  was.effect = effect;
  was.material = material;
  was.mesh = mesh;
  was.count = at;
  const settled = was.settled;
  was.settled = same;
  return same && settled;
}

type Bind = (this: PBRBaseMaterial, world: Matrix, mesh: Mesh, subMesh: SubMesh) => void;
const materials = PBRBaseMaterial.prototype as unknown as { bindForSubMesh: Bind & { steady?: boolean } };
const bindInFull = materials.bindForSubMesh;
if (!bindInFull.steady) {
  const bind: Bind & { steady?: boolean } = function (this: PBRBaseMaterial, world, mesh, subMesh) {
    const gpu = this.getScene().getEngine() as unknown as Gpu;
    const effect = subMesh.effect;
    const draw = gpu._currentDrawContext;
    const own = gpu._currentMaterialContext;
    if (!gpu.isWebGPU || !effect || !draw || !own || !subMesh.materialDefines) {
      bindInFull.call(this, world, mesh, subMesh);
      return;
    }
    if (!plain(this, mesh, gpu)) bound.delete(draw);
    else if (unchanged(this, mesh, subMesh, world, effect, draw, own) && keep(this, mesh, subMesh, effect, gpu, draw, own)) return;
    bindInFull.call(this, world, mesh, subMesh);
    lead(this, mesh, effect, gpu, draw, own);
  };
  bind.steady = true;
  materials.bindForSubMesh = bind;
}
