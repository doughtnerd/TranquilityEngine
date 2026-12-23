/**
 * The values of a view, shared by its draws (ADR 0735, 0737).
 *
 * Babylon 9.32 puts every loose uniform of a WGSL shader in one block, written again for every draw: the material's values
 * beside the camera's, the lights' and the fog's. Our patch (`WebGPUShaderProcessor.MycoIsViewValue`) puts those this file
 * names in a block of their own, laid out alike in every shader that declares the same ones. So the first draw of a pass
 * binds them as Babylon does (the *lead*) and every other draw of that view reads the lead's copy: a moving camera writes
 * them once a pass, and draws recorded with that copy stay valid.
 *
 * Draws share a view when they're in one pass, under one camera, with the same lights, fog and shadows, and their shaders'
 * view defines match.
 *
 * Relies on Babylon internals (`UniformBuffer`'s slots, the WebGPU contexts): re-check on each Babylon upgrade. Not public
 * API (ADR 0010).
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { WebGPUShaderProcessor } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessor.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";

/**
 * Values and textures of the view, the same for every draw with a shader in a pass. A shader reading any loose value or
 * texture these and the material's lists below don't name shares nothing: every draw then writes the whole view block
 * itself (the virtual shadow maps', many lights' and GI's view values and textures were missing, and every draw of every
 * pass wrote its own copy each frame).
 */
const VIEW_VALUES = /^(cameraInfo|vFog(Infos|Color)|previousViewProjection|taa_jitter|lightMatrix\d+|viewFrustumZ\d+|frustumLengths\d+|cascadeBlendFactor\d+|lightSizeUVCorrection\d+|depthCorrection\d+|penumbraDarkness\d+|myco(HeightFog|FogVolume|Vol|Cloud|ContactLights|SSAOInfo|ProbeVolumes|Overdraw|Decal|Wind|MipBias|Planar|Cookie|Vsm|ManyFroxel|SceneColorInfo|Cutout|HairTick|ImpostorTick)\w*|uMyco(Time|Resolution|MainLightDir|MainLightColor))$/;
const VIEW_TEXTURES = /^(shadowTexture\d+|depthTexture\d+|areaLights\w+|lightDataTexture\d*|tileMaskTexture\d*|iesLightTexture\d*|projectionLightTexture\d*|myco(Vol|Cloud|Contact|SSAO|Froxel|PV\d|Decal|Planar|ManyLights|ManyFroxel|Cookie|Vsm|Gi|SceneColor)\w*)$/;
/** Values and textures of the material and the mesh (`drawStamps.ts` covers them), and those of layers a steady material has off. */
const OWN_VALUES = /^(v(Albedo|BaseWeight|BaseDiffuseRoughness|Ambient|Opacity|Emissive|Lightmap|Reflectivity|MicroSurface|Bump|Metallic|Reflectance|Reflection|Spherical|TangentSpace|Lighting|Debug|ClearCoat|Iridescence|Anisotropy|Sheen|Refraction|Thickness|Tint|Translucency|SubSurface|Diffusion|Detail|TextureRepetition)\w*|(albedo|baseWeight|baseDiffuseRoughness|ambient|opacity|emissive|lightmap|reflectivity|microSurfaceSampler|metallicReflectance|reflectance|bump|reflection|clearCoat\w*|iridescence\w*|anisotropy|sheen\w*|refraction\w*|thickness|translucency\w*|detail)Matrix|baseWeight|baseDiffuseRoughness|pointSize|clearCoatColorAtDistance|scatteringDiffusionProfile|dispersion|previousWorld|mycoTerrain[AB]|mycoLayer\d+|mycoDetail\w+|mycoGeometryTags|mycoRefraction|mycoBlend\w*|mycoLightmapTerrainST|mycoHair(Lobes|Params|Rim)|mycoSkin(Scatter|Lobes)|mycoSssParams|mycoThickRecords\d|mycoImpostor[AB]|mycoEye(Shape|Limbus))$/;
const OWN_TEXTURES = /^(albedo|baseWeight|baseDiffuseRoughness|ambient|opacity|emissive|lightmap|reflectivity|metallicReflectance|reflectance|microSurface|bump|reflection|reflectionLow|reflectionHigh|environmentBrdf|irradiance|clearCoat\w*|sheen\w*|iridescence\w*|anisotropy|refraction\w*|thickness|translucency\w*)?Sampler(Low|High)?$|^myco(Lightmap(Dir)?|Height|Splat\d|Albedo|Normal|BlendSampler|HairFlow|Skin(Lut|Specular|Curvature)|SssMaskMap|Impostor(Color|Normal)|Eye(Iris|Sclera)Map)$/;

