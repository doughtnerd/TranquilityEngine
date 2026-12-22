/**
 * The renderer's render features (ADR 0130, 0135, 0140, 0154, 0533): the built-ins and the plugins', in registration
 * order, grouped by sync phase, and everything the renderer asks of them as one set (warm items, what they drew, their
 * shadow casters, whether they've loaded or settled, their diagnostics). The renderer names no feature; it talks to
 * this set.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Refill, type Sink } from "./refill";
import type { Component } from "../../core/Component";
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import type { WarmContent } from "../../scene/warmUp";
import type { UIViewportQueries } from "../../ui/draw/contract";
import type { PartTimes } from "../partTimes";
import type { QuadBatch } from "../quadBatches";
import type { DrawnMaterial, RenderDiagnostics, RenderFeatureDiagnostics } from "../RenderSurface";
import { _registeredRenderFeatures, byPhase, ownerOf, specNeeded, type RenderFeatureRegistration, type RenderFeatureSpec, type SyncPhase } from "../renderFeatures";
import type { EditorDrawn } from "./editorContext";
import { describeDrawn, eagerFeature, lazyFeature, type BabylonFeatureFactory, type BabylonFeatureHost, type BabylonWarmFactory, type FeatureSlot, type FeatureSyncContext, type FeatureView, type ViewDrawing } from "./feature";
import type { VisibilityResult } from "../visibility/types";
import type { DescribedDraw, WarmItem } from "./warmUp";

/** A plugin's render feature (ADR 0135): an eager one's factory is loaded before the renderer starts; a lazy one's on first need. */
export interface PluginFeature {
  readonly registration: RenderFeatureRegistration;
  readonly factory: BabylonFeatureFactory | null;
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
        return { registration, factory: (await registration.load()) as BabylonFeatureFactory };
      } catch (err) {
        console.error(`[myco] the render feature "${registration.spec.name}" couldn't load:`, err);
        return null;
      }
    }),
  );
  return loaded.filter((p): p is PluginFeature => p !== null);
}

function pluginSlot(p: PluginFeature, host: BabylonFeatureHost): FeatureSlot[] {
  const { spec, load, loadWarm } = p.registration;
  if (!p.factory) {
    const warm = loadWarm && ((cancelled: () => boolean) => loadWarm().then((f) => (cancelled() ? null : (f as BabylonWarmFactory)(host))));
    return [lazyFeature(spec, (cancelled) => load().then((f) => (cancelled() ? null : (f as BabylonFeatureFactory)(host))), warm)];
  }
  try {
    return [eagerFeature(spec, p.factory(host))];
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
  private readonly drawings = new Refill<ViewDrawing>();

  /** `builtIn` first, then a slot for each of `plugged`, built from `host` (the core services, ADR 0135, 0154). */
  constructor(builtIn: readonly FeatureSlot[], plugged: readonly PluginFeature[], host: BabylonFeatureHost) {
    this.slots = [...builtIn];
    for (const p of plugged) this.slots.push(...pluginSlot(p, host));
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
   * Before a view draws with `camera` (the sky's box, ADR 0112). A feature that follows views by key gets `view`
   * instead, when the frame has one for it (ADR 0542 §3 `fitView`).
   */
  fit(camera: TargetCamera, view?: FeatureView): void {
    for (const slot of this.slots) {
      const feature = slot.feature;
      if (feature?.fitView && view) feature.fitView(view);
      else feature?.fit?.(camera);
    }
  }

  /** What each feature that chooses drawables per view draws in `views` this frame (ADR 0542 §3 `prepareViews`). */
  prepareViews(views: readonly FeatureView[], casters: VisibilityResult | null): readonly ViewDrawing[] {
    // A list kept and refilled, walked by index: nothing made a frame (W2-A).
    const out = this.drawings;
    out.begin();
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) {
      const d = slots[i]!.feature?.prepareViews?.(views, casters);
      if (d) out.push(d);
    }
    return out.end();
  }

  /** Once a frame, before the frame graph runs (the sky's bake). */
  beforeFrame(): void {
    for (const slot of this.slots) slot.feature?.beforeFrame?.();
  }

  /** Add the features' shadow casters to `out` (ADR 0276: only the meshes feature casts). */
  casters(out: Sink<AbstractMesh>): void {
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) slots[i]!.feature?.casters?.(out);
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
   * ADR 0276: what every loaded feature drew now, with quad batches (a tile layer's) resolved through `meshOf` to the
   * meshes that draw them, so readers see meshes, quads and canvas rectangles alone. Batches are grouped by the place
   * each reports (ADR 0445): one drawing per place, picked at it, so a tile row drawn over a sprite in a y-sorted
   * layer picks over it too.
   */
  *drawn(meshOf: (batch: QuadBatch) => AbstractMesh | null): Iterable<EditorDrawn> {
    for (const slot of this.slots) {
      for (const d of slot.feature?.drawn?.() ?? []) {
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

  /** Dispose every feature, in reverse registration order (ADR 0130). */
  dispose(): void {
    for (let i = this.slots.length - 1; i >= 0; i--) this.slots[i].dispose();
  }
}
