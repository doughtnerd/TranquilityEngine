/**
 * The renderer's render features (ADR 0130, 0135, 0140, 0154, 0533): the built-ins and the plugins', in registration
 * order, grouped by sync phase, and everything the renderer asks of them as one set (warm items, what they drew, their
 * shadow casters, whether they've loaded or settled, their diagnostics). The renderer names no feature; it talks to
 * this set.
 *
 * ADR 0827 (stage (a), task A2): features' hooks carry the render interface's ids and views; the set is where this
 * backend resolves them for its own code. A feature's `ViewDrawing` reaches the views as a `MeshDrawing` (each id its
 * mesh), its casters reach the shadow passes as meshes, `fit` gets the camera's `ViewInfo`, and what it drew reaches the
 * editor's tools with meshes (`EditorDrawn`). Plugins' features are built through the render interface's adapter
 * (`featureHost.ts`): a factory marked with `defineRenderFeature` gets a `RenderHost`, any other this backend's host.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Refill, type Sink } from "./refill";
import type { Component } from "../../core/Component";
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import type { WarmContent } from "../../scene/warmUp";
import type { UIViewportQueries } from "../../ui/draw/contract";
import type { FrameArena, PlanSummary } from "../feature/arena";
import { isRenderFeatureFactory, type RenderFeatureFactory, type RenderWarmFactory } from "../feature/host";
import type { ViewDrawing } from "../feature/view";
import type { PartTimes } from "../partTimes";
import type { QuadBatch } from "../quadBatches";
import type { DrawnMaterial, RenderDiagnostics, RenderFeatureDiagnostics } from "../RenderSurface";
import { _registeredRenderFeatures, byPhase, ownerOf, specNeeded, type RenderFeatureRegistration, type RenderFeatureSpec, type SyncPhase } from "../renderFeatures";
import { drawableOf, MeshSink, meshCascadesOf, meshOfDrawable } from "./drawableIds";
import type { EditorDrawn } from "./editorContext";
import { describeDrawn, eagerFeature, lazyFeature, type BabylonFeatureFactory, type BabylonFeatureHost, type BabylonWarmFactory, type CameraFeatureView, type FeatureSlot, type FeatureSyncContext, type MeshDrawing } from "./feature";
import { BabylonRenderHost, buildFeature, buildWarm } from "./featureHost";
import { viewInfoOf } from "./featureViews";
import { loadBuiltins } from "./hostBuiltins";
import type { CascadeExpander as MeshCascadeExpander } from "./shadowCulling";
import type { VisibilityResult } from "../visibility/types";
import type { DescribedDraw, WarmItem } from "./warmUp";

/** A plugin's render feature (ADR 0135): an eager one's factory is loaded before the renderer starts; a lazy one's on first need. */
export interface PluginFeature {
  readonly registration: RenderFeatureRegistration;
  /** Written against the render interface (marked with `defineRenderFeature`) or, until it moves, against this backend. */
  readonly factory: RenderFeatureFactory | BabylonFeatureFactory | null;
}

/**
 * @internal Load the factories of the registered eager features; one that fails to load is logged and left
 * out (the renderer's `create` and `forThumbnail` take them). With `world` (thumbnails, ADR 0153), the lazy features
 * that World needs are loaded now too, so they start with the renderer, and the ones it doesn't are left out.
 */
export async function loadPluginFeatures(world?: World): Promise<PluginFeature[]> {
  const loaded = await Promise.all(
    _registeredRenderFeatures().map(async (registration): Promise<PluginFeature | null> => {
      if (registration.spec.lazy && world && !specNeeded(registration.spec, world)) return null;
      if (registration.spec.lazy && !world) return { registration, factory: null };
      try {
        const [factory] = await Promise.all([registration.load(), loadBuiltins(registration.builtins)]); // its drawers load beside it
        return { registration, factory: factory as RenderFeatureFactory | BabylonFeatureFactory };
      } catch (err) {
        console.error(`[myco] the render feature "${registration.spec.name}" couldn't load:`, err);
        return null;
      }
    }),
  );
  return loaded.filter((p): p is PluginFeature => p !== null);
}

/**
 * A plugin's feature as a slot, built through `host`. A lazy one's factory (and its warm factory) loads on first need
 * with the built-in drawers its registration declares (`builtins`); an eager one's were loaded with it
 * (`loadPluginFeatures`).
 */
