/**
 * @internal The page's end of the host's buffers when the core runs in a worker (CM3 task W12a, the page side seam S0b
 * left: `docs/plans/2026-12-core-frame-cm3.md` R105): the port `coreBuffers.ts` hands a kind's host code for a page
 * half's host, with `HostBuffers.ts`' five calls. Each call becomes an upload of the next frame sent
 * (`pageUploads.ts`; `protocol.ts`' `buffer`, `bufferFree`, `readback`), applied by the worker in order with the
 * frame's other uploads (`workerBuffers.ts`); the readbacks the worker's core answers come back with its `framed`
 * answers, into this port's inbox, and {@link PageBuffers.drain} hands them on.
 *
 * **The same contract as on the page** (`HostBuffers.ts`), with what a thread between changes:
 * - **Handles** are the page's numbers (never 0, never reused), which the worker maps to its core's. A number is dead
 *   once freed and once the core's device is replaced or the worker started again (`CoreHost.deviceAttaches` moves:
 *   `CoreHost.deviceReplacedElsewhere`), exactly when a `HostBuffers` handle dies, so a caller makes its buffers again
 *   on the same signal on either path.
 * - **Refusals the page can know are the core's, at the call:** a size, usage, range, alignment, channel or handle the
 *   core refuses (`render-wasm`'s `exports/buffers.rs`), 64 buffers live, more than 16 MiB read back. **What only the
 *   worker's core can refuse** answers yes here, at the call. For want of room, a buffer or a write of one: the worker
 *   keeps it and tries it again each frame, so a caller has nothing to do again, and what names the buffer draws nothing
 *   until it is whole; it is said on the console once a buffer ({@link PageBuffers.refused}). A buffer
 *   the device can never make is said so, once, and what names it draws nothing on that device. All 16 readback slots on
 *   their way: a readback never answered, dropped, never late, as a readback the core drops.
 * - **When the bytes come:** a readback is asked after the frame that carries it is drawn in the worker, answered a
 *   later frame there, and arrives with that frame's `framed`: the page's 2 to 4 frames, plus the one or two frames
 *   in flight (`pacing.ts`). The inbox holds the readbacks answered and not drained yet: at most 16 (the core's
 *   readback slots), the oldest let go past that.
 *
 * **Memory.** A write copies the caller's bytes once, into a buffer the worker handed back (by length, `reuse.ts`'
 * `SparePool`), else a new one; the buffer is transferred. A drained readback's buffer goes back to the worker with the
 * next frame. So a steady frame that writes and reads back what it did the frame before allocates nothing here.
 */
