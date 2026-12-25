/**
 * @internal The Babylon backend's adapter for the plugin-facing render interface (ADR 0827, `api-and-models.md` §2, stage
 * (a)): today's core host (`BabylonFeatureHost`) presented as a `RenderHost`, and a plugin's feature built from its
 * registration's factory, whichever interface the factory was written against.
 *
 * - A factory marked with `defineRenderFeature` gets this `RenderHost`, and the `RenderFeature` it returns is run by the
 *   renderer as a `BabylonFeature`: hooks of the same shape pass through.
 * - Any other factory is one not moved yet: it gets the Babylon host, as before, and its feature is used as it is.
 *
 * Services that already are neutral (quads, decals, dynamic meshes, settings, policy, …) forward to the Babylon host. Those
 * that need the render scene's handles (drawables, meshes, materials, textures, passes, shader slots, built-in drawers, a
 * probe's texture, a screen layer's texture) throw until they are built (task A3 for the services, A11 for the slots);
 * hooks that carry drawables or views (`casters`, `fit`, `fitView`, `prepareViews`, `afterPlan`) are refused until the
 * engine's hooks move to handles (task A2).
 */
import type { Component } from "../../core/Component";
import type { ProjectSettings } from "../../core/settings";
import type { World } from "../../core/World";
import type { WarmContent } from "../../scene/warmUp";
import type { Camera } from "../components";
import type { DecalHost } from "../decals";
import type { DynamicMeshHost } from "../dynamicMeshes";
import type { DrawnNode } from "../feature/drawn";
import { isRenderFeatureFactory, type BuiltinFeatureKey, type BuiltinFeatures, type FeatureSyncContext, type RenderFeature, type RenderFeatureFactory, type RenderHost, type RenderWarmFactory, type WarmItem } from "../feature/host";
import type { PassHost } from "../feature/passes";
import type { DrawableHost, LightingContribution, LightingHost, MaterialHost, MeshHost, ProbeLookup, ScreenLayersHook, TextureHost } from "../feature/services";
import type { SlotRegistry } from "../feature/slots";
import type { QuadBatchHost } from "../quadBatches";
import type { PixelGrid } from "../RenderSurface";
import type { RenderPolicy } from "../renderPolicy";
import type { BabylonFeature, BabylonFeatureFactory, BabylonFeatureHost, BabylonWarmFactory, DrawnNode as BabylonDrawnNode, FeatureSyncContext as BabylonSyncContext } from "./feature";
import type { LightingContribution as BabylonLightingContribution } from "./lighting";
import type { WarmItem as BabylonWarmItem } from "./warmUp";
import type { FrameArena, PlanSummary } from "../feature/arena";
import type { DrawableId } from "../feature/ids";
import type { FeatureView, Sink, ViewInfo } from "../feature/view";
import type { VisibilityResult } from "../visibility/types";
import { plannedViewOf } from "./featureViews";

/** Thrown by a service or hook the Babylon backend doesn't offer through the render interface yet. */
function notBuilt(what: string, task: string): never {
  throw new Error(`[myco] ${what} isn't available through the render interface on the Babylon backend yet (ADR 0827 stage (a), task ${task})`);
}

const stub =
  (what: string, task: string) =>
  (): never =>
    notBuilt(what, task);

/** A neutral feature's warm items are its backend's own (made by a built-in drawer) or meshes: the same objects here. */
const babylonWarmItems = (items: readonly WarmItem[]): BabylonWarmItem[] => items as unknown as BabylonWarmItem[];

