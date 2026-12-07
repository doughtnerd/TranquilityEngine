/**
 * A camera's render pass (part of the frame graph, ADR 0693): its objects drawn into its colour target in linear HDR,
 * with clustered lights re-clustered for it (ADR 0079), and, with volumetric fog (ADR 0675), split into an opaque pass
 * and a second pass for transparent surfaces and particles drawn over the fogged image.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphRenderPass } from "@babylonjs/core/FrameGraph/Passes/renderPass.js";
import { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import type { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { reclusterForNextCamera } from "./lighting";

/** The camera's render pass, which also declares the textures its objects sample behind the graph's back. */
class FrameGraphSceneRendererTask extends FrameGraphObjectRendererTask {
  /** Textures the pass's materials sample (the scene depth, the depth behind written-back meshes): kept until it has run. */
  readonly reads: FrameGraphTextureHandle[] = [];

  override record(skipCreationOfDisabledPasses?: boolean, additionalExecute?: (context: FrameGraphRenderContext) => void): FrameGraphRenderPass {
    const pass = super.record(skipCreationOfDisabledPasses, additionalExecute);
    if (this.reads.length) pass.addDependencies(this.reads);
    return pass;
  }
}

/** A camera's render pass, and its second pass for transparent surfaces and particles when split. */
export interface ScenePasses {
  render: FrameGraphObjectRendererTask;
  /** ADR 0675: the transparent surfaces and particles drawn over the fogged opaque image, or null when not split. */
  transparent: FrameGraphObjectRendererTask | null;
  /** The drawn image. */
  output: FrameGraphTextureHandle;
}

export interface ScenePassOptions {
  index: number;
  camera: TargetCamera;
  /** The camera's colour and depth targets, cleared. */
  clear: FrameGraphClearTextureTask;
  /** What the camera's cull task leaves. */
  objects: FrameGraphObjectList;
  shadowGenerators: FrameGraphShadowGeneratorTask[];
  /** Textures its materials sample behind the graph's back (scene depth, fog grid, contact-shadow mask…). */
  reads: FrameGraphTextureHandle[];
  /** Called just before the camera draws its objects. */
  beforeDraw: () => void;
  /**
   * ADR 0675: draw the opaque scene alone, call this with its colour (the volumetric fog applies itself to it), then
   * draw the transparent surfaces and particles over it in a second pass; null: one pass draws everything.
   */
  splitTransparent: ((opaque: FrameGraphTextureHandle) => void) | null;
}

/** Adds camera `o.index`'s render pass (and, split, its transparent pass) to `graph`. */
export function addScenePasses(graph: FrameGraph, scene: Scene, o: ScenePassOptions): ScenePasses {
  const { index: i, camera, clear } = o;
  // Clustered lights (ADR 0079): the task runs the clustering pass before drawing. Babylon clusters
  // once a frame, for the first camera; first in line, this makes it cluster again for this one.
  const render = new FrameGraphSceneRendererTask(`render${i}`, graph, scene, { enableClusteredLights: true });
  // The scene depth is sampled while the camera draws (soft particles, decals; ADR 0109), and the depth behind
  // written-back meshes by those meshes (ADR 0663).
  render.reads.push(...o.reads);
  render.objectRenderer.onInitRenderingObservable.add(() => reclusterForNextCamera(scene), undefined, true);
  render.objectRenderer.onBeforeRenderObservable.add(() => {
    o.beforeDraw();
    // The frame graph doesn't raise the scene's before-camera-render observable, which scene.render() without one
    // does for each camera: raise it here, before this camera draws (ADR 0444: quad batches' per-camera matrices).
    scene.onBeforeCameraRenderObservable.notifyObservers(camera);
  });
  render.targetTexture = clear.outputTexture;
  if (clear.depthTexture) render.depthTexture = clear.outputDepthTexture;
  render.camera = camera;
  render.objectList = o.objects;
  render.shadowGenerators = o.shadowGenerators;
  render.isMainObjectRenderer = i === 0;
  render.forceLayerMaskCheck = true; // editor-only meshes (EDITOR_LAYER_MASK) show to editor cameras only
  render.disableImageProcessing = true; // linear HDR out; the finish pass tone maps
  render.resolveMSAAColors = true; // the passes after it sample the resolved colours
  graph.addTask(render);
  if (!o.splitTransparent) return { render, transparent: null, output: render.outputTexture };

  // ADR 0675: the render pass draws the opaque scene only; it's fogged from its view depth, then a second pass draws the
  // transparent surfaces and particles over it (they read the grid themselves).
  render.renderTransparentMeshes = false;
  render.renderParticles = false;
  releaseUndrawn(render);
  o.splitTransparent(render.outputTexture);
  const transparent = new FrameGraphSceneRendererTask(`renderTransparent${i}`, graph, scene, { enableClusteredLights: true });
  transparent.reads.push(...render.reads);
  transparent.objectRenderer.onInitRenderingObservable.add(() => reclusterForNextCamera(scene), undefined, true);
  transparent.targetTexture = render.outputTexture;
  if (clear.depthTexture) transparent.depthTexture = render.outputDepthTexture;
  transparent.camera = camera;
  transparent.objectList = o.objects;
  transparent.shadowGenerators = o.shadowGenerators;
  transparent.forceLayerMaskCheck = true;
  transparent.disableImageProcessing = true;
  transparent.resolveMSAAColors = true;
  transparent.renderDepthOnlyMeshes = false;
  transparent.renderOpaqueMeshes = false;
  transparent.renderAlphaTestMeshes = false;
  releaseUndrawn(transparent);
  graph.addTask(transparent);
  return { render, transparent, output: transparent.outputTexture };
}

/**
 * After a render pass that skips some of the submeshes it sorts (ADR 0675's split opaque and transparent passes), clear
 * the "active this pass" mark Babylon put on each skipped submesh's mesh. Babylon clears it only when the mesh draws, and
 * an instance's source mesh that keeps it is skipped by every later pass, so every instanced mesh vanished while
 * volumetric fog was on. Babylon's shadow generator does the same for the transparent submeshes it skips.
 */
function releaseUndrawn(task: FrameGraphObjectRendererTask): void {
  const renderer = task.objectRenderer;
  renderer.onFinishRenderingObservable.add(() => {
    const groups = (renderer as unknown as { _renderingManager: { _renderingGroups: (RenderingGroupLists | undefined)[] } })._renderingManager._renderingGroups;
    for (const g of groups) {
      if (!g) continue;
      if (!renderer.renderDepthOnlyMeshes) release(g._depthOnlySubMeshes);
      if (!renderer.renderOpaqueMeshes) release(g._opaqueSubMeshes);
      if (!renderer.renderAlphaTestMeshes) release(g._alphaTestSubMeshes);
      if (!renderer.renderTransparentMeshes) release(g._transparentSubMeshes);
    }
  });
}

interface SubMeshList {
  data: { getEffectiveMesh(): { _internalAbstractMeshDataInfo: { _isActiveIntermediate: boolean } } }[];
  length: number;
}
interface RenderingGroupLists {
  _depthOnlySubMeshes: SubMeshList;
  _opaqueSubMeshes: SubMeshList;
  _alphaTestSubMeshes: SubMeshList;
  _transparentSubMeshes: SubMeshList;
}

function release(list: SubMeshList | undefined): void {
  if (!list) return;
  for (let k = 0; k < list.length; k++) list.data[k]!.getEffectiveMesh()._internalAbstractMeshDataInfo._isActiveIntermediate = false;
}
