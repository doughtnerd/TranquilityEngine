/**
 * What a system is (ADR 0679): an `ISystem` instance per World, given a `SystemState`, ordered in `SystemGroup`s. The
 * types every system module shares: the catalog, the order, the scheduler, the decorators and the engine groups.
 */
import type { GameObject } from "./GameObject";
import type { Transform } from "./Transform";
import type { Columns, DataComponentDef, DataView, Schema } from "./data";
import type { TimeState, World } from "./World";

/** `any(A, B, …)` (ADR 0684): nodes with at least one of `defs`; each one's view is in the row, or null. */
export interface AnyTerm<D extends readonly DataComponentDef[] = readonly DataComponentDef[]> {
  readonly kind: "any";
  readonly defs: D;
}

/** `none(A, …)` (ADR 0684): nodes with none of `defs`. */
export interface NoneTerm<D extends readonly DataComponentDef[] = readonly DataComponentDef[]> {
  readonly kind: "none";
  readonly defs: D;
}

/** A query term: the Transform facade, a data component (required), or `any(…)` / `none(…)` of data components. */
export type QueryTerm = typeof Transform | DataComponentDef | AnyTerm | NoneTerm;

/** A query's required data component terms. */
type DefsOf<T extends readonly QueryTerm[]> = Extract<T[number], DataComponentDef>;

/** A query's `any(…)` data components. */
type AnyDefsOf<T extends readonly QueryTerm[]> = Extract<T[number], AnyTerm>["defs"][number];

/**
 * A row of a query whose terms aren't known when it's typed (`Query` without terms): every component's view under its
 * key, as `unknown`; `transform` only if the query has Transform. Typed rows are assignable to it.
 */
type LooseRow = { readonly node: GameObject; readonly transform?: Transform; readonly [key: string]: unknown };

/**
 * One row of a query over `T` (ADR 0682): each data component's view under its key (`Ship` → `row.ship`), `node`, and
 * `transform` when `T` has Transform. A component whose key isn't known as a literal type (an action set) is read as
 * `unknown`, under any key. Properties are reused between rows: don't keep references to the row itself.
 */
export type Row<T extends readonly QueryTerm[] = readonly QueryTerm[]> = string extends DefsOf<T>["key"] | AnyDefsOf<T>["key"]
  ? // Some term's key isn't a literal (an action set, or a query whose terms aren't known when it's typed).
    LooseRow & ViewsOf<T> & AnyViewsOf<T> & (number extends T["length"] ? unknown : TransformOf<T>)
  : { readonly node: GameObject } & TransformOf<T> & ViewsOf<T> & AnyViewsOf<T>;

/** The views of a query's data components, under their keys (components without a literal key left out). */
type ViewsOf<T extends readonly QueryTerm[]> = { readonly [D in DefsOf<T> as string extends D["key"] ? never : D["key"]]: DataView<D["schema"]> };

/** The views of a query's `any(…)` components, each null when the row's node lacks it (ADR 0684). */
type AnyViewsOf<T extends readonly QueryTerm[]> = { readonly [D in AnyDefsOf<T> as string extends D["key"] ? never : D["key"]]: DataView<D["schema"]> | null };

/** `transform`, when the query has Transform. */
type TransformOf<T extends readonly QueryTerm[]> = typeof Transform extends T[number] ? { readonly transform: Transform } : unknown;

/** Which nodes a run's queries accept (a group's run context, ADR 0679: the predicted group's locally predicted ghosts). */
export type RowFilter = (node: GameObject) => boolean;

/**
 * A query over `Transform` and data components (ADR 0679, 0682; `any(…)` and `none(…)`, ADR 0684), made with `state.query(...)` (or a `defineSystem`'s
 * `query`) and reused across frames. Its nodes (active in the hierarchy, with every term, accepted by the run's row
 * filter) are matched once per run of the system, the first time it's read: iterate it row by row (rows typed from its
 * terms), or read `column()`s at `indices` for hot loops (ADR 0064). The row object and iterator are reused: don't keep
 * the row, and don't iterate one query inside a loop over itself.
 */
export interface Query<T extends readonly QueryTerm[] = readonly QueryTerm[]> extends Iterable<Row<T>> {
  readonly terms: T;
  /**
   * The matched nodes, as indices into the columns (each is the node's slot in the World). Valid during this run only:
   * a slot is reused after its node is destroyed.
   */
  readonly indices: Int32Array;
  /** How many nodes matched. */
  readonly count: number;
  /**
   * A data component's leaves, as the typed arrays storing them, indexed by `indices` (ADR 0680): numbers and booleans
   * by path (`columns["hull.hp"]`), list lengths at `"<list>.$length"` with `capacity` element slots per row, strings
   * as `{ bytes, stride }`. Writes change the components but not their change versions: call
   * `columns.markChanged(index)` when views and caches should see them. `def` must be one of the query's terms, or in
   * one of its `any(…)` terms (then `columns.has(index)` says whether that row has it, ADR 0684). Valid
   * during this run: adding the component to more nodes, or creating nodes, can replace the arrays, so fetch it again
   * after.
   */
  column<D extends DefsOf<T> | AnyDefsOf<T>>(def: D): Columns<D["schema"]>;
  /** The node at an index. */
  node(index: number): GameObject;
  /** The node's Transform at an index (the query must include Transform, or the node have one). */
  transform(index: number): Transform;
}

/** Terms without the unused (`never`) ones: `QueryOf`'s parameters as the tuple `state.query` gives. */
type Present<T extends readonly unknown[]> = T extends readonly [infer H, ...infer R] ? ([H] extends [never] ? Present<R> : readonly [H, ...Present<R>]) : readonly [];

/**
 * The type of a query over these terms, in order, as `state.query(...)` returns it: for a class system's field,
 * `private ships!: QueryOf<typeof Transform, typeof Ship>` (ADR 0682).
 */
export type QueryOf<T1 extends QueryTerm, T2 extends QueryTerm = never, T3 extends QueryTerm = never, T4 extends QueryTerm = never, T5 extends QueryTerm = never, T6 extends QueryTerm = never, T7 extends QueryTerm = never, T8 extends QueryTerm = never> = Query<
  Present<[T1, T2, T3, T4, T5, T6, T7, T8]>
>;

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
  query<const T extends readonly QueryTerm[]>(...terms: T): Query<T>;
  /** The view of the first node that has `def`, or null: a singleton's state. */
  single<S extends Schema>(def: DataComponentDef<S>): DataView<S> | null;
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
