/**
 * A camera's targets and the passes before its render pass that the rest read (part of the frame graph, ADR 0693): its
 * colour and depth textures and their clear, frustum culling of its object list (ADR 0542 §3), the geometry pass (view
 * depth, normals, motion vectors, reflectivity, albedo: the scene depth of ADR 0109) and the write-back of meshes kept out
 * of it (ADR 0663).
 *
 * The render pass tests and writes the geometry pass's depth buffer where it can (ADR 0743), as Unreal's and HDRP's base
 * passes do after their depth prepass: a surface behind another is rejected before it's lit. Every material computes the
 * same position in both passes (`ForceVertexOutputInvariant`), and TAA jitters both alike (`temporalAA.ts`).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphCullObjectsTask } from "@babylonjs/core/FrameGraph/Tasks/Misc/cullObjectsTask.js";
import { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import { FrameGraphCopyToTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/copyToTextureTask.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { DBUFFER_LAYOUT, type DBufferBlendFactor, type DBufferTarget } from "../decals";
import type { CameraPassPlan } from "../passPlan";
import { drawDepthPrepassTransparents } from "./depthPrepassAlpha";
import { drawGeometryOnly } from "./geometryOnly";
import { viewDepthDrawn } from "./gpuDraws";
import { addClusterLatePass, clusterViewDepthDrawn } from "./clusterDraws";
import { keptOutOfSceneDepth, writtenBack, type SceneDepth } from "./sceneDepthRegistry";

// ADR 0743: two shaders of one material (the geometry pass's and the render pass's) give a vertex the very same depth.
Material.ForceVertexOutputInvariant = true;

type Size = { width: number; height: number };

/** A camera's clear task, and the geometry pass's depth buffer (cleared) when it has one. */
export interface ViewTargets {
  /** Clears the colour, and the render pass's own depth buffer unless it draws into the geometry pass's (`sharesDepth`). */
  clear: FrameGraphClearTextureTask;
  /** The render pass tests against the depth the geometry pass drew (ADR 0743) and keeps none of its own. */
  sharesDepth: boolean;
  geometryDepth: FrameGraphTextureHandle | null;
}

/** ADR 0759: the view depth's texel type: 32-bit float when the engine can render and linearly filter it, else half float. */
function viewDepthType(scene: Scene): number {
  const caps = scene.getEngine().getCaps();
  return caps.textureFloatRender && caps.textureFloatLinearFiltering ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_HALF_FLOAT;
}

/**
 * A camera's colour and depth textures (`depth` false: a render texture asset without depth, ADR 0109, which draws in
 * order with no depth test) and the task that clears them, plus, when its plan has a geometry pass, that pass's own
 * depth buffer and its clear. Without a depth buffer the geometry pass draws with no depth test: the last mesh drawn
 * wins, so ambient occlusion read the depth and normals of meshes behind nearer ones and drew their edges through them.
 *
 * ADR 0743: with a geometry pass the render pass draws into that pass's depth buffer, except multisampled (the geometry
 * pass isn't) or in the overdraw view (which counts every layer). Hair's prepass then draws over depth that already holds
 * its nearest layer: the geometry pass tests hair's alpha with the same hash, salt and jitter.
 */
export function addViewTargets(graph: FrameGraph, o: { index: number; size: Size; plan: CameraPassPlan; samples: number; depth: boolean; overdraw: boolean }): ViewTargets {
  const { index: i, size, plan, samples } = o;
  const tm = graph.textureManager;
  const texture = (name: string, type: number, format: number, s = samples): FrameGraphTextureHandle =>
    tm.createRenderTargetTexture(`${name}${i}`, { size, sizeIsPercentage: false, options: { createMipMaps: false, samples: s, types: [type], formats: [format], useSRGBBuffers: [false], labels: [`${name}${i}`] } });
  const msaa = plan.multisample ? samples : 1;
  const color = texture("color", Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTUREFORMAT_RGBA, msaa);
  const sharesDepth = o.depth && !!plan.geometry && msaa === 1 && !o.overdraw;
  const depth = o.depth && !sharesDepth ? texture("depth", Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_DEPTH32_FLOAT, msaa) : undefined;

  const clear = new FrameGraphClearTextureTask(`clear${i}`, graph);
  clear.targetTexture = color;
  clear.depthTexture = depth;
  clear.clearColor = true;
  clear.clearDepth = !!depth;
  clear.clearStencil = false;
  clear.convertColorToLinearSpace = true; // the finish pass encodes sRGB
  graph.addTask(clear);

  let geometryDepth: FrameGraphTextureHandle | null = null;
  if (plan.geometry) {
    const gclear = new FrameGraphClearTextureTask(`geometryClear${i}`, graph);
    gclear.depthTexture = texture("geometryDepth", Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_DEPTH32_FLOAT, 1);
    gclear.clearColor = false;
    gclear.clearDepth = true;
    gclear.clearStencil = false;
    graph.addTask(gclear);
    geometryDepth = gclear.outputDepthTexture;
  }
  return { clear, sharesDepth, geometryDepth };
}

