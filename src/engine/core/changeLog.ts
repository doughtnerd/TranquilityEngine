/**
 * A bounded log of what changed, for readers that each keep their own place in it (Unreal's `MarkRenderStateDirty`: a
 * component reports a change, and the systems mirroring it look only at what was reported). Writers `push`; a reader
 * keeps a cursor (`end` after reading), reads `at(cursor)` up to `end`, and when `readable` says it fell more than
 * `capacity` behind it looks at everything instead. Allocation-free once made; an item may be logged more than once.
 */
export class ChangeLog<T> {
  private readonly items: (T | undefined)[];
  private written = 0;

  constructor(readonly capacity: number) {
    this.items = new Array<T | undefined>(capacity).fill(undefined);
  }

  /** Note that `item` changed. */
  push(item: T): void {
    this.items[this.written % this.capacity] = item;
    this.written++;
  }

  /** The position after the last change: a reader that has read everything keeps it as its cursor. */
  get end(): number {
    return this.written;
  }

  /** Whether every change since `cursor` is still in the log (false: more than `capacity` came since; look at everything). */
  readable(cursor: number): boolean {
    return cursor >= 0 && cursor <= this.written && this.written - cursor <= this.capacity;
  }

  /** The change at `position` (from `readable` cursor up to `end`). */
  at(position: number): T {
    return this.items[position % this.capacity]!;
  }
}
