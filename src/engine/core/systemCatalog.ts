/**
 * The system catalog (ADR 0032, 0679): every system and group that can run in a World, engine built-ins and defined
 * ones, by id; hot reload's replacements (`_isReplacingRegistrations`); and the ordering loops defined systems close,
 * broken per group (ADR 0397). The scheduler builds each World's tree from it.
 */
import { _isReplacingRegistrations, _recordRegistration } from "./registry";
import { constraintEdges, edgeKey, findLoop, type Constrained } from "./systemOrder";
import type { ISystem, SystemGroup, SystemRef } from "./systemTypes";
import { DEFAULT_SYSTEM_WORLDS, type WorldTag } from "./worlds";

/** The root groups' ids, in frame order (ADR 0679: they replace the phases `input`, `fixedUpdate`, `update`, `lateUpdate`). */
export const INITIALIZATION_GROUP = "engine.InitializationSystemGroup";
export const FIXED_STEP_GROUP = "engine.FixedStepSimulationSystemGroup";
export const SIMULATION_GROUP = "engine.SimulationSystemGroup";
export const PRESENTATION_GROUP = "engine.PresentationSystemGroup";
export const ROOT_GROUPS: readonly string[] = [INITIALIZATION_GROUP, FIXED_STEP_GROUP, SIMULATION_GROUP, PRESENTATION_GROUP];

/** One system or group in the catalog. */
export interface CatalogEntry {
  readonly id: string;
  readonly kind: "system" | "group";
  /** An engine built-in: listed first, its ordering loops refused at definition, its errors logged once. */
  readonly builtin: boolean;
  /** The group it updates in; null only for the root groups. */
  readonly group: SystemRef | null;
  readonly after: readonly SystemRef[];
  readonly before: readonly SystemRef[];
  readonly worlds: readonly WorldTag[];
  /** A new instance for one World (a built-in's shared object, which keeps no per-World state). */
  create(): ISystem | SystemGroup;
  /** What was defined (the class, or the shorthand's definition): the same source again is the same system. */
  readonly source: object;
}

const builtins: CatalogEntry[] = [];
const users: CatalogEntry[] = [];
const idByClass = new WeakMap<object, string>();
/** When each defined entry was (re)defined: the latest constraint on a loop is the one broken (ADR 0397). */
const definedAt = new WeakMap<CatalogEntry, number>();
let definitions = 0;
let version = 0;

/** Bumped whenever the catalog changes, so schedulers rebuild. */
export const catalogVersion = (): number => version;

/** The id a reference names: an id as given, a class by its registration; undefined for an unregistered class. */
export function refId(ref: SystemRef): string | undefined {
  return typeof ref === "string" ? ref : idByClass.get(ref);
}

/** The group an entry updates in: its own if registered, else the simulation group; null for the roots. */
export function parentOf(entry: CatalogEntry): string | null {
  if (entry.group === null) return null;
  return refId(entry.group) ?? SIMULATION_GROUP;
}

/** The entry with this id, built-in or defined. */
export function findEntry(id: string): CatalogEntry | undefined {
  return builtins.find((e) => e.id === id) ?? users.find((e) => e.id === id);
}

/** Every entry, built-ins first (in registration order), then defined ones (in definition order). */
export function allEntries(): readonly CatalogEntry[] {
  return [...builtins, ...users];
}

/** An entry's constraints as ids (unregistered classes dropped), with when it was defined. */
export function constraintsOf(entry: CatalogEntry): Constrained {
  const ids = (refs: readonly SystemRef[]) => refs.map(refId).filter((id): id is string => id !== undefined);
  return { name: entry.id, after: ids(entry.after), before: ids(entry.before), definedAt: entry.builtin ? -1 : (definedAt.get(entry) ?? 0) };
}

/** @internal Add or replace an engine built-in. Throws, adding nothing, if its constraints close a loop among its group's built-ins (ADR 0397). */
export function addBuiltin(entry: CatalogEntry): void {
  if (users.some((e) => e.id === entry.id) && !_isReplacingRegistrations()) throw new Error(`System "${entry.id}" is already defined.`);
  const existing = builtins.findIndex((e) => e.id === entry.id);
  const candidate = existing >= 0 ? builtins.map((e, i) => (i === existing ? entry : e)) : [...builtins, entry];
  const parent = parentOf(entry);
  const loop = findLoop(constraintEdges(candidate.filter((e) => parentOf(e) === parent).map(constraintsOf)));
  if (loop) throw new Error(`Engine system "${entry.id}" closes a system ordering cycle (each runs before the next): ${loop.names.join(" → ")}.`);
  if (typeof entry.source === "function") idByClass.set(entry.source, entry.id);
  if (existing >= 0) builtins.splice(existing, 1, entry);
  else builtins.push(entry);
  catalogChanged();
}

/** @internal Remove an engine built-in (a first-party plugin deactivated, ADR 0135), by its source. */
export function removeBuiltin(source: object): void {
  const at = builtins.findIndex((e) => e.source === source);
  if (at < 0) return;
  builtins.splice(at, 1);
  catalogChanged();
}

/** Entries the editor build defined that a script's replaced, and ids scripts defined. */
const buildEntries = new Map<string, CatalogEntry>();
const scriptEntries = new Set<string>();