/** `BabylonFeatureHost` as a `RenderHost`: the services the plugin-facing interface offers, on this backend. */
export class BabylonRenderHost implements RenderHost {
  readonly drawables: DrawableHost = {
    create: stub("drawables.create", "A3"),
    setMatrix: stub("drawables.setMatrix", "A3"),
    setMesh: stub("drawables.setMesh", "A3"),
    setMaterials: stub("drawables.setMaterials", "A3"),
    setFlags: stub("drawables.setFlags", "A3"),
    setParams: stub("drawables.setParams", "A3"),
    setLod: stub("drawables.setLod", "A3"),
    free: stub("drawables.free", "A3"),
  };
  readonly meshes: MeshHost = { create: stub("meshes.create", "A3"), update: stub("meshes.update", "A3"), free: stub("meshes.free", "A3") };
  readonly materials: MaterialHost = { resolve: stub("materials.resolve", "A3"), setValue: stub("materials.setValue", "A3"), setTexture: stub("materials.setTexture", "A3") };
  readonly textures: TextureHost = { create: stub("textures.create", "A3"), upload: stub("textures.upload", "A3"), free: stub("textures.free", "A3") };
  readonly passes: PassHost = { declare: stub("passes.declare", "A3"), setEnabled: stub("passes.setEnabled", "A3") };
  readonly slots: SlotRegistry = { register: stub("slots.register", "A11") };
  readonly lighting: LightingHost;
  readonly probes: ProbeLookup;
  readonly quads: QuadBatchHost;
  readonly decals: DecalHost;
  readonly dynamicMeshes: DynamicMeshHost;
  readonly settings: ProjectSettings;

  /** `babylon`: the host the renderer built (`BabylonRenderer.featureHost`); factories not moved yet get it. */
  constructor(readonly babylon: BabylonFeatureHost) {
    this.quads = babylon.quads;
    this.decals = babylon.decals;
    this.dynamicMeshes = babylon.dynamicMeshes;
    this.settings = babylon.settings;
    const probes = babylon.probes;
    this.probes = {
      get any() {
        return probes.any;
      },
      get version() {
        return probes.version;
      },
      lookup: stub("probes.lookup (a probe's texture as a TextureId)", "A3"),
      reflected: (count) => probes.reflected(count),
    };
    // The rig reads the fields it's given during the call and keeps the sun until its next resolve
    // (`BabylonLighting.contribute`), so one contribution and one sun serve every call: a steady frame allocates nothing.
    const scratch: BabylonLightingContribution = { sun: undefined, skyEnvironment: undefined, skyFog: undefined };
    const sun: { direction: readonly number[]; color: readonly number[]; intensity: number } = { direction: [], color: [], intensity: 0 };
    const rig = babylon.lighting;
    this.lighting = {
      contribute(c: LightingContribution): void {
        scratch.sun = undefined;
        scratch.skyEnvironment = undefined;
        scratch.skyFog = c.skyFog;
        if (c.sun) {
          if (c.sun.cloudShadow) notBuilt("a sun's cloud shadow as a TextureId", "A3");
          sun.direction = c.sun.direction;
          sun.color = c.sun.color;
          sun.intensity = c.sun.intensity;
          scratch.sun = sun;
        } else if (c.sun === null) scratch.sun = null;
        if (c.skyEnvironment != null) notBuilt("a sky environment as a TextureId", "A3");
        if (c.skyEnvironment === null) scratch.skyEnvironment = null;
        rig.contribute(scratch);
      },
    };
  }

  policy(): Readonly<RenderPolicy> {
    return this.babylon.policy();
  }
  world(): World | null {
    return this.babylon.world();
  }
  viewCamera(): Camera | null {
    return this.babylon.viewCamera();
  }
  previewRect(): { x: number; top: number; width: number; height: number } | null {
    return this.babylon.previewRect();
  }
  pixelGrid(): PixelGrid {
    return this.babylon.pixelGrid();
  }
  setScreenLayer(draw: ScreenLayersHook | null): void {
    if (draw) notBuilt("a screen layer of textures", "A3");
    this.babylon.setScreenLayer(null);
  }
  setPreviewLayer(draw: ScreenLayersHook | null): void {
    if (draw) notBuilt("a preview layer of textures", "A3");
    this.babylon.setPreviewLayer(null);
  }
  warnOnce(key: string, message: string): void {
    this.babylon.warnOnce(key, message);
  }
  warm(items: readonly WarmItem[]): void {
    this.babylon.warm(babylonWarmItems(items));
  }
  exposure(): number | null {
    return this.babylon.exposure();
  }
  makeBuiltin<K extends BuiltinFeatureKey>(key: K, _options: BuiltinFeatures[K]): RenderFeature {
    return notBuilt(`makeBuiltin("${key}")`, "A3");
  }
}

