/**
 * @internal The page's end of the skin palettes of a World drawn in a worker (CM3 task W12b, for D14; `protocol.ts`'
 * upload `palette`; the worker's end is `workerPalettes.ts`). The page host's `Palettes` lays palettes out and copies the
 * skeletons' joints into the page module's own arena, exactly as into a core's (`render-page`'s `palettes.rs`); this
 * copies the arena's laid out joints out of it for the frame being sent, in one upload.
 *
 * **When:** a frame in which a joint was written since the last one sent (`Palettes.copiedBytes` moved), and the first
 * after the worker's core may lack them ({@link PagePalettes.again}: a frame it missed, another device, another worker).
 * A World whose skeletons rest sends none. A frame that is not sent leaves its joints for the next that is, which
 * carries them as they are then.
 *
 * **A steady frame allocates nothing:** the bytes come back in a `framed`'s `spares` with the buffers' writes
 * (`pageBuffers.ts`), in blocks of {@link BLOCK_JOINTS} joints so a layout that grows by a few asks for the same length.
 */
import type { CoreHost } from "../CoreHost";
import { PALETTE_JOINT_FLOATS } from "../Palettes";
import type { PageBuffers } from "./pageBuffers";
import type { PageUploads } from "./pageUploads";

/** Joints an upload's room is a multiple of (6 KiB). */
const BLOCK_JOINTS = 128;
const BYTES_PER_JOINT = PALETTE_JOINT_FLOATS * 4;

/** See the file's header. One a page module's host. */
export class PagePalettes {
  /** `Palettes.copiedBytes` when the joints were last sent; -1: the worker may lack them whatever it says. */
  private seen = -1;
  /** The arena's laid out joints, as a view of the module's memory: made again when it moves or its length changes. */
  private arena = new Uint8Array(0);

  constructor(
    private readonly host: CoreHost,
    private readonly buffers: PageBuffers,
  ) {}

  /** The worker's core may lack the joints sent it. */
  again(): void {
    this.seen = -1;
  }

  /** For the frame being sent: the joints into `outbox`, when there is anything new in them (the file's header). */
  send(outbox: PageUploads): void {
    const palettes = this.host.palettes, copied = palettes.copiedBytes, joints = palettes.joints;
    if (joints === 0 || copied === this.seen) return;
    const memory = this.host.memory;
    memory.sync();
    const at = memory.call.skin_palette_ptr() >>> 0;
    if (at === 0) return; // (no frame has begun with a palette yet)
    this.seen = copied;
    const length = joints * BYTES_PER_JOINT, heap = memory.u32.buffer;
    if (this.arena.buffer !== heap || this.arena.byteOffset !== at || this.arena.length !== length) this.arena = new Uint8Array(heap as ArrayBuffer, at, length);
    const bytes = this.buffers.filled(this.arena, Math.ceil(joints / BLOCK_JOINTS) * BLOCK_JOINTS * BYTES_PER_JOINT);
    outbox.palette(joints, bytes);
  }
}
