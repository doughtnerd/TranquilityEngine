/**
 * @internal The worker's end of a frame's buffers and readbacks (CM3, seam S0b and task W12a; `protocol.ts`' `Upload`
 * kinds `buffer`, `bufferFree` and `readback`, `WorkerReadback`, and the two `spares` lists): the page names a buffer by
 * a number of its own (`pageBuffers.ts`), the worker's core has a handle of its own for it (`HostBuffers.ts`), and each
 * readback the core answers goes back to the page in a buffer of its own with the next `framed`.
 *
 * **In a frame:** {@link WorkerBuffers.given} takes the readbacks' buffers the page handed back, {@link
 * WorkerBuffers.apply} the buffers made, written and freed, in the uploads' order, before the packet; {@link
 * WorkerBuffers.after}, once the frame was drawn, drains the answered readbacks, then asks for the frame's `readback`
 * uploads, so each reads what the frame's passes wrote and is stamped with the frame's number.
 *
 * **Mapped, not the same,** as the textures are (`workerAssets.ts`): a worker started again has a core with no
 * buffer, and the page keeps its numbers. **A replaced device** ends every buffer of the core's (`HostBuffers.ts`):
 * the map is dropped when the host's attach count moves, and a `buffer` upload for a number with no buffer makes one.
 * The page's numbers die on the same signal (`pageBuffers.ts`), so it makes its buffers again under new numbers.
 *
 * **A buffer the core refuses** (task FX28, Q23): not made, or a write of it with no room to stage the bytes. The page
 * was told yes at its call and keeps no byte, so what was refused of it is kept here, in order (a write replaces the
 * ones kept that it covers, so a buffer written each frame keeps one), and tried again each frame, after the frame's
 * frees; meanwhile every `framed` names it ({@link WorkerBuffers.refusedBuffers}). The rows are given a buffer
 * ({@link WorkerBuffers.handles}) once everything asked of it so far is in it, never half written; one they have been
 * given stays theirs, with the bytes it had, as on the page's own surface. It is let go of when it is taken, freed, or
 * its device is replaced.
 *
 * **A buffer the device can never make** (task FX29, Q38; the core says so, `HostBuffers.allocRefusedForGood`) is not
 * tried again and keeps nothing: the bytes of every write of it go back to the page. It is remembered until it is freed
 * or its device replaced, and named apart, so nothing waits for it.
 *
 * **Memory.** A write's bytes go into the core's staging block and their buffer back to the page with the frame's
 * `framed` (`spares`); an answered readback's bytes are copied out of the module once, into a buffer the page handed
 * back of that length (else a new one), transferred to the page. The lists each frame posts are reused (`reuse.ts`).
 * So a steady frame that writes and reads back what the frame before did allocates nothing here; in a browser, the
 * objects the message's clone makes (each buffer received is a new object, and so one view of it) are the only ones.
 */
import { STATUS_MEMORY_REFUSED } from "../abi";
import type { CoreHost } from "../CoreHost";
import { HostBuffers, type ReadbackSink } from "../HostBuffers";
import type { Upload, WorkerReadback } from "./protocol";
import { RING, ReusedList, SparePool } from "./reuse";
import { HandleMap } from "./workerHandles";
import { WorkerRefusals } from "./workerRefusals";

/** A readback answered, as one `framed` carries it: one object, filled again {@link RING} frames later. */
type Answered = { -readonly [K in keyof WorkerReadback]: WorkerReadback[K] };

/** Readbacks at most this long are copied word by word (no view made); longer ones through one view of the module's memory. */
const COPY_BY_WORDS = 64 * 1024;

/** One frame's lists for its `framed`. */
interface Slot {
  readonly readbacks: ReusedList<Answered>;
  readonly spares: ReusedList<ArrayBuffer>;
}

/** A buffer the core refused something of: what is still to be done of it. */
interface Waiting {
  /** The core's handle; 0: not made yet. */
  handle: number;
  /** The device can never make it: nothing is kept or tried. */
  never: boolean;
  readonly size: number;
  readonly usage: number;
  /** The writes to come, in order. */
  readonly writes: { offset: number; bytes: ArrayBuffer }[];
}

/** What {@link WorkerBuffers.after} hands the frame's answer (null: none of that kind). */
export interface WorkerBufferAnswer {
  readbacks: readonly WorkerReadback[] | null;
  spares: readonly ArrayBuffer[] | null;
}

