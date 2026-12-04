/**
 * @internal A system's reusable query (ADR 0679, 0682, 0684's `any(…)`/`none(…)`): made once by `state.query(...)` (or a `defineSystem`'s
 * `query`), matched again the first time it's read in each run of the system, with the row filter of that run.
 * Allocation-free in steady state: the row buffer, the row object and the iterator are all reused.
 */
import type { GameObject } from "./GameObject";
import { Transform } from "./Transform";
import type { Columns, DataComponentDef, DataStore } from "./data";
import type { Query, QueryTerm, Row, RowFilter } from "./systemTypes";
import { isAnyTerm, isNoneTerm, sameTerm } from "./queryTerms";

/** What a query needs from its World. */
export interface QuerySource {
  _dataStore(def: DataComponentDef): DataStore;
  /**
   * Fill `into.buffer` (growing it) with the nodes matching `stores` (and a Transform if `needsTransform`), with at least
   * one store of each of `anyOf`, with none of `noneOf`, that `filter` accepts; returns how many.
   */
  _matchRows(stores: readonly DataStore[], needsTransform: boolean, filter: RowFilter | null, into: { buffer: Int32Array }, anyOf?: readonly (readonly DataStore[])[], noneOf?: readonly DataStore[]): number;
  handle(e: number): GameObject;
  transformOf(e: number): Transform | null;
  isRowAlive(e: number): boolean;
}

/** The scheduler's current run: the row filter queries apply, and a serial that moves on before each system runs. */
export interface QueryRun {
  readonly filter: RowFilter | null;
  readonly serial: number;
}

/** A row object: its node and transform looked up only when read (most systems read one or neither). */
interface RowHolder {
  readonly source: QuerySource;
  current: number;
}

export class WorldQuery implements Query, Iterator<Row> {
  readonly terms: readonly QueryTerm[];
  buffer = new Int32Array(16);
  /** Required data components, then each `any(…)` group's (ADR 0684), then the `none(…)` ones. */
  private readonly defs: readonly DataComponentDef[];
  private readonly anyDefs: readonly (readonly DataComponentDef[])[];
  private readonly noneDefs: readonly DataComponentDef[];
  private readonly needsTransform: boolean;
  private readonly stores: DataStore[] = [];
  private readonly anyStores: DataStore[][];
  private readonly noneStores: DataStore[] = [];
  /** The run serial the rows were matched at (-1: never). */
  private matchedAt = -1;
  private matched = 0;
  private sliced: Int32Array = new Int32Array(0);
  /** Iteration: the position in the matched rows, and the node of the current row. */
  private k = 0;
  private readonly holder: RowHolder;
  private readonly row: Row;
  private readonly result: IteratorResult<Row>;
  private readonly done: IteratorResult<Row> = { value: undefined, done: true };

  constructor(
    private readonly source: QuerySource,
    private readonly run: QueryRun,
    terms: readonly QueryTerm[],
  ) {
    this.terms = [...terms];
    this.defs = this.terms.filter((t): t is DataComponentDef => t !== Transform && !isAnyTerm(t) && !isNoneTerm(t));
    this.anyDefs = this.terms.filter(isAnyTerm).map((t) => t.defs);
    this.noneDefs = this.terms.filter(isNoneTerm).flatMap((t) => t.defs);
    this.anyStores = this.anyDefs.map(() => []);
    this.needsTransform = this.terms.includes(Transform);
    const holder: RowHolder = (this.holder = { source, current: 0 });
    this.row = {
      get node() {
        return holder.source.handle(holder.current);
      },
      get transform() {
        return holder.source.transformOf(holder.current)!;
      },
    } as Row;
    this.result = { value: this.row, done: false };
  }

  /** Whether this query is over exactly `terms`, in order. */
  matches(terms: readonly QueryTerm[]): boolean {
    if (terms.length !== this.terms.length) return false;
    for (let i = 0; i < terms.length; i++) if (!sameTerm(terms[i], this.terms[i])) return false;
    return true;
  }

