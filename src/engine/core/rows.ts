/**
 * @internal Rows of a one-off engine query (`World._query`): iterable row by row (views over the data), and as
 * typed-array columns indexed by the matching rows' `indices`. Systems use `Query` (ADR 0682).
 */
import type { GameObject } from "./GameObject";
import type { Transform } from "./Transform";
import type { Columns, DataComponentDef, DataStore, Schema } from "./data";

/** A row of an engine query: each component's view under its key. Reused between rows. */
export interface EngineRow {
  node: GameObject;
  transform: Transform;
  [key: string]: unknown;
}

/** What `QueryRows` needs from its World. */
export interface RowSource {
  handle(e: number): GameObject;
  transformOf(e: number): Transform | null;
  isRowAlive(e: number): boolean;
}

/**
 * @internal The rows of one system run, collected the first time they're read (a system that
 * returns early costs nothing). The row object is reused between rows.
 */
export class QueryRows implements Iterable<EngineRow> {
  private collected: Int32Array | null = null;

  constructor(
    private readonly world: RowSource,
    private readonly defs: readonly DataComponentDef[],
    private readonly stores: readonly DataStore[],
    private readonly collect: () => Int32Array,
  ) {}

  get indices(): Int32Array {
    return (this.collected ??= this.collect());
  }

  get count(): number {
    return this.indices.length;
  }

  column<S extends Schema>(def: DataComponentDef<S>): Columns<S> {
    const i = this.defs.indexOf(def as unknown as DataComponentDef);
    if (i < 0) throw new Error(`_query.column(${def.id}): the query doesn't include it.`);
    return this.stores[i].columns() as unknown as Columns<S>;
  }

  node(index: number): GameObject {
    return this.world.handle(index);
  }

  transform(index: number): Transform {
    const t = this.world.transformOf(index);
    if (!t) throw new Error(`rows.transform(${index}): that node has no Transform.`);
    return t;
  }

  [Symbol.iterator](): Iterator<EngineRow> {
    const { world, defs, stores, indices } = this;
    let current = 0;
    let k = 0;
    // `node` and `transform` are looked up only when read; most systems read one or neither.
    const row = {
      get node() {
        return world.handle(current);
      },
      get transform() {
        return world.transformOf(current)!;
      },
    } as EngineRow;
    const result = { value: row, done: false } as IteratorResult<EngineRow>;
    const done = { value: undefined, done: true } as IteratorResult<EngineRow>;
    return {
      next: () => {
        outer: while (k < indices.length) {
          const e = indices[k++];
          // Data removed, or the node destroyed, earlier in this run.
          if (!world.isRowAlive(e)) continue;
          for (const s of stores) if (!s.present[e]) continue outer;
          current = e;
          for (let i = 0; i < stores.length; i++) row[defs[i].key] = stores[i].view(e);
          return result;
        }
        return done;
      },
    };
  }
}