/** The view's block in a shader, and in a draw's buffers. */
const VIEW_BLOCK = "ViewValues";
(WebGPUShaderProcessor as unknown as { MycoIsViewValue: (name: string) => boolean }).MycoIsViewValue = (name) => VIEW_VALUES.test(name);

// --- Babylon's internals --------------------------------------------------------------------------------------------

export interface GpuBuffer {
  uniqueId: number;
}
/** A uniform block with a buffer per owner (`UniformBuffer`). */
export interface Uniforms {
  _uniformLocations: Record<string, number>;
  _buffers: [GpuBuffer, Float32Array | undefined][];
  _slotByOwner: WeakMap<object, number>;
  _slotFrameId: number[];
  _slotGeneration: number[];
  _dataGeneration: number;
  _currentFrameId: number;
  _checkNewFrame(): void;
  _updateOwnerKeyed(owner: object): void;
  _releaseOwnerSlot(owner: object): void;
  getBuffer(): GpuBuffer;
}
export interface Pipeline {
  /** The block of the material's own values. */
  uniformBuffer?: Uniforms;
  /** The block of the view's, one object for every pipeline that declares the same ones (our patch). */
  viewBuffer?: Uniforms;
  /** The textures and samplers its shader declares, by the names a material context holds them under. */
  shaderProcessingContext: { textureNames: string[]; samplerNames: string[] };
}
export interface DrawContext {
  buffers: Record<string, GpuBuffer | null>;
  setBuffer(name: string, buffer: GpuBuffer | null): void;
}
export interface MaterialContext {
  textures: Record<string, { texture: InternalTexture | null } | undefined>;
  samplers: Record<string, { hashCode: number } | undefined>;
}
export interface Gpu {
  isWebGPU: boolean;
  frameId: number;
  currentRenderPassId: number;
  _currentDrawContext: DrawContext | undefined;
  _currentMaterialContext: MaterialContext | undefined;
  _setInternalTexture(name: string, texture: InternalTexture | null): void;
  updateUniformBuffer(buffer: GpuBuffer, values: Float32Array): void;
  /** Whose view values the draw being bound reads (our patch): `owner`'s, filled already when `kept`. */
  _mycoView?: { context: DrawContext | null; effect: Effect | null; owner: object | null; kept: boolean };
}

// --- a shader's plan ------------------------------------------------------------------------------------------------

/** What a compiled shader reads of the view. */
interface Plan {
  textures: string[];
  /** The defines that decide which view values a bind writes. */
  view: string;
}
const plans = new WeakMap<Pipeline, Plan | null>();

/** Defines of the material and the mesh alone. */
const OWN_DEFINES = /^#define (MATERIALPLUGIN_|MAINUV|UV\d|SS_|SUBSURFACE|ALBEDO|GAMMA|AMBIENT|ALPHA|EMISSIVE|REFLECTIVITY|METALL|ROUGHNESS|BUMP|PARALLAX|INSTANCES|THIN_INSTANCES|TWOSIDED|VERTEX|CLEARCOAT|SHEEN|IRIDESCENCE|ANISOTROPIC|USESPHERICAL|USE_LOCAL_REFLECTIONMAP|USEGLTFLIGHTFALLOFF|USEPHYSICALLIGHTFALLOFF|SPECULARAA|MYCO_(PARALLAX|LIGHTMAP|RIBBON|LOD_FADE|SKIN|SSS|EYE|TERRAIN|SUBSURFACE|GRAPH|HAIR|WATER))/;

