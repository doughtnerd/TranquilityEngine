/**
 * A camera's render pass (part of the frame graph, ADR 0693): its objects drawn into its colour target in linear HDR,
 * with clustered lights re-clustered for it (ADR 0079), and, with volumetric fog (ADR 0675), skin's subsurface pass (ADR
 * 0691) or screen-space GI or reflections (ADR 0762), split into an opaque pass and a second pass for transparent
 * surfaces and particles drawn over the opaque image once those have finished it.
 *
 * ADR 0691 §2: with skin's subsurface pass the opaque pass also writes a second colour target, the diffuse target. It
 * registers a Babylon geometry-rendering configuration for its own render pass id (as Babylon's geometry renderer task
 * does for its passes): PBR materials then compile with `PREPASS`, writing their lit colour to the image (attachment 0,
 * `PREPASS_COLOR_INDEX`) and their irradiance to the diffuse target (attachment 1, `PREPASS_IRRADIANCE_INDEX`), where a
 * skin material overwrites it (`subsurfaceOutput.ts`); every other effect draws into the image alone. So the transparent
 * surfaces, drawn afterwards in their own pass, never reach the diffuse target.
 *
 * ADR 0691 §3: a task can be put right before the render pass, drawing into the same cleared targets (hair's depth
 * prepass): the render pass then draws into that task's outputs.
 *
 * ADR 0743: the render pass draws into the depth it is given (`depth`): its own, cleared, or the geometry pass's.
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
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { reclusterForNextCamera } from "./lighting";
import { unmarked } from "./materialDirty";

/** The camera's render pass, which also declares the textures its objects sample behind the graph's back. */
class FrameGraphSceneRendererTask extends FrameGraphObjectRendererTask {
  /** Textures the pass's materials sample (the scene depth, the depth behind written-back meshes): kept until it has run. */
  readonly reads: FrameGraphTextureHandle[] = [];
  /** ADR 0691 §2: the diffuse target, the second colour attachment PBR materials write their irradiance to; or null. */
  diffuse: FrameGraphTextureHandle | null = null;
  /** With a diffuse target: the attachment layout binding the image alone (what every effect but PBR draws into). */
  private colorOnly: number[] | null = null;

  override record(skipCreationOfDisabledPasses?: boolean, additionalExecute?: (context: FrameGraphRenderContext) => void): FrameGraphRenderPass {
    if (this.diffuse !== null) this.registerDiffuseTarget();
    const pass = super.record(skipCreationOfDisabledPasses, additionalExecute);
    if (this.reads.length) pass.addDependencies(this.reads);
    return pass;
  }

  /**
   * ADR 0691 §2: draw into the image and the diffuse target, with a geometry-rendering configuration for this pass that
   * puts PBR's lit colour in the first and its irradiance in the second, and binds the image alone for other effects.
   */
  private registerDiffuseTarget(): void {
    const color = Array.isArray(this.targetTexture) ? this.targetTexture[0]! : this.targetTexture;
    this.targetTexture = [color, this.diffuse!];
    const id = this.objectRenderer.renderPassId;
    const configuration = MaterialHelperGeometryRendering.CreateConfiguration(id);
    configuration.defines["PREPASS_COLOR_INDEX"] = 0;
    configuration.defines["PREPASS_IRRADIANCE_INDEX"] = 1;
    this.colorOnly = this._engine.buildTextureLayout([true, false]);
    MaterialHelperGeometryRendering._PrepareConfiguration(id, this._engine.buildTextureLayout([true, true]), this.colorOnly);
    MaterialHelperGeometryRendering.MarkAsDirty(id, this.objectList.meshes ?? this._scene.meshes);
  }

  /** With a diffuse target, start with the image alone bound: effects that draw outside a material bind nothing more. */
  protected override _prepareRendering(context: FrameGraphRenderContext, depthEnabled: boolean): number[] | null {
    const attachments = super._prepareRendering(context, depthEnabled);
    return this.colorOnly ?? attachments;
  }

  override dispose(): void {
    if (this.colorOnly) MaterialHelperGeometryRendering.DeleteConfiguration(this.objectRenderer.renderPassId);
    super.dispose();
  }
}

/** A camera's render pass, and its second pass for transparent surfaces and particles when split. */
export interface ScenePasses {
  render: FrameGraphObjectRendererTask;
  /** ADR 0675, 0762: the transparent surfaces and particles drawn over the finished opaque image, or null when not split. */
  transparent: FrameGraphObjectRendererTask | null;
  /** The drawn image. */
  output: FrameGraphTextureHandle;
  /** ADR 0691 §3: the task `prepass` added just before the render pass, or null. */
  prepass: FrameGraphObjectRendererTask | null;
}