function pluginSlot(p: PluginFeature, host: BabylonRenderHost): FeatureSlot[] {
  const registration = p.registration;
  const { spec, load, loadWarm, builtins, warmBuiltins } = registration;
  if (!p.factory) {
    const warm =
      loadWarm &&
      ((cancelled: () => boolean) =>
        loadWarm()
          // The drawers load for a warm factory that can make one (one written against the render interface): its own
          // (`warmBuiltins`) when the registration names them, else the feature's. A backend's own warm factory is the
          // light path (ADR 0154); neither it nor a warm-up with drawers of its own pulls the feature's drawers in early.
          .then((f) => (isRenderFeatureFactory(f) ? loadBuiltins(warmBuiltins ?? builtins).then(() => f) : f))
          .then((f) => (cancelled() ? null : buildWarm(f as RenderWarmFactory | BabylonWarmFactory, host, registration))));
    return [lazyFeature(spec, (cancelled) => Promise.all([load(), loadBuiltins(builtins)]).then(([f]) => (cancelled() ? null : buildFeature(f as RenderFeatureFactory | BabylonFeatureFactory, host, registration))), warm)];
  }
  try {
    return [eagerFeature(spec, buildFeature(p.factory, host, registration))];
  } catch (err) {
    console.error(`[myco] the render feature "${spec.name}" couldn't start:`, err);
    return [];
  }
}

/** @internal Every render feature of one renderer (ADR 0533). */
export class RenderFeatureSet {
  /** Every slot in registration order: the built-ins, then plugins' (ADR 0135, 0140) in their registration order. */
  private readonly slots: FeatureSlot[];
  /** Their specs, in the same order (for `ownerOf`). */
  private readonly specs: RenderFeatureSpec[];
  /** The slots of each sync phase, in run order (`byPhase`). */
  private readonly phases = new Map<SyncPhase, FeatureSlot[]>();
  /** What `prepareViews` gives, refilled each frame. */
  private readonly drawings = new Refill<MeshDrawing>();
  /** Each slot's drawing as the views take it, kept while the feature hands back the same drawing (`prepareViews`). */
  private readonly meshDrawings: (DrawingOfMeshes | undefined)[] = [];
  /** The features' casters on their way to the backend's list (`casters`). */
  private readonly casterMeshes = new MeshSink();
  /** What a factory written against the render interface gets (made once, when there are plugin features); disposed after them. */
  private renderHost: BabylonRenderHost | null = null;

  /** `builtIn` first, then a slot for each of `plugged`, built from `host` (the core services, ADR 0135, 0154). */
  constructor(builtIn: readonly FeatureSlot[], plugged: readonly PluginFeature[], host: BabylonFeatureHost) {
    this.slots = [...builtIn];
    if (plugged.length > 0) {
      const renderHost = (this.renderHost = new BabylonRenderHost(host));
      for (const p of plugged) this.slots.push(...pluginSlot(p, renderHost));
    }
    this.specs = this.slots.map((f) => f.spec);
    // Order inside a phase is registration order adjusted by the specs' `after` constraints (ADR 0130, 0135, 0140).
    for (const i of byPhase(this.specs)) {
      const slot = this.slots[i];
      const list = this.phases.get(slot.spec.phase) ?? [];
      list.push(slot);
      this.phases.set(slot.spec.phase, list);
    }
  }

  /** Sync the features of `phase` (a lazy one starts loading when `world` needs it). */
  syncPhase(phase: SyncPhase, world: World, ctx: FeatureSyncContext, parts?: PartTimes): void {
    for (const slot of this.phases.get(phase) ?? []) {
      slot.ensure(world)?.sync(world, ctx);
      parts?.lap(slot.spec.name); // ADR 0821, gap 20: which feature a long sync was in
    }
  }

  /**
   * Each loaded feature's warm items for `set` (ADR 0130), and for a lazy one that hasn't loaded, its items once it
   * (or its registration's lighter `loadWarm`) has loaded for the content its spec `warms` (ADR 0154); null if
   * `alive` says the renderer has gone by then.
   */
  warm(set: WarmContent, alive: () => boolean): { items: WarmItem[]; later: Promise<readonly WarmItem[] | null>[] } {
    const items: WarmItem[] = [];
    const later: Promise<readonly WarmItem[] | null>[] = [];
    for (const slot of this.slots) {
      const feature = slot.feature;
      if (feature) items.push(...(feature.warm?.(set) ?? []));
      else if (slot.spec.warms?.(set)) later.push(slot.warmSource().then((w) => (w?.warm && alive() ? w.warm(set) : null)));
    }
    return { items, later };
  }