/** See the file's header. One a worker's core. */
export class WorkerBuffers {
  /** The page's buffer number → the core's handle: what `workerAssets.ts` maps the rows that name a buffer by. */
  readonly handles = new HandleMap();
  /** By the page's number: the buffers refused (the file's header). */
  private readonly refused = new Map<number, Waiting>();
  /** The buffers made by the uploads being applied: no row names one to the core yet. */
  private readonly fresh = new Set<number>();
  /** Where {@link refusedBuffers} writes: those refused for now, and those for good. */
  private named: ReusedList<number> | null = null;
  private namedNever: ReusedList<number> | null = null;
  private buffers: HostBuffers | null = null;
  private host: CoreHost | null = null;
  /** The host's attach count the map is of. */
  private attaches = -1;
  private readonly ring: Slot[] = Array.from({ length: RING }, () => ({ readbacks: new ReusedList<Answered>(), spares: new ReusedList<ArrayBuffer>() }));
  private filling = 0;
  /** The readback records, kept to be filled again. */
  private readonly free = new ReusedList<Answered>();
  /** Readbacks' buffers the page handed back, by length. */
  private readonly pool = new SparePool(RING * 4);
  /** A view of each buffer while it lives, of its bytes and of its words. */
  private readonly views = new WeakMap<ArrayBuffer, Uint8Array>();
  private readonly words = new WeakMap<ArrayBuffer, Uint32Array>();
  /** The module's memory as words: made again only when the memory grew. */
  private heapWords: Uint32Array | null = null;
  /** What {@link after} returns: one object, filled again. */
  private readonly answer: WorkerBufferAnswer = { readbacks: null, spares: null };

  private readonly sink: ReadbackSink = (channel, frame, heap, at, length) => {
    const bytes = this.pool.take(length) ?? new ArrayBuffer(length);
    if (length <= COPY_BY_WORDS && at % 4 === 0) {
      // the module's words straight into the buffer's: no view of either is made
      const from = this.heapWordsOf(heap.buffer as ArrayBuffer), to = this.wordsOf(bytes), first = at >>> 2;
      for (let i = 0, n = length >>> 2; i < n; i++) to[i] = from[first + i]!;
    } else this.viewOf(bytes).set(heap.subarray(at, at + length));
    const r = this.free.length > 0 ? this.free.pop() : ({} as Answered);
    r.channel = channel;
    r.frame = frame;
    r.bytes = bytes;
    this.ring[this.filling]!.readbacks.push(r);
  };

  /** @param refusals where a buffer the core refuses is counted (the page says it: `framed` names each) */
  constructor(private readonly refusals = new WorkerRefusals()) {}

  private of(host: CoreHost): HostBuffers {
    if (this.host !== host) {
      this.host = host;
      this.buffers = new HostBuffers(host);
      this.attaches = -1;
    }
    if (this.attaches !== host.deviceAttaches) {
      // Every buffer of the device before is gone with it.
      this.attaches = host.deviceAttaches;
      this.handles.clear();
      this.refused.clear();
    }
    return this.buffers!;
  }

  /** The readbacks' buffers the page handed back with a frame, for the next readbacks of their lengths. */
  given(spares: readonly ArrayBuffer[] | null): void {
    if (spares) for (let i = 0; i < spares.length; i++) this.pool.give(spares[i]!);
  }

  /** Another upload's bytes, read by whoever applies it (`workerPalettes.ts`): their buffer goes back to the page with the frame's own. */
  readonly done = (bytes: ArrayBuffer): void => this.ring[this.filling]!.spares.push(bytes);

  /**
   * The frame's buffers, before its packet: made (once a number), written, freed, in the uploads' order. Called with
   * null too (a frame that carries none): the buffers of a device since replaced are forgotten before the rows are mapped.
   */
  apply(host: CoreHost, uploads: readonly Upload[] | null): void {
    const buffers = this.of(host);
    if (uploads) {
      for (let i = 0; i < uploads.length; i++) {
        const u = uploads[i]!;
        if (u.kind === "buffer") this.buffer(buffers, u);
        else if (u.kind === "bufferFree") {
          const handle = this.handles.take(u.buffer) || (this.refused.get(u.buffer)?.handle ?? 0);
          this.refused.delete(u.buffer);
          if (handle !== 0) buffers.free(handle);
        }
      }
      if (this.fresh.size !== 0) this.fresh.clear();
    }
    if (this.refused.size !== 0) this.refused.forEach(this.again);
  }

  /** One `buffer` upload: made where it is new, written; kept where the core refuses, or refused before (the file's header). */
  private buffer(buffers: HostBuffers, u: Extract<Upload, { kind: "buffer" }>): void {
    const bytes = u.bytes, waiting = this.refused.get(u.buffer);
    if (waiting) {
      if (bytes) this.keep(waiting, u.offset, bytes);
      return;
    }
    let handle = this.handles.get(u.buffer);
    if (handle === 0) {
      handle = buffers.alloc(u.size, u.usage);
      if (handle !== 0) {
        this.handles.set(u.buffer, handle);
        this.fresh.add(u.buffer);
      }
    }
    if (handle !== 0 && (!bytes || this.write(buffers, handle, u.offset, bytes))) return;
    if (this.fresh.has(u.buffer)) this.handles.take(u.buffer); // no row was given it yet
    const refused: Waiting = { handle, never: handle === 0 && buffers.allocRefusedForGood, size: u.size, usage: u.usage, writes: [] };
    if (bytes) this.keep(refused, u.offset, bytes);
    this.refusals.counted();
    this.refused.set(u.buffer, refused);
  }