export interface ScenePassOptions {
  index: number;
  camera: TargetCamera;
  /** The camera's colour and depth targets, cleared. */
  clear: FrameGraphClearTextureTask;
  /** What the camera's cull task leaves. */
  objects: FrameGraphObjectList;
  shadowGenerators: FrameGraphShadowGeneratorTask[];
  /** The depth buffer the passes test and write: `clear`'s own, or the geometry pass's, already drawn (ADR 0743); null: none. */
  depth: FrameGraphTextureHandle | null;
  /** Textures its materials sample behind the graph's back (scene depth, fog grid, contact-shadow mask…). */
  reads: FrameGraphTextureHandle[];
  /** Called just before the camera draws its objects. */
  beforeDraw: () => void;
  /**
   * ADR 0675: draw the opaque scene alone, call this with its colour and the opaque pass's task (the passes that finish
   * the opaque image add themselves here and leave their result in it: skin's subsurface pass, screen-space GI and
   * reflections, ADR 0762, and the volumetric fog's apply), then draw the transparent surfaces and particles over it in a
   * second pass; null: one pass draws everything.
   */
  splitTransparent: ((opaque: FrameGraphTextureHandle, render: FrameGraphObjectRendererTask) => void) | null;
  /**
   * ADR 0691 §2: the diffuse target the opaque pass also writes (PBR's irradiance; skin's diffuse light and profile id),
   * cleared beforehand; null: none. Needs `splitTransparent`, so the transparent surfaces draw into the image alone.
   */
  diffuse: FrameGraphTextureHandle | null;
  /**
   * ADR 0691 §3: adds a task that draws into the cleared targets just before the render pass (hair's depth prepass),
   * given the render pass's task (not yet added: its render pass id is set); the render pass draws into its outputs.
   * Null: none.
   */
  prepass: ((render: FrameGraphObjectRendererTask) => FrameGraphObjectRendererTask) | null;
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
  render.diffuse = o.diffuse;
  render.objectRenderer.onInitRenderingObservable.add(() => reclusterForNextCamera(scene), undefined, true);
  render.objectRenderer.onBeforeRenderObservable.add(() => {
    o.beforeDraw();
    // The frame graph doesn't raise the scene's before-camera-render observable, which scene.render() without one
    // does for each camera: raise it here, before this camera draws (ADR 0444: quad batches' per-camera matrices).
    scene.onBeforeCameraRenderObservable.notifyObservers(camera);
  });
  const before = o.prepass ? o.prepass(render) : null;
  render.targetTexture = before ? before.outputTexture : clear.outputTexture;
  if (o.depth !== null) render.depthTexture = before ? before.outputDepthTexture : o.depth;
  render.camera = camera;
  render.objectList = o.objects;
  render.shadowGenerators = o.shadowGenerators;
  render.isMainObjectRenderer = i === 0;
  render.forceLayerMaskCheck = true; // editor-only meshes (EDITOR_LAYER_MASK) show to editor cameras only
  // Linear HDR out; the finish pass tone maps. Every object renderer here draws so, and a new one has its own pass: no
  // material to mark dirty (ADR 0698 §3).
  unmarked(scene, () => (render.disableImageProcessing = true));
  render.resolveMSAAColors = true; // the passes after it sample the resolved colours
  graph.addTask(render);
  if (!o.splitTransparent) return { render, transparent: null, output: render.outputTexture, prepass: before };

  // ADR 0675: the render pass draws the opaque scene only; it's finished (lit by screen-space GI and reflections, ADR 0762,
  // and fogged from its view depth), then a second pass draws the transparent surfaces and particles over it (they read
  // the fog grid themselves).
  render.renderTransparentMeshes = false;
  render.renderParticles = false;
  releaseUndrawn(render);
  o.splitTransparent(render.outputTexture, render);
  const transparent = new FrameGraphSceneRendererTask(`renderTransparent${i}`, graph, scene, { enableClusteredLights: true });
  transparent.reads.push(...render.reads);
  transparent.objectRenderer.onInitRenderingObservable.add(() => reclusterForNextCamera(scene), undefined, true);
  transparent.targetTexture = render.outputTexture;
  if (o.depth !== null) transparent.depthTexture = render.outputDepthTexture;
  transparent.camera = camera;
  transparent.objectList = blendedOf(o.objects);
  transparent.shadowGenerators = o.shadowGenerators;
  transparent.forceLayerMaskCheck = true;
  unmarked(scene, () => (transparent.disableImageProcessing = true));
  transparent.resolveMSAAColors = true;
  transparent.renderDepthOnlyMeshes = false;
  transparent.renderOpaqueMeshes = false;
  transparent.renderAlphaTestMeshes = false;
  releaseUndrawn(transparent);
  graph.addTask(transparent);
  return { render, transparent, output: transparent.outputTexture, prepass: before };
}

/**
 * ADR 0732: `objects` with only the meshes that blend, read when the transparent pass runs. Babylon readies and sorts
 * every mesh of a pass's list before it skips the opaque ones: in the tech demo over a thousand, for fifty draws.
 */
function blendedOf(objects: FrameGraphObjectList): FrameGraphObjectList {
  return {
    get meshes() {
      return objects.meshes?.filter(blends) ?? null;
    },
    get particleSystems() {
      return objects.particleSystems;
    },
    get spriteManagers() {
      return objects.spriteManagers;
    },
  } as FrameGraphObjectList;
}

/** Whether Babylon would sort one of the mesh's submeshes as transparent (an instance: its source's, which it draws with). */
function blends(mesh: AbstractMesh): boolean {
  const drawn = mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : mesh;
  for (const s of drawn.subMeshes ?? []) if (s.getMaterial()?.needAlphaBlendingForMesh(drawn)) return true;
  return false;
}

/**
 * After a render pass that skips some of the submeshes it sorts (ADR 0675's split opaque and transparent passes), clear
 * the "active this pass" mark Babylon put on each skipped submesh's mesh. Babylon clears it only when the mesh draws, and
 * an instance's source mesh that keeps it is skipped by every later pass, so every instanced mesh vanished while
 * volumetric fog was on. Babylon's shadow generator does the same for the transparent submeshes it skips.
 */
export function releaseUndrawn(task: FrameGraphObjectRendererTask): void {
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
