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
 * that need the render scene's handles (drawables, meshes, materials, textures, passes, a probe's texture, a screen
 * layer's texture, built-in drawers) are modules of their own over it (`host*.ts`, `builtin*.ts`, task A3); shader slots
 * are `babylonSlots.ts` (task A11); hooks that carry drawables or views (`casters`, `fit`, `fitView`, `prepareViews`,
 * `afterPlan`) take the interface's ids and views, which the renderer's feature set resolves (task A2).
 */
import type { Component } from "../../core/Component";
import type { ProjectSettings } from "../../core/settings";
import type { World } from "../../core/World";
import type { WarmContent } from "../../scene/warmUp";
import type { Camera } from "../components";
import type { DecalHost } from "../decals";
import type { DynamicMeshHost } from "../dynamicMeshes";
import { isRenderFeatureFactory, type BuiltinFeatureKey, type BuiltinFeatures, type FeatureSyncContext, type RenderFeature, type RenderFeatureFactory, type RenderHost, type RenderWarmFactory, type WarmItem } from "../feature/host";
import type { LightingHost, ProbeLookup, ScreenLayersHook } from "../feature/services";
import type { SlotRegistry } from "../feature/slots";
import type { QuadBatchHost } from "../quadBatches";
import type { PixelGrid } from "../RenderSurface";
import type { RenderFeatureRegistration } from "../renderFeatures";
import type { RenderPolicy } from "../renderPolicy";
import type { BabylonFeature, BabylonFeatureFactory, BabylonFeatureHost, BabylonWarmFactory, FeatureSyncContext as BabylonSyncContext } from "./feature";
import type { WarmItem as BabylonWarmItem } from "./warmUp";
import { makeBuiltinFeature } from "./hostBuiltins";
import { BabylonDrawables } from "./hostDrawables";
import { HostScreenLayers } from "./hostLayers";
import { hostLighting, hostProbes } from "./hostLighting";
import { BabylonMaterialRows } from "./hostMaterials";
import { BabylonMeshAssets } from "./hostMeshes";
import { DeclaredPasses } from "./hostPasses";
import { BabylonTextures } from "./hostTextures";
import { BabylonSlotRegistry } from "./babylonSlots";
import { babylonBuiltinOf } from "./builtinFacade";
import type { FrameArena, PlanSummary } from "../feature/arena";
import type { DrawableId } from "../feature/ids";
import type { FeatureView, Sink, ViewInfo } from "../feature/view";
import type { VisibilityResult } from "../visibility/types";
import { plannedViewOf } from "./featureViews";

/** Thrown by a service or hook the Babylon backend doesn't offer through the render interface yet. */
function notBuilt(what: string, task: string): never {
  throw new Error(`[myco] ${what} isn't available through the render interface on the Babylon backend yet (ADR 0827 stage (a), task ${task})`);
}

/** Thrown for a built-in drawer key this backend has no maker for (every key of `BuiltinFeatures` has one today). */
function noDrawer(key: string): never {
  throw new Error(`[myco] makeBuiltin("${key}"): the Babylon backend has no built-in drawer of that key`);
}

const stub =
  (what: string, task: string) =>
  (): never =>
    notBuilt(what, task);

/** A neutral feature's warm items are its backend's own (made by a built-in drawer) or meshes: the same objects here. */
const babylonWarmItems = (items: readonly WarmItem[]): BabylonWarmItem[] => items as unknown as BabylonWarmItem[];

/**
 * `BabylonFeatureHost` as a `RenderHost`: the services the plugin-facing interface offers, on this backend. Each service
 * is its own module (`host*.ts`), with its own table of handles; this class makes them over the Babylon host and
 * delegates. Its services are typed as those modules, so the adapter resolves a handle to the Babylon object it names
 * (`drawables.mesh`, `textures.get`, `materials.get`, `meshes.get`).
 */
export class BabylonRenderHost implements RenderHost {
  readonly drawables: BabylonDrawables;
  readonly meshes: BabylonMeshAssets;
  readonly materials: BabylonMaterialRows;
  readonly textures: BabylonTextures;
  readonly passes: DeclaredPasses;
  readonly slots: SlotRegistry = new BabylonSlotRegistry();
  readonly lighting: LightingHost;
  readonly probes: ProbeLookup;
  readonly quads: QuadBatchHost;
  readonly decals: DecalHost;
  readonly dynamicMeshes: DynamicMeshHost;
  readonly settings: ProjectSettings;
  /** The screen and preview layers' Babylon layers (one each: the frame graph may ask both in one frame). */
  private readonly screenLayers: HostScreenLayers;
  private readonly previewLayers: HostScreenLayers;

