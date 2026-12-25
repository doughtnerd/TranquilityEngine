// Runtime halves of plugins (ADR 0135): `{ manifest, activate(context) }`. The context records every
// registration, so deactivating a plugin undoes them all, as the editor half's does (ADR 0134).
// Hosts (the player, the dedicated server, the editor) make plugins active through a plugin set
// (`pluginSet.ts`, ADR 0144), which drives this module through `runtimeActivator`, before
// `Engine.create`; `src/engine/` never imports `src/plugins/`.
import { _unregisterComponent, getComponentClass, getComponentId, getComponentOptions, registerComponent, type ComponentClass } from "../engine/core/registry";
import { _registerEngineSystem, _undefineBuiltinSystem, _undefineSystem, defineSystem, type BuiltinSystem, type EngineSystem, type SystemDef } from "../engine/core/systems";
import { _registerWorldService, type WorldServiceDef } from "../engine/core/worldServices";
import { _registerRenderFeature, type RenderFeatureRegistration, type RenderFeatureSpec } from "../engine/render/renderFeatures";
import { registerDebugTopic, type DebugTopicLoader } from "../engine/debugLink/topics";
import { registerTakeSource, type TakeSourceLoader } from "../engine/audio/take/extensions";
import type { PluginManifest } from "./manifest";
import type { HalfActivator, PluginsView } from "./pluginSet";

/** A render feature a first-party plugin contributes (ADR 0135). */
export interface RenderFeatureContribution {
  readonly spec: RenderFeatureSpec;
  /** Features of the same phase that sync first; added to `spec.after`. */
  readonly after?: readonly string[];
  /** Loads the factory that builds the feature from the renderer's shared host services (a dynamic import). */
  load: RenderFeatureRegistration["load"];
  /** Loads what warms the feature's content before the feature has loaded (ADR 0154); optional. */
  loadWarm?: RenderFeatureRegistration["loadWarm"];
  /** The built-in drawers the feature makes through `host.makeBuiltin` (ADR 0827): loaded before the factory is called. */
  builtins?: RenderFeatureRegistration["builtins"];
  /** The drawers the warm factory (`loadWarm`) builds with, when they are not the feature's own (ADR 0154). */
  warmBuiltins?: RenderFeatureRegistration["warmBuiltins"];
}

/**
 * A contribution point another plugin owns (ADR 0133, 0137), such as the Physics plugin's backends: the
 * owner exports it from its public module, and plugins that depend on the owner contribute through
 * their context, so deactivating them removes what they added.
 */
export interface ContributionPoint<T> {
  /** Unique, e.g. `myco.physics.backend`. */
  readonly id: string;
  /** Adds `value`; returns the undo. */
  register(value: T): () => void;
}

export interface RuntimePluginContext {
  /**
   * The other plugins, as this one sees them (ADR 0374). `plugins.isActive(name)` is read at activation: true when the
   * plugin is active for this host (and, for a named optional dependency, inside its version range), so the plugin
   * registers its integration code only then. It activates again when an optional dependency is turned on or off.
   */
  readonly plugins: PluginsView;
  /**
   * Claim Components for the plugin. They keep their decorators (`@component`); deactivating the plugin
   * unregisters them, so scene entries for them load as missing Components (ADR 0133).
   */
  registerComponents(classes: readonly ComponentClass[]): void;
  /** Systems for the system catalog (ADR 0032); removed again when the plugin is deactivated. */
  registerSystems(defs: readonly SystemDef[]): void;
  /**
   * @internal First-party only (ADR 0133): engine systems (`ISystem`s in an engine group, ADR 0679; every World unless `worlds`
   * says otherwise), listed with the engine's in the catalog, such as the physics steps. Removed again on
   * deactivation.
   */
  registerEngineSystems(defs: readonly (EngineSystem | BuiltinSystem)[]): void;
  /** A lazily loaded per-World subsystem (ADR 0135). */
  registerWorldService<L, I>(service: WorldServiceDef<L, I>): void;
  /** @internal First-party only (ADR 0133): a render feature, for renderers created from now on. */
  registerRenderFeature(feature: RenderFeatureContribution): void;
  /** Add `value` to a contribution point another plugin owns (a physics backend); removed again on deactivation. */
  contribute<T>(point: ContributionPoint<T>, value: T): void;
  /**
   * The debug link (ADR 0376): `topic(name, load)` registers a topic a build with debugging on serves to the editor and
   * the Studio. `load` is an `import()` of the topic's code, which only such a build loads (a release export holds none
   * of it). Removed again on deactivation.
   */
  readonly debugLink: { topic(name: string, load: DebugTopicLoader): void };
  /**
   * Takes (ADR 0348): `source(name, load)` registers a source of records a take writes beside audio's (record types
   * 0x40..0x7e). `load` is an `import()` of the source's code, which only a take that starts loads. Removed again on
   * deactivation.
   */
  readonly take: { source(name: string, load: TakeSourceLoader): void };
}

