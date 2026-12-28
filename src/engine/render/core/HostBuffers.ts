/**
 * @internal The host's buffers on the render core's device, and their readbacks (CM3, seam S0b; ruling R94 of
 * `docs/plans/2026-12-core-frame-cm3.md`): the bytes of a GPU buffer, back on the CPU a few frames after they were
 * asked for, without any frame waiting for them. Over the module's `buffer_*` and `readback_*` exports
 * (`native/render/crates/render-wasm/src/exports/buffers.rs`, which says why the host has buffers at all, and each
 * call's contract).
 *
 * **Units.** A buffer is a handle of the core's (never 0), dead once freed and once the core's device is replaced
 * (the host makes its buffers again then, as it commits its meshes again: `CoreHost.deviceAttaches` moves). Sizes and
 * offsets are bytes, multiples of 4. `usage` is bits of {@link BUFFER_USAGE}. A channel is a number of the caller's
 * own (below 2³¹) that comes back with the bytes, so one drain serves every reader. A readback's `frame` is the
 * core's frame number when it was asked for (`FrameInputs.frame` of the last frame begun).
 *
 * **When the bytes come.** {@link HostBuffers.request} returns at once. The core copies the range into a buffer of
 * its own when the request is submitted, the platform maps that copy, and {@link HostBuffers.drain} hands the bytes
 * over once a later frame's poll found the map done: 2 to 4 frames later on a GPU, at the second frame's poll on the
 * null device. Nothing waits. A readback is **dropped**, never late: when nobody drains it within 8 frames of the
 * request, when its buffer is freed, when the device is replaced. With the core's 16 readbacks all on their way, a
 * request is refused (`STATUS_MEMORY_REFUSED`): ask again a later frame.
 *
 * **Memory.** Bytes cross in a staging block of the module's memory, kept at the largest size used, so a frame that
 * writes or reads back what it did before allocates nothing here, and a frame with no answer makes one call that
 * copies nothing. The sink is handed the module's memory and where the bytes are in it: **that view is stale after
 * any call on the core's may-grow list** (`abi.ts`' `MAY_GROW`), so a sink copies what it keeps before it makes one.
 *
 * On a build of the module without these exports (the page-side module of the worker build has no device) every call
 * answers "not built": `alloc` 0, the statuses `STATUS_NOT_IMPLEMENTED`, `drain` nothing.
 *
 * Imports only the host's type and the generated layout.
 */
import { STATUS_MEMORY_REFUSED, STATUS_NOT_IMPLEMENTED } from "./abi";
import type { CoreHost } from "./CoreHost";
import type { BufferCalls } from "./CoreMemory";

/** A buffer's uses: WebGPU's `GPUBufferUsage` bits, without the map bits (the core maps only buffers of its own). */
export const BUFFER_USAGE = {
  /** Read back ({@link HostBuffers.request}), or the source of a copy. */
  COPY_SRC: 0x0004,
  /** Written ({@link HostBuffers.write}), or the destination of a copy. */
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  /** The arguments of an indirect draw or dispatch. */
  INDIRECT: 0x0100,
} as const;

/** The bytes `readback_take` writes before a readback's own: its channel, its frame and its length, a little-endian `u32` each. */
const HEADER_BYTES = 12;
/** `buffer_alloc`'s answer of a buffer refused for good (`render-wasm`'s `BUFFER_REFUSED_FOR_GOOD`). */
const REFUSED_FOR_GOOD = 0xffff_ffff;

/**
 * What takes a readback's bytes: `length` bytes of `heap` (the module's memory) from `at`, a multiple of 4, asked for
 * under `channel` in the core's frame `frame`. The view holds only until the sink returns or makes a call on the
 * core's may-grow list, whichever is first.
 */
export type ReadbackSink = (channel: number, frame: number, heap: Uint8Array, at: number, length: number) => void;

/** See the file's header. One a host. */
export class HostBuffers {
  private readonly calls: Partial<BufferCalls>;
  /** The staging block's address and size in bytes (0: none yet). */
  private stageAt = 0;
  private stageBytes = 0;
  /** The module's memory as bytes: made again only when the memory grew. */
  private heap: Uint8Array | null = null;
  private refusedForGood = false;

  constructor(private readonly host: CoreHost) {
    this.calls = host.memory.call;
  }

  /**
   * A buffer of `bytes` bytes with `usage`, zeroed, on the device the core has now. Its handle; 0 when refused: for now
   * (no device, 64 buffers live, no memory for it), or for good ({@link allocRefusedForGood}).
   */
  alloc(bytes: number, usage: number): number {
    const answer = (this.calls.buffer_alloc?.(bytes >>> 0, usage >>> 0) ?? 0) >>> 0;
    this.refusedForGood = answer === REFUSED_FOR_GOOD;
    return this.refusedForGood ? 0 : answer;
  }

