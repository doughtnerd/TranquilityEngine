/**
 * What a system is (ADR 0679): an `ISystem` instance per World, given a `SystemState`, ordered in `SystemGroup`s. The
 * types every system module shares: the catalog, the order, the scheduler, the decorators and the engine groups.
 */
import type { GameObject } from "./GameObject";
import type { Transform } from "./Transform";
import type { DataComponentDef } from "./data";
import type { Rows } from "./rows";
import type { TimeState, World } from "./World";

/** A query term: the Transform facade or a data component. */
export type QueryTerm = typeof Transform | DataComponentDef;

/** One row of a system query. Properties are reused between rows: don't keep references to the row itself. */
export interface Row {
  node: GameObject;
  transform: Transform;
  [key: string]: unknown;
}

/** Which nodes a run's queries accept (a group's run context, ADR 0679: the predicted group's locally predicted ghosts). */
export type RowFilter = (node: GameObject) => boolean;

/**
 * A query over `Transform` and data components (ADR 0679), made with `state.query(...)` and reused across frames.
 * Iterating it matches the nodes now (active in the hierarchy, with every term, accepted by the run's row filter).
 * The row object and iterator are reused: don't keep the row, and don't iterate one query inside a loop over itself.
 */
export interface Query extends Iterable<Row> {
  readonly terms: readonly QueryTerm[];
  /** The rows matching now, with typed-array columns (`column(def)`, ADR 0064). Reused: valid until the next call. */
  rows(): Rows;
}

/** What a system gets, one per system per World, passed to every hook (ADR 0679). */
export interface SystemState {
  /** The system's id. */
  readonly id: string;
  readonly world: World;
  readonly time: TimeState;
  /** The group's step: `fixedDeltaTime` in the fixed-step group, unscaled in initialization, `deltaTime` otherwise. */
  readonly dt: number;
  /**
   * A query over these terms, cached: the same terms (in the same order) give the same `Query`. Making queries in
   * `onCreate` and keeping them allocates nothing per frame.
   */
  query(...terms: QueryTerm[]): Query;
  /** The view of the first node that has `def`, or null: a singleton's state. */
  single<V = Record<string, number>>(def: DataComponentDef): V | null;
  /** A disabled system skips `onUpdate` (it stays created); a disabled group skips everything inside it. */
  enabled: boolean;
}

/**
 * A system (ADR 0678, 0679): `onUpdate` every time its group runs; `onCreate` once per World before its first update
 * there; `onDestroy` once when it leaves that World.
 */
export interface ISystem {
  onCreate?(state: SystemState): void;
  onUpdate(state: SystemState): void;
  onDestroy?(state: SystemState): void;
}

/** Runs a group's children once. `filter` (default: the enclosing run's) is the row filter their queries apply; `dt` (default: the group's) their step. */
export type RunChildren = (filter?: RowFilter | null, dt?: number) => void;

/**
 * A group of systems and groups (ADR 0679), Unity's `ComponentSystemGroup`. `onUpdate` runs the children once; a group
 * may override it to run them conditionally, several times, or with a row filter.
 */
export class SystemGroup {
  onCreate?(state: SystemState): void;
  onUpdate(_state: SystemState, runChildren: RunChildren): void {
    runChildren();
  }
  onDestroy?(state: SystemState): void;
}

/** A system class (`@system`). */
export type SystemClass = new () => ISystem;
/** A group class (`@systemGroup`). */
export type SystemGroupClass = new () => SystemGroup;
/** A system or group, by class or by id (for systems defined in data or by another plugin). */
export type SystemRef = string | SystemClass | SystemGroupClass;
