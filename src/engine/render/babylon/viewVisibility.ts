/**
 * The renderer's per-view visibility (ADR 0542 §3, 0543): each frame, its views as the visibility stage sees them
 * (a `ViewKey` from the camera's node and output kind, the frustum and device-pixel height) and, while the World runs
 * the stage, each one's selection, plus one per probe capture and one per planar view that draws this frame (ADR 0785
 * T25: selected at its own size and culled through its oblique frustum, on the GPU too, as 0781's culling views; its list
 * goes to its cull, `PlanarView.objects`). The features that choose drawables per view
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
import type { ViewKind } from "../visibility/types";
import { cameraView as visibilityViewOf, type CameraViewOptions } from "../visibility/views";
import { EDITOR_LAYER_MASK } from "./editorContext";
import type { CameraFeatureView } from "./feature";
import { BabylonFramePlan, viewInfoOf } from "./featureViews";
import { framePassProviders, type PlanarView } from "./framePasses";
import type { RenderFeatureSet } from "./featureSet";
import type { CameraView } from "./cameraView";
import type { BabylonFrame } from "./frameGraph";
import { probeView, type BabylonProbes } from "./probes";
import { CascadeUnion, ViewObjectLists } from "./viewObjects";
import { Refill } from "./refill";

/** What the per-view visibility reads and writes of its renderer. */
export interface ViewVisibilityHost {
  readonly engine: AbstractEngine;
  readonly scene: Scene;
  readonly frame: Pick<BabylonFrame, "cascades">;
  readonly probes: Pick<BabylonProbes, "captures">;
  readonly features: Pick<RenderFeatureSet, "prepareViews" | "afterPlan">;
  policy(): Pick<RenderPolicy, "sceneView" | "sceneVisibility">;
  /** Refill the frame's shadow casters after the features chose theirs (`prepareViews`, then ADR 0276 `casters`). */
  refillCasters(): void;
}

/** @internal One renderer's per-view visibility (ADR 0542 §3). */
export class ViewVisibility {
  /**
   * Each frame-graph view's visibility (`fitView`), kept from frame to frame, with the `apply` it was last given in:
   * only this frame's views are answered. Kept, not cleared: a cleared Map allocates its table again (W2-A).
   */
  private readonly views = new Map<CameraView, { -readonly [K in keyof CameraFeatureView]: CameraFeatureView[K] }>();
  private readonly viewFrames = new Map<CameraView, number>();
  private applied = 0;
  /** This frame's views, then its probe captures, refilled in place. */
  private readonly fviews = new Refill<CameraFeatureView>();
  /** The frame as features' `afterPlan` reads it (ADR 0827 R1): its cameras' views, refilled in place. */
  private readonly plan = new BabylonFramePlan();
  /** The visibility views' options, refilled for each view (no object a view a frame). */
  private readonly viewOptions: { kind: ViewKind; occlusion: boolean | undefined } = { kind: "camera", occlusion: undefined };
  /** How many of this frame's lists are cameras' (`exclude`). */
  private cameraCount = 0;
  /** Probes capture what they always did (no editor-only meshes), with the drawables chosen for them. */
  private readonly exclude = (i: number): ((m: AbstractMesh) => boolean) | null => (i >= this.cameraCount ? editorOnly : null);
  private readonly cascades = new CascadeUnion();
  /** Each view's object list, rebuilt each frame while a feature chooses drawables per view. */
  private readonly objects: ViewObjectLists;
  /** Each probe capture's render list this frame, by its key. */
  private readonly probeLists = new Map<string, AbstractMesh[]>();
  /** This frame's planar views, after the probe captures in the lists (T25), refilled in place. */
  private readonly planar = new Refill<PlanarView>();
  private readonly probeList = (key: string): AbstractMesh[] | null => this.probeLists.get(key) ?? null;
  /** How long the last `apply` spent building draw lists (ms), until `takeListsMs` reads it (ADR 0830). */
  private listsMs = 0;

  constructor(private readonly host: ViewVisibilityHost) {
    this.objects = new ViewObjectLists(host.scene);
  }

  /** Whether `world` runs the visibility stage, so level drawables apply (the pipeline readiness's `levelsApplied`). */
  static applies(world: World | null): boolean {
    return world ? visibilityService(world) !== null : false;
  }

  /** The visibility of a frame-graph view this frame, or undefined (before `apply`, or no such view). */
  of(view: CameraView | undefined): CameraFeatureView | undefined {
    return view && this.viewFrames.get(view) === this.applied ? this.views.get(view) : undefined;
  }

