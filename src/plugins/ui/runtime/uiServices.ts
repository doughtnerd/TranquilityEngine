/**
 * UI services (ADR 0668): the layer between a World's data and the views that show it. A game declares a service for a
 * component file (`defineUIService("ui/Hud.svelte", …)`); the first `UIView` of that file to mount in a World makes the
 * World's instance (one per view player with `perPlayer`), and the view mounts with the instance's `model`. Instances
 * `update` once a frame before the UI host flushes, and are disposed when their World goes or scripts reload (views of
 * the file mount again with the new instance). Edit mode runs no services: a view there gets its authored props.
 */
import type { World } from "../../../engine/core/World";
import { defineBuiltinSystem } from "../../../engine/core/systems";
import { _isReplacingRegistrations } from "../../../engine/core/registry";
import { worldsMatch, type WorldTag } from "../../../engine/core/worlds";
import { _observeWorldLifecycle } from "../../../engine/core/worldLifecycle";
import { assetPathKey } from "../../../engine/scene/assetPath";

/** What a service is given when its World first needs it. */
export interface UIServiceContext {
  readonly world: World;
  /** The view's player (`UIView.player`; -1: any) for a per-player service, else -1. */
  readonly player: number;
}

/** A World's instance of a service. */
export interface UIServiceInstance {
  /** What views of the file get as their `model` prop (stores, ADR 0667). */
  readonly model?: unknown;
  /** Once a frame, in `lateUpdate` before the UI host flushes. */
  update?(): void;
  /** When its World goes, or scripts reload. */
  dispose?(): void;
}

export interface UIServiceOptions {
  /** The Worlds it runs in, by tag, as a system's `worlds` (default: every World). */
  readonly worlds?: readonly WorldTag[];
  /** One instance per view player (split screen) instead of one per World. */
  readonly perPlayer?: boolean;
  create(context: UIServiceContext): UIServiceInstance;
}

/** A registered service: what `defineUIService` returns. */
export interface UIServiceDef extends UIServiceOptions {
  /** The component file it serves, as written. */
  readonly component: string;
}

const defs = new Map<string, UIServiceDef>();

/**
 * Declare the service for views of `component` (a project path, `ui/Hud.svelte` or `asset:ui/Hud.svelte`; matched as
 * project paths are, without regard to case). One per file: declaring a file again throws, except while scripts reload.
 */
export function defineUIService(component: string, options: UIServiceOptions): UIServiceDef {
  const key = assetPathKey(component);
  if (defs.has(key) && !_isReplacingRegistrations()) throw new Error(`defineUIService: "${component}" already has a service.`);
  const def: UIServiceDef = { ...options, component };
  defs.set(key, def);
  return def;
}

interface Made {
  readonly def: UIServiceDef;
  readonly instance: UIServiceInstance;
}

/** Each World's instances, by file key and player (`key|player`). */
const made = new WeakMap<World, Map<string, Made>>();

/** @internal The instance views of `component` in `world` mount with (made now if needed), or null: no service, not in this World, edit mode. */
export function uiServiceFor(world: World, component: string, player: number, editMode: boolean): UIServiceInstance | null {
  if (editMode || !component) return null;
  const key = assetPathKey(component);
  const def = defs.get(key);
  if (!def || !worldsMatch(def.worlds ?? ["*"], world.worldTags)) return null;
  const who = def.perPlayer ? player : -1;
  const slot = `${key}|${who}`;
  let byKey = made.get(world);
  if (!byKey) made.set(world, (byKey = new Map()));
  const known = byKey.get(slot);
  if (known && known.def === def) return known.instance;
  if (known) disposeOne(known);
  const instance = def.create({ world, player: who });
  byKey.set(slot, { def, instance });
  return instance;
}

/** @internal Whether `component` has a service that doesn't run in `world`: its views don't mount there (a HUD in a server World). */
export function uiServiceExcludes(world: World, component: string): boolean {
  const def = defs.get(assetPathKey(component));
  return !!def && !worldsMatch(def.worlds ?? ["*"], world.worldTags);
}

/** @internal Whether `instance` is still the current one for its file (a reload replaced the declaration: views mount again). */
export function uiServiceCurrent(world: World, component: string, player: number, instance: UIServiceInstance | null): boolean {
  const key = assetPathKey(component);
  const def = defs.get(key);
  if (!instance) return !def || !worldsMatch(def.worlds ?? ["*"], world.worldTags);
  const slot = `${key}|${def?.perPlayer ? player : -1}`;
  const known = made.get(world)?.get(slot);
  return !!known && known.instance === instance && known.def === def;
}

function disposeOne(m: Made): void {
  try {
    m.instance.dispose?.();
  } catch (err) {
    console.error(`[myco] the UI service for "${m.def.component}" threw while disposing:`, err);
  }
}

/** Dispose a World's instances (it went). */
function disposeWorld(world: World): void {
  const byKey = made.get(world);
  if (!byKey) return;
  made.delete(world);
  for (const m of byKey.values()) disposeOne(m);
}

defineBuiltinSystem({
  name: "engine.UIServices",
  phase: "lateUpdate",
  after: ["engine.LateUpdateScripts"],
  before: ["engine.UIHostFlush"],
  onUpdate: (world) => {
    const byKey = made.get(world);
    if (!byKey) return;
    for (const [slot, m] of byKey) {
      // A declaration replaced (scripts reloaded) or removed: the old instance goes; views mount the new one.
      if (defs.get(slot.slice(0, slot.lastIndexOf("|"))) !== m.def) {
        byKey.delete(slot);
        disposeOne(m);
        continue;
      }
      try {
        m.instance.update?.();
      } catch (err) {
        console.error(`[myco] the UI service for "${m.def.component}" threw while updating:`, err);
      }
    }
  },
});

_observeWorldLifecycle<World>({
  onChange(world, change) {
    if (change.state === "destroyed" || change.state === "unloading") disposeWorld(world);
  },
});
