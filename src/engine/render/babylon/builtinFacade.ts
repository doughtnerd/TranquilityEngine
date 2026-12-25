/**
 * @internal What every builtin drawer of the Babylon backend is made with (ADR 0827 §2.3, stage (a); `hostBuiltins.ts`
 * builds them): the host a maker builds from, the maker's shape, and the neutral facade over a Babylon drawer.
 *
 * **The facade.** A drawer that is a whole Babylon feature is handed to the plugin as a `RenderFeature` facade: the hooks
 * of the same shape pass through, and `sync` gives the drawer a Babylon sync context made from the neutral one (its camera
 * is the scene's active one; probes capture nothing a builtin gives them). Its hooks that carry Babylon objects
 * (`casters`, `drawn`, `fit`, `fitView`, `prepareViews`) are not on the facade: the backend's adapter runs the drawer
 * itself, which {@link babylonBuiltinOf} gives it for a facade, so the renderer sees exactly the feature it saw before.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { Component } from "../../core/Component";
import type { World } from "../../core/World";
import type { WarmContent } from "../../scene/warmUp";
import type { BuiltinFeatureKey, BuiltinFeatures, FeatureSyncContext, RenderFeature, WarmItem } from "../feature/host";
import type { BabylonFeature, BabylonFeatureHost, FeatureSyncContext as BabylonSyncContext } from "./feature";
import type { BabylonDrawables } from "./hostDrawables";

/** What a builtin is built from: the Babylon host the plugins built their drawers from, and the drawable table. */
export interface BuiltinHost {
  readonly babylon: BabylonFeatureHost;
  readonly drawables: BabylonDrawables;
}

/** Builds the builtin of one key. */
export type BuiltinMaker<K extends BuiltinFeatureKey> = (host: BuiltinHost, options: BuiltinFeatures[K]) => RenderFeature;

/** The Babylon drawer behind each facade. */
const drawers = new WeakMap<RenderFeature, BabylonFeature>();

/** The Babylon feature behind a builtin's facade, which the backend's adapter runs in its place; null for any other feature. */
export function babylonBuiltinOf(feature: RenderFeature): BabylonFeature | null {
  return drawers.get(feature) ?? null;
}

/** A neutral facade over a Babylon drawer (see the file's header). */
export function facade(host: BabylonFeatureHost, drawer: BabylonFeature): RenderFeature {
  const scene = host.scene;
  const ctx: BabylonSyncContext = { view: null, viewCamera: null, ready: false, probeMeshes: () => [] };
  const out: RenderFeature = {
    sync(world: World, c: FeatureSyncContext): void {
      ctx.view = c.view;
      ctx.ready = c.ready;
      ctx.viewCamera = scene.activeCamera as TargetCamera | null;
      drawer.sync(world, ctx);
    },
    dispose: () => drawer.dispose(),
  };
  if (drawer.release) out.release = (c: Component) => drawer.release!(c);
  if (drawer.warm) out.warm = (content: WarmContent) => drawer.warm!(content) as unknown as WarmItem[];
  if (drawer.state) out.state = () => drawer.state!();
  if (drawer.diagnostics) out.diagnostics = () => drawer.diagnostics!();
  if (drawer.describe) out.describe = (drawn: object) => drawer.describe!(drawn);
  if (drawer.loaded) out.loaded = () => drawer.loaded!();
  if (drawer.settled) out.settled = () => drawer.settled!();
  if (drawer.uiCore) out.uiCore = () => drawer.uiCore!();
  if (drawer.beforeFrame) out.beforeFrame = () => drawer.beforeFrame!();
  drawers.set(out, drawer);
  return out;
}
