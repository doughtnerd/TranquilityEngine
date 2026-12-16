/**
 * The geometry pool (ADR 0781 §3): one storage buffer (`array<u32>`) holding every resident page's bytes as the file
 * has them (`models/clusters/types.ts`'s `pageByteLength`: vertex records, colours, indices), in ranges from a
 * `RangeAllocator`, so one draw can read any mesh's clusters. Never past its capacity. Raw WebGPU, no Babylon.
 * Internal: not public API.
 *
 * Wave-1 task T4 fills this file. Until then the constructor throws "not built".
 *
 * A page placed at word `base` puts its first vertex record at `base`, its first colour at `base + vertices × 8`, and its
 * first index at byte `(base + vertices × (8 + colours ? 1 : 0)) × 4`; `tables.ts` adds a cluster's offsets to these.
 */
import type { GpuCommands } from "../gpuKernels/commands";
import type { BufferFactory, GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";

/** Where a page sits in the pool: its first word and its length in words. */
export interface PoolPage {
  readonly word: number;
  readonly words: number;
}

export class ClusterPool {
  /**
   * A pool on `device` of at most `capacityBytes` (a multiple of 4). `factory` makes its buffer (the renderer wraps it
   * for the draws' bind group); default plain storage.
   */
  constructor(device: GpuDevice, capacityBytes: number, factory?: BufferFactory) {
    void device;
    void capacityBytes;
    void factory;
    throw new Error("ClusterPool: not built (ADR 0781 wave 1, T4)");
  }

  /** The pool buffer. Replaced when it grows (toward the capacity), which bumps `version`. */
  get buffer(): GpuBuffer {
    throw new Error("not built");
  }

  /** Bumped whenever `buffer` is replaced. */
  get version(): number {
    throw new Error("not built");
  }

  /** Bytes in use. */
  get usedBytes(): number {
    throw new Error("not built");
  }

  /** The capacity in bytes. */
  get capacityBytes(): number {
    throw new Error("not built");
  }

  /**
   * Places a page's bytes (a multiple of 4) and records their upload through `commands`, keeping their place among the
   * recorded work. Null when the pool has no room for it (the caller evicts or draws the mesh classically).
   */
  addPage(bytes: Uint8Array, commands: GpuCommands): PoolPage | null {
    void bytes;
    void commands;
    throw new Error("not built");
  }

  /** Frees a page's range for reuse. */
  removePage(page: PoolPage): void {
    void page;
    throw new Error("not built");
  }

  /** Destroys the buffer once recorded work that reads it is submitted. */
  dispose(commands: GpuCommands): void {
    void commands;
    throw new Error("not built");
  }
}
