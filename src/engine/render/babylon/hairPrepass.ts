/**
 * Hair's depth prepass (ADR 0691 §3; part of the frame graph, ADR 0693): before a camera's render pass, the meshes that
 * draw with a hair material are drawn into its colour and depth targets with colour writes off, so the depth buffer
 * holds the nearest hair layer that survives the alpha test. The render pass then draws hair without writing depth (the
 * hair plugin's `hardBindForSubMesh`, `hairMaterial.ts`), and the default less-or-equal test lets only that layer
 * through, so dense cards shade each pixel once rather than once per layer.
 *
 * What the prepass draws is hair's own material: with colour writes off Babylon compiles its `DEPTHPREPASS` variant for
 * this pass, which runs the material up to its alpha test (the hair threshold, hashed with the same per-frame salt as the
 * render pass under TAA, or a hair graph's clip) and stops there, writing no colour and lighting nothing. So the prepass
 * and the render pass cover exactly the same pixels, and the render pass keeps its alpha test: a fragment the test
 * dropped in front of the nearest kept layer is still dropped. The two are different programs, so the render pass tests
 * less-or-equal rather than equal: both compute the position the same way, and a last-bit difference would cost a
 * hair pixel with an equal test.
 *
 * It draws only the alpha-tested submeshes of meshes with a hair material (a multi-material with one included), from the
 * camera's culled list, and records its run on the scene's hair (`HairScene`) so the render pass that follows knows which
 * submeshes it drew. The shadow maps and the geometry pass are untouched: they draw hair with its own alpha test as
 * before.
 *
 * Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { hairScene, type HairScene } from "./hairMaterial";
import { releaseUndrawn } from "./scenePasses";
import { unmarked } from "./materialDirty";

/** @internal A camera's hair depth prepass: hair's alpha-tested submeshes, depth only, before its render pass. */
export class FrameGraphHairPrepassTask extends FrameGraphObjectRendererTask {
  /** The culled meshes that draw with hair, refilled each time the pass draws (or checks readiness). */
  private readonly hairMeshes: AbstractMesh[] = [];
  private readonly hairs: HairScene;

  /** `colourPass`: the render pass id of the camera's render pass, whose hair draws follow this one. */
  constructor(
    name: string,
    graph: FrameGraph,
    scene: Scene,
    readonly colourPass: number,
  ) {
    super(name, graph, scene);
    this.hairs = hairScene(scene);
    const engine = scene.getEngine();
    const renderer = this.objectRenderer;
    const meshes = this.hairMeshes;
    renderer.getCustomRenderList = (_layer, list, length) => {
      meshes.length = 0;
      if (list) for (let k = 0; k < length; k++) if (this.hairs.isHair(list[k]!)) meshes.push(list[k]!);
      return meshes;
    };
    // A run (around the draws themselves, which Babylon's readiness checks don't reach): a new count that marks what it
    // draws, and once it has drawn, the camera's render pass is the one whose hair follows it.
    renderer.onBeforeRenderingManagerRenderObservable.add(() => {
      this.hairs.prepassId = renderer.renderPassId;
      this.hairs.colourPass = -1;
      this.hairs.prepassFrame = engine.frameId;
      this.hairs.run++;
    });
    renderer.onAfterRenderingManagerRenderObservable.add(() => {
      this.hairs.colourPass = this.colourPass;
    });
    // Around the draws, and Babylon's readiness checks (so the variant it checks is the one drawn): colour writes off,
    // which selects Babylon's depth-only variant of every material drawn here.
    renderer.onBeforeRenderObservable.add(() => engine.setColorWrite(false));
    renderer.onAfterRenderObservable.add(() => engine.setColorWrite(true));
  }

  override getClassName(): string {
    return "FrameGraphHairPrepassTask";
  }
}

export interface HairPrepassOptions {
  index: number;
  camera: TargetCamera;
  /** The camera's colour target, cleared (bound but not written), and the depth the render pass tests: cleared, or the geometry pass's (ADR 0743). */
  color: FrameGraphTextureHandle;
  depth: FrameGraphTextureHandle;
  /** What the camera's cull task leaves. */
  objects: FrameGraphObjectList;
  /** The render pass's shadow maps: the same lights cast here, so switching passes doesn't dirty every material. */
  shadowGenerators: FrameGraphShadowGeneratorTask[];
  /** The render pass id of the camera's render pass. */
  colourPass: number;
}

/** Adds camera `o.index`'s hair depth prepass to `graph`; the render pass draws into its outputs. */
export function addHairPrepass(graph: FrameGraph, scene: Scene, o: HairPrepassOptions): FrameGraphHairPrepassTask {
  const task = new FrameGraphHairPrepassTask(`hairPrepass${o.index}`, graph, scene, o.colourPass);
  task.targetTexture = o.color;
  task.depthTexture = o.depth;
  task.camera = o.camera;
  task.objectList = o.objects;
  task.shadowGenerators = o.shadowGenerators;
  task.forceLayerMaskCheck = true; // as the render pass: editor-only meshes show to editor cameras only
  unmarked(scene, () => (task.disableImageProcessing = true)); // as the render pass (ADR 0698 §3)
  task.resolveMSAAColors = false; // nothing written to resolve
  // Hair is alpha tested: the other lists (a multi-material's other submeshes) are left to the render pass.
  task.renderDepthOnlyMeshes = false;
  task.renderOpaqueMeshes = false;
  task.renderTransparentMeshes = false;
  task.renderParticles = false;
  task.renderSprites = false;
  releaseUndrawn(task);
  graph.addTask(task);
  return task;
}
