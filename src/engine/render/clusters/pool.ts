/**
 * The geometry pool (ADR 0781 §3): one storage buffer (`array<u32>`) holding every resident page's bytes as the file
 * has them (`models/clusters/types.ts`'s `pageByteLength`: vertex records, colours, indices), in ranges from a
 * `RangeAllocator`, so one draw can read any mesh's clusters. Never past its capacity. Raw WebGPU, no Babylon.
 * Internal: not public API.
 *
 * A page placed at word `base` puts its first vertex record at `base`, its first colour at `base + vertices × 8`, and its
 * first index at byte `(base + vertices × (8 + colours ? 1 : 0)) × 4`; `tables.ts` adds a cluster's offsets to these.
 */
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import { RangeAllocator } from "../gpuKernels/rangeAllocator";
import { storageBufferFactory, type BufferFactory, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";

/** Where a page sits in the pool: its first word and its length in words. */
export interface PoolPage {
  readonly word: number;
  readonly words: number;
}

/** The buffer's first size (or the capacity, when smaller); it doubles from there as pages need. */
const INITIAL_BYTES = 64 * 1024;

export class ClusterPool {
  private readonly factory: BufferFactory;
  private readonly ranges = new RangeAllocator();
  private readonly capacityWords: number;
  private current: GpuBuffer;
  private size: number;
  private replaced = 0;
  private used = 0;
  // The growth's copy, recorded with these (no closure a page).
  private copyFrom: GpuBuffer | null = null;
  private copyBytes = 0;
  private readonly copy = (encoder: GpuEncoder): void => encoder.copyBufferToBuffer(this.copyFrom!, 0, this.current, 0, this.copyBytes);

  /**
   * A pool on `device` of at most `capacityBytes` (a multiple of 4). `factory` makes its buffer (the renderer wraps it
   * for the draws' bind group); default plain storage.
   */
  constructor(device: GpuDevice, capacityBytes: number, factory?: BufferFactory) {
    this.factory = factory ?? storageBufferFactory(device);
    this.capacityWords = Math.max(1, Math.floor(capacityBytes / 4));
    this.size = Math.min(INITIAL_BYTES, this.capacityWords * 4);
    this.current = this.factory(this.size, "cluster pool");
  }

  /** The pool buffer. Replaced when it grows (toward the capacity), which bumps `version`. */
  get buffer(): GpuBuffer {
    return this.current;
  }

  /** Bumped whenever `buffer` is replaced. */
  get version(): number {
    return this.replaced;
  }

  /** Bytes in use. */
  get usedBytes(): number {
    return this.used * 4;
  }

  /** The capacity in bytes. */
  get capacityBytes(): number {
    return this.capacityWords * 4;
  }

  /**
   * Places a page's bytes (a multiple of 4) and records their upload through `commands`, keeping their place among the
   * recorded work. Null when the pool has no room for it (the caller evicts or draws the mesh classically).
   */
  addPage(bytes: Uint8Array, commands: GpuCommands): PoolPage | null {
    if (bytes.byteLength % 4 !== 0) throw new Error(`cluster pool: a page of ${bytes.byteLength} bytes isn't whole words`);
    const words = bytes.byteLength / 4;
    if (words === 0 || words > this.capacityWords - this.used) return null;
    const range = this.ranges.allocate(words);
    const end = range.offset + range.size;
    if (end > this.capacityWords) {
      // Room in all, but not in one range below the capacity (fragmentation).
      this.ranges.release(range);
      return null;
    }
    if (end * 4 > this.size) this.grow(end * 4, commands);
    this.used += words;
    commands.write(this.current, range.offset * 4, bytes);
    return { word: range.offset, words };
  }

  /** Frees a page's range for reuse. */
  removePage(page: PoolPage): void {
    this.ranges.release({ offset: page.word, size: page.words });
    this.used -= page.words;
  }

  /** Destroys the buffer once recorded work that reads it is submitted. */
  dispose(commands: GpuCommands): void {
    const buffer = this.current;
    commands.submitted(() => buffer.destroy());
  }

  /** A buffer of at least `bytes` (doubling, up to the capacity), the old contents copied in first. */
  private grow(bytes: number, commands: GpuCommands): void {
    const old = this.current;
    this.copyFrom = old;
    this.copyBytes = this.size;
    this.size = Math.min(this.capacityWords * 4, Math.max(bytes, this.size * 2));
    this.current = this.factory(this.size, "cluster pool");
    commands.record(this.copy);
    this.copyFrom = null;
    commands.submitted(() => old.destroy());
    this.replaced++;
  }
}