/** A plugin's runtime half. */
export interface RuntimePlugin {
  readonly manifest: PluginManifest;
  activate(context: RuntimePluginContext): void;
}

const active = new Map<string, Array<() => void>>();
/** Plugins left out by an activation: the code whose stub ran, and what undoing its Components' unregistration takes. */
const disabled = new Map<string, { readonly activate: RuntimePlugin["activate"]; readonly undo: Array<() => void> }>();
/** Each claimed class's id, kept while it's unregistered so it can be registered again. */
const claimedIds = new WeakMap<ComponentClass, string>();

/** Component type id → the plugin that claims it, kept while the plugin is disabled too (for "missing (plugin X is disabled)"). */
const componentPlugins = new Map<string, string>();

/** Manifests of the runtime halves that have run (active or disabled), by name. */
const manifests = new Map<string, PluginManifest>();
export const runtimePluginManifest = (name: string): PluginManifest | undefined => manifests.get(name);

/** The name of the plugin whose runtime half claims the Component `id` (once that half has run), if any. */
export const pluginOfComponent = (id: string): string | undefined => componentPlugins.get(id);

function idOf(cls: ComponentClass, plugin: string): string {
  const id = getComponentId(cls) ?? claimedIds.get(cls);
  if (id === undefined) throw new Error(`registerComponents: ${cls.name || "a class"} isn't a registered Component (decorate it with @component).`);
  claimedIds.set(cls, id);
  componentPlugins.set(id, plugin);
  return id;
}

/** Register `cls` under `id` if it isn't; returns the undo. */
function claim(cls: ComponentClass, id: string): () => void {
  if (getComponentClass(id) !== cls) registerComponent(id, cls, getComponentOptions(cls));
  return () => {
    if (getComponentClass(id) === cls) _unregisterComponent(id);
  };
}

/** Unregister `cls` (a disabled plugin's Component); returns the undo. */
function unclaim(cls: ComponentClass, id: string): () => void {
  if (getComponentClass(id) === cls) _unregisterComponent(id);
  return () => {
    if (getComponentClass(id) === undefined) registerComponent(id, cls, getComponentOptions(cls));
  };
}

/**
 * Run a disabled plugin's runtime half against a context that only unregisters its Components (their
 * decorators registered them), so scenes load them as missing (ADR 0133). Once per plugin's code until it
 * is activated; nothing happens for an active plugin.
 */
