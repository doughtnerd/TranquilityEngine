/**
 * Defining systems and groups (ADR 0679): the class decorators (`@system`, `@systemGroup`, `@updateInGroup`,
 * `@updateBefore`, `@updateAfter`), the `defineSystem` shorthand (one query, compiled to a system through a small
 * adapter), and the engine's own registration (`defineBuiltinSystem`, `defineEngineGroup`).
 */
import { EMPTY_QUERY } from "./query";
import { FIXED_STEP_GROUP, INITIALIZATION_GROUP, PRESENTATION_GROUP, SIMULATION_GROUP, addBuiltin, addDefined, defaultWorlds, removeBuiltin, type CatalogEntry } from "./systemCatalog";
import type { ISystem, Query, QueryTerm, SystemClass, SystemGroup, SystemGroupClass, SystemRef, SystemState } from "./systemTypes";
import type { World } from "./World";
import type { WorldTag } from "./worlds";

/** Where a class updates, recorded by the ordering decorators and read when `@system`/`@systemGroup` registers it. */
interface Placement {
  group?: SystemRef;
  after: SystemRef[];
  before: SystemRef[];
}

const placements = new WeakMap<object, Placement>();

function placementOf(cls: object): Placement {
  let p = placements.get(cls);
  if (!p) placements.set(cls, (p = { after: [], before: [] }));
  return p;
}

/** Options of `@system` and `@systemGroup`. */
export interface SystemOptions {
  /** Tags of the Worlds it runs in (ADR 0032; `"*"`: every World). Systems default to `["default", "local"]`, groups to every World. */
  readonly worlds?: readonly WorldTag[];
}

function classEntry(id: string, kind: "system" | "group", cls: SystemClass | SystemGroupClass, options: SystemOptions, builtin = false): CatalogEntry {
  const p = placementOf(cls);
  return {
    id,
    kind,
    builtin,
    group: p.group ?? SIMULATION_GROUP,
    after: p.after,
    before: p.before,
    worlds: options.worlds ?? defaultWorlds(builtin, kind),
    create: () => new cls(),
    source: cls,
  };
}

/**
 * Class decorator: register a system under a stable id (ADR 0679), as `@behavior` does for components. The engine makes
 * one instance per World it runs in. Decorator order doesn't matter: registration waits until every decorator on the
 * class has run.
 *
 * ```ts
 * @system("game.Steering")
 * @updateInGroup(SimulationSystemGroup)
 * export class SteeringSystem implements ISystem {
 *   private ships!: Query;
 *   onCreate(state: SystemState) { this.ships = state.query(Transform, Ship); }
 *   onUpdate(state: SystemState) { for (const ship of this.ships) { … } }
 * }
 * ```
 */
export function system(id: string, options: SystemOptions = {}) {
  return function <T extends SystemClass>(value: T, context: ClassDecoratorContext<T>): void {
    context.addInitializer(() => addDefined(classEntry(id, "system", value, options)));
  };
}

/** Class decorator: register a group (a `SystemGroup` subclass) under a stable id (ADR 0679). */
export function systemGroup(id: string, options: SystemOptions = {}) {
  return function <T extends SystemGroupClass>(value: T, context: ClassDecoratorContext<T>): void {
    context.addInitializer(() => addDefined(classEntry(id, "group", value, options)));
  };
}

/** Class decorator: the group a system or group updates in (default `SimulationSystemGroup`). */
export function updateInGroup(group: SystemRef) {
  return function (value: SystemClass | SystemGroupClass, _context: ClassDecoratorContext): void {
    placementOf(value).group = group;
  };
}

/** Class decorator: run before these siblings (systems or groups in the same group; others are ignored with a warning). */
export function updateBefore(...refs: SystemRef[]) {
  return function (value: SystemClass | SystemGroupClass, _context: ClassDecoratorContext): void {
    placementOf(value).before.push(...refs);
  };
}

/** Class decorator: run after these siblings (systems or groups in the same group; others are ignored with a warning). */
export function updateAfter(...refs: SystemRef[]) {
  return function (value: SystemClass | SystemGroupClass, _context: ClassDecoratorContext): void {
    placementOf(value).after.push(...refs);
  };
}

/**
 * A system written as one definition (ADR 0017, 0678, 0679, 0682): the shorthand for a simple system. `onUpdate` gets
 * `query` (if any; rows typed from its terms) and the `SystemState`; `onCreate` and `onDestroy` are optional.
 */
export interface SystemDef<T extends readonly QueryTerm[] = readonly QueryTerm[]> {
  /** Unique id, e.g. `game.ScrollSystem`. Other systems can order against it. */
  readonly name: string;
  /** The group it updates in. Default `SimulationSystemGroup`. */
  readonly group?: SystemRef;
  /** Siblings (in the same group) it runs after. */
  readonly after?: readonly SystemRef[];
  /** Siblings (in the same group) it runs before. */
  readonly before?: readonly SystemRef[];
  /** The query `onUpdate` gets: nodes active in the hierarchy with every term. More queries: `state.query(...)`. */
  readonly query?: T;
  /**
   * Tags of the Worlds this system is meant for (ADR 0032): it runs in Worlds with any of them (`"*"`: every World).
   * Default `["default", "local"]`. Adding it to a World by name works regardless.
   */
  readonly worlds?: readonly WorldTag[];
  /** Once per World, before its first update there (ADR 0678). */
  onCreate?(state: SystemState): void;
  /**
   * Every time its group runs. `query` iterates row by row (`for (const { ship } of query)`), and gives typed-array
   * columns for hot loops (`query.column`, ADR 0064); without a `query`, it's empty.
   */
  onUpdate(query: Query<T>, state: SystemState): void;
  /** Once per World it was created in, when it stops running there (ADR 0678). */
  onDestroy?(state: SystemState): void;
}

