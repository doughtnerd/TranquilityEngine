/**
 * @internal The buffers the material rows' own blocks are in (task D5a): one block of `MATERIAL_BLOCK_BYTES` a row
 * that has values of its own (its shader's, its plugins'), carved out of few shared uniform buffers on the core's
 * device. The core has 64 host buffers for everyone (`HostBuffers.ts`), so with one a material the sixty-fifth would have
 * none; here each buffer holds four times the blocks of the one before it (64, 256, 1,024, …).
 *
 * A block is a number (1 on; 0 none), its holder's until it is given back. The buffers die with the core's device:
 * the owner compares `CoreHost.deviceAttaches`, calls {@link MaterialBlocks.reset} when it moved, and takes and writes
 * its blocks again. A block given back is used again before a new buffer is made; a buffer is freed by `dispose` only.
 *
 * Costs: a block taken or given back is a few comparisons; a write compares its bytes with those the block holds and is
 * one call when they differ. The page keeps a copy of each block's bytes for that and to hand the call, so a write makes
 * no object (a view of its caller's bytes would be one a write); a block's first write, or one of another size, makes
 * the copy. Nothing a frame.
 */
import type { CoreBuffers } from "../coreBuffers";
import { STATUS_OK } from "../abi";
import { BUFFER_USAGE } from "../HostBuffers";
import { MATERIAL_BLOCK_BYTES } from "./uniformBlock";

/** The blocks the first buffer holds; each after it four times the one before, to the largest a host buffer is (64 MiB). */
const FIRST_BLOCKS = 64;
const BLOCKS_MOST = (64 << 20) / MATERIAL_BLOCK_BYTES;

/** One buffer: its handle, and the first of its blocks and how many. */
interface Page {
  readonly buffer: number;
  readonly first: number;
  readonly count: number;
}

export class MaterialBlocks {
  private pages: Page[] = [];
  /** The blocks given back, taken last first. */
  private readonly spare: number[] = [];
  /** The blocks handed out of the buffers so far, spare ones included. */
  private used = 0;
  /** What the core's buffer holds of each block, by its number: exactly the bytes last written (undefined: none, or a write refused). */
  private held: (Uint8Array | undefined)[] = [];

  constructor(private readonly buffers: CoreBuffers) {}

  /** A block of one's own; 0 when the core gave no buffer for it (no device yet, or its host buffers are all live). */
  take(): number {
    const spare = this.spare.pop();
    if (spare !== undefined) return spare;
    const last = this.pages[this.pages.length - 1];
    const room = last === undefined ? 0 : last.first + last.count;
    if (this.used === room) {
      const count = Math.min(last === undefined ? FIRST_BLOCKS : last.count * 4, BLOCKS_MOST);
      const buffer = this.buffers.alloc(count * MATERIAL_BLOCK_BYTES, BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST);
      if (buffer === 0) return 0;
      this.pages.push({ buffer, first: room, count });
    }
    return ++this.used;
  }

  /** Gives back `block` (0: nothing). */
  give(block: number): void {
    if (block !== 0) this.spare.push(block);
  }

  /**
   * Writes the first `bytes` (a multiple of 4) of `data` into `block` unless it holds them, and where it is into `out`
   * as a material row's `values` names it: the buffer, the block's offset, `bytes`, 0. False when the core refused the
   * write. `data` is the caller's own to change once it is back.
   */
  write(block: number, data: Uint8Array, bytes: number, out: Uint32Array): boolean {
    const pages = this.pages;
    let p = 0;
    while (p < pages.length && block > pages[p]!.first + pages[p]!.count) p++;
    const page = pages[p];
    if (block === 0 || page === undefined) return false;
    const offset = (block - 1 - page.first) * MATERIAL_BLOCK_BYTES;
    let held = this.held[block];
    let same = held !== undefined && held.length === bytes;
    if (!same) held = this.held[block] = new Uint8Array(bytes);
    const kept = held!;
    for (let i = 0; i < bytes; i++) {
      const byte = data[i]!;
      if (kept[i] === byte) continue;
      kept[i] = byte;
      same = false;
    }
    if (!same && this.buffers.write(page.buffer, offset, kept) !== STATUS_OK) {
      this.held[block] = undefined; // sent again with the next write
      return false;
    }
    out[0] = page.buffer;
    out[1] = offset;
    out[2] = bytes;
    out[3] = 0;
    return true;
  }

  /** The buffers are gone with their device: every block is nobody's. */
  reset(): void {
    this.pages = [];
    this.held = [];
    this.spare.length = 0;
    this.used = 0;
  }

  /** Frees the buffers. */
  dispose(): void {
    for (const page of this.pages) this.buffers.free(page.buffer);
    this.reset();
  }
}