/**
 * Add a defined system or group (`defineSystem`, `@system`, `@systemGroup`). A script reload replaces one with the
 * same id; otherwise a second definition throws. Ordering loops it closes are logged and broken (ADR 0397).
 */
export function addDefined(entry: CatalogEntry): void {
  if (builtins.some((e) => e.id === entry.id)) throw new Error(`System "${entry.id}" is an engine built-in.`);
  const existing = users.findIndex((e) => e.id === entry.id);
  const replacing = _isReplacingRegistrations();
  if (existing >= 0 && !replacing && users[existing].source !== entry.source) throw new Error(`System "${entry.id}" is already defined.`);
  if (replacing) {
    _recordRegistration("systems", entry.id);
    if (existing >= 0 && !scriptEntries.has(entry.id)) buildEntries.set(entry.id, users[existing]);
    scriptEntries.add(entry.id);
  }
  if (typeof entry.source === "function") idByClass.set(entry.source, entry.id);
  if (existing >= 0) users.splice(existing, 1, entry);
  else users.push(entry);
  definedAt.set(entry, ++definitions);
  catalogChanged();
}

/** @internal Editor (ADR 0030): forget a system a script defined, putting back the editor build's if it replaced one. */
export function _undefineSystem(id: string): void {
  const at = users.findIndex((e) => e.id === id);
  const original = buildEntries.get(id);
  if (at >= 0) {
    if (original) users.splice(at, 1, original);
    else users.splice(at, 1);
  }
  buildEntries.delete(id);
  scriptEntries.delete(id);
  catalogChanged();
}

/** A system in the catalog: what can be added to a World (ADR 0032). */
export interface SystemCatalogEntry {
  readonly name: string;
  readonly kind: "system" | "group";
  /** The group it updates in (null: a root group). */
  readonly group: string | null;
  /** The root group it is under (itself for a root). */
  readonly root: string;
  /** Its `worlds` filter, with the default filled in. */
  readonly worlds: readonly WorldTag[];
  /** An engine built-in (scripts, physics, transforms) rather than a defined system. */
  readonly builtin: boolean;
}

/** The root group an entry is under, following its groups up (a loop or a missing group ends at the simulation group). */
export function rootOf(entry: CatalogEntry): string {
  const seen = new Set<string>();
  let current: CatalogEntry | undefined = entry;
  while (current) {
    const parent = parentOf(current);
    if (parent === null) return current.id;
    if (seen.has(parent)) return SIMULATION_GROUP;
    seen.add(parent);
    current = findEntry(parent);
  }
  return SIMULATION_GROUP;
}

/** Every system and group that can be added to a World, in catalog order: engine built-ins, then defined ones in definition order. */
export function listSystemCatalog(): readonly SystemCatalogEntry[] {
  return allEntries().map((e) => ({ name: e.id, kind: e.kind, group: parentOf(e), root: rootOf(e), worlds: e.worlds, builtin: e.builtin }));
}

/** The default `worlds` filter: every World for built-ins and groups, the default World for defined systems (ADR 0032). */
export function defaultWorlds(builtin: boolean, kind: "system" | "group"): readonly WorldTag[] {
  return builtin || kind === "group" ? ALL_WORLDS : DEFAULT_SYSTEM_WORLDS;
}
const ALL_WORLDS: readonly WorldTag[] = ["*"];

// --- Ordering loops (ADR 0397) ------------------------------------------------------------------

/** Constraints left out of every World's order to break loops defined systems closed (keys from `edgeKey`). */
let broken = new Set<string>();
/** The loops broken and logged, so each is logged once while it stands. */
let loggedLoops = new Set<string>();

/** Constraints the scheduler leaves out (ADR 0397). */
export const brokenEdges = (): ReadonlySet<string> => broken;

/**
 * The catalog changed: schedulers rebuild, and loops are broken again, each at its most recently added constraint
 * (ADR 0397), group by group. Built-in loops never get here (`addBuiltin` refuses them).
 */
function catalogChanged(): void {
  version++;
  const nextBroken = new Set<string>();
  const logged = new Set<string>();
  const byGroup = new Map<string | null, Constrained[]>();
  for (const e of allEntries()) {
    const parent = parentOf(e);
    const list = byGroup.get(parent);
    if (list) list.push(constraintsOf(e));
    else byGroup.set(parent, [constraintsOf(e)]);
  }
  for (const items of byGroup.values()) {
    const edges = constraintEdges(items);
    for (let loop = findLoop(edges); loop; loop = findLoop(edges)) {
      const breakable = loop.edges.filter((e) => !e.builtin);
      const cut = breakable.length ? breakable.reduce((a, b) => (b.latest > a.latest ? b : a)) : loop.edges[loop.edges.length - 1];
      const key = edgeKey(cut.first, cut.then);
      edges.delete(key);
      nextBroken.add(key);
      const text = loop.names.join(" → ");
      logged.add(text);
      if (!loggedLoops.has(text)) {
        console.error(
          `[myco] System ordering cycle (each runs before the next): ${text}. Ignoring "${cut.first}" before "${cut.then}" (from system "${cut.by}", the most recently added constraint) so the game keeps running.`,
        );
      }
    }
  }
  broken = nextBroken;
  loggedLoops = logged;
}
