/**
 * Lists refilled every frame without giving their storage back (CPU pass 2, the owner's zero-allocation goal).
 *
 * `list.length = 0` and then pushes, the usual way to refill a kept array, makes V8 drop the array's storage and grow a
 * new one on every refill: a list of 500 meshes allocated about 11 KB a frame. Writing by index from the start and
 * setting the length once at the end keeps the storage while the list's size holds.
 *
 * Not public API.
 */

/** Something items are appended to: an array, or a `Refill`. */
export interface Sink<T> {
  push(item: T): unknown;
}

/** @internal An array refilled each frame in place: `begin`, `push` each item, `end`; `items` is the same array throughout. */
export class Refill<T> implements Sink<T> {
  readonly items: T[] = [];
  private n = 0;

  begin(): void {
    this.n = 0;
  }

  push(item: T): void {
    const items = this.items;
    if (this.n < items.length) items[this.n] = item;
    else items.push(item);
    this.n++;
  }

  /** Items pushed since `begin`. */
  get count(): number {
    return this.n;
  }

  /** The refilled list: items past the ones pushed since `begin` are dropped. */
  end(): T[] {
    if (this.items.length !== this.n) this.items.length = this.n;
    return this.items;
  }
}

/** @internal Fills `list` with `items` by index (its storage kept), dropping what's past them. */
export function refillList<T>(list: T[], items: readonly T[]): void {
  const n = items.length;
  for (let i = 0; i < n; i++) list[i] = items[i]!;
  if (list.length !== n) list.length = n;
}
