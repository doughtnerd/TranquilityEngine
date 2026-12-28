/**
 * @internal The page's end of a frame for the core frame in a worker (ADR 0834 decision 7; tasks W1 and W2): a feed of
 * the page's host over the page-side module (`feeds.ts`; `CoreMemory`'s build `"page"`), whose frames end with the
 * worker's packet in place of `plan` (`CoreHostOptions.packets`; `render_core::scene::packet`, which the page module
 * compiles from the core's own source; `protocol.ts` says what travels), and the copy of that packet out of the
 * module's memory into a buffer the surface transfers to the worker.
 *
 * **Before `frame_begin`** ({@link PacketFeed.prepare}) it asks the frame arena, where the host packs, for the room a
 * packet needs, and asks for a full resync (`FrameInputs.fullResync`) when the worker must be brought whole to the
 * page's rows: the first packet, after one that did not fit, after one that was not sent, and after one the worker
 * dropped. **After the frame** ({@link PacketFeed.collect}) it copies the packet out, unless the worker holds as many
 * as it may: the packet is then not sent (`packet_merge` is B17's and the page-side store's) and the next is whole, so
 * nothing written meanwhile is lost. (The surface's pacing, task W4′, `pacing.ts`, builds no frame at all without room,
 * so that branch is a guard.) Each packet copied out carries the pacing bound in `FrameSettings.max_frames_in_flight`.
 *
 * **A new page** (task FX20). A page module made again after its death hands out its rows from the first at generation 0,
 * so the worker cannot tell them from the objects it holds there. Until the worker answers that it applied one, each
 * whole packet is marked `PACKET_FLAGS.NEW_PAGE`, and the worker's core keeps nothing of the rows it had (a drawable's
 * previous matrix among it, which would be another object's: a false velocity). A resync of a page the worker knows is
 * not marked: its rows are the same objects, whose motion is kept. The feed starts so ({@link PacketFeed.startAgain}
 * puts it back), and a packet the worker dropped is no answer.
 *
 * **Room:** the arena is asked for {@link FIRST_ROOM} bytes, doubled after a packet that did not fit (up to
 * {@link MOST_ROOM}); the host keeps the largest capacity a frame asked for.
 *
 * **A steady frame allocates nothing here** (the same rows written each frame: the same length at the same place in
 * the arena, into buffers the pool holds): the view of the packet's bytes is kept until the memory, the arena or the
 * length moves, and a view of each buffer while the buffer lives. A buffer the worker handed back through a real
 * transfer arrives as a new object, so with a worker each frame makes that one view of it; no frame makes a buffer
 * once the surface's pool holds them.
 */
import { CAPACITIES, FRAME_SETTINGS, PACKET_FLAGS, PACKET_HEADER, PACKET_SECTION } from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "../CoreHost";
import type { CoreFeed } from "../feeds";

/** Where a packet's `FrameSettings.max_frames_in_flight` is (`render_core::scene::packet::SETTINGS_AT` plus the field's offset). */
const MOST_IN_FLIGHT_AT = PACKET_HEADER.stride + PACKET_SECTION.stride + CAPACITIES.stride + FRAME_SETTINGS.fields.maxFramesInFlight.offset;

/** The low byte of a packet's `PacketHeader.flags`, which holds every bit of `PACKET_FLAGS`. */
const FLAGS_AT = PACKET_HEADER.fields.flags.offset;

/** The arena's first size for a packet: a mid-sized scene's whole tables (`render_core::scene::packet::pack`'s rule). */
const FIRST_ROOM = 1 << 20;
/** The most the arena is grown to for a packet. */
const MOST_ROOM = 1 << 28;

/** A packet copied out of the core's memory: its first `length` bytes of `buffer`. The feed's one object, filled again each frame. */
export interface Packet {
  buffer: ArrayBuffer;
  length: number;
}

/** Where the feed takes its buffers and whether it may send: the surface's. */
export interface PacketSink {
  /** The worker may take another packet now (it holds fewer than the surface lets it). */
  sending(): boolean;
  /** The pacing rule's bound (`pacing.ts`), written into each packet's `FrameSettings.max_frames_in_flight` (task W4′). */
  readonly mostInFlight: number;
  /** A buffer of at least `length` bytes: one the worker handed back, or a new one. */
  buffer(length: number): ArrayBuffer;
}

