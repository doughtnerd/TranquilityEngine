/**
 * @internal A system's reusable query (ADR 0679): made once by `state.query(...)`, matched again each time it is
 * iterated or its `rows()` read, with the row filter of the run it is read in. Allocation-free in steady state: the
 * row buffer, the `Rows` view, the row object and the iterator are all reused.
 */
import type { GameObject } from "./GameObject";
import { Transform } from "./Transform";
import type { Columns, DataComponentDef, DataStore, Schema } from "./data";
import type { Rows } from "./rows";
import type { Query, QueryTerm, Row, RowFilter } from "./systemTypes";

/** What a query needs from its World. */
export interface QuerySource {
  _dataStore(def: DataComponentDef): DataStore;
  /** Fill `into.buffer` (growing it) with the nodes matching `stores` (and a Transform if `needsTransform`) that `filter` accepts; returns how many. */
  _matchRows(stores: readonly DataStore[], needsTransform: boolean, filter: RowFilter | null, into: { buffer: Int32Array }): number;
  handle(e: number): GameObject;
  transformOf(e: number): Transform | null;
  isRowAlive(e: number): boolean;
}

/** The scheduler's current run: the row filter queries apply. */
export interface QueryRun {
  readonly filter: RowFilter | null;
}

export class WorldQuery implements Query {
  readonly terms: readonly QueryTerm[];
  private readonly view: QueryView;

  constructor(source: QuerySource, run: QueryRun, terms: readonly QueryTerm[]) {
    this.terms = [...terms];
    this.view = new QueryView(source, run, this.terms);
  }

  /** Whether this query is over exactly `terms`, in order. */
  matches(terms: readonly QueryTerm[]): boolean {
    if (terms.length !== this.terms.length) return false;
    for (let i = 0; i < terms.length; i++) if (terms[i] !== this.terms[i]) return false;
    return true;
  }

  rows(): Rows {
    this.view.reset();
    return this.view;
  }

  [Symbol.iterator](): Iterator<Row> {
    return this.rows()[Symbol.iterator]();
  }
}

class QueryView implements Rows, Iterator<Row> {
  buffer = new Int32Array(16);
  private readonly defs: readonly DataComponentDef[];
  private readonly needsTransform: boolean;
  private readonly stores: DataStore[] = [];
  private collected = false;
  private filter: RowFilter | null = null;
  private matched = 0;
  private sliced: Int32Array = new Int32Array(0);
  /** Iteration: the position in the matched rows, and the node of the current row. */
  private k = 0;
  private current = 0;
  private readonly row: Row;
  private readonly result: IteratorResult<Row>;
  private readonly done: IteratorResult<Row> = { value: undefined, done: true };

  constructor(
    private readonly source: QuerySource,
    private readonly run: QueryRun,
    terms: readonly QueryTerm[],
  ) {
    this.defs = terms.filter((t): t is DataComponentDef => t !== Transform);
    this.needsTransform = terms.includes(Transform);
    const view = this;
    // `node` and `transform` are looked up only when read; most systems read one or neither.
    this.row = {
      get node() {
        return source.handle(view.current);
      },
      get transform() {
        return source.transformOf(view.current)!;
      },
    } as Row;
    this.result = { value: this.row, done: false };
  }

  /** A new read: rows are matched again when first used, with the run's filter as it is now. */
  reset(): void {
    this.collected = false;
    this.filter = this.run.filter;
  }

  private collect(): void {
    if (this.collected) return;
    this.collected = true;
    const stores = this.stores;
    stores.length = this.defs.length;
    for (let i = 0; i < this.defs.length; i++) stores[i] = this.source._dataStore(this.defs[i]);
    this.matched = this.source._matchRows(stores, this.needsTransform, this.filter, this);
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

  column<S extends Schema>(def: DataComponentDef<S>): Columns<S> {
    const i = this.defs.indexOf(def as unknown as DataComponentDef);
    if (i < 0) throw new Error(`rows.column(${def.id}): the query doesn't include it.`);
    this.collect();
    return this.stores[i].columns() as unknown as Columns<S>;
  }

  node(index: number): GameObject {
    return this.source.handle(index);
  }

  transform(index: number): Transform {
    const t = this.source.transformOf(index);
    if (!t) throw new Error(`rows.transform(${index}): that node has no Transform.`);
    return t;
  }

  [Symbol.iterator](): Iterator<Row> {
    this.collect();
    this.k = 0;
    return this;
  }

  next(): IteratorResult<Row> {
    const { source, stores, defs, buffer, row } = this;
    outer: while (this.k < this.matched) {
      const e = buffer[this.k++];
      // Data removed, or the node destroyed, earlier in this run.
      if (!source.isRowAlive(e)) continue;
      for (let i = 0; i < stores.length; i++) if (!stores[i].present[e]) continue outer;
      this.current = e;
      for (let i = 0; i < stores.length; i++) row[defs[i].key] = stores[i].view(e);
      return this.result;
    }
    return this.done;
  }
}