/** The shorthand compiled to a system: its query made once per World and passed to `onUpdate`. */
class ShorthandSystem implements ISystem {
  private query: Query = EMPTY_QUERY;

  constructor(private readonly def: SystemDef) {}

  onCreate(state: SystemState): void {
    if (this.def.query) this.query = state.query(...(this.def.query as QueryTerm[])) as unknown as Query;
    this.def.onCreate?.(state);
  }

  onUpdate(state: SystemState): void {
    this.def.onUpdate(this.query, state);
  }

  onDestroy(state: SystemState): void {
    this.def.onDestroy?.(state);
  }
}

/**
 * Register a system in the catalog (ADR 0032, 0679). It runs in the Worlds whose tags its `worlds` filter matches (by
 * default, the default World) and in any World it's added to by name.
 *
 * If its `after`/`before` close an ordering loop, the loop is logged once and broken at the most recently added
 * constraint on it, so the game keeps running (ADR 0397).
 */
export function defineSystem<const T extends readonly QueryTerm[] = readonly []>(def: SystemDef<T>): SystemDef<T> {
  if (typeof def.onUpdate !== "function") throw new Error(`System "${def.name}" has no onUpdate.`);
  const old = def as { phase?: unknown; predicted?: unknown };
  if (old.phase !== undefined || old.predicted !== undefined) {
    throw new Error(`System "${def.name}": \`phase\` and \`predicted\` were replaced by \`group\` (ADR 0679), e.g. group: FixedStepSimulationSystemGroup or PredictedSimulationSystemGroup.`);
  }
  addDefined({
    id: def.name,
    kind: "system",
    builtin: false,
    group: def.group ?? SIMULATION_GROUP,
    after: def.after ?? [],
    before: def.before ?? [],
    worlds: def.worlds ?? defaultWorlds(false, "system"),
    create: () => new ShorthandSystem(def as unknown as SystemDef),
    source: def,
  });
  return def;
}

// --- Engine registration ------------------------------------------------------------------------

/**
 * @internal An engine built-in (ADR 0679): an `ISystem` placed in an engine group. One shared object serves every
 * World, so it keeps no per-World state on itself (state it needs lives with the World it is given).
 */
export interface EngineSystem extends ISystem {
  readonly name: string;
  readonly group: SystemRef;
  readonly after?: readonly SystemRef[];
  readonly before?: readonly SystemRef[];
  /** Default `["*"]`: every World. */
  readonly worlds?: readonly WorldTag[];
}

/**
 * @internal The pre-0679 built-in shape, a function of `(world, dt)` in a phase. Kept only for the navigation plugin,
 * whose code is frozen until its upstream merge (CLAUDE.md); everything else is an `EngineSystem`.
 */
export interface BuiltinSystem {
  readonly name: string;
  readonly phase: "input" | "fixedUpdate" | "update" | "lateUpdate";
  readonly after?: readonly string[];
  readonly before?: readonly string[];
  readonly worlds?: readonly WorldTag[];
  onCreate?(world: World): void;
  onUpdate(world: World, dt: number): void;
  onDestroy?(world: World): void;
}

const PHASE_GROUPS = { input: INITIALIZATION_GROUP, fixedUpdate: FIXED_STEP_GROUP, update: SIMULATION_GROUP, lateUpdate: PRESENTATION_GROUP } as const;

function fromPhase(b: BuiltinSystem): EngineSystem {
  return {
    name: b.name,
    group: PHASE_GROUPS[b.phase],
    after: b.after,
    before: b.before,
    worlds: b.worlds,
    onCreate: b.onCreate && ((s) => b.onCreate!(s.world)),
    onUpdate: (s) => b.onUpdate(s.world, s.dt),
    onDestroy: b.onDestroy && ((s) => b.onDestroy!(s.world)),
  };
}

/**
 * @internal Add an engine built-in to the catalog, at module level. A module evaluated again (hot reload) replaces its
 * entries. Throws, adding nothing, if its `after`/`before` close an ordering loop among its group's built-ins (ADR 0397).
 */
export function defineBuiltinSystem(system: EngineSystem): void {
  _registerEngineSystem(system);
}

/** @internal `registerEngineSystems` (ADR 0135): an engine system, or the frozen navigation plugin's pre-0679 shape. */
export function _registerEngineSystem(system: EngineSystem | BuiltinSystem): void {
  const s = "phase" in system ? fromPhase(system) : system;
  addBuiltin({
    id: s.name,
    kind: "system",
    builtin: true,
    group: s.group,
    after: s.after ?? [],
    before: s.before ?? [],
    worlds: s.worlds ?? defaultWorlds(true, "system"),
    create: () => s,
    source: system,
  });
}

/** @internal Remove an engine system a first-party plugin added (`registerEngineSystems`, ADR 0135). */
export function _undefineBuiltinSystem(system: EngineSystem | BuiltinSystem): void {
  removeBuiltin(system);
}

/** @internal Register an engine group (ADR 0679): core's contract (`systemGroups.ts`), or a domain's group (the predicted group, `engine/net`). */
export function defineEngineGroup(id: string, cls: new () => SystemGroup, placement: { group: SystemRef | null; after?: readonly SystemRef[]; before?: readonly SystemRef[] }): void {
  addBuiltin({
    id,
    kind: "group",
    builtin: true,
    group: placement.group,
    after: placement.after ?? [],
    before: placement.before ?? [],
    worlds: defaultWorlds(true, "group"),
    create: () => new cls(),
    source: cls,
  });
}