/**
 * What the Babylon renderer runs for a neutral feature: its hooks passed through. The hooks that carry drawables or views
 * (`casters`, `fit`, `fitView`, `prepareViews`, `afterPlan`, and the shapes `drawn` gives) take the render interface's
 * ids and views on this backend too (task A2): the renderer's feature set resolves them (`featureSet.ts`). The sync
 * context's `viewInfo` is the main view's camera as the frame last planned it (`featureViews.ts`).
 */
function asBabylonFeature(feature: RenderFeature): BabylonFeature {
  const ctx: FeatureSyncContext = { view: null, viewInfo: null, ready: false };
  const out: BabylonFeature = {
    sync(world: World, c: BabylonSyncContext): void {
      ctx.view = c.view;
      ctx.viewInfo = plannedViewOf(c.viewCamera);
      ctx.ready = c.ready;
      feature.sync(world, ctx);
    },
    dispose: () => feature.dispose(),
  };
  if (feature.casters) out.casters = (sink: Sink<DrawableId>) => feature.casters!(sink);
  if (feature.fit) out.fit = (view: ViewInfo) => feature.fit!(view);
  if (feature.fitView) out.fitView = (view: FeatureView) => feature.fitView!(view);
  if (feature.prepareViews) out.prepareViews = (views: readonly FeatureView[], casters: VisibilityResult | null) => feature.prepareViews!(views, casters);
  if (feature.afterPlan) out.afterPlan = (plan: PlanSummary, arena: FrameArena) => feature.afterPlan!(plan, arena);
  if (feature.release) out.release = (c: Component) => feature.release!(c);
  if (feature.warm) out.warm = (content: WarmContent) => babylonWarmItems(feature.warm!(content));
  if (feature.state) out.state = () => feature.state!();
  if (feature.diagnostics) out.diagnostics = () => feature.diagnostics!();
  if (feature.describe) out.describe = (drawn: object) => feature.describe!(drawn);
  if (feature.drawn) out.drawn = () => feature.drawn!();
  if (feature.loaded) out.loaded = () => feature.loaded!();
  if (feature.settled) out.settled = () => feature.settled!();
  if (feature.uiCore) out.uiCore = () => feature.uiCore!();
  if (feature.beforeFrame) out.beforeFrame = () => feature.beforeFrame!();
  return out;
}

/**
 * A plugin's render feature from the factory its registration's `load` gave: a factory marked with `defineRenderFeature`
 * gets `host` and its feature is adapted; any other gets the Babylon host. Throws when a neutral feature needs what this
 * backend doesn't offer through the interface yet.
 */
export function buildFeature(factory: RenderFeatureFactory | BabylonFeatureFactory, host: BabylonRenderHost): BabylonFeature {
  return isRenderFeatureFactory(factory) ? asBabylonFeature((factory as RenderFeatureFactory)(host)) : (factory as BabylonFeatureFactory)(host.babylon);
}

/** What warms a lazy feature's content from its registration's `loadWarm` factory, as `buildFeature` builds a feature. */
export function buildWarm(factory: RenderWarmFactory | BabylonWarmFactory, host: BabylonRenderHost): Pick<BabylonFeature, "warm"> {
  if (!isRenderFeatureFactory(factory)) return (factory as BabylonWarmFactory)(host.babylon);
  const warm = (factory as RenderWarmFactory)(host);
  return { warm: (content) => babylonWarmItems(warm.warm(content)) };
}