/** A camera's culling and geometry passes. */
export interface GeometryPasses {
  /** The object list its cull task reads (ADR 0542 §3): the scene's meshes, or the view's own, set each frame. */
  objects: FrameGraphObjectList;
  /** The camera's cull task (ADR 0816 §5): what it leaves each time it runs is what every pass of the camera draws that frame. */
  cull: FrameGraphCullObjectsTask;
  /** What the cull task leaves (`cull.outputObjectList`), read by a pass when it runs, after the cull. */
  culled: FrameGraphObjectList;
  /** The geometry pass, or null when the plan has none. */
  geometry: FrameGraphGeometryRendererTask | null;
  /** ADR 0663: the copy of the geometry pass's view depth made before meshes are written back into it, or null without. */
  behind: FrameGraphCopyToTextureTask | null;
  /** The tasks that draw the camera's meshes into the geometry pass's depth, in order: the geometry pass and the write-back. */
  depthDrawn: FrameGraphGeometryRendererTask[];
  /**
   * ADR 0785 §6.4: the geometry pass's targets as the passes after it read them, or null without a geometry pass: its own,
   * until the DBuffer's resolve patches the normal, reflectivity and albedo (`patchGeometryHandles`). Every reader added
   * after the resolve (contact shadows, ambient occlusion, SSR, SSGI, the subsurface pass, 0783's and 0784's passes) takes
   * its handles from here, not from the task.
   */
  surface: GeometryHandles | null;
}

/**
 * The geometry pass's targets a later pass reads (named as `FrameGraphGeometryRendererTask`'s, so the task itself serves
 * where nothing is patched). Normal, reflectivity and albedo can be replaced by patched versions (ADR 0785 §6.4).
 */
export interface GeometryHandles {
  readonly geometryViewDepthTexture: FrameGraphTextureHandle;
  /** View-space normals; alpha: the flags of `render/geometryFlags.ts` (ADR 0785 §6.6). */
  geometryViewNormalTexture: FrameGraphTextureHandle;
  geometryReflectivityTexture: FrameGraphTextureHandle;
  geometryAlbedoTexture: FrameGraphTextureHandle;
  readonly geometryLinearVelocityTexture: FrameGraphTextureHandle;
  readonly geometryVelocityTexture: FrameGraphTextureHandle;
}

/** ADR 0785 §6.4: what the DBuffer's resolve wrote in place of the geometry pass's targets (each absent: unchanged). */
export interface PatchedGeometry {
  normal?: FrameGraphTextureHandle;
  reflectivity?: FrameGraphTextureHandle;
  albedo?: FrameGraphTextureHandle;
}

/**
 * ADR 0785 §6.4: from now on, the passes added after this read `patched`'s targets in place of the geometry pass's (the
 * frame graph orders them after the pass that writes them). Build time only.
 */
export function patchGeometryHandles(passes: GeometryPasses, patched: PatchedGeometry): void {
  const s = passes.surface;
  if (!s) throw new Error("patchGeometryHandles: the camera has no geometry pass");
  if (patched.normal !== undefined) s.geometryViewNormalTexture = patched.normal;
  if (patched.reflectivity !== undefined) s.geometryReflectivityTexture = patched.reflectivity;
  if (patched.albedo !== undefined) s.geometryAlbedoTexture = patched.albedo;
}

/**
 * ADR 0785 §6.2: whether the DBuffer's tint plane (`db3`, multiply decals) can be blended as the layout says: it needs a
 * blend state per target, which WebGPU has and WebGL2 has with `OES_draw_buffers_indexed` (Babylon's
 * `blendParametersPerTarget`). Without it every target takes target 0's blend, which `db0`–`db2` share, so the DBuffer is
 * three targets and multiply decals darken in grey through `db0`'s weight.
 */
export function dbufferTintPlane(engine: AbstractEngine): boolean {
  return !!engine.getCaps().blendParametersPerTarget;
}