import { STATUS_BAD_ARGUMENT, STATUS_OK } from "../abi";
import type { CoreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { BUFFER_USAGE, type ReadbackSink } from "../HostBuffers";
import type { PageUploads } from "./pageUploads";
import type { WorkerReadback } from "./protocol";
import { RING, ReusedList, SparePool } from "./reuse";

/** The core's limits (`render-wasm`'s `exports/buffers.rs`, `render_device`'s readbacks). */
const HOST_BUFFERS = 64;
const HOST_BUFFER_BYTES_MOST = 64 << 20;
const READBACK_BYTES_MOST = 16 << 20;
const HOST_CHANNEL = 0x8000_0000;
const READBACK_SLOTS = 16;
const USAGE_MASK = BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST | BUFFER_USAGE.INDEX | BUFFER_USAGE.VERTEX | BUFFER_USAGE.UNIFORM | BUFFER_USAGE.STORAGE | BUFFER_USAGE.INDIRECT;

/** A readback in the inbox. */
type Inboxed = { -readonly [K in keyof WorkerReadback]: WorkerReadback[K] };
const EMPTY = new ArrayBuffer(0);

/** A buffer's size and usage, as the page made it. */
interface Shape {
  readonly size: number;
  readonly usage: number;
  /** It was said that the worker's core refused it: for now, for good. */
  said: boolean;
  saidNever: boolean;
}

/** See the file's header. One a page half. */
export class PageBuffers implements CoreBuffers {
  private readonly live = new Map<number, Shape>();
  private next = 1;
  /** See {@link waits}. */
  private awaited = false;
  /** The host's attach count the live numbers are of. */
  private attaches: number;
  /** Write buffers the worker handed back, by length. */
  private readonly spares = new SparePool(RING * 4);
  /** The readbacks answered and not drained yet, oldest first, and the records kept to be filled again. */
  private readonly inbox = new ReusedList<Inboxed>();
  private readonly records = new ReusedList<Inboxed>();
  /** A view of each buffer while it lives (a buffer handed back in process is the same object: no view made again). */
  private readonly views = new WeakMap<ArrayBuffer, Uint8Array>();

  constructor(
    private readonly host: CoreHost,
    private readonly outbox: PageUploads,
  ) {
    this.attaches = host.deviceAttaches;
  }

  alloc(bytes: number, usage: number): number {
    this.follow();
    bytes >>>= 0;
    usage >>>= 0;
    const sized = bytes > 0 && bytes % 4 === 0 && bytes <= HOST_BUFFER_BYTES_MOST;
    if (!sized || usage === 0 || (usage & ~USAGE_MASK) !== 0 || this.live.size >= HOST_BUFFERS) return 0;
    const buffer = this.next;
    this.next = this.next >= 0x7fff_ffff ? 1 : this.next + 1;
    this.live.set(buffer, { size: bytes, usage, said: false, saidNever: false });
    this.outbox.buffer(buffer, bytes, usage, 0, null);
    return buffer;
  }

  write(buffer: number, offset: number, data: Uint8Array): number {
    this.follow();
    const shape = this.live.get(buffer >>> 0);
    offset >>>= 0;
    const length = data.byteLength;
    if (!shape || (shape.usage & BUFFER_USAGE.COPY_DST) === 0 || offset % 4 !== 0 || length % 4 !== 0 || offset + length > shape.size) return STATUS_BAD_ARGUMENT;
    if (length === 0) return STATUS_OK;
    this.outbox.buffer(buffer >>> 0, shape.size, shape.usage, offset, this.filled(data, length));
    return STATUS_OK;
  }

  free(buffer: number): number {
    this.follow();
    if (!this.live.delete(buffer >>> 0)) return STATUS_BAD_ARGUMENT;
    this.outbox.bufferFree(buffer >>> 0);
    return STATUS_OK;
  }

  request(buffer: number, offset: number, bytes: number, channel: number): number {
    this.follow();
    const shape = this.live.get(buffer >>> 0);
    offset >>>= 0;
    bytes >>>= 0;
    channel >>>= 0;
    const fits = !!shape && (shape.usage & BUFFER_USAGE.COPY_SRC) !== 0 && bytes > 0 && offset % 4 === 0 && bytes % 4 === 0 && offset + bytes <= shape.size && bytes <= READBACK_BYTES_MOST;
    if (!fits || channel >= HOST_CHANNEL) return STATUS_BAD_ARGUMENT;
    this.outbox.readback(buffer >>> 0, offset, bytes, channel);
    return STATUS_OK;
  }

  drain(sink: ReadbackSink): number {
    this.follow();
    const inbox = this.inbox;
    const count = inbox.length;
    for (let i = 0; i < count; i++) {
      const r = inbox.at(i);
      const bytes = r.bytes;
      sink(r.channel, r.frame, this.viewOf(bytes), 0, bytes.byteLength);
      this.outbox.spare(bytes);
      r.bytes = EMPTY;
      this.records.push(r);
    }
    inbox.clear();
    return count;
  }

  /** The surface's: the readbacks a `framed` answer carried, into the inbox (at most {@link READBACK_SLOTS}, the oldest let go). */
  received(readbacks: readonly WorkerReadback[]): void {
    this.follow();
    const inbox = this.inbox;
    for (let i = 0; i < readbacks.length; i++) {
      // A record of the inbox's own: the answer's are the worker's to fill again (`reuse.ts`' ring).
      let r: Inboxed;
      if (inbox.length >= READBACK_SLOTS) {
        r = inbox.shift();
        this.outbox.spare(r.bytes);
      } else r = this.records.length > 0 ? this.records.pop() : { channel: 0, frame: 0, bytes: EMPTY };
      const from = readbacks[i]!;
      r.channel = from.channel;
      r.frame = from.frame;
      r.bytes = from.bytes;
      inbox.push(r);
    }
  }

  /**
   * The surface's: the buffers the worker's core refuses as of an answer (`protocol.ts`' `refusedBuffers`, for now, and
   * `impossibleBuffers`, for good; null: none), each said once a reason.
   */
  refused(now: readonly number[] | null, never: readonly number[] | null): void {
    this.follow();
    this.awaited = false;
    if (never) for (let i = 0; i < never.length; i++) {
      const shape = this.live.get(never[i]!);
      if (!shape || shape.saidNever) continue; // freed since, or of a core before
      shape.saidNever = true;
      console.warn(`[myco] the GPU device of the render core's worker can never make a buffer of ${Math.ceil(shape.size / 1024)} KiB (its size or its use is past what the device takes): what is drawn from it (a crowd's bakes, a material's own values) is not drawn on this device. Said once a buffer.`);
    }
    if (now) for (let i = 0; i < now.length; i++) {
      const shape = this.live.get(now[i]!);
      if (!shape) continue;
      this.awaited = true;
      if (shape.said) continue;
      shape.said = true;
      console.warn(`[myco] the render core has no room in its worker for a buffer of ${Math.ceil(shape.size / 1024)} KiB, or for what is written into it: what is drawn from it (a crowd's bakes, a material's own values) waits until it has. Said once a buffer.`);
    }
  }

  /** Whether the worker's core had no room yet for a buffer of the page's as of its last answer: it tries again in a frame. */
  waits(): boolean {
    this.follow();
    return this.awaited;
  }

  /** The surface's: buffers of the page's writes, written into the worker's core and handed back. */
  handedBack(spares: readonly ArrayBuffer[]): void {
    for (let i = 0; i < spares.length; i++) this.spares.give(spares[i]!);
  }

  /** A buffer of `room` bytes, one the worker handed back where there is one of that length, that begins with `view`'s: for another upload written each frame (`pagePalettes.ts`). */
  filled(view: Uint8Array, room: number): ArrayBuffer {
    const bytes = this.spares.take(room) ?? new ArrayBuffer(room);
    this.viewOf(bytes).set(view);
    return bytes;
  }

  /**
   * The core's device was replaced, or a new worker took the old one's place: every number is dead, and every readback
   * on its way with it; what the outbox still holds of them is not sent (the worker would make a buffer nobody frees).
   */
  follow(): void {
    const attaches = this.host.deviceAttaches;
    if (attaches === this.attaches) return;
    this.attaches = attaches;
    this.live.clear();
    this.awaited = false;
    this.outbox.buffersGone();
    const inbox = this.inbox;
    for (let i = 0; i < inbox.length; i++) {
      const r = inbox.at(i);
      this.outbox.spare(r.bytes);
      r.bytes = EMPTY;
      this.records.push(r);
    }
    inbox.clear();
  }

  private viewOf(buffer: ArrayBuffer): Uint8Array {
    let view = this.views.get(buffer);
    if (!view) this.views.set(buffer, (view = new Uint8Array(buffer)));
    return view;
  }
}
