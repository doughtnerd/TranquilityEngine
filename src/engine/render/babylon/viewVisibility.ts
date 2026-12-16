/**
 * The renderer's per-view visibility (ADR 0542 §3, 0543): each frame, its views as the visibility stage sees them
 * (a `ViewKey` from the camera's node and output kind, the frustum and device-pixel height) and, while the World runs
 * the stage, each one's selection, plus one per probe capture. The features that choose drawables per view
 * (`prepareViews`) then give each view its object list, the shadow casters and the cascades' expander; without any,
 * every view draws the scene's meshes as before. Internal: the renderer's part, not public API.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import type { PlannedView } from "../framePlan";
import type { RenderPolicy } from "../renderPolicy";
import { visibilityService } from "../visibility/service";
import type { ViewKind, VisibilityResult } from "../visibility/types";
import { cameraView as visibilityViewOf } from "../visibility/views";
import { EDITOR_LAYER_MASK } from "./editorContext";
import type { FeatureView } from "./feature";
import type { RenderFeatureSet } from "./featureSet";
import type { CameraView } from "./cameraView";
import type { BabylonFrame } from "./frameGraph";
import { probeView, type BabylonProbes } from "./probes";
import { ViewObjectLists, cascadesOf } from "./viewObjects";

/** What the per-view visibility reads and writes of its renderer. */
export interface ViewVisibilityHost {
  readonly engine: AbstractEngine;
  readonly scene: Scene;
  readonly frame: BabylonFrame;
  readonly probes: BabylonProbes;
  readonly features: RenderFeatureSet;
  policy(): RenderPolicy;
  /** Refill the frame's shadow casters after the features chose theirs (`prepareViews`, then ADR 0276 `casters`). */
  refillCasters(): void;
}

/** @internal One renderer's per-view visibility (ADR 0542 §3). */
export class ViewVisibility {
  /** This frame's views with their visibility, by the frame-graph view they belong to (`fitView`). */
  private readonly views = new Map<CameraView, FeatureView>();
  /** Each view's object list, rebuilt each frame while a feature chooses drawables per view. */
  private readonly objects: ViewObjectLists;
  /** Each probe capture's render list this frame, by its key. */
  private readonly probeLists = new Map<string, AbstractMesh[]>();
  private readonly probeList = (key: string): AbstractMesh[] | null => this.probeLists.get(key) ?? null;

  constructor(private readonly host: ViewVisibilityHost) {
    this.objects = new ViewObjectLists(host.scene);
  }

  /** Whether `world` runs the visibility stage, so level drawables apply (the pipeline readiness's `levelsApplied`). */
  static applies(world: World | null): boolean {
    return world ? visibilityService(world) !== null : false;
  }

  /** The visibility of a frame-graph view this frame, or undefined (before `apply`, or no such view). */
  of(view: CameraView | undefined): FeatureView | undefined {
    return view ? this.views.get(view) : undefined;
  }

  /**
   * Choose this frame's drawables: `views` (the frame-graph views of `planned`, in the same order) get their object
   * lists, the frame its cascades' expander and casters. Returns the probe captures' render lists by key, or
   * undefined to capture the scene's meshes.
   */
  apply(world: World, planned: readonly PlannedView[], views: readonly CameraView[]): ((key: string) => AbstractMesh[] | null) | undefined {
    const { engine, frame, probes, features } = this.host;
    const policy = this.host.policy();
    this.views.clear();
    frame.cascades = null;
    for (const v of views) v.objects = undefined;
    const service = visibilityService(world);
    // The scene view's tools (ADR 0543 §6): freeze culling, and the occlusion debug view's capture.
    const tools = policy.sceneVisibility;
    service?.setSceneViewTools({ freeze: policy.sceneView && tools.freeze, capture: policy.sceneView && tools.debug === "occlusion" });
    const select = (view: FeatureView["visibility"]): VisibilityResult | null => (service ? service.select(view) : null);
    const fviews: FeatureView[] = planned.map((p, i) => {
      const v = views[i];
      const out = p.output;
      const kind: ViewKind = out.kind === "texture" ? "texture" : out.kind === "preview" ? "preview" : policy.sceneView && p.editorContent ? "sceneView" : "camera";
      const width = v.target ? v.target.width : Math.max(1, Math.round(v.viewport.width * engine.getRenderWidth()));
      const height = v.target ? v.target.height : Math.max(1, Math.round(v.viewport.height * engine.getRenderHeight()));
      // The scene view runs occlusion only while its View menu's toggle is on (ADR 0543 §4).
      const visibility = visibilityViewOf(p.camera, width, height, kind === "sceneView" ? { kind, occlusion: tools.occlusion && p.camera.projection === "perspective" } : { kind });
      return { camera: v.camera, visibility, result: select(visibility) };
    });
    views.forEach((v, i) => this.views.set(v, fviews[i]));
    if (!service) return undefined;
    const captures = probes.captures();
    for (const c of captures) {
      const visibility = probeView(c);
      fviews.push({ camera: null, visibility, result: select(visibility) });
    }
    const drawings = features.prepareViews(fviews, service.main ?? fviews[0]?.result ?? null);
    if (!drawings.length) return undefined;
    // Probes capture what they always did (no editor-only meshes), with the drawables chosen for them.
    const editorOnly = (m: AbstractMesh) => (m.layerMask & EDITOR_LAYER_MASK) !== 0;
    const lists = this.objects.build(drawings, fviews.length, (i) => (i >= views.length ? editorOnly : null));
    views.forEach((v, i) => (v.objects = lists[i]));
    this.probeLists.clear();
    captures.forEach((c, k) => this.probeLists.set(c.key, lists[views.length + k] as AbstractMesh[]));
    frame.cascades = cascadesOf(drawings);
    this.host.refillCasters();
    return this.probeList;
  }
}