  /** `babylon`: the host the renderer built (`BabylonRenderer.featureHost`); factories not moved yet get it. */
  constructor(readonly babylon: BabylonFeatureHost) {
    this.quads = babylon.quads;
    this.decals = babylon.decals;
    this.dynamicMeshes = babylon.dynamicMeshes;
    this.settings = babylon.settings;
    const scene = babylon.scene;
    const warnOnce = (key: string, message: string): void => babylon.warnOnce(key, message);
    const textures = (this.textures = new BabylonTextures(scene, babylon.materials, warnOnce));
    const meshes = (this.meshes = new BabylonMeshAssets(scene));
    const materials = (this.materials = new BabylonMaterialRows(babylon.materials, (t) => textures.get(t), warnOnce));
    this.drawables = new BabylonDrawables({ scene, mesh: (m) => meshes.get(m), material: (m) => materials.get(m), world: () => babylon.world(), warnOnce });
    this.passes = new DeclaredPasses(warnOnce);
    this.lighting = hostLighting(babylon.lighting, textures);
    this.probes = hostProbes(babylon.probes, textures);
    this.screenLayers = new HostScreenLayers(scene, (t) => textures.get(t));
    this.previewLayers = new HostScreenLayers(scene, (t) => textures.get(t));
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
    this.babylon.setScreenLayer(this.screenLayers.hook(draw));
  }
  setPreviewLayer(draw: ScreenLayersHook | null): void {
    this.babylon.setPreviewLayer(this.previewLayers.hook(draw));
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
  /**
   * Its drawer must have loaded first (`loadBuiltin(key)`, `hostBuiltins.ts`): the feature set loads the keys a
   * registration declares (`builtins`) before it builds the feature, and the feature's own host refuses any other
   * (`buildFeature`).
   */
  makeBuiltin<K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K]): RenderFeature {
    return makeBuiltinFeature({ babylon: this.babylon, drawables: this.drawables }, key, options) ?? noDrawer(key);
  }

  /** Free what its services made: drawables, meshes, copies of materials, textures, declared passes, layers. */
  dispose(): void {
    this.drawables.dispose();
    this.meshes.dispose();
    this.materials.dispose();
    this.textures.dispose();
    this.passes.dispose();
    this.screenLayers.dispose();
    this.previewLayers.dispose();
  }
}

/**
 * What the Babylon renderer runs for a neutral feature: its hooks passed through. The hooks that carry drawables or views
 * (`casters`, `fit`, `fitView`, `prepareViews`, `afterPlan`, and the shapes `drawn` gives) take the render interface's
 * ids and views on this backend too (task A2): the renderer's feature set resolves them (`featureSet.ts`). The sync
 * context's `viewInfo` is the main view's camera as the frame last planned it (`featureViews.ts`).
 */
function asBabylonFeature(feature: RenderFeature): BabylonFeature {
  const own = babylonBuiltinOf(feature); // a built-in drawer's facade: the renderer runs the drawer itself
  if (own) return own;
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

/** What a feature is built under: its registration's name and the built-in drawers it declares. */
export type FeatureDeclaration = Pick<RenderFeatureRegistration, "spec" | "builtins">;

/**
 * `host` as the feature of one registration sees it: every service the same, and `makeBuiltin` answering only for the
 * keys the registration declares (`builtins`, whose drawers the feature set loaded before building the feature).
 */
function hostOfFeature(host: BabylonRenderHost, declared: FeatureDeclaration): RenderHost {
  const keys = declared.builtins ?? [];
  const own = Object.create(host) as BabylonRenderHost; // the host's services and methods, through its prototype
  own.makeBuiltin = <K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K]): RenderFeature => {
    if (!keys.includes(key)) {
      throw new Error(`[myco] makeBuiltin("${key}"): the render feature "${declared.spec.name}" doesn't declare "${key}" in its registration's \`builtins\`, so its drawer isn't loaded before the feature is built: add it there (ADR 0827 §2.3)`);
    }
    return host.makeBuiltin(key, options);
  };
  return own;
}

/**
 * A plugin's render feature from the factory its registration's `load` gave: a factory marked with `defineRenderFeature`
 * gets `host` (as the feature `declared` sees it: `hostOfFeature`) and its feature is adapted; any other gets the Babylon
 * host. Throws when a neutral feature needs what this backend doesn't offer through the interface yet, or asks for a
 * built-in drawer its registration doesn't declare.
 */
export function buildFeature(factory: RenderFeatureFactory | BabylonFeatureFactory, host: BabylonRenderHost, declared: FeatureDeclaration): BabylonFeature {
  return isRenderFeatureFactory(factory) ? asBabylonFeature((factory as RenderFeatureFactory)(hostOfFeature(host, declared))) : (factory as BabylonFeatureFactory)(host.babylon);
}

/** What warms a lazy feature's content from its registration's `loadWarm` factory, as `buildFeature` builds a feature. */
export function buildWarm(factory: RenderWarmFactory | BabylonWarmFactory, host: BabylonRenderHost, declared: FeatureDeclaration): Pick<BabylonFeature, "warm"> {
  if (!isRenderFeatureFactory(factory)) return (factory as BabylonWarmFactory)(host.babylon);
  const warm = (factory as RenderWarmFactory)(hostOfFeature(host, declared));
  return { warm: (content) => babylonWarmItems(warm.warm(content)) };
}
