/**
 * @internal The page's end of a frame for the core frame in a worker (ADR 0834 decision 7; task W1): a feed of the
 * page core's host (`feeds.ts`), last in its list, that packs the frame's rows into the worker's packet
 * (`render_core::scene::packet`; `protocol.ts` says what travels) and copies it out of the core's memory into a buffer
 * the surface transfers to the worker.
 *
 * **Before `frame_begin`** ({@link PacketFeed.prepare}) it asks the frame arena for the room a packet needs, and for a
 * full resync (`FrameInputs.fullResync`) when the worker must be brought whole to the page's rows: the first packet,
 * one that did not fit, and the frame after one that was not sent. **Between the writes and `plan`**
 * ({@link PacketFeed.write}, after every other feed's writes) it calls the module's `packet_pack` into the arena: the
 * scene's own stage (the frees, the logs, the dirty bytes), whose output is the packet. Then the host's `plan` runs as
 * on any page frame: it finds the logs read and runs the rest of its stages over the page's rows, which no one draws
 * (the page core has no device) but which the row writers' `apply` still reads (the visibility answer, counts). That
 * page-side plan is the cost W2's page-side store (`render-page`, CM2) removes; the packet's bytes do not change.
 *
 * **A packet the worker has not taken** is not merged (`packet_merge` is B17's and the page-side store's): while
 * {@link PacketFeed} is told the worker holds as many as it may (`sending()` false), the frame is not packed, and the
 * next packed frame is a full resync, so nothing written meanwhile is lost.
 *
 * **Room:** the arena is asked for {@link FIRST_ROOM} bytes, doubled after a packet that did not fit (up to
 * {@link MOST_ROOM}), and never less afterwards: the host keeps the largest capacity a frame asked for.
 *
 * Allocates nothing a frame once its buffers exist (the surface hands them back after the worker has taken them).
 */
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import type { CoreFeed } from "../feeds";

/** The arena's first size for a packet: a mid-sized scene's whole tables (`render_core::scene::packet::pack`'s rule). */
export const FIRST_ROOM = 1 << 20;
/** The most the arena is grown to for a packet. */
export const MOST_ROOM = 1 << 28;

/** A packet copied out of the core's memory: its first `length` bytes of `buffer`. The feed's one object, filled again each frame. */
export interface Packet {
  buffer: ArrayBuffer;
  length: number;
}

/** Where the feed takes its buffers and whether it may send: the surface's. */
export interface PacketSink {
  /** The worker may take another packet now (it holds fewer than the surface lets it). */
  sending(): boolean;
  /** A buffer of at least `length` bytes: one the worker handed back, or a new one. */
  buffer(length: number): ArrayBuffer;
}

/** See the file's header. */
export class PacketFeed implements CoreFeed {
  readonly part = null;
  private room = FIRST_ROOM;
  /** The next packed frame is a full resync. */
  private resync = true;
  /** This frame's packet, until the surface takes it. */
  private packed = false;
  private readonly packet: Packet = { buffer: new ArrayBuffer(0), length: 0 };

  constructor(private readonly sink: PacketSink) {}

  prepare(_host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    this.packed = false;
    if (capacities.arenaBytes < this.room) capacities.arenaBytes = this.room;
    if (this.resync) settings.fullResync = true;
  }

  write(host: CoreHost): void {
    if (!this.sink.sending()) {
      this.resync = true;
      return;
    }
    const memory = host.memory;
    const at = memory.call.arena_ptr() >>> 0;
    const capacity = host.sent.arenaBytes;
    const length = at === 0 ? 0 : memory.call.packet_pack(at, capacity) >>> 0;
    if (length === 0) {
      // Did not fit (or no arena): the next frame asks for more and resyncs, so this frame's rows are not lost.
      if (at !== 0) this.room = Math.min(MOST_ROOM, Math.max(this.room, capacity) * 2);
      this.resync = true;
      return;
    }
    this.resync = false;
    memory.sync();
    const buffer = this.sink.buffer(length);
    new Uint8Array(buffer, 0, length).set(new Uint8Array(memory.memory.buffer, at, length));
    this.packet.buffer = buffer;
    this.packet.length = length;
    this.packed = true;
  }

  apply(): void {}

  detach(): void {
    this.packed = false;
  }

  /**
   * This frame's packet, once: null when the frame packed none (refused, not sent, or did not fit). The object is the
   * feed's and is filled again by the next packed frame: take its buffer before then.
   */
  take(): Packet | null {
    if (!this.packed) return null;
    this.packed = false;
    return this.packet;
  }

  /** The next packed frame brings the worker whole to the page's rows (a worker that missed packets). */
  resyncNext(): void {
    this.resync = true;
  }
}
