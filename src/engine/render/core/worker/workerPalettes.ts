/**
 * @internal The worker's end of the skin palettes (CM3 task W12b, for D14; `protocol.ts`' upload `palette`; the page's end
 * is `pagePalettes.ts`): the joints copied into the core's own arena, at the places the page laid them out at, which the
 * skin instances' rows (table 21) and the drawables' name. After the frame's `frame_begin`, which sized the arena by the
 * page's `Capacities.palette_joints`, and before its `plan`, which publishes it, as `Palettes.flush` does on the page.
 *
 * Joint 0 is each arena's own header and is not copied; joints past the ones this arena holds are not either (the arena
 * never shrinks, so there are none unless a frame's capacities say fewer than its upload). A frame that carries no
 * palette leaves the arena as it was, which is what the page means by it. A steady frame allocates nothing: one view a
 * buffer, kept while the buffer lives.
 */
import type { CoreHost } from "../CoreHost";
import { PALETTE_HEADER_JOINTS, PALETTE_JOINT_FLOATS } from "../Palettes";
import type { Upload } from "./protocol";

const BYTES_PER_JOINT = PALETTE_JOINT_FLOATS * 4;
const FIRST = PALETTE_HEADER_JOINTS * BYTES_PER_JOINT;

/** See the file's header. One a worker's core. */
export class WorkerPalettes {
  /** A view of the joints of each buffer after the header, while the buffer lives. */
  private readonly views = new WeakMap<ArrayBuffer, Uint8Array>();
  private heap = new Uint8Array(0);

  /** @param done takes each upload's buffer once it is read, to be handed back to the page (`workerBuffers.ts`) */
  constructor(private readonly done: (bytes: ArrayBuffer) => void) {}

  apply(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind !== "palette") continue;
      this.copy(host, u.joints, u.bytes);
      this.done(u.bytes);
    }
  }

  private copy(host: CoreHost, joints: number, bytes: ArrayBuffer): void {
    const memory = host.memory;
    memory.sync();
    const at = memory.call.skin_palette_ptr() >>> 0;
    if (at === 0) return;
    const words = memory.u32, held = words[at >>> 2]!;
    const length = Math.min(joints, held) * BYTES_PER_JOINT - FIRST;
    if (length <= 0) return;
    if (this.heap.buffer !== words.buffer) this.heap = new Uint8Array(words.buffer as ArrayBuffer);
    let from = this.views.get(bytes);
    if (!from || from.length !== length) this.views.set(bytes, (from = new Uint8Array(bytes, FIRST, length)));
    this.heap.set(from, at + FIRST);
  }
}