  /**
   * One more write for `waiting`, after the ones it keeps. Those it covers are no write to come any more: their buffers
   * go back to the page, and the record of one of them is this one's (so a buffer written each frame makes nothing here).
   */
  private keep(waiting: Waiting, offset: number, bytes: ArrayBuffer): void {
    if (waiting.never) return this.ring[this.filling]!.spares.push(bytes);
    const writes = waiting.writes, end = offset + bytes.byteLength;
    let record: Waiting["writes"][number] | null = null;
    for (let i = 0; i < writes.length; ) {
      const w = writes[i]!;
      if (w.offset < offset || w.offset + w.bytes.byteLength > end) {
        i++;
        continue;
      }
      this.ring[this.filling]!.spares.push(w.bytes);
      if (record === null && i === writes.length - 1) {
        record = w; // the last already: filled again where it is
        break;
      }
      writes.splice(i, 1);
    }
    if (record === null) return void writes.push({ offset, bytes });
    record.offset = offset;
    record.bytes = bytes;
  }

  /** `bytes` written into `handle`, their buffer handed back to the page. False, and nothing handed back, when the core has no room to stage them. */
  private write(buffers: HostBuffers, handle: number, offset: number, bytes: ArrayBuffer): boolean {
    const status = buffers.write(handle, offset, this.viewOf(bytes));
    if (status === STATUS_MEMORY_REFUSED) return false;
    this.ring[this.filling]!.spares.push(bytes); // written, or not a write the core takes at any time
    return true;
  }

  /** What the core refused of one buffer, tried again. */
  private readonly again = (waiting: Waiting, buffer: number): void => {
    if (waiting.never) return;
    const buffers = this.buffers!, writes = waiting.writes;
    if (waiting.handle === 0 && (waiting.handle = buffers.alloc(waiting.size, waiting.usage)) === 0) {
      if (!buffers.allocRefusedForGood) return;
      waiting.never = true;
      while (writes.length > 0) this.ring[this.filling]!.spares.push(writes.pop()!.bytes);
      return;
    }
    while (writes.length > 0) {
      if (!this.write(buffers, waiting.handle, writes[0]!.offset, writes[0]!.bytes)) return;
      writes.shift();
    }
    this.refused.delete(buffer);
    if (this.handles.get(buffer) === 0) this.handles.set(buffer, waiting.handle);
  };

  /** The page's numbers of the buffers the core refuses: for now into `now`, for good into `never` (`framed`'s `refusedBuffers` and `impossibleBuffers`). */
  refusedBuffers(now: ReusedList<number>, never: ReusedList<number>): void {
    now.clear();
    never.clear();
    if (this.refused.size === 0) return;
    this.named = now;
    this.namedNever = never;
    this.refused.forEach(this.name);
    this.named = this.namedNever = null;
  }

  private readonly name = (waiting: Waiting, buffer: number): void => {
    (waiting.never ? this.namedNever! : this.named!).push(buffer);
  };

  /**
   * After the frame's draw: the readbacks the core answered since the last call and the frame's write buffers to hand
   * back, for the frame's `framed` (the lists are posted with it, and filled again {@link RING} frames later); then the
   * frame's `readback` uploads asked for. One that names no buffer, or that the core refuses (16 on their way), is not
   * asked again: the page asks in a later frame.
   */
  after(host: CoreHost, uploads: readonly Upload[] | null): WorkerBufferAnswer {
    const buffers = this.of(host);
    buffers.drain(this.sink);
    if (uploads) {
      for (let i = 0; i < uploads.length; i++) {
        const u = uploads[i]!;
        if (u.kind !== "readback") continue;
        const handle = this.handles.get(u.buffer);
        if (handle !== 0) buffers.request(handle, u.offset, u.size, u.channel);
      }
    }
    return this.close();
  }

  /** The frame ends without a draw (no device, a frame after the disposal): only its write buffers go back. */
  skipped(): WorkerBufferAnswer {
    return this.close();
  }

  /** The filling slot's lists, posted; the next slot emptied for the next frame. */
  private close(): WorkerBufferAnswer {
    const slot = this.ring[this.filling]!;
    const answer = this.answer;
    answer.readbacks = slot.readbacks.posted();
    answer.spares = slot.spares.posted();
    this.filling = (this.filling + 1) % RING;
    const next = this.ring[this.filling]!;
    for (let i = 0; i < next.readbacks.length; i++) this.free.push(next.readbacks.at(i));
    next.readbacks.clear();
    next.spares.clear();
    return answer;
  }

  private viewOf(buffer: ArrayBuffer): Uint8Array {
    let view = this.views.get(buffer);
    if (!view) this.views.set(buffer, (view = new Uint8Array(buffer)));
    return view;
  }

  private wordsOf(buffer: ArrayBuffer): Uint32Array {
    let view = this.words.get(buffer);
    if (!view) this.words.set(buffer, (view = new Uint32Array(buffer)));
    return view;
  }

  private heapWordsOf(heap: ArrayBuffer): Uint32Array {
    if (this.heapWords?.buffer !== heap) this.heapWords = new Uint32Array(heap);
    return this.heapWords;
  }
}