/**
 * The plugins of the material being bound: one whose names aren't fixed says which of the shader's are its own (`owns`:
 * a graph's properties). A shader is its plugins' code, so every material with it gives the same answer.
 */
export type NamesOwned = readonly { owns?(name: string): boolean }[] | undefined;

function owned(plugins: NamesOwned, name: string): boolean {
  if (plugins) for (let i = 0; i < plugins.length; i++) if (plugins[i]!.owns?.(name)) return true;
  return false;
}

/** The shader's plan, or null when something it binds has no known owner. */
function planOf(effect: Effect, pipeline: Pipeline, plugins: NamesOwned): Plan | null {
  const known = plans.get(pipeline);
  if (known !== undefined) return known;
  let plan: Plan | null = null;
  const textures = pipeline.shaderProcessingContext.textureNames.filter((name) => !OWN_TEXTURES.test(name) && !owned(plugins, name));
  if (Object.keys(pipeline.uniformBuffer?._uniformLocations ?? {}).every((name) => OWN_VALUES.test(name) || owned(plugins, name)) && textures.every((name) => VIEW_TEXTURES.test(name))) {
    const view = effect.defines
      .split("\n")
      .filter((d) => d.startsWith("#define") && !OWN_DEFINES.test(d))
      .sort()
      .join();
    plan = { textures, view };
  }
  plans.set(pipeline, plan);
  return plan;
}

// --- views ----------------------------------------------------------------------------------------------------------

/** What the draws of one view share, from its lead. The same object from frame to frame. */
export interface View {
  /** Grows when a draw recorded with what the view held before has to be recorded again. */
  readonly version: number;
}
interface Shared extends View {
  version: number;
  key: string;
  block: Uniforms | undefined;
  camera: Camera | null;
  lights: unknown[];
  shadows: boolean;
  fog: boolean;
  /** When its lead was last bound. */
  frame: number;
  render: number;
  blockBuffer: GpuBuffer | null;
  buffers: Map<string, GpuBuffer | null>;
  textures: Map<string, InternalTexture | null>;
}

/** Frames a view nothing drew in is kept. */
const KEEP_FRAMES = 300;
const NOT_SHARED = new Set(["Mesh", "LeftOver", "Internals", VIEW_BLOCK]);

/** Each scene's views by render pass id. */
const views = new WeakMap<Scene, Map<number, Shared[]>>();

function seen(v: Shared, mesh: Mesh): boolean {
  if (v.shadows !== mesh.receiveShadows || v.fog !== mesh.applyFog) return false;
  const lights = mesh.lightSources;
  if (v.lights.length !== lights.length) return false;
  for (let i = 0; i < lights.length; i++) if (v.lights[i] !== lights[i]) return false;
  return true;
}

/** Whether `view`'s lead was bound in this pass, and `mesh` still belongs to it. */
export function viewHolds(view: View, scene: Scene, mesh: Mesh, gpu: Gpu): boolean {
  const v = view as Shared;
  return v.frame === gpu.frameId && v.render === scene.getRenderId() && v.camera === scene.activeCamera && seen(v, mesh);
}

function find(scene: Scene, mesh: Mesh, gpu: Gpu, plan: Plan, pipeline: Pipeline): Shared | undefined {
  const all = views.get(scene)?.get(gpu.currentRenderPassId);
  if (all) for (const v of all) if (v.key === plan.view && v.block === pipeline.viewBuffer && v.camera === scene.activeCamera && seen(v, mesh)) return v;
  return undefined;
}

/** The draw being bound reads `owner`'s view values; null: ones its buffers already hold. */
function reads(gpu: Gpu, context: DrawContext, effect: Effect, owner: object | null): void {
  const r = (gpu._mycoView ??= { context, effect, owner, kept: false });
  r.context = context;
  r.effect = effect;
  r.owner = owner;
  r.kept = owner === null;
}