const BLEND_FACTORS: Record<DBufferBlendFactor, number> = {
  zero: 0, // GL's ZERO and ONE (Babylon's constants have no name for them)
  one: 1,
  oneMinusSrcAlpha: Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA,
  dst: Constants.GL_ALPHA_FUNCTION_DST_COLOR,
};

/**
 * ADR 0785 §6.2: the DBuffer's blend per attachment, from `DBUFFER_LAYOUT`, as Babylon's alpha state takes them
 * (`setAlphaBlendFunctionParameters(srcRGB, dstRGB, srcAlpha, dstAlpha, target)`, GL factor enums on every engine): four
 * targets with the tint plane, three without (`dbufferTintPlane`). No Babylon alpha mode is `ONE, ONE_MINUS_SRC_ALPHA` on
 * colour with `ZERO, ONE_MINUS_SRC_ALPHA` on alpha, so the decal draw sets these itself. Made once per layout.
 */
export function dbufferBlendParameters(tint: boolean): readonly (readonly [number, number, number, number])[] {
  return tint ? BLENDS_WITH_TINT : BLENDS_WITHOUT_TINT;
}
const blendOf = (t: DBufferTarget): readonly [number, number, number, number] => Object.freeze([BLEND_FACTORS[t.colorBlend[0]], BLEND_FACTORS[t.colorBlend[1]], BLEND_FACTORS[t.alphaBlend[0]], BLEND_FACTORS[t.alphaBlend[1]]] as const);
const BLENDS_WITH_TINT = Object.freeze(DBUFFER_LAYOUT.map(blendOf));
const BLENDS_WITHOUT_TINT = Object.freeze(DBUFFER_LAYOUT.filter((t) => t.name !== "db3").map(blendOf));

/**
 * Adds camera `index`'s cull task, its geometry pass when the plan has one (depth-tested against `geometryDepth`), and,
 * with `writeBack`, the copy of its view depth and the write-back of meshes kept out of it.
 */