  /**
   * Before a view draws with `camera` (the sky's box, ADR 0112): each feature's `fit` gets the camera's `ViewInfo`, filled
   * now. A feature that follows views by key gets `view` instead, when the frame has one for it (ADR 0542 §3 `fitView`).
   */
  fit(camera: TargetCamera, view?: CameraFeatureView): void {
    const info = viewInfoOf(camera); // the camera's one ViewInfo: `view.view` too, when the frame planned it
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) {
      const feature = slots[i]!.feature;
      if (feature?.fitView && view) feature.fitView(view);
      else feature?.fit?.(info);
    }
  }

  /**
   * What each feature that chooses drawables per view draws in `views` this frame (ADR 0542 §3 `prepareViews`), each
   * drawing with its ids resolved to meshes for the views' lists.
   */
  prepareViews(views: readonly CameraFeatureView[], casters: VisibilityResult | null): readonly MeshDrawing[] {
    // A list kept and refilled, walked by index: nothing made a frame (W2-A). A feature hands back the same drawing each
    // frame, so its mesh drawing is made once and kept.
    const out = this.drawings;
    out.begin();
    const slots = this.slots, kept = this.meshDrawings;
    for (let i = 0; i < slots.length; i++) {
      const d = slots[i]!.feature?.prepareViews?.(views, casters);
      if (!d) continue;
      let m = kept[i];
      if (m?.drawing !== d) kept[i] = m = new DrawingOfMeshes(d);
      out.push(m);
    }
    return out.end();
  }

  /** R1: once the frame's views are planned, each feature's `afterPlan` (ADR 0827 §2.2). */
  afterPlan(plan: PlanSummary, arena: FrameArena): void {
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) slots[i]!.feature?.afterPlan?.(plan, arena);
  }

  /** Once a frame, before the frame graph runs (the sky's bake). */
  beforeFrame(): void {
    for (const slot of this.slots) slot.feature?.beforeFrame?.();
  }

  /** Add the features' shadow casters to `out`, each id resolved to its mesh (ADR 0276: only the meshes feature casts). */
  casters(out: Sink<AbstractMesh>): void {
    const meshes = this.casterMeshes.into(out);
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) slots[i]!.feature?.casters?.(meshes);
  }

  /** Whether every feature's content has loaded (a lazy feature not loaded yet has nothing to load). */
  loaded(): boolean {
    return this.slots.every((slot) => slot.feature?.loaded?.() ?? true);
  }

  /** Whether every feature has loaded and settled (ADR 0189: a sky's first bake has happened). */
  settled(): boolean {
    return this.slots.every((slot) => !slot.loading && (slot.feature?.settled?.() ?? true));
  }

  /** Whether a lazy feature is loading: one a World's content needs, or one asked for (ADR 0818: the first frame waits for it). */
  loading(): boolean {
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) if (slots[i]!.loading) return true;
    return false;
  }

  /** Whether a feature that holds a World's first frames (ADR 0120) is still loading. */
  holdingFirstFrame(): boolean {
    return this.slots.some((f) => f.loading && f.spec.holdsFirstFrame);
  }

  /** The UI core (layout and routing) a loaded feature runs (ADR 0154 `uiCore`), or null. */
  uiCore(): UIViewportQueries<Component, Component> | null {
    for (const slot of this.slots) {
      const core = slot.feature?.uiCore?.();
      if (core) return core;
    }
    return null;
  }

  /** A destroyed Component's drawing goes, to the feature that owns it (ADR 0130). */
  release(c: Component): void {
    const i = ownerOf(this.specs, c);
    if (i >= 0) this.slots[i].feature?.release?.(c);
  }

  /** What drew `drawn` (a material or mesh), for the variant report (ADR 0080, 0154 `describe`). */
  describe(drawn: object): DescribedDraw | null {
    return describeDrawn(this.slots.map((s) => s.feature), drawn);
  }

  /**
   * ADR 0276: what every loaded feature drew now, with drawables resolved to their meshes and quad batches (a tile
   * layer's) through `meshOf` to the meshes that draw them, so readers see meshes, quads and canvas rectangles alone.
   * Batches are grouped by the place each reports (ADR 0445): one drawing per place, picked at it, so a tile row drawn
   * over a sprite in a y-sorted layer picks over it too. A drawable whose mesh is gone is left out (a quad's drawing
   * keeps no shape: counted, not picked).
   */
  *drawn(meshOf: (batch: QuadBatch) => AbstractMesh | null): Iterable<EditorDrawn> {
    for (const slot of this.slots) {
      for (const d of slot.feature?.drawn?.() ?? []) {
        const shape = d.shape;
        if (shape?.kind === "quad") {
          const mesh = meshOfDrawable(shape.drawable);
          yield { ...d, shape: mesh ? { kind: "quad", mesh } : null, order: d.order ?? 0 };
          continue;
        }
        if (shape?.kind === "meshes") {
          const meshes: AbstractMesh[] = [];
          for (const id of shape.drawables) {
            const mesh = meshOfDrawable(id);
            if (mesh) meshes.push(mesh);
          }
          yield { ...d, shape: { kind: "meshes", meshes }, order: d.order ?? 0 };
          continue;
        }
        if (d.shape?.kind !== "quads") {
          yield d as EditorDrawn;
          continue;
        }
        const byPlace = new Map<number, AbstractMesh[]>();
        for (const b of d.shape.batches) {
          const mesh = meshOf(b);
          if (!mesh) continue;
          const meshes = byPlace.get(b.place);
          if (meshes) meshes.push(mesh);
          else byPlace.set(b.place, [mesh]);
        }
        for (const [order, meshes] of byPlace) yield { ...d, shape: { kind: "meshes", meshes }, order };
      }
    }
  }

  /**
   * Add the features' part of the diagnostics to `out`: each node a feature drew, once, with the materials it drew it
   * with (ADR 0276); a built-in feature's core part (ADR 0130); any feature's own part, by its name, in `features`
   * (ADR 0154).
   */
  diagnose(out: Pick<RenderDiagnostics, "drawn"> & Partial<RenderDiagnostics>, features: RenderFeatureDiagnostics): void {
    for (const slot of this.slots) {
      const feature = slot.feature;
      if (!feature) continue;
      const nodes = new Map<GameObject, DrawnMaterial[]>();
      for (const d of feature.drawn?.() ?? []) {
        const list = nodes.get(d.component.node) ?? [];
        if (d.materials) list.push(...d.materials);
        nodes.set(d.component.node, list);
      }
      for (const [node, materials] of nodes) out.drawn.push({ node, feature: slot.spec.name, materials });
      Object.assign(out, feature.state?.());
      const own = feature.diagnostics?.();
      if (own !== undefined) features[slot.spec.name] = own;
    }
  }

  /**
   * Dispose every feature, in reverse registration order (ADR 0130), then the render interface's host they were built
   * from (what its services still hold: drawables, meshes, textures, layers), once.
   */
  dispose(): void {
    for (let i = this.slots.length - 1; i >= 0; i--) this.slots[i].dispose();
    const renderHost = this.renderHost;
    this.renderHost = null;
    renderHost?.dispose();
  }
}