  /** The last {@link alloc} was refused for good: a size or usage that is not one, or one this device can never make. Asking it again changes nothing. */
  get allocRefusedForGood(): boolean {
    return this.refusedForGood;
  }

  /**
   * Writes `data` into `buffer` at byte `offset`: in the buffer before the next pass the core submits reads it. The
   * core's status: `STATUS_BAD_ARGUMENT` for a handle not live, a buffer made without `COPY_DST`, or a range outside
   * it or off a 4-byte boundary; `STATUS_NO_DEVICE`; `STATUS_MEMORY_REFUSED` with no room to stage the bytes.
   */
  write(buffer: number, offset: number, data: Uint8Array): number {
    const write = this.calls.buffer_write;
    if (!write) return STATUS_NOT_IMPLEMENTED;
    const length = data.byteLength;
    if (length !== 0 && this.stage(length) === 0) return STATUS_MEMORY_REFUSED;
    if (length !== 0) this.bytes().set(data, this.stageAt);
    return write(buffer >>> 0, offset >>> 0, this.stageAt, length) >>> 0;
  }

  /** Destroys `buffer` and ends its handle; a readback of it not drained yet is dropped. The core's status. */
  free(buffer: number): number {
    const free = this.calls.buffer_free;
    return free ? free(buffer >>> 0) >>> 0 : STATUS_NOT_IMPLEMENTED;
  }

  /**
   * Asks for `bytes` bytes of `buffer` from byte `offset`, as the buffer holds them once the device has run what the
   * core submitted before this call (so after `CoreHost.executeFrame`: what that frame's passes wrote). The answer is
   * {@link drain}'s, under `channel`, a later frame. The core's status: `STATUS_OK`; `STATUS_BAD_ARGUMENT` (a handle
   * not live, a buffer made without `COPY_SRC`, a range outside it or off a 4-byte boundary, more than 16 MiB, a
   * channel of 2³¹ or more); `STATUS_MEMORY_REFUSED` (16 readbacks on their way); `STATUS_NO_DEVICE`.
   */
  request(buffer: number, offset: number, bytes: number, channel: number): number {
    const request = this.calls.readback_request;
    return request ? request(buffer >>> 0, offset >>> 0, bytes >>> 0, channel >>> 0) >>> 0 : STATUS_NOT_IMPLEMENTED;
  }

  /**
   * Hands `sink` every readback answered since the last drain, oldest request first, and returns how many. Called
   * once a frame, after `CoreHost.executeFrame` (whose poll is where answers arrive). A drain with nothing answered
   * is one call into the module.
   */
  drain(sink: ReadbackSink): number {
    const take = this.calls.readback_take;
    if (!take) return 0;
    const memory = this.host.memory;
    let taken = 0;
    for (;;) {
      let total = take(this.stageAt, this.stageBytes) >>> 0;
      if (total === 0) break;
      if (total > this.stageBytes) {
        // Not taken: the block is too small for it. With room it is taken; with none it waits (and is dropped in time).
        if (this.stage(total) === 0) break;
        total = take(this.stageAt, this.stageBytes) >>> 0;
        if (total === 0 || total > this.stageBytes) break;
      }
      memory.sync();
      const at = this.stageAt, data = memory.data;
      const channel = data.getUint32(at, true), frame = data.getUint32(at + 4, true);
      taken++;
      sink(channel, frame, this.bytes(), at + HEADER_BYTES, total - HEADER_BYTES);
    }
    return taken;
  }

  /**
   * `bytes` copied into the staging block: where they are in the module's memory, for a call of the module's that
   * reads bytes there (the record of a host pass, `frame/hostPasses.ts`); 0 when the module refused the room, and for
   * no bytes. The address holds until this object's next call. The block is this object's alone: a `buffer_stage`
   * called by another would move it under the address kept here, which is why another's bytes go through this.
   */
  staged(bytes: Uint8Array): number {
    if (bytes.byteLength === 0 || this.stage(bytes.byteLength) === 0) return 0;
    this.bytes().set(bytes, this.stageAt);
    return this.stageAt;
  }

  /** The staging block with room for `length` bytes: its address, 0 when the module refused (the block before is kept). */
  private stage(length: number): number {
    if (length <= this.stageBytes) return this.stageAt;
    const at = (this.calls.buffer_stage?.(length) ?? 0) >>> 0;
    if (at === 0) return 0;
    this.stageAt = at;
    this.stageBytes = Math.ceil(length / 4) * 4;
    return at;
  }

  private bytes(): Uint8Array {
    const buffer = this.host.buffer();
    let heap = this.heap;
    if (!heap || heap.buffer !== buffer) heap = this.heap = new Uint8Array(buffer);
    return heap;
  }
}
