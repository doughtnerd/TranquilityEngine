/**
 * The ports through which ADR 0785's features put passes into a camera's frame graph (`frameGraph.ts`), so the frame
 * graph depends on these types only, never on the features' modules (decals and lens flares are lazy features, planar
 * reflections a component): the owner of each feature registers a provider for the scene while the scene has the
 * feature (`provideFramePasses`), and takes it away after. A slot with no provider is not in any camera's plan: it adds
 * no task, allocates nothing and changes no capture.
 *
 * Each provider is asked, every frame and for every camera, what the camera needs (its `request`, the part of the pass
 * plan's key it decides: `render/passPlan.ts`'s `FeatureRequest`), and, when the graph is built, to add its tasks. A
 * changed request rebuilds the graph; nothing else does. A `request` is called every frame, so it must not allocate:
 * return a kept object (or null).
 *
 * | Slot | Owner | Built |
 * |---|---|---|
 * | `planar` | W2-C, `planarReflections.ts` | the camera's mirrored views, after its geometry pass and DBuffer, before its contact shadows and render pass |
 * | `dbuffer` | W2-A, `decalBuffer.ts` | the DBuffer and its resolve, right after the geometry pass and its write-back |
 * | `post` | W2-D, `postChain.ts` and the flare modules | `lensFlareOcclusion` before the upscaler; Panini, flares and SSLF are in the post chain, which reads the plan |
 * | `manyLights` | ADR 0783 T17, `manyLightsTask.ts` | the many-lights pass, after the geometry pass and DBuffer, before the render pass |
 * | `gi` | ADR 0784 T40, `giTask.ts` | dynamic GI's gather and reflections, after the many-lights pass; the opaque colour's copy for its history, after the scene passes |
 *
 * Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { PlanarDebugSlot } from "../planarDebug";
import type { VisibilityView } from "../visibility/types";
import type { CameraPassPlan, DBufferRequest, GiPassPlan, ManyLightsPlan, PlanarPlan, PlanarRequest } from "../passPlan";
import type { CameraView } from "./cameraView";
import type { GeometryHandles, PatchedGeometry } from "./geometryPasses";
import type { ViewportScale } from "./viewportScale";

type Size = { width: number; height: number };

/** What every slot's tasks are handed: one camera of the graph being built. */
export interface FramePassContext {
  /** The camera's place in the frame (task names end with it). */
  readonly index: number;
  readonly camera: TargetCamera;
  /** The camera's internal size: its targets before the upscaler are allocated at it (ADR 0780 §2.1). */
  readonly size: Size;
  /** This frame's sub-rectangle of those targets (ADR 0780 §2.2); draw in it and read through it. */
  readonly viewport: ViewportScale;
  readonly plan: CameraPassPlan;
  /** The shared shadow maps, drawn before (a pass whose materials are lit names them, as the render pass does). */
  readonly shadowGenerators: readonly FrameGraphShadowGeneratorTask[];
  /** The frame's MSAA sample count (the camera's own targets are multisampled only where `plan.multisample`). */
  readonly samples: number;
}

/** What a slot added: textures the render pass's materials sample behind the graph's back, and a per-frame update. */
export interface FramePassTasks {
  /** Named as reads of the camera's render passes (opaque and blended), so the graph keeps them until those have run. */
  readonly reads: readonly FrameGraphTextureHandle[];
  /** Called every frame before the graph runs, with the camera's view (must not allocate). */
  update?(view: CameraView): void;
  /**
   * Object renderer tasks that draw at the camera's internal resolution and sample its depth (the DBuffer's decal draw):
   * TAA and the upscaler jitter them with the render pass, and the upscaler fits them to its sub-rectangle (ADR 0780).
   */
  readonly jittered?: readonly FrameGraphObjectRendererTask[];
}

/** ADR 0785 §1: planar reflection views. */
/**
 * ADR 0785 T25: one planar view that draws this frame, as the frame's visibility sees it (0542 §3): one more view to
 * select and cull, on the GPU too (0781's culling views, 0740), its frustum the oblique one. `objects` is the list the
 * visibility chose for it this frame (null: none chosen, the view culls its camera's).
 */
export interface PlanarView {
  readonly camera: TargetCamera;
  readonly visibility: VisibilityView;
  objects: readonly AbstractMesh[] | null;
}

/** A camera's planar views this frame, as the debug views read them (`PlanarFramePasses.debug`; kept and refilled). */
export interface PlanarDebugCamera {
  /** The slots, `count` of them used (made on first use and kept). */
  readonly slots: PlanarDebugSlot[];
  count: number;
  /** The camera's atlas (where its views' images are), or null. */
  atlas: BaseTexture | null;
}

export interface PlanarFramePasses {
  /** The camera's planar views this frame (`PlanarRequest`), or null: none. */
  request(view: CameraView, index: number): PlanarRequest | null;
  /**
   * T25: `camera`'s planar views that draw this frame, and those held from an earlier frame (listed too, so the views
   * stay the same while slots take turns), ranked and aimed (before the frame's visibility, which selects and culls each
   * as a view of its own and sets its `objects`). Empty before its graph has views.
   */
  views(camera: TargetCamera): readonly PlanarView[];
  /**
   * Adds the camera's views (`plan.planar.views` of them, each drawn with `plan.planar.view`, `planPlanarView`'s plan)
   * after its clear. `objects` is the scene's mesh list (each view culls its own, ADR 0542 §3).
   */
  add(graph: FrameGraph, scene: Scene, o: FramePassContext & { planar: PlanarPlan; objects: FrameGraphObjectList }): FramePassTasks;
  /**
   * The debug views (`planarDebugView.ts`): `camera`'s slots this frame into `out` (refilled in place) and its atlas.
   * False when the camera has no planar views.
   */
  debug(camera: TargetCamera, out: PlanarDebugCamera): boolean;
}