/**
 * Give the draw being bound what its view's lead holds. Returns the view, or null when the draw has to be bound in full
 * (it leads, or its shader reads something of no known owner).
 */
export function takeView(scene: Scene, mesh: Mesh, effect: Effect, gpu: Gpu, draw: DrawContext, own: MaterialContext, plugins?: NamesOwned): View | null {
  const pipeline = effect.getPipelineContext() as unknown as Pipeline | null;
  const plan = pipeline && planOf(effect, pipeline, plugins);
  if (!plan) return null;
  const v = find(scene, mesh, gpu, plan, pipeline);
  if (!v || !viewHolds(v, scene, mesh, gpu)) return null;
  for (const name of plan.textures) if (!v.textures.get(name)) return null;
  for (const name of plan.textures) {
    const t = v.textures.get(name)!;
    if (own.textures[name]?.texture !== t) gpu._setInternalTexture(name, t);
  }
  for (const [name, buffer] of v.buffers) draw.setBuffer(name, buffer);
  if (v.block) draw.setBuffer(VIEW_BLOCK, v.blockBuffer);
  reads(gpu, draw, effect, null);
  return v;
}

/** Put `value` at `key`; returns whether that changed anything. */
function note<T>(into: Map<string, T>, key: string, value: T): boolean {
  if (into.has(key) && into.get(key) === value) return false;
  into.set(key, value);
  return true;
}

/**
 * Give back the views nothing drew in lately, of every pass: a frame graph's passes go when it's rebuilt (a quality tier
 * switch, a resize), and the next one's needn't have their ids.
 */
function dropUnused(passes: Map<number, Shared[]>, frame: number): void {
  for (const [id, all] of passes) {
    const kept = all.filter((x) => {
      if (frame - x.frame < KEEP_FRAMES) return true;
      x.block?._releaseOwnerSlot(x);
      return false;
    });
    if (kept.length) passes.set(id, kept);
    else passes.delete(id);
  }
}

/** The draw just bound in full has its view's values: it leads the view, unless another draw of the pass does already. */
export function leadView(scene: Scene, mesh: Mesh, effect: Effect, gpu: Gpu, draw: DrawContext, own: MaterialContext, plugins?: NamesOwned): void {
  const pipeline = effect.getPipelineContext() as unknown as Pipeline | null;
  const plan = pipeline && planOf(effect, pipeline, plugins);
  if (!plan) return;
  let v = find(scene, mesh, gpu, plan, pipeline);
  if (!v) {
    let passes = views.get(scene);
    if (!passes) views.set(scene, (passes = new Map()));
    dropUnused(passes, gpu.frameId);
    v = {
      version: 0,
      key: plan.view,
      block: pipeline.viewBuffer,
      camera: scene.activeCamera,
      lights: [...mesh.lightSources],
      shadows: mesh.receiveShadows,
      fog: mesh.applyFog,
      frame: -1,
      render: -1,
      blockBuffer: null,
      buffers: new Map(),
      textures: new Map(),
    };
    const all = passes.get(gpu.currentRenderPassId);
    if (all) all.push(v);
    else passes.set(gpu.currentRenderPassId, [v]);
  }
  reads(gpu, draw, effect, v);
  if (v.frame === gpu.frameId && v.render === scene.getRenderId()) return;
  v.frame = gpu.frameId;
  v.render = scene.getRenderId();
  let changed = false;
  for (const name in draw.buffers) if (!NOT_SHARED.has(name) && note(v.buffers, name, draw.buffers[name]!)) changed = true;
  for (const name of plan.textures) if (note(v.textures, name, own.textures[name]?.texture ?? null)) changed = true;
  if (v.block) {
    v.block._updateOwnerKeyed(v);
    const buffer = v.block.getBuffer();
    if (buffer !== v.blockBuffer) changed = true;
    v.blockBuffer = buffer;
  }
  if (changed) v.version++;
}

/** The draw being bound has view values of its own. */
export function ownView(gpu: Gpu): void {
  if (gpu._mycoView) gpu._mycoView.context = null;
}
