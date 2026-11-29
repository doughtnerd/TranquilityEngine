/**
 * Loading, unloading and hot-swapping a project's scripts in the editor (ADR 0030, 0080, 0125, 0541): what a load
 * registered, forgetting it again, and moving a running Engine's components to the reloaded classes.
 */
import type { Component } from "../core/Component";
import { _undefineComponent, getDataComponentDef, type DataComponentDef } from "../core/data";
import { _undefineSystem } from "../core/systems";
import { _setReplacingRegistrations, _takeRecordedRegistrations, _unregisterComponent, getComponentClass, type ComponentClass, type ScriptRegistrations } from "../core/registry";
import { World } from "../core/World";
import type { Engine } from "../boot/Engine";
import { _setScriptAssetRefs } from "../scene/warmUp";
import { _undefineInput } from "../net/input";
import { _undefineRpc } from "../net/rpc";
import { liveWorlds } from "./engineWorlds";

export type { ScriptRegistrations } from "../core/registry";

/**
 * Run `load` (which imports project scripts) with registration replacing: a component, data
 * component or system whose id or name is already taken (by the editor build, or an earlier load
 * of the script) is replaced instead of throwing. Returns what `load` registered.
 */
export async function withScriptRegistrations(load: () => Promise<void>): Promise<ScriptRegistrations> {
  _setReplacingRegistrations(true);
  try {
    await load();
  } finally {
    _setReplacingRegistrations(false);
  }
  return _takeRecordedRegistrations();
}

/** Forget registrations scripts made (a script was deleted, or another project opened), putting back any of the editor build's they replaced. */
export function unregisterScripts(registrations: ScriptRegistrations): void {
  for (const id of registrations.components) _unregisterComponent(id);
  for (const id of registrations.data) _undefineComponent(id);
  for (const name of registrations.systems) _undefineSystem(name);
  for (const id of registrations.inputs) _undefineInput(id);
  for (const id of registrations.rpcs) _undefineRpc(id);
}

/** ADR 0080: the prefab and material files the project's scripts name, warmed up with every scene load. */
export function setScriptAssetRefs(paths: readonly string[]): void {
  _setScriptAssetRefs(paths);
}

/** The component classes and data component definitions scripts had registered, by id: taken before a reload during play (ADR 0125). */
export interface ScriptTypes {
  readonly components: ReadonlyMap<string, ComponentClass>;
  readonly data: ReadonlyMap<string, DataComponentDef>;
}

/** What `registrations` (a script load's) map to now, to swap from after the next load. */
export function captureScriptTypes(registrations: ScriptRegistrations): ScriptTypes {
  const components = new Map<string, ComponentClass>();
  for (const id of registrations.components) {
    const cls = getComponentClass(id);
    if (cls) components.set(id, cls);
  }
  const data = new Map<string, DataComponentDef>();
  for (const id of registrations.data) {
    const def = getDataComponentDef(id);
    if (def) data.set(id, def);
  }
  return { components, data };
}

/** What `swapScriptTypes` did. */
export interface ScriptSwap {
  /** Components replaced by instances of their reloaded class, across every World. */
  readonly swapped: number;
  /** Component ids still running their old code: their type is gone from the scripts (deleted, renamed, failed to load). */
  readonly kept: readonly string[];
}

/**
 * Swap a running Engine's Worlds to the script types registered since `before` was captured (ADR
 * 0125): each component of an old class becomes an instance of the class now registered under its
 * id, keeping its own properties; data component stores move to the new definitions. Systems
 * follow the catalog by themselves. Components whose id has no class now keep their old code.
 */
export function swapScriptTypes(engine: Engine, before: ScriptTypes): ScriptSwap {
  const idOf = new Map<Function, string>();
  for (const [id, cls] of before.components) idOf.set(cls, id);
  const kept = new Set<string>();
  const classFor = (old: Function) => {
    const id = idOf.get(old);
    if (id === undefined) return undefined;
    const next = getComponentClass(id);
    if (!next) kept.add(id);
    return next && next !== old ? (next as unknown as new () => Component) : undefined;
  };
  const oldIds = new Map<DataComponentDef, string>();
  for (const [id, def] of before.data) oldIds.set(def, id);
  const dataFor = (old: DataComponentDef) => {
    const id = oldIds.get(old);
    return id === undefined ? undefined : getDataComponentDef(id);
  };
  let swapped = 0;
  for (const world of liveWorlds(engine)) swapped += World._runIn(world, () => world._swapScriptTypes(classFor, dataFor));
  return { swapped, kept: [...kept] };
}