/** ADR 0785 §6: the DBuffer and its resolve. */
export interface DBufferFramePasses {
  /** The DBuffer's layout for this camera (`DBufferRequest`: the tint plane where `dbufferTintPlane`), or null: none. */
  request(view: CameraView, index: number): DBufferRequest | null;
  /**
   * Adds the decal draw into the DBuffer and the resolve, after the geometry pass (`geometry`: its targets, the normal's
   * alpha carrying the flags) and before every pass that reads it. Returns the patched targets the later passes read
   * (`patchGeometryHandles`) and, in `reads`, the packed texture the materials load.
   */
  add(graph: FrameGraph, scene: Scene, o: FramePassContext & { geometry: Readonly<GeometryHandles>; objects: FrameGraphObjectList }): FramePassTasks & { patched: PatchedGeometry };
}

/** ADR 0785 §4: what a camera's post chain adds (Panini, lens flares, SSLF), and the flares' occlusion pass. */
export interface PostFramePasses {
  /** Whether the camera has data-driven lens flares, Panini and SSLF this frame (a kept object), or null: none of them. */
  request(view: CameraView, index: number): PostFeatureRequest | null;
  /**
   * Adds the flares' occlusion pass (`lensFlareOcclusion`), after the render pass and the half-res composite, before the
   * upscaler, reading the geometry pass's view depth at internal resolution. Its texture goes in `reads`; the post chain
   * (`postChain.ts`) finds it there for the flare draw.
   */
  addOcclusion?(graph: FrameGraph, scene: Scene, o: FramePassContext & { depth: FrameGraphTextureHandle }): FramePassTasks;
}

/** ADR 0785 §4: the post features a camera has (`FeatureRequest`'s `lensFlares`, `sslf`, `panini`). */
export interface PostFeatureRequest {
  readonly lensFlares: boolean;
  readonly sslf: boolean;
  readonly panini: boolean;
}

/** ADR 0783 §1: the many-lights pass (sampling, tracing, shading and denoising a camera's local lights). */
export interface ManyLightsFramePasses {
  /** The pass's settings for this camera (`ManyLightsPlan`), or null: the camera keeps the clustered lights. */
  request(view: CameraView, index: number): ManyLightsPlan | null;
  /**
   * Adds the pass after the geometry pass (`geometry`: its targets, patched by the DBuffer's resolve) and before the
   * render pass, whose opaque materials read its lighting behind the graph's back (`manyLightsMaterial.ts`).
   */
  add(graph: FrameGraph, scene: Scene, o: FramePassContext & { manyLights: ManyLightsPlan; geometry: Readonly<GeometryHandles> }): FramePassTasks;
}

/** ADR 0784 §6–§8: dynamic GI's screen gather and traced reflections, and the opaque colour kept for them. */
export interface GiFramePasses {
  /** The camera's GI passes (`GiPassPlan`), or null: none (the environment and probe volumes light it). */
  request(view: CameraView, index: number): GiPassPlan | null;
  /**
   * Adds the gather after the geometry pass (`geometry`: its targets, patched by the DBuffer's resolve) and the many-lights
   * pass, before the render pass, whose opaque materials read its lighting behind the graph's back (`giMaterial.ts`).
   */
  add(graph: FrameGraph, scene: Scene, o: FramePassContext & { gi: GiPassPlan; geometry: Readonly<GeometryHandles> }): FramePassTasks;
  /** Adds the copy of the finished opaque image (`opaque`, the scene colour copy's level 0) into the camera's history, after the scene passes. */
  addHistory(graph: FrameGraph, scene: Scene, o: FramePassContext & { gi: GiPassPlan; opaque: FrameGraphTextureHandle }): FramePassTasks;
}

/** A scene's providers, one per slot. */
export interface FramePassProviders {
  planar?: PlanarFramePasses;
  dbuffer?: DBufferFramePasses;
  post?: PostFramePasses;
  manyLights?: ManyLightsFramePasses;
  gi?: GiFramePasses;
}

const providers = new WeakMap<Scene, FramePassProviders>();

/**
 * Put `provider` in `scene`'s `slot` (replacing the one there), until the returned function is called. The scene's frame
 * graph asks it from its next frame; its cameras' plans change, so the graph rebuilds once.
 */
export function provideFramePasses<S extends keyof FramePassProviders>(scene: Scene, slot: S, provider: NonNullable<FramePassProviders[S]>): () => void {
  let p = providers.get(scene);
  if (!p) providers.set(scene, (p = {}));
  p[slot] = provider;
  return () => {
    if (p![slot] === provider) delete p![slot];
  };
}

/** @internal The providers of `scene` (the frame graph reads them each frame), or null: none. */
export function framePassProviders(scene: Scene): Readonly<FramePassProviders> | null {
  const p = providers.get(scene);
  return p && (p.planar || p.dbuffer || p.post || p.manyLights || p.gi) ? p : null;
}