/**
 * A feature's `ViewDrawing` as the views' lists take it (`viewObjects.ts`): a mesh is asked about by its id, and the ids a
 * view draws reach its list as their meshes, through a sink kept for it. Its expander is the backend's own when the
 * drawing was built over one (`meshCascadesOf`).
 */
class DrawingOfMeshes implements MeshDrawing {
  private readonly listed = new MeshSink();
  private cascadesOf: CascadeExpanderPair | null = null;

  constructor(readonly drawing: ViewDrawing) {}

  owns(mesh: AbstractMesh): boolean {
    return this.drawing.owns(drawableOf(mesh));
  }

  meshes(i: number, out: Sink<AbstractMesh>): void {
    this.drawing.meshes(i, this.listed.into(out));
  }

  get cascades(): MeshCascadeExpander | null {
    const c = this.drawing.cascades;
    if (!c) return null;
    let pair = this.cascadesOf;
    if (pair?.ids !== c) this.cascadesOf = pair = { ids: c, meshes: meshCascadesOf(c) };
    return pair.meshes;
  }
}

/** A drawing's expander and the backend's form of it, made once. */
interface CascadeExpanderPair {
  readonly ids: NonNullable<ViewDrawing["cascades"]>;
  readonly meshes: MeshCascadeExpander;
}