export function addGeometryPasses(
  graph: FrameGraph,
  scene: Scene,
  o: { index: number; camera: TargetCamera; size: Size; plan: CameraPassPlan; geometryDepth: FrameGraphTextureHandle | null; shadowGenerators: FrameGraphShadowGeneratorTask[]; writeBack: boolean },
): GeometryPasses {
  const { index: i, camera, size, plan } = o;
  // Frustum culling: Babylon's frame graph object renderer draws every mesh in its list, so without
  // this every mesh in the scene was drawn (and readied) by every camera, on screen or not.
  // ADR 0542 §3: each view culls its own object list (`CameraView.objects`, set each frame by the frame); by default
  // every mesh in the scene (the scene's own list, so new meshes join at once).
  const objects = new FrameGraphObjectList();
  objects.meshes = scene.meshes;
  objects.particleSystems = scene.particleSystems;
  const cull = new FrameGraphCullObjectsTask(`cull${i}`, graph, scene);
  cull.camera = camera;
  cull.objectList = objects;
  graph.addTask(cull);

  // The geometry pass first (view depth and normals): ambient occlusion and depth of field read it after
  // the render pass, and what the render pass draws last (particles) may sample its depth (ADR 0109).
  let geometry: FrameGraphGeometryRendererTask | null = null;
  if (plan.geometry) {
    geometry = new FrameGraphGeometryRendererTask(`geometry${i}`, graph, scene);
    geometry.camera = camera;
    geometry.objectList = cull.outputObjectList;
    geometry.size = { width: size.width, height: size.height };
    geometry.sizeIsPercentage = false; // the default reads the size as a percentage of the canvas
    geometry.samples = 1;
    if (o.geometryDepth) geometry.depthTexture = o.geometryDepth; // depth-tested, like the render pass
    // The render pass's shadow maps: Babylon switches off every light's shadows for a pass that has no map for it and
    // back on after, and each switch marks every mesh it lights as needing new shader defines (`setShadowEnabled`).
    geometry.shadowGenerators = o.shadowGenerators;
    geometry.textureDescriptions = [
      // ADR 0759: 32-bit float where the device can render and filter it (the AO and depth-of-field passes sample with
      // filtering; WebGPU filters 32-bit float only with `float32-filterable`), else half float. Half float steps 3 cm at
      // 40 m, and what rebuilds positions or normals from it (decals, contact shadows, SSR) shows the steps as contours.
      { type: Constants.PREPASS_DEPTH_TEXTURE_TYPE, textureType: viewDepthType(scene), textureFormat: Constants.TEXTUREFORMAT_R },
    ];
    if (plan.geometry.normals) geometry.textureDescriptions.push({ type: Constants.PREPASS_NORMAL_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: Constants.TEXTUREFORMAT_RGBA });
    // ADR 0685: motion vectors. TAA reprojects through the linear ones (the engine's resolve, `temporalAA.ts`); Babylon's motion
    // blur decodes the other encoding (cube-rooted, biased, alpha as coverage), so it gets its own target.
    // ADR 0780 §1.4: on an upscaling camera it's RGBA, its blue the material's `reactive` (`geometryFlags.ts`), which the
    // reactive mask copies into its composition channel.
    if (plan.geometry.velocity) geometry.textureDescriptions.push({ type: Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: plan.geometry.reactive ? Constants.TEXTUREFORMAT_RGBA : Constants.TEXTUREFORMAT_RG });
    // The geometry pass reads instances' previous world matrices (instanced and thin-instance batches: LOD levels, auto
    // batching), which Babylon keeps only while the scene asks for them: without, their buffers were unbound, the
    // motion vectors garbage and the TAA history of every batched mesh flickered. Never switched back off (cheap).
    if (plan.geometry.velocity || plan.geometry.blurVelocity) scene.needsPreviousWorldMatrices = true;
    if (plan.geometry.blurVelocity) geometry.textureDescriptions.push({ type: Constants.PREPASS_VELOCITY_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: Constants.TEXTUREFORMAT_RGBA });
    // ADR 0687: specular colour and smoothness for screen-space reflections, albedo for screen-space GI (8 bits each).
    if (plan.geometry.reflectivity) geometry.textureDescriptions.push({ type: Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE, textureFormat: Constants.TEXTUREFORMAT_RGBA });
    if (plan.geometry.albedo) geometry.textureDescriptions.push({ type: Constants.PREPASS_ALBEDO_TEXTURE_TYPE, textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE, textureFormat: Constants.TEXTUREFORMAT_RGBA });
    // ADR 0663: meshes kept out of the scene depth are skipped as Babylon skips materials that don't write depth
    // (ready while pre-warming, so they don't hold the pass back).
    const renderer = geometry.objectRenderer;
    drawGeometryOnly(renderer, scene); // ADR 0732: no lighting for a colour nothing keeps
    // ADR 0779 §4: of the transparent draws, only those with `depthPrepass`, solid where alpha reaches the threshold.
    drawDepthPrepassTransparents(renderer);
    const ready = renderer.customIsReadyFunction;
    renderer.customIsReadyFunction = (mesh, refreshRate, preWarm) => (keptOutOfSceneDepth(mesh) ? !!preWarm : ready ? ready(mesh, refreshRate, preWarm) : mesh.isReady(!!preWarm || refreshRate === 0));
    graph.addTask(geometry);
    const drawn = geometry.geometryViewDepthTexture;
    const depthOf = () => graph.textureManager.getTextureFromHandle(drawn);
    geometry.onAfterTaskExecute.add(() => {
      viewDepthDrawn(camera, depthOf); // ADR 0740
      clusterViewDepthDrawn(camera, depthOf); // ADR 0781 §4: the cluster view's pyramid
    });
  }

  // ADR 0663: opaque meshes kept out of the geometry pass are written back into it before anything reads it, once its
  // view depth is copied for them (they read what is behind them while the render pass draws them).
  let behind: FrameGraphCopyToTextureTask | null = null;
  const depthDrawn = geometry ? [geometry] : [];
  // ADR 0781 §4: the late pass of the camera's cluster view, into the geometry pass's targets (off in frames without one).
  if (geometry && scene.getEngine().isWebGPU) {
    const drawn = geometry.geometryViewDepthTexture;
    const late = new FrameGraphDepthWriteBackTask(`clusterLate${i}`, graph, scene, geometry, () => true);
    addClusterLatePass(scene, camera, late, () => graph.textureManager.getTextureFromHandle(drawn));
    graph.addTask(late);
    depthDrawn.push(late);
  }
  if (o.writeBack && geometry) {
    behind = new FrameGraphCopyToTextureTask(`depthBehind${i}`, graph);
    behind.sourceTexture = geometry.geometryViewDepthTexture;
    behind.targetTexture = graph.textureManager.createRenderTargetTexture(`depthBehind${i}`, { size, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [viewDepthType(scene)], formats: [Constants.TEXTUREFORMAT_R], useSRGBBuffers: [false], labels: [`depthBehind${i}`] } });
    graph.addTask(behind);
    const writeBack = new FrameGraphDepthWriteBackTask(`depthWriteBack${i}`, graph, scene, geometry);
    graph.addTask(writeBack);
    depthDrawn.push(writeBack);
  }
  const surface: GeometryHandles | null = geometry
    ? {
        geometryViewDepthTexture: geometry.geometryViewDepthTexture,
        geometryViewNormalTexture: geometry.geometryViewNormalTexture,
        geometryReflectivityTexture: geometry.geometryReflectivityTexture,
        geometryAlbedoTexture: geometry.geometryAlbedoTexture,
        geometryLinearVelocityTexture: geometry.geometryLinearVelocityTexture,
        geometryVelocityTexture: geometry.geometryVelocityTexture,
      }
    : null;
  return { objects, cull, culled: cull.outputObjectList, geometry, behind, depthDrawn, surface };
}

