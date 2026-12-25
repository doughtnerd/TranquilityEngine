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
 * throw until task A11 builds them; hooks that carry drawables or views (`casters`, `fit`, `fitView`, `prepareViews`, `afterPlan`) are refused until the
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
import { makeBuiltinFeature } from "./hostBuiltins";
import { BabylonDrawables } from "./hostDrawables";
import { HostScreenLayers } from "./hostLayers";
import { hostLighting, hostProbes } from "./hostLighting";
import { BabylonMaterialRows } from "./hostMaterials";
import { BabylonMeshAssets } from "./hostMeshes";
import { DeclaredPasses } from "./hostPasses";
import { BabylonTextures } from "./hostTextures";
import { BabylonSlotRegistry } from "./babylonSlots";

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
  /** Its drawer must have loaded first (`loadBuiltin(key)`, `hostBuiltins.ts`). Terrain's waits for its shape (task A6). */
  makeBuiltin<K extends BuiltinFeatureKey>(key: K, options: BuiltinFeatures[K]): RenderFeature {
    return makeBuiltinFeature({ babylon: this.babylon, drawables: this.drawables }, key, options) ?? notBuilt(`makeBuiltin("${key}")`, "A6");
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

/** The hooks that carry drawables or views, which this backend's hooks still take as Babylon objects (task A2 moves them). */
const UNROUTED = ["casters", "fit", "fitView", "prepareViews", "afterPlan"] as const;

/** What the Babylon renderer runs for a neutral feature: its hooks, where they have the same shape, passed through. */
function asBabylonFeature(feature: RenderFeature): BabylonFeature {
  for (const hook of UNROUTED) if (feature[hook]) notBuilt(`a render feature's \`${hook}\` hook`, "A2");
  const ctx: FeatureSyncContext = { view: null, viewInfo: null, ready: false };
  const out: BabylonFeature = {
    sync(world: World, c: BabylonSyncContext): void {
      ctx.view = c.view;
      ctx.ready = c.ready;
      feature.sync(world, ctx);
    },
    dispose: () => feature.dispose(),
  };
  if (feature.release) out.release = (c: Component) => feature.release!(c);
  if (feature.warm) out.warm = (content: WarmContent) => babylonWarmItems(feature.warm!(content));
  if (feature.state) out.state = () => feature.state!();
  if (feature.diagnostics) out.diagnostics = () => feature.diagnostics!();
  if (feature.describe) out.describe = (drawn: object) => feature.describe!(drawn);
  if (feature.drawn) out.drawn = () => babylonDrawn(feature.drawn!());
  if (feature.loaded) out.loaded = () => feature.loaded!();
  if (feature.settled) out.settled = () => feature.settled!();
  if (feature.uiCore) out.uiCore = () => feature.uiCore!();
  if (feature.beforeFrame) out.beforeFrame = () => feature.beforeFrame!();
  return out;
}

/** A neutral feature's drawings: boxes, polylines, quad batches and batched drawings are the same; drawables need A3's table. */
function* babylonDrawn(nodes: Iterable<DrawnNode>): Iterable<BabylonDrawnNode> {
  for (const node of nodes) {
    const kind = node.shape?.kind;
    if (kind === "quad" || kind === "meshes") notBuilt("a drawing of drawables (`DrawnShape` `quad` or `meshes`)", "A3");
    yield node as BabylonDrawnNode;
  }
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
