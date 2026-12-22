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
 *
 * ADR 0779 §2: the queues draw in Godot 4 Forward+'s order (`RenderForwardClustered::_render_scene`,
 * `servers/rendering/renderer_rd/forward_clustered/render_forward_clustered.cpp:1461-2653`):
 * 1. the opaque queues: opaque, cutout, then the sky (`queues.ts` sorts it last; Godot's sky draw follows the opaque
 *    pass);
 * 2. decals, on the opaque image before anything finishes it;
 * 3. the passes that finish the opaque image (subsurface, SSGI, SSR, the fog's apply: `splitTransparent`);
 * 4. the scene colour copy (Godot's `copy_effects->copy_to_fb_rect` into the mipmapped back buffer, the
 *    `screen_texture` its refractive materials read), when the scene has a transmissive material;
 * 5. the transmissive queue, then the transparent queue, sorted together (`queues.ts`, ADR 0779 §5).
 * Unsplit, one pass draws them all in that order: Babylon's opaque list, then its alpha-test list (the sky last), then
 * its blended list (decals first by their band and queue). Split, the render pass draws step 1, a pass of its own step 2
 * (`decals`), and a second pass, over the finished image, step 5.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphRenderPass } from "@babylonjs/core/FrameGraph/Passes/renderPass.js";
import { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import type { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { ObjectRendererOptions } from "@babylonjs/core/Rendering/objectRenderer.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { onceWarner } from "../../core/onceWarnings";
import { reclusterForNextCamera } from "./lighting";
import { unmarked } from "./materialDirty";
import { meshQueues, queueBit, sortByQueues } from "./queues";

const warnOnce = onceWarner({ prefix: "[myco] " });

/** The camera's render pass, which also declares the textures its objects sample behind the graph's back. */
class FrameGraphSceneRendererTask extends FrameGraphObjectRendererTask {
  /** Textures the pass's materials sample (the scene depth, the depth behind written-back meshes): kept until it has run. */
  readonly reads: FrameGraphTextureHandle[] = [];
  /** ADR 0691 §2: the diffuse target, the second colour attachment PBR materials write their irradiance to; or null. */
  diffuse: FrameGraphTextureHandle | null = null;
  /** With a diffuse target: the attachment layout binding the image alone (what every effect but PBR draws into). */
  private colorOnly: number[] | null = null;

  constructor(name: string, graph: FrameGraph, scene: Scene, options?: ObjectRendererOptions) {
    super(name, graph, scene, options);
    this.objectRenderer.onInitRenderingObservable.add(() => this.dropLeftTargets());
  }

  /**
   * Before each frame's draws: a pass without a diffuse target has no geometry-rendering configuration, so one on its
   * render pass id is another pass's. Ids are reused (ADR 0716) and Babylon binds a draw's colour targets from the
   * configuration of the id being drawn, so with one left there the pass's first lit draw would begin it with a second
   * target the pass doesn't have, and every draw would be recorded for it (WebGPU: "Attachment state of
   * renderBundles[0] … is not compatible", the frame's commands refused). It is dropped, with the draws compiled for
   * it, and reported: nothing known leaves one.
   */
  private dropLeftTargets(): void {
    if (this.diffuse !== null) return;
    for (const id of this.objectRenderer.renderPassIds) {
      const left = MaterialHelperGeometryRendering.GetConfiguration(id) as { defines: Record<string, number> } | undefined;
      if (!left) continue;
      MaterialHelperGeometryRendering.DeleteConfiguration(id);
      MaterialHelperGeometryRendering.MarkAsDirty(id, this.objectList?.meshes ?? this._scene.meshes);
      warnOnce(
        `targets|${this.name}`,
        `The "${this.name}" pass found colour targets another pass set up on its render pass id (${id}: ${Object.keys(left.defines).join(", ") || "none named"}) and dropped them (ADR 0716). Drawn with them, WebGPU would have refused the frame ("Attachment state of renderBundles[0] … is not compatible"). Please report this message.`,
      );
    }
  }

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
  /** ADR 0779 §2 step 5: the decals drawn on the opaque image right after the render pass, or null (not split, or no decals). */
  decals: FrameGraphObjectRendererTask | null;
  /** ADR 0779 §2 step 7: the scene colour copy the transmissive queue samples, or null without a transmissive material. */
  sceneColor: FrameGraphSceneColorTask | null;
  /** ADR 0675, 0762: the transparent surfaces and particles drawn over the finished opaque image, or null when not split. */
  transparent: FrameGraphObjectRendererTask | null;
  /** The drawn image. */
  output: FrameGraphTextureHandle;
  /** ADR 0691 §3: the task `prepass` added just before the render pass, or null. */
  prepass: FrameGraphObjectRendererTask | null;
}

/**
 * A view's cull task as its passes take it (Babylon's `FrameGraphCullObjectsTask`, or a view's own): the list it leaves
 * each time it runs, and the task itself, which says when it has run.
 */
export type ViewCullTask = FrameGraphTask & {
  /** What it left the last time it ran. Until it first runs, what Babylon's `record()` put there: the list it culls. */
  readonly outputObjectList: FrameGraphObjectList;
};

export interface ScenePassOptions {
  index: number;
  camera: TargetCamera;
  /** The camera's colour and depth targets, cleared. */
  clear: FrameGraphClearTextureTask;
  /**
   * The camera's cull task (ADR 0816 §5): every pass here draws from what it leaves this frame, the render pass from the
   * list itself and the later passes of a split one from lists made of it each time it has run.
   */
  cull: ViewCullTask;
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
  /** ADR 0779 §2 step 5: the scene has decals, which a split render pass draws in a pass of their own (`decals`). */
  decals?: boolean;
  /**
   * ADR 0779 §2 steps 7–8: the scene has a transmissive material. The render pass splits (with or without
   * `splitTransparent`), and the finished opaque image is copied into a mip chain before the blended queues draw, in
   * frames whose camera has a transmissive draw in view.
   */
  transmissive?: boolean;
  /**
   * ADR 0780 §1.4: the camera upscales, and its reactive mask compares the final image with the opaque one: the render
   * pass splits and the copy is made in every frame, whether or not a transmissive draw is in view.
   */
  copyEveryFrame?: boolean;
  /** ADR 0784 §6: called once the copy is added, before the blended queues' pass (which keeps the copy alive past it). */
  afterSceneColor?: (sceneColor: FrameGraphSceneColorTask) => void;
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
  render.objectList = o.cull.outputObjectList;
  render.shadowGenerators = o.shadowGenerators;
  render.isMainObjectRenderer = i === 0;
  render.forceLayerMaskCheck = true; // editor-only meshes (EDITOR_LAYER_MASK) show to editor cameras only
  // Linear HDR out; the finish pass tone maps. Every object renderer here draws so, and a new one has its own pass: no
  // material to mark dirty (ADR 0698 §3).
  unmarked(scene, () => (render.disableImageProcessing = true));
  render.resolveMSAAColors = true; // the passes after it sample the resolved colours
  // ADR 0779 §5: the queues' sort (priority, band, sorting offset), here and in a scene.render() without a frame graph.
  sortByQueues(render.objectRenderer);
  sortByQueues(scene);
  graph.addTask(render);
  if (!o.splitTransparent && !o.transmissive && !o.copyEveryFrame) return { render, decals: null, sceneColor: null, transparent: null, output: render.outputTexture, prepass: before };

  // ADR 0675, 0779 §2: the render pass draws the opaque queues only (opaque, cutout, the sky); decals mark it; it's
  // finished (lit by screen-space GI and reflections, ADR 0762, and fogged from its view depth); its copy is taken for the
  // transmissive queue; then a second pass draws the blended queues and particles over it (they read the fog grid
  // themselves).
  render.renderTransparentMeshes = false;
  render.renderParticles = false;
  releaseUndrawn(render);
  const lists = new QueueLists(scene, o.cull);
  const decals = o.decals ? addDecalPass(graph, scene, o, render, lists) : null;
  o.splitTransparent?.(render.outputTexture, render);
  const sceneColor = o.transmissive || o.copyEveryFrame ? addSceneColorCopy(graph, i, render, lists, !!o.copyEveryFrame, !!o.transmissive) : null;
  if (sceneColor) o.afterSceneColor?.(sceneColor);
  const transparent = overImage(new FrameGraphSceneRendererTask(`renderTransparent${i}`, graph, scene, { enableClusteredLights: true }), scene, o, render);
  transparent.objectList = lists.blended;
  transparent.renderDepthOnlyMeshes = false;
  transparent.renderOpaqueMeshes = false;
  transparent.renderAlphaTestMeshes = false;
  if (sceneColor) transparent.reads.push(sceneColor.outputTexture); // sampled behind the graph's back (`refraction.ts`)
  releaseUndrawn(transparent);
  graph.addTask(transparent);
  return { render, decals, sceneColor, transparent, output: transparent.outputTexture, prepass: before };
}

/**
 * A pass drawing over the render pass's image, as the render pass does (its camera, depth, shadow maps, reads, the
 * queues' sort, linear HDR), re-clustering the lights for its camera.
 */
function overImage(task: FrameGraphSceneRendererTask, scene: Scene, o: ScenePassOptions, render: FrameGraphSceneRendererTask): FrameGraphSceneRendererTask {
  task.reads.push(...render.reads);
  task.objectRenderer.onInitRenderingObservable.add(() => reclusterForNextCamera(scene), undefined, true);
  task.targetTexture = render.outputTexture;
  if (o.depth !== null) task.depthTexture = render.outputDepthTexture;
  task.camera = o.camera;
  task.shadowGenerators = o.shadowGenerators;
  task.forceLayerMaskCheck = true;
  unmarked(scene, () => (task.disableImageProcessing = true));
  task.resolveMSAAColors = true;
  sortByQueues(task.objectRenderer);
  return task;
}

/**
 * ADR 0779 §2 step 5: the decals, drawn on the opaque image right after the render pass, before the passes that finish
 * it (SSR reflects them, the fog's apply fogs them). Their own pass draws into the image alone: under skin's subsurface
 * pass the render pass also writes the diffuse target, which a blended decal must not reach. Decals test no depth
 * (`decals.ts`), so the pass binds none.
 */
function addDecalPass(graph: FrameGraph, scene: Scene, o: ScenePassOptions, render: FrameGraphSceneRendererTask, lists: QueueLists): FrameGraphSceneRendererTask {
  const task = overImage(new FrameGraphSceneRendererTask(`decals${o.index}`, graph, scene, { enableClusteredLights: true }), scene, o, render);
  task.depthTexture = undefined;
  task.objectList = lists.decals;
  task.renderDepthOnlyMeshes = false;
  task.renderOpaqueMeshes = false;
  task.renderAlphaTestMeshes = false;
  task.renderParticles = false;
  task.renderSprites = false;
  releaseUndrawn(task);
  graph.addTask(task);
  return task;
}

/**
 * ADR 0779 §2 step 7: the finished opaque image copied into a mip chain the transmissive queue samples (Godot 4 copies
 * the opaque image into its mipmapped back buffer before the alpha pass when a material reads the screen:
 * `copy_effects->copy_to_fb_rect`, `render_forward_clustered.cpp:1461-2653`). The target is allocated with the graph,
 * which has it only while the scene has a transmissive material; the copy runs only in frames whose camera has a
 * transmissive draw in view. ADR 0780 §1.4: an upscaling camera's copy runs every frame (`always`), for its reactive mask.
 */
function addSceneColorCopy(graph: FrameGraph, i: number, render: FrameGraphSceneRendererTask, lists: QueueLists, always: boolean, mips: boolean): FrameGraphSceneColorTask {
  const task = new FrameGraphSceneColorTask(`sceneColor${i}`, graph, always ? () => true : () => lists.transmissive, mips);
  task.sourceTexture = render.outputTexture;
  graph.addTask(task);
  return task;
}

/** The levels of a full mip chain for a `width` × `height` texture (down to 1×1). */
export const mipLevels = (width: number, height: number): number => Math.floor(Math.log2(Math.max(1, width, height))) + 1;

/**
 * ADR 0779 §2 step 7: copies its source into its target's level 0 and fills the target's mip chain, in frames `wanted`
 * says (a transmissive draw is in view); otherwise it does nothing, not even bind the target.
 */
export class FrameGraphSceneColorTask extends FrameGraphTask {
  sourceTexture: FrameGraphTextureHandle | undefined;
  /** The copy: linear HDR at the source's size with a full mip chain, allocated with the graph. */
  readonly outputTexture: FrameGraphTextureHandle;
  /** The scene's frame id when the copy last ran (it holds this frame's image only if that is the current one). */
  copiedFrame = -1;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly wanted: () => boolean,
    /** A mip chain, for the transmissive queue's rough refraction; without one (only the reactive mask reads it), level 0. */
    readonly mips = true,
  ) {
    super(name, graph);
    this.outputTexture = graph.textureManager.createDanglingHandle();
  }

  override getClassName(): string {
    return "FrameGraphSceneColorTask";
  }

  override record(): void {
    const source = this.sourceTexture;
    if (source === undefined) throw new Error(`FrameGraphSceneColorTask "${this.name}": sourceTexture is required`);
    const tm = this._frameGraph.textureManager;
    const size = tm.getTextureAbsoluteDimensions(source);
    const target = tm.createRenderTargetTexture(this.name, {
      size: { width: size.width, height: size.height },
      sizeIsPercentage: false,
      options: { createMipMaps: this.mips, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [this.name] },
    });
    tm.resolveDanglingHandle(this.outputTexture, target);
    const scene = this._frameGraph.scene;
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.addDependencies(source);
    pass.setRenderTarget(this.outputTexture);
    pass.setExecuteFunc((context) => {
      if (!this.wanted()) return;
      context.setTextureSamplingMode(source, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
      context.copyTexture(source);
      if (this.mips) {
        context.generateMipMaps();
        // Sampled at a level chosen by roughness (`textureLod`), between levels.
        context.setTextureSamplingMode(this.outputTexture, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
      }
      this.copiedFrame = scene.getFrameId();
    });
    const disabled = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    disabled.addDependencies(source);
    disabled.setRenderTarget(this.outputTexture);
    disabled.setExecuteFunc(() => {});
  }
}

const DECAL_BIT = queueBit("decal");
const BLENDED_BITS = queueBit("transmissive") | queueBit("transparent");
const TRANSMISSIVE_BIT = queueBit("transmissive");

/**
 * ADR 0732, 0779 §2: what a split render pass's later passes draw from the camera's culled list: the meshes with a decal
 * draw (the decal pass) and those with a blended draw (the transparent pass; Babylon readies and sorts every mesh of a
 * pass's list before it skips the opaque ones: in the tech demo over a thousand, for fifty draws), and whether a
 * transmissive draw is in view (the scene colour copy).
 *
 * ADR 0816 §5: made each time the camera's cull task has run, from what it left, so a pass that runs after the cull
 * draws from the cull of its own frame. Reading a list makes nothing: Babylon reads every object renderer's list at the
 * top of `scene.render()`, before the graph runs (`FrameGraph.findMainObjectRenderer`, looking for the main camera).
 * Made on a read, the lists came from the cull of the frame before, and in a new graph's first frame from the whole
 * scene (what the cull task holds until it first runs): a second camera waking drew, and compiled for its projection,
 * every blended mesh of the scene. Before the cull first runs the lists are empty and nothing is transmissive.
 *
 * The arrays are kept from frame to frame: nothing allocated per frame.
 */
class QueueLists {
  private readonly blendedMeshes: AbstractMesh[] = [];
  private readonly decalMeshes: AbstractMesh[] = [];
  private transmits = false;
  readonly blended: FrameGraphObjectList;
  readonly decals: FrameGraphObjectList;

  constructor(
    private readonly scene: Scene,
    cull: ViewCullTask,
  ) {
    const source = cull.outputObjectList;
    this.blended = {
      meshes: this.blendedMeshes,
      get particleSystems() {
        return source.particleSystems;
      },
      get spriteManagers() {
        return source.spriteManagers;
      },
    } as FrameGraphObjectList;
    this.decals = { meshes: this.decalMeshes, particleSystems: null } as unknown as FrameGraphObjectList;
    cull.onAfterTaskExecute.add(() => this.fill(source.meshes));
  }

  /** Whether a transmissive draw was in view when the camera's cull last ran. */
  get transmissive(): boolean {
    return this.transmits;
  }

  /** From `culled`, what the cull task left (null, Babylon's "no list": it culled nothing out of the scene's meshes). */
  private fill(culled: AbstractMesh[] | null): void {
    // Written by index, never `push`: the passes' object renderers watch these lists (Babylon's `_ObserveArray`), and a
    // `push` into an empty one marks every submesh of the scene light-dirty, so every draw worked out its defines again.
    const blended = this.blendedMeshes;
    const decals = this.decalMeshes;
    let b = 0, d = 0;
    this.transmits = false;
    const meshes = culled ?? this.scene.meshes;
    for (let k = 0; k < meshes.length; k++) {
      const mesh = meshes[k]!;
      const bits = meshQueues(mesh);
      if (bits & DECAL_BIT) decals[d++] = mesh;
      if (bits & BLENDED_BITS) blended[b++] = mesh;
      if (bits & TRANSMISSIVE_BIT) this.transmits = true;
    }
    blended.length = b;
    decals.length = d;
  }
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
