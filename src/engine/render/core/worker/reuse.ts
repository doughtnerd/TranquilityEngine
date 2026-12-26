/**
 * @internal What the two halves of the core frame in a worker keep to send a steady frame without allocating (CM3
 * task W12a; `protocol.ts`, "What crosses and how"): lists posted with messages and filled again, and the buffers each
 * side is handed back.
 *
 * **Why not `list.length = 0`:** V8 drops an array's backing store when its length is set to 0 (and when its last
 * element is popped), so a list emptied that way allocates again at its next push. A {@link ReusedList} keeps its
 * own count, never shortens its array to 0, and is cut to its count (never below 1) only to be posted.
 *
 * **Why a ring:** a list posted with a message is the receiver's to read until it has answered. `postMessage` clones a
 * message as it is posted, so a browser could refill the list at once; an in-process stand-in (the unit tests' fake
 * worker) reads the very same objects later. So a list is filled again only after {@link RING} lists were posted
 * after it: more than the frames a page holds in flight (`pacing.ts`), twice over for the frames a lost device or a
 * dead worker drops while the worker may still read them.
 */
import { MAX_FRAMES_IN_FLIGHT } from "./pacing";

/** Lists a sender cycles through before one is filled again (the file's header). */
export const RING = 2 * MAX_FRAMES_IN_FLIGHT + 1;

/** A list filled again and again without allocating once it has grown to its largest (the file's header). */
export class ReusedList<T> {
  private readonly items: T[] = [];
  private count = 0;

  get length(): number {
    return this.count;
  }

  push(item: T): void {
    if (this.count < this.items.length) this.items[this.count] = item;
    else this.items.push(item);
    this.count++;
  }

  at(i: number): T {
    return this.items[i]!;
  }

  /** The last item, taken out (the list is not empty). */
  pop(): T {
    return this.items[--this.count]!;
  }

  /** The first item, taken out, the others moved up (the list is not empty). */
  shift(): T {
    const items = this.items;
    const first = items[0]!;
    for (let i = 1; i < this.count; i++) items[i - 1] = items[i]!;
    this.count--;
    return first;
  }

  /** Empties the list (the array keeps its length and backing store: see the file's header). */
  clear(): void {
    this.count = 0;
  }

  /** The items at `i` for which `keep` is false taken out, the others kept in order; calls `dropped` for each one taken out. */
  filter(keep: (item: T) => boolean, dropped?: (item: T) => void): void {
    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      const item = this.items[i]!;
      if (keep(item)) this.items[kept++] = item;
      else dropped?.(item);
    }
    this.count = kept;
  }

  /** The list as an array to post: cut to its count (null when empty, which is never posted). Valid until the next push. */
  posted(): T[] | null {
    if (this.count === 0) return null;
    if (this.items.length !== this.count) this.items.length = this.count;
    return this.items;
  }
}

/**
 * Buffers handed back by the other side, kept by length for the next bytes of that length (a buffer written each
 * frame, a readback asked each frame, comes back with the same length). At most `most` are kept; one handed back past
 * that, or detached (byte length 0: already transferred), is let go.
 */
export class SparePool {
  private readonly byLength = new Map<number, ReusedList<ArrayBuffer>>();
  private kept = 0;

  constructor(private readonly most: number) {}

  /** A buffer of exactly `length` bytes handed back before, or null. */
  take(length: number): ArrayBuffer | null {
    const list = this.byLength.get(length);
    if (!list || list.length === 0) return null;
    this.kept--;
    return list.pop();
  }

  /** `buffer`, kept for a later {@link take} of its length. */
  give(buffer: ArrayBuffer): void {
    const length = buffer.byteLength;
    if (length === 0 || this.kept >= this.most) return;
    let list = this.byLength.get(length);
    if (!list) this.byLength.set(length, (list = new ReusedList()));
    list.push(buffer);
    this.kept++;
  }

  /** Lets every buffer go. */
  clear(): void {
    this.byLength.clear();
    this.kept = 0;
  }
}
