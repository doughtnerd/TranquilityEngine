/**
 * The streaming buffer pool (ADR 0786 §1.5, "Zero allocation in the steady state"): cells decode into `ArrayBuffer`s
 * from slabs in power-of-two size classes; a buffer goes to the cell loader worker and comes back transferred (a new
 * `ArrayBuffer` object over the same memory, which `release` takes as its own), and returns to the pool when its cell
 * unloads. A city streaming at speed allocates nothing once the pool is warm; a miss (no free buffer of the class) is a
 * counter. Renderer-free. Internal: not public API.
 */

/** The smallest class, bytes (4 KB). */
export const MIN_CLASS_BYTES = 4096;
/** The largest class, bytes (64 MB); a larger request throws. */
export const MAX_CLASS_BYTES = 64 << 20;

/** The pool's counters, written in place. */
export interface BufferPoolStats {
  /** `acquire`s served from the pool. */
  hits: number;
  /** `acquire`s that allocated (the pool had no free buffer of the class). */
  misses: number;
  /** Buffers `release` dropped: over `maxPooledBytes`, or detached (still owned by a worker). */
  dropped: number;
  /** Bytes in free buffers. */
  pooledBytes: number;
  /** Buffers handed out and not released. */
  outstanding: number;
}

/** The class a request of `bytes` takes: the next power of two, at least `MIN_CLASS_BYTES`. */
export function sizeClassBytes(bytes: number): number {
  if (!(bytes >= 0) || bytes > MAX_CLASS_BYTES) throw new RangeError(`buffer pool: ${bytes} bytes is outside 0–${MAX_CLASS_BYTES}`);
  let size = MIN_CLASS_BYTES;
  while (size < bytes) size *= 2;
  return size;
}

const MIN_CLASS_LOG2 = 12;
/** A class size's index (integer maths only: no heap numbers); -1 for a length that isn't a class size. */
const classIndex = (size: number): number => (size >= MIN_CLASS_BYTES && size <= MAX_CLASS_BYTES && (size & (size - 1)) === 0 ? 31 - Math.clz32(size) - MIN_CLASS_LOG2 : -1);

/** Power-of-two slabs of `ArrayBuffer`s. */
export class BufferPool {
  readonly stats: BufferPoolStats = { hits: 0, misses: 0, dropped: 0, pooledBytes: 0, outstanding: 0 };
  /** Free buffers per class; arrays that only grow (push and pop reuse their capacity). */
  private readonly free: ArrayBuffer[][] = [];
  /** Free buffers per class (the array's live length; popped slots are cleared). */
  private readonly freeCount: number[] = [];

  /** `maxPooledBytes`: free buffers beyond it are dropped on release (default 256 MB). */
  constructor(private readonly maxPooledBytes = 256 << 20) {
    for (let i = 0; i <= classIndex(MAX_CLASS_BYTES); i++) {
      this.free.push([]);
      this.freeCount.push(0);
    }
  }

  /** A buffer of at least `bytes` (exactly its class's size). Zero-filling is the caller's: a reused buffer holds old bytes. */
  acquire(bytes: number): ArrayBuffer {
    const size = sizeClassBytes(bytes);
    const c = classIndex(size);
    this.stats.outstanding++;
    const n = this.freeCount[c]!;
    if (n > 0) {
      const list = this.free[c]!;
      const buffer = list[n - 1]!;
      list[n - 1] = EMPTY;
      this.freeCount[c] = n - 1;
      this.stats.pooledBytes -= size;
      this.stats.hits++;
      return buffer;
    }
    this.stats.misses++;
    return new ArrayBuffer(size);
  }

  /**
   * Returns a buffer to the pool: one `acquire` gave out, possibly transferred to a worker and back. A detached buffer
   * (byte length 0: its memory is still in a worker) or one past `maxPooledBytes` is dropped and counted; a buffer whose
   * length isn't a class size was never the pool's and throws.
   */
  release(buffer: ArrayBuffer): void {
    const size = buffer.byteLength;
    const c = classIndex(size);
    if (size !== 0 && c < 0) throw new Error(`buffer pool: a buffer of ${size} bytes isn't one of the pool's sizes`);
    this.stats.outstanding--;
    if (size === 0 || this.stats.pooledBytes + size > this.maxPooledBytes) {
      this.stats.dropped++;
      return;
    }
    const list = this.free[c]!;
    const n = this.freeCount[c]!;
    if (n < list.length) list[n] = buffer;
    else list.push(buffer);
    this.freeCount[c] = n + 1;
    this.stats.pooledBytes += size;
  }

  /** Allocates `count` free buffers of `bytes`'s class up front (a level's expected cells), so the first lap doesn't miss. */
  prewarm(bytes: number, count: number): void {
    const size = sizeClassBytes(bytes);
    for (let i = 0; i < count; i++) {
      this.stats.outstanding++;
      this.release(new ArrayBuffer(size));
    }
  }

  /** Free buffers of `bytes`'s class. */
  freeOf(bytes: number): number {
    return this.freeCount[classIndex(sizeClassBytes(bytes))]!;
  }
}

/** What a cleared slot of a free list holds, so the list doesn't keep a handed-out buffer alive. */
const EMPTY = new ArrayBuffer(0);