function disableRuntimePlugin(plugin: RuntimePlugin): void {
  const name = plugin.manifest.name;
  manifests.set(name, plugin.manifest);
  // A different `activate` is new code (a script reload): its decorators registered its classes again, so its stub
  // runs too. The old code's undo is dropped: its classes were replaced, and must never be registered again.
  if (active.has(name) || disabled.get(name)?.activate === plugin.activate) return;
  const undo: Array<() => void> = [];
  disabled.set(name, { activate: plugin.activate, undo });
  plugin.activate({
    plugins: { isActive: () => false },
    registerComponents: (classes) => void classes.forEach((cls) => undo.push(unclaim(cls, idOf(cls, name)))),
    registerSystems: () => {},
    registerEngineSystems: () => {},
    registerWorldService: () => {},
    registerRenderFeature: () => {},
    contribute: () => {},
    debugLink: { topic: () => {} },
    take: { source: () => {} },
  });
}

/**
 * Activate one runtime half (its dependencies must be active). Nothing happens when it already is. A
 * half that throws is rolled back and the error rethrown.
 */
function activateRuntimePlugin(plugin: RuntimePlugin, plugins: PluginsView = { isActive: isRuntimePluginActive }): void {
  const name = plugin.manifest.name;
  if (active.has(name)) return;
  manifests.set(name, plugin.manifest);
  for (const u of (disabled.get(name)?.undo ?? []).reverse()) u();
  disabled.delete(name);
  const undo: Array<() => void> = [];
  active.set(name, undo);
  const context: RuntimePluginContext = {
    plugins,
    registerComponents: (classes) => {
      for (const cls of classes) undo.push(claim(cls, idOf(cls, name)));
    },
    registerSystems: (defs) => {
      for (const def of defs) {
        defineSystem(def);
        undo.push(() => _undefineSystem(def.name));
      }
    },
    registerEngineSystems: (defs) => {
      for (const def of defs) {
        _registerEngineSystem(def);
        undo.push(() => _undefineBuiltinSystem(def));
      }
    },
    registerWorldService: (service) => void undo.push(_registerWorldService(service)),
    registerRenderFeature: (f) => {
      const after = [...(f.spec.after ?? []), ...(f.after ?? [])];
      undo.push(_registerRenderFeature({ spec: after.length ? { ...f.spec, after } : f.spec, load: f.load, ...(f.loadWarm ? { loadWarm: f.loadWarm } : {}), ...(f.builtins ? { builtins: f.builtins } : {}), ...(f.warmBuiltins ? { warmBuiltins: f.warmBuiltins } : {}) }));
    },
    contribute: (point, value) => void undo.push(point.register(value)),
    debugLink: { topic: (topic, load) => void undo.push(registerDebugTopic(topic, load)) },
    take: { source: (name, load) => void undo.push(registerTakeSource(name, load)) },
  };
  try {
    plugin.activate(context);
  } catch (err) {
    try {
      deactivateRuntimePlugin(name);
    } catch {
      // The activation's own error is the one to report.
    }
    throw err;
  }
}

/**
 * Undo everything a runtime half registered: its Components are unregistered (scenes load them as
 * missing), its systems leave the catalog, its World services are disposed where they run, and its
 * render features are left out of renderers created from now on. An undo that throws (another plugin's contribution
 * point) doesn't stop the others; the first error is rethrown after.
 */
function deactivateRuntimePlugin(name: string): void {
  const undo = active.get(name);
  if (!undo) return;
  active.delete(name);
  let first: { err: unknown } | undefined;
  for (const u of undo.reverse()) {
    try {
      u();
    } catch (err) {
      first ??= { err };
    }
  }
  if (first) throw first.err;
}

/** True once any runtime half has been activated or disabled: a host has chosen the plugin set. */
export const runtimePluginsChosen = (): boolean => active.size > 0 || disabled.size > 0;

export const isRuntimePluginActive = (name: string): boolean => active.has(name);

/** The plugin set's runtime adapter (ADR 0144): activates, disables (the stub above) and deactivates runtime halves. */
export const runtimeActivator: HalfActivator<RuntimePlugin> = {
  activate: activateRuntimePlugin,
  deactivate: deactivateRuntimePlugin,
  disable: disableRuntimePlugin,
  isActive: isRuntimePluginActive,
};
