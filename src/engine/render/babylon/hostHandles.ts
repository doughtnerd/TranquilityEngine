/**
 * @internal A table of handles the Babylon adapter owns (ADR 0827, `api-and-models.md` §3.2), for the render interface's
 * services while the Babylon backend serves them (stage (a)): the drawables, meshes, materials, textures and passes a
 * feature makes through `RenderHost` are rows here, named by the same handles the core will hand out.
 *
 * A handle is `index | generation << 22` (`render/feature/ids.ts`): the row in the low 22 bits, a 10-bit generation in the
 * high bits; index 0 is the null handle. Freed rows go to the back of a first-in-first-out list, their generation bumped,
 * and a row whose generation reaches 1,023 is retired, never handed out again, so a stale handle never names a live row.
 * Resolving a handle is an array index and one comparison; a stale or unknown handle resolves to nothing and is counted.
 *
 * The capacity is fixed when the table is made (the core's reserve): `alloc` returns 0 when every row is taken. Rows are
 * plain arrays and typed arrays that grow as rows are first used, never past the capacity; a steady frame allocates nothing.
 *
 * Renderer-neutral: no Babylon here.
 */

/** Bits of the row index. */
export const INDEX_BITS = 22;
/** The row index of a handle. */
export const INDEX_MASK = (1 << INDEX_BITS) - 1;
/** The generation at which a row is retired. */
export const RETIRED_GENERATION = 1023;

/** A table of rows of `T`, named by generational handles. */
export class HandleTable<T> {
  /** By row: the value of a live row, else undefined. */
  private readonly values: (T | undefined)[] = [undefined];
  /** By row: its generation now (a live row's handle carries it). */
  private generations: Uint16Array = new Uint16Array(64);
  /** Freed rows, oldest first: `[head, tail)` of a ring as long as the capacity. */
  private freeRing = new Uint32Array(64);
  private head = 0;
  private tail = 0;
  /** Rows ever used (row 0 is the null row). */
  private used = 1;
  private liveCount = 0;
  private staleCount = 0;

  /** `capacity`: the rows it may hold at once (at most 2²² − 1). */
  constructor(readonly capacity: number) {
    if (!(capacity >= 1 && capacity <= INDEX_MASK)) throw new Error(`[myco] a handle table holds 1 to ${INDEX_MASK} rows, not ${capacity}`);
  }

  /** Rows live now. */
  get live(): number {
    return this.liveCount;
  }

  /** Handles refused because they were stale (freed, or never handed out). */
  get stale(): number {
    return this.staleCount;
  }

  /** A row for `value`: a freed row (oldest first), else a new one; 0 when the table is full. */
  alloc(value: T): number {
    let row: number;
    if (this.head !== this.tail) {
      row = this.freeRing[this.head % this.freeRing.length]!;
      this.head++;
    } else if (this.used <= this.capacity) {
      row = this.used++;
      if (row >= this.generations.length) this.generations = grown16(this.generations, Math.min(this.capacity + 1, this.generations.length * 2));
    } else return 0;
    this.values[row] = value;
    this.liveCount++;
    return (row | (this.generations[row]! << INDEX_BITS)) >>> 0;
  }

  /** The value `handle` names, or undefined when it is null, stale or out of range (counted unless null). */
  get(handle: number): T | undefined {
    const row = handle & INDEX_MASK;
    if (row === 0) return undefined;
    const value = this.values[row];
    if (value === undefined || this.generations[row] !== handle >>> INDEX_BITS) {
      this.staleCount++;
      return undefined;
    }
    return value;
  }

  /** The row of a live `handle` (an index into the caller's columns), or −1 when it doesn't name one (counted). */
  row(handle: number): number {
    return this.get(handle) === undefined ? -1 : handle & INDEX_MASK;
  }

  /** Free `handle`'s row: its value, or undefined when it was stale (counted, nothing freed). */
  free(handle: number): T | undefined {
    const value = this.get(handle);
    if (value === undefined) return undefined;
    const row = handle & INDEX_MASK;
    this.values[row] = undefined;
    this.liveCount--;
    const generation = this.generations[row]! + 1;
    this.generations[row] = generation;
    if (generation < RETIRED_GENERATION) {
      if (this.tail - this.head >= this.freeRing.length) this.growRing();
      this.freeRing[this.tail % this.freeRing.length] = row;
      this.tail++;
    }
    return value;
  }

  /** Each live row's handle and value, in row order (disposal; not a per-frame path). */
  forEach(visit: (value: T, handle: number) => void): void {
    for (let row = 1; row < this.used; row++) {
      const value = this.values[row];
      if (value !== undefined) visit(value, (row | (this.generations[row]! << INDEX_BITS)) >>> 0);
    }
  }

  private growRing(): void {
    const old = this.freeRing, n = this.tail - this.head;
    const ring = new Uint32Array(Math.min(Math.max(old.length * 2, 64), this.capacity + 1));
    for (let i = 0; i < n; i++) ring[i] = old[(this.head + i) % old.length]!;
    this.freeRing = ring;
    this.head = 0;
    this.tail = n;
  }
}

function grown16(a: Uint16Array, n: number): Uint16Array {
  const b = new Uint16Array(n);
  b.set(a);
  return b;
}
