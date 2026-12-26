/**
 * @internal The worker's end of a frame's buffers and readbacks (CM3, seam S0b; `protocol.ts`' `Upload` kinds
 * `buffer`, `bufferFree` and `readback`, and `WorkerReadback`): the page names a buffer by a number of its own, the
 * worker's core has a handle of its own for it (`HostBuffers.ts`), and each readback the core answers goes back to
 * the page in a buffer of its own with the next `framed`.
 *
 * **In a frame:** {@link WorkerBuffers.apply} before the packet (buffers made, written and freed, in the uploads'
 * order), {@link WorkerBuffers.after} once the frame was drawn: the answered readbacks are drained, then the frame's
 * `readback` uploads are asked for, so each reads what the frame's passes wrote and is stamped with the frame's
 * number.
 *
 * **Mapped, not the same,** as the textures are (`workerAssets.ts`): a worker started again has a core with no
 * buffer, and the page keeps its numbers. **A replaced device** ends every buffer of the core's (`HostBuffers.ts`):
 * the map is dropped when the host's attach count moves, and a `buffer` upload for a number with no buffer makes one
 * (the page sends its buffers again, as its meshes: `CoreHost.deviceReplacedElsewhere`).
 *
 * **Memory.** A frame with no buffer upload and no answer allocates nothing here. An answered readback costs its
 * bytes' copy out of the module (an `ArrayBuffer`, transferred to the page) and one record.
 */
import type { CoreHost } from "../CoreHost";
import { HostBuffers, type ReadbackSink } from "../HostBuffers";
import type { Upload, WorkerReadback } from "./protocol";

/** See the file's header. One a worker's core. */
export class WorkerBuffers {
  /** The page's buffer number → the core's handle. */
  private readonly handles = new Map<number, number>();
  private buffers: HostBuffers | null = null;
  private host: CoreHost | null = null;
  /** The host's attach count the map is of. */
  private attaches = -1;
  /** The readbacks drained by the last {@link after}; null: none. */
  private answered: WorkerReadback[] | null = null;
  private readonly sink: ReadbackSink = (channel, frame, heap, at, length) => {
    // A buffer of its own: the page gets it by transfer, and the module's memory stays the module's.
    (this.answered ??= []).push({ channel, frame, bytes: heap.slice(at, at + length).buffer as ArrayBuffer });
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

  /** The frame's buffers, before its packet: made (once a number), written, freed, in the uploads' order. */
  apply(host: CoreHost, uploads: readonly Upload[]): void {
    let buffers: HostBuffers | null = null;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "buffer") {
        buffers ??= this.of(host);
        let handle = this.handles.get(u.buffer) ?? 0;
        if (handle === 0) {
          handle = buffers.alloc(u.size, u.usage);
          if (handle === 0) continue; // refused: its writes and readbacks answer nothing
          this.handles.set(u.buffer, handle);
        }
        if (u.bytes) buffers.write(handle, u.offset, new Uint8Array(u.bytes));
      } else if (u.kind === "bufferFree") {
        buffers ??= this.of(host);
        const handle = this.handles.get(u.buffer);
        if (handle === undefined) continue;
        this.handles.delete(u.buffer);
        buffers.free(handle);
      }
    }
  }

  /**
   * After the frame's draw: the readbacks the core answered since the last call, for the frame's `framed` (null:
   * none; the list is the caller's), then the frame's `readback` uploads asked for. One that names no buffer, or that
   * the core refuses (16 on their way), is not asked again: the page asks in a later frame.
   */
  after(host: CoreHost, uploads: readonly Upload[] | null): readonly WorkerReadback[] | null {
    const buffers = this.of(host);
    this.answered = null;
    buffers.drain(this.sink);
    if (uploads) {
      for (let i = 0; i < uploads.length; i++) {
        const u = uploads[i]!;
        if (u.kind !== "readback") continue;
        const handle = this.handles.get(u.buffer);
        if (handle !== undefined) buffers.request(handle, u.offset, u.size, u.channel);
      }
    }
    return this.answered;
  }
}