  /** Match the nodes, once per run of the system (a system that returns early costs nothing). */
  private collect(): void {
    if (this.matchedAt === this.run.serial) return;
    this.matchedAt = this.run.serial;
    const stores = this.stores;
    stores.length = this.defs.length;
    for (let i = 0; i < this.defs.length; i++) stores[i] = this.source._dataStore(this.defs[i]);
    for (let g = 0; g < this.anyDefs.length; g++) {
      const defs = this.anyDefs[g], group = this.anyStores[g];
      group.length = defs.length;
      for (let i = 0; i < defs.length; i++) group[i] = this.source._dataStore(defs[i]);
    }
    this.noneStores.length = this.noneDefs.length;
    for (let i = 0; i < this.noneDefs.length; i++) this.noneStores[i] = this.source._dataStore(this.noneDefs[i]);
    this.matched = this.source._matchRows(stores, this.needsTransform, this.run.filter, this, this.anyStores, this.noneStores);
    if (this.sliced.buffer !== this.buffer.buffer || this.sliced.length !== this.matched) this.sliced = this.buffer.subarray(0, this.matched);
  }

  get indices(): Int32Array {
    this.collect();
    return this.sliced;
  }

  get count(): number {
    this.collect();
    return this.matched;
  }

  column<D extends DataComponentDef>(def: D): Columns<D["schema"]> {
    if (!this.defs.includes(def) && !this.anyDefs.some((g) => g.includes(def))) throw new Error(`query.column(${def.id}): the query doesn't include it${this.noneDefs.includes(def) ? " (it's in none(…))" : ""}.`);
    this.collect();
    return this.source._dataStore(def).columns() as unknown as Columns<D["schema"]>;
  }

  node(index: number): GameObject {
    return this.source.handle(index);
  }

  transform(index: number): Transform {
    const t = this.source.transformOf(index);
    if (!t) throw new Error(`query.transform(${index}): that node has no Transform.`);
    return t;
  }

  [Symbol.iterator](): Iterator<Row> {
    this.collect();
    this.k = 0;
    return this;
  }

  next(): IteratorResult<Row> {
    const { source, stores, defs, buffer, holder, anyStores, anyDefs, noneStores } = this;
    const row = this.row as Record<string, unknown>;
    outer: while (this.k < this.matched) {
      const e = buffer[this.k++];
      // Data added or removed, or the node destroyed, earlier in this run.
      if (!source.isRowAlive(e)) continue;
      for (let i = 0; i < stores.length; i++) if (!stores[i].present[e]) continue outer;
      for (let i = 0; i < noneStores.length; i++) if (noneStores[i].present[e]) continue outer;
      for (let g = 0; g < anyStores.length; g++) {
        const group = anyStores[g];
        let has = false;
        for (let i = 0; i < group.length && !has; i++) has = group[i].present[e] === 1;
        if (!has) continue outer;
      }
      holder.current = e;
      for (let i = 0; i < stores.length; i++) row[defs[i].key] = stores[i].view(e);
      for (let g = 0; g < anyStores.length; g++) {
        const group = anyStores[g];
        for (let i = 0; i < group.length; i++) row[anyDefs[g][i].key] = group[i].present[e] ? group[i].view(e) : null;
      }
      return this.result;
    }
    return this.done;
  }
}

/** The query a `defineSystem` without one gets: always empty. */
export const EMPTY_QUERY: Query = {
  terms: [],
  indices: new Int32Array(0),
  count: 0,
  column(def) {
    throw new Error(`query.column(${def.id}): the system has no query.`);
  },
  node() {
    throw new Error("query.node: the system has no query.");
  },
  transform() {
    throw new Error("query.transform: the system has no query.");
  },
  [Symbol.iterator]: () => [][Symbol.iterator](),
};
