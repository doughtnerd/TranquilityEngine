/**
 * @internal A World's data components and buffers (ADR 0017, 0064; split out of World in 0528): one store per data
 * component definition, sized to the World's entity capacity, one list per buffer (emptied at the end of each frame),
 * and each system query's row buffer, reused run to run. Which nodes a query accepts is the World's (`World._query`).
 */
import { DataStore, type BufferDef, type DataComponentDef } from "./data";
import type { RefResolver } from "./dataStore";
import type { QueryTerm } from "./systems";

export class WorldData {
  private readonly stores = new Map<DataComponentDef, DataStore>();
  private readonly buffers = new Map<BufferDef<unknown>, unknown[]>();
  /**
   * Weakly keyed by the query's terms array: a defined system's query lives as long as its definition (one replaced by a
   * script reload goes with it), and an engine system's inline `_query([...])` array, new each call, takes its buffer
   * with it instead of adding an entry every frame.
   */
  private rowBuffers = new WeakMap<readonly QueryTerm[], Int32Array>();

  constructor(
    private capacity: number,
    /** How the stores' references resolve (ADR 0683). */
    private readonly refs?: RefResolver,
  ) {}

  /** The store of `def`, made on first use. */
  store(def: DataComponentDef): DataStore {
    let s = this.stores.get(def);
    if (!s) this.stores.set(def, (s = new DataStore(def, this.capacity, this.refs)));
    return s;
  }

  /** The view of the first node holding `def` that `accepts`, or null (a singleton's). */
  single(def: DataComponentDef, accepts: (e: number) => boolean): object | null {
    const s = this.stores.get(def);
    if (!s) return null;
    for (const e of s.dense) if (accepts(e)) return s.view(e);
    return null;
  }

  /** Data components present on node `e`, in the order their stores were made. */
  definitionsOn(e: number): DataComponentDef[] {
    const out: DataComponentDef[] = [];
    for (const [def, store] of this.stores) if (store.present[e]) out.push(def);
    return out;
  }

  /** The list of buffer `def`, made on first use. */
  buffer<T>(def: BufferDef<T>): T[] {
    let b = this.buffers.get(def as BufferDef<unknown>);
    if (!b) this.buffers.set(def as BufferDef<unknown>, (b = []));
    return b as T[];
  }

  /** Step 10: empty this frame's buffers. */
  clearBuffers(): void {
    for (const list of this.buffers.values()) list.length = 0;
  }

  /** A row buffer for query `terms` holding at least `bound` rows, reused by the same query next run. */
  rowBuffer(terms: readonly QueryTerm[], bound: number): Int32Array {
    let buffer = this.rowBuffers.get(terms);
    if (!buffer || buffer.length < bound) this.rowBuffers.set(terms, (buffer = new Int32Array(Math.max(16, bound * 1.5) | 0)));
    return buffer;
  }

  /** Node `e` is gone: it leaves every store. */
  remove(e: number): void {
    for (const store of this.stores.values()) store.remove(e);
  }

  /** The World's entity capacity grew. */
  grow(capacity: number): void {
    this.capacity = capacity;
    for (const s of this.stores.values()) s.grow(capacity);
  }

  /**
   * A script reload (ADR 0125): move each store whose definition `dataFor` replaces to the new definition, keeping
   * the fields both have. Values move as plain JSON through the layouts (ADR 0680), so a field whose type changed
   * (a number's kind, a string's size, a list's capacity) keeps what still fits.
   */
  swapDefinitions(dataFor: (old: DataComponentDef) => DataComponentDef | undefined): void {
    for (const [def, store] of [...this.stores]) {
      const next = dataFor(def);
      if (!next || next === def) continue;
      const moved = new DataStore(next, this.capacity, this.refs);
      for (const e of store.dense) moved.add(e, store.read(e));
      this.stores.delete(def);
      this.stores.set(next, moved);
    }
    this.rowBuffers = new WeakMap();
  }
}