  /**
   * Choose this frame's drawables: `views` (the frame-graph views of `planned`, in the same order) get their object
   * lists, the frame its cascades' expander and casters. Returns the probe captures' render lists by key, or
   * undefined to capture the scene's meshes.
   */
  apply(world: World, planned: readonly Pick<PlannedView, "camera" | "output" | "editorContent">[], views: readonly CameraView[]): ((key: string) => AbstractMesh[] | null) | undefined {
    // No closures, lists or Map tables made a frame (W2-A): kept records, refilled in place.
    const { engine, frame, probes, features } = this.host;
    const policy = this.host.policy();
    const applied = ++this.applied;
    frame.cascades = null;
    for (let i = 0; i < views.length; i++) views[i]!.objects = undefined;
    const service = visibilityService(world);
    // The scene view's tools (ADR 0543 §6): freeze culling, and the occlusion debug view's capture.
    const tools = policy.sceneVisibility;
    service?.setSceneViewTools({ freeze: policy.sceneView && tools.freeze, capture: policy.sceneView && tools.debug === "occlusion" });
    if (this.viewFrames.size > 64) {
      // Views of cameras gone (the editor makes them as cameras come and go): forgotten now and then.
      this.views.clear();
      this.viewFrames.clear();
    }
    const fviews = this.fviews;
    fviews.begin();
    const plan = this.plan;
    plan.begin();
    const options = this.viewOptions;
    for (let i = 0; i < planned.length; i++) {
      const p = planned[i]!, v = views[i]!;
      const out = p.output;
      const kind: ViewKind = out.kind === "texture" ? "texture" : out.kind === "preview" ? "preview" : policy.sceneView && p.editorContent ? "sceneView" : "camera";
      const width = v.target ? v.target.width : Math.max(1, Math.round(v.viewport.width * engine.getRenderWidth()));
      const height = v.target ? v.target.height : Math.max(1, Math.round(v.viewport.height * engine.getRenderHeight()));
      // The scene view runs occlusion only while its View menu's toggle is on (ADR 0543 §4).
      options.kind = kind;
      options.occlusion = kind === "sceneView" ? tools.occlusion && p.camera.projection === "perspective" : undefined;
      // Each view's visibility view is refilled in place (`into`): no arrays or record a view a frame.
      let fv = this.views.get(v);
      const visibility = visibilityViewOf(p.camera, width, height, options as CameraViewOptions, fv?.visibility);
      // ADR 0827 (A2): what hooks see of the view, its camera's one ViewInfo, refilled now.
      const info = viewInfoOf(v.camera, visibility, width, height);
      if (!fv) this.views.set(v, (fv = { view: info, camera: v.camera, visibility, result: null }));
      fv.view = info;
      fv.camera = v.camera;
      fv.visibility = visibility;
      fv.result = service ? service.select(visibility) : null;
      this.viewFrames.set(v, applied);
      fviews.push(fv);
      plan.view(info);
    }
    plan.end();
    features.afterPlan(plan, plan.arena); // R1: the frame's views are planned
    if (!service) {
      fviews.end();
      return undefined;
    }
    const captures = probes.captures();
    for (let k = 0; k < captures.length; k++) {
      const visibility = probeView(captures[k]!);
      fviews.push({ view: null, camera: null, visibility, result: service.select(visibility) });
    }
    // ADR 0785 T25: each camera's planar views that draw this frame, ranked and aimed now (`PlanarFramePasses.views`).
    const planarPasses = framePassProviders(this.host.scene)?.planar;
    const planar = this.planar;
    planar.begin();
    if (planarPasses) {
      for (let i = 0; i < views.length; i++) {
        const pv = planarPasses.views(views[i]!.camera);
        const parent = this.views.get(views[i]!)?.result ?? null; // ADR 0801: a planar view takes its camera's levels
        for (let k = 0; k < pv.length; k++) {
          const p = pv[k]!;
          planar.push(p);
          fviews.push({ view: viewInfoOf(p.camera, p.visibility), camera: p.camera, visibility: p.visibility, result: service.select(p.visibility, parent) });
        }
      }
    }
    const planarViews = planar.end();
    const list = fviews.end();
    // ADR 0830: the draw lists' time, from the features' lists to the casters' refill.
    const listsFrom = performance.now();
    const drawings = features.prepareViews(list, service.main ?? list[0]?.result ?? null);
    if (!drawings.length) {
      this.listsMs = performance.now() - listsFrom;
      return undefined;
    }
    this.cameraCount = views.length;
    const lists = this.objects.build(drawings, list.length, this.exclude);
    for (let i = 0; i < views.length; i++) views[i]!.objects = lists[i];
    if (this.probeLists.size) this.probeLists.clear();
    for (let k = 0; k < captures.length; k++) this.probeLists.set(captures[k]!.key, lists[views.length + k] as AbstractMesh[]);
    const firstPlanar = views.length + captures.length;
    for (let k = 0; k < planarViews.length; k++) planarViews[k]!.objects = lists[firstPlanar + k] as AbstractMesh[];
    frame.cascades = this.cascades.of(drawings);
    this.host.refillCasters();
    this.listsMs = performance.now() - listsFrom;
    return this.probeList;
  }

  /** The time the last `apply` spent building draw lists (ms), read once: 0 until the next `apply` (ADR 0830). */
  takeListsMs(): number {
    const ms = this.listsMs;
    this.listsMs = 0;
    return ms;
  }
}

/** Meshes only the editor draws (its grid, gizmos and helpers), which probe captures leave out. */
function editorOnly(m: AbstractMesh): boolean {
  return (m.layerMask & EDITOR_LAYER_MASK) !== 0;
}