/**
 * The view depth texture `handle` of the built `graph` as `camera`'s `SceneDepth`: `held` (wrapped earlier) with this
 * frame's near and far planes, or a new wrapping; null while the texture isn't allocated.
 */
export function wrapSceneDepth(graph: FrameGraph, handle: FrameGraphTextureHandle, camera: TargetCamera, held: SceneDepth | null): SceneDepth | null {
  let depth = held;
  if (!depth) {
    const internal = graph.textureManager.getTextureFromHandle(handle);
    if (!internal) return null;
    depth = { texture: new ThinTexture(internal), internal, width: internal.width, height: internal.height, near: camera.minZ, far: camera.maxZ };
  }
  depth.near = camera.minZ;
  depth.far = camera.maxZ;
  return depth;
}

/**
 * ADR 0663: draws the meshes written back into the scene depth (`keepOutOfSceneDepth` with `writeBack`) into an earlier
 * geometry pass's own textures (view depth, normals), without clearing them, depth-tested against its depth buffer: so
 * where such a mesh is nearer than what the pass drew, the scene depth holds the mesh. Only those meshes are drawn.
 */
class FrameGraphDepthWriteBackTask extends FrameGraphGeometryRendererTask {
  private attachments: number[] | null = null;

  constructor(
    name: string,
    graph: FrameGraph,
    scene: Scene,
    readonly geometry: FrameGraphGeometryRendererTask,
    draws: (mesh: AbstractMesh) => boolean = writtenBack,
  ) {
    super(name, graph, scene);
    this.camera = geometry.camera;
    this.objectList = geometry.objectList;
    this.size = { ...geometry.size };
    this.sizeIsPercentage = geometry.sizeIsPercentage;
    this.samples = geometry.samples;
    this.depthTexture = geometry.outputDepthTexture;
    this.textureDescriptions = geometry.textureDescriptions.map((d) => ({ ...d }));
    this.shadowGenerators = geometry.shadowGenerators; // so it doesn't switch the lights' shadows either
    drawGeometryOnly(this.objectRenderer, scene);
    this.objectRenderer.customIsReadyFunction = (mesh, refreshRate, preWarm) => (draws(mesh) ? mesh.isReady(!!preWarm || refreshRate === 0) : !!preWarm);
  }

  getClassName(): string {
    return "FrameGraphDepthWriteBackTask";
  }

  /** The geometry pass's textures, in the order of its descriptions (so each material output lands in its own). */
  protected override _getTargetHandles(): FrameGraphTextureHandle[] {
    const g = this.geometry;
    return this.textureDescriptions.map((d) => {
      switch (d.type) {
        case Constants.PREPASS_NORMAL_TEXTURE_TYPE:
          return g.geometryViewNormalTexture;
        case Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE: // ADR 0685: written-back meshes write their motion too
          return g.geometryLinearVelocityTexture;
        case Constants.PREPASS_VELOCITY_TEXTURE_TYPE:
          return g.geometryVelocityTexture;
        case Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE: // ADR 0687
          return g.geometryReflectivityTexture;
        case Constants.PREPASS_ALBEDO_TEXTURE_TYPE:
          return g.geometryAlbedoTexture;
        default:
          return g.geometryViewDepthTexture;
      }
    });
  }

  /** Depth states only: what the geometry pass drew stays (Babylon's geometry pass clears its textures here). */
  protected override _prepareRendering(context: FrameGraphRenderContext, depthEnabled: boolean): number[] {
    context.setDepthStates(this.depthTest && depthEnabled, this.depthWrite && depthEnabled);
    return (this.attachments ??= this._engine.buildTextureLayout(this.textureDescriptions.map(() => false)));
  }
}
