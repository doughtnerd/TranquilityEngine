/**
 * @internal The engine's own drawers as render features on the Babylon backend (ADR 0827 §2.3, stage (a)): what
 * `RenderHost.makeBuiltin(key, options)` builds. Each is the Babylon drawer the plugin built from the Babylon host before
 * (`BabylonMeshes`, `BabylonSprites`, `BabylonSky`, …), built from the same host, so a plugin asks for it by key and
 * imports no backend. A drawer that is a whole feature comes back as a neutral facade (`builtinFacade.ts`); skinning's
 * is a port the plugin's own feature drives (`builtinSkinning.ts`).
 *
 * **Loading.** Each key's maker is its own module, imported on first need (`loadBuiltin`), so a game downloads only the
 * drawers it draws with (Babylon GUI and Yoga stay out of a game without UI, ADR 0083) as the plugins' lazy factories
 * did. `makeBuiltin` is synchronous: a plugin lists the keys its feature asks for in its registration's `builtins`, and
 * the feature set (`featureSet.ts`) awaits `loadBuiltins` for them before it calls the factory.
 *
 * **Terrain's** maker (`builtinTerrain.ts`, task A6) wraps the plugin's own `TerrainRenderer` over this backend's
 * terrain and detail drawing, through the neutral ports of `feature/terrain.ts`.
 */
import type { BuiltinFeatureKey, BuiltinFeatures, RenderFeature } from "../feature/host";
import type { DrawableId } from "../feature/ids";
import type { SkinnedDraws } from "../skinning/skinnedDraws";
import type { BuiltinHost, BuiltinMaker } from "./builtinFacade";

declare module "../feature/host" {
  interface SkinningBuiltinOptions {
    /**
     * The plugin's feature over the backend's skinned draws (ADR 0370): each draw's `mesh` is a drawable handle (a caster,
     * a drawing's shape). The draws are freed after the feature's `dispose`.
     */
    readonly feature: (draws: SkinnedDraws<DrawableId>) => RenderFeature;
  }
}

/** Each key's maker module, imported on first need; a key without one isn't built on this backend yet. */
const LOADERS: { readonly [K in BuiltinFeatureKey]?: () => Promise<{ make: BuiltinMaker<K> }> } = {
  meshes: () => import("./builtinMeshes"),
  sprites: () => import("./builtinSprites"),
  skinning: () => import("./builtinSkinning"),
  probeVolumes: () => import("./builtinProbeVolumes"),
  particles: () => import("./builtinParticles"),
  terrain: () => import("./builtinTerrain"),
  sky: () => import("./builtinSky"),
  ui: () => import("./builtinUI"),
  water: () => import("./builtinWater"),
};

/** The makers loaded so far, by key. */
const loaded: { [K in BuiltinFeatureKey]?: BuiltinMaker<K> } = {};
const loading: { [K in BuiltinFeatureKey]?: Promise<void> } = {};

/** Whether this backend builds `key`. */
export function hasBuiltin(key: BuiltinFeatureKey): boolean {
  return LOADERS[key] !== undefined;
}

/** Load `key`'s maker (once; a failed load is tried again at the next call). Resolves at once for a key it doesn't build. */
export function loadBuiltin(key: BuiltinFeatureKey): Promise<void> {
  const load = LOADERS[key] as (() => Promise<{ make: BuiltinMaker<typeof key> }>) | undefined;
  if (!load || loaded[key]) return Promise.resolve();
  return (loading[key] ??= load().then(
    (m) => void ((loaded as Record<string, unknown>)[key] = m.make),
    (err: unknown) => {
      delete loading[key];
      throw err;
    },
  ));
}

/** Load the makers of every key in `keys` (a registration's `builtins`): what the feature set awaits before it builds the feature. */
export function loadBuiltins(keys: readonly BuiltinFeatureKey[] | undefined): Promise<void> {
  if (!keys || keys.length === 0) return Promise.resolve();
  return Promise.all(keys.map(loadBuiltin)).then(() => undefined);
}

/**
 * The builtin `key` built over `host`: null when this backend has no maker for it. Throws when its maker hasn't been
 * loaded (`loadBuiltin`).
 */
export function makeBuiltinFeature<K extends BuiltinFeatureKey>(host: BuiltinHost, key: K, options: BuiltinFeatures[K]): RenderFeature | null {
  if (!hasBuiltin(key)) return null;
  const make = loaded[key] as BuiltinMaker<K> | undefined;
  if (!make) throw new Error(`[myco] makeBuiltin("${key}"): its drawer hasn't loaded; await loadBuiltin("${key}") before building the feature that asks for it (ADR 0827 §2.3)`);
  return make(host, options);
}
