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
 * **Memory.** A write's bytes go into the core's staging block and their buffer back to the page with the frame's
 * `framed` (`spares`); an answered readback's bytes are copied out of the module once, into a buffer the page handed
 * back of that length (else a new one), transferred to the page. The lists each frame posts are reused (`reuse.ts`).
 * So a steady frame that writes and reads back what the frame before did allocates nothing here; in a browser, the
 * objects the message's clone makes (each buffer received is a new object, and so one view of it) are the only ones.
 */
import type { CoreHost } from "../CoreHost";
import { HostBuffers, type ReadbackSink } from "../HostBuffers";
import type { Upload, WorkerReadback } from "./protocol";
import { RING, ReusedList, SparePool } from "./reuse";
import { HandleMap } from "./workerHandles";

/** A readback answered, as one `framed` carries it: one object, filled again {@link RING} frames later. */
type Answered = { -readonly [K in keyof WorkerReadback]: WorkerReadback[K] };

/** Readbacks at most this long are copied word by word (no view made); longer ones through one view of the module's memory. */
const COPY_BY_WORDS = 64 * 1024;

/** One frame's lists for its `framed`. */
interface Slot {
  readonly readbacks: ReusedList<Answered>;
  readonly spares: ReusedList<ArrayBuffer>;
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
    }
    return this.buffers!;
  }

  /** The readbacks' buffers the page handed back with a frame, for the next readbacks of their lengths. */
  given(spares: readonly ArrayBuffer[] | null): void {
    if (spares) for (let i = 0; i < spares.length; i++) this.pool.give(spares[i]!);
  }

  /**
   * The frame's buffers, before its packet: made (once a number), written, freed, in the uploads' order. Called with
   * null too (a frame that carries none): the buffers of a device since replaced are forgotten before the rows are mapped.
   */
  apply(host: CoreHost, uploads: readonly Upload[] | null): void {
    const buffers = this.of(host);
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "buffer") {
        let handle = this.handles.get(u.buffer);
        if (handle === 0) {
          handle = buffers.alloc(u.size, u.usage);
          if (handle !== 0) this.handles.set(u.buffer, handle);
        }
        const bytes = u.bytes;
        if (!bytes) continue;
        if (handle !== 0) buffers.write(handle, u.offset, this.viewOf(bytes)); // refused: its writes and readbacks answer nothing
        this.ring[this.filling]!.spares.push(bytes); // back to the page, written or not
      } else if (u.kind === "bufferFree") {
        const handle = this.handles.take(u.buffer);
        if (handle !== 0) buffers.free(handle);
      }
    }
  }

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