/** See the file's header. */
export class PacketFeed implements CoreFeed {
  readonly part = null;
  private room = FIRST_ROOM;
  /** The next frame is a full resync. */
  private resync = true;
  /** The worker has applied no packet of this page module yet: a whole packet is marked `NEW_PAGE`. */
  private newPage = true;
  /** The frame of the first packet marked so since the last {@link resyncNext}; -1: none yet. */
  private newPageSent = -1;
  private readonly packet: Packet = { buffer: new ArrayBuffer(0), length: 0 };
  /** The last packet's bytes in the module's memory, at {@link heapAt}: made again when the memory, the arena or the length moved. */
  private heap: Uint8Array | null = null;
  private heapAt = 0;
  /** A view of each buffer the sink gave, while the buffer lives. */
  private readonly views = new WeakMap<ArrayBuffer, Uint8Array>();

  constructor(private readonly sink: PacketSink) {}

  prepare(_host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    if (capacities.arenaBytes < this.room) capacities.arenaBytes = this.room;
    if (this.resync) settings.fullResync = true;
  }

  write(): void {}

  apply(): void {}

  detach(): void {}

  /**
   * After the host's frame (`summary`): the frame's packet, copied out of the core's memory, or null when there is none
   * to send (the frame was refused, the packet did not fit, or the worker holds as many as it may). The object is the
   * feed's and is filled again by the next frame: post its buffer before then.
   */
  collect(host: CoreHost, summary: PlanResult): Packet | null {
    const length = host.packetLength;
    if (summary.refused) {
      // Refused by the core: nothing was read, and the next frame packs what this one wrote. A feed that threw after
      // the packet was made (the host refuses that frame too): its rows were read, so the next packet is whole.
      if (length !== 0) this.resync = true;
      return null;
    }
    if (length === 0) {
      // Did not fit: the next frame asks for more and resyncs, since this frame's rows were read.
      this.room = Math.min(MOST_ROOM, Math.max(this.room, host.sent.arenaBytes) * 2);
      this.resync = true;
      return null;
    }
    if (!this.sink.sending()) {
      this.resync = true;
      return null;
    }
    this.resync = false;
    const memory = host.memory;
    const at = memory.call.arena_ptr() >>> 0;
    const heap = memory.memory.buffer;
    // The packet's bytes in the module's memory: the view is made again only when the memory, the arena or the
    // packet's length moved (a steady frame packs the same length at the same place).
    if (this.heap?.buffer !== heap || this.heapAt !== at || this.heap.length !== length) {
      this.heap = new Uint8Array(heap, at, length);
      this.heapAt = at;
    }
    const buffer = this.sink.buffer(length);
    // A view of the whole buffer, kept while the buffer is: one the worker handed back arrives as a new object (a
    // transfer), which is the one view a frame makes then.
    let bytes = this.views.get(buffer);
    if (!bytes) this.views.set(buffer, (bytes = new Uint8Array(buffer)));
    bytes.set(this.heap);
    // The page core writes no frames-in-flight byte (the page build reads none): the packet's copy carries the bound.
    if (length > MOST_IN_FLIGHT_AT) bytes[MOST_IN_FLIGHT_AT] = this.sink.mostInFlight;
    // Nor does it know what the worker has applied: a whole packet of a page new to the worker is marked in the copy.
    if (this.newPage && bytes[FLAGS_AT]! & PACKET_FLAGS.FULL_RESYNC) {
      bytes[FLAGS_AT] = bytes[FLAGS_AT]! | PACKET_FLAGS.NEW_PAGE;
      if (this.newPageSent < 0) this.newPageSent = summary.frame;
    }
    this.packet.buffer = buffer;
    this.packet.length = length;
    return this.packet;
  }

  /** The next packet brings the worker whole to the page's rows (a worker that dropped one). */
  resyncNext(): void {
    this.resync = true;
    this.newPageSent = -1; // the packet that said so may be the one dropped: the next says it again
  }

  /** The page's module is another one from here on, whose rows are new to the worker (the file's header, "A new page"). */
  startAgain(): void {
    this.newPage = true;
    this.resyncNext();
  }

  /** The worker applied frame `frame`'s packet (its answers come in the frames' order). */
  applied(frame: number): void {
    if (this.newPage && this.newPageSent >= 0 && frame >= this.newPageSent) this.newPage = false;
  }
}
