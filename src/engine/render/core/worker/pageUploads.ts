/**
 * @internal The page's outbox of bytes for the worker's core (task W11; `protocol.ts`' `Upload`): what the page's row
 * writers hand the page-side module on a World drawn in a worker (mesh bytes through `CoreHost.meshAlloc` and
 * `meshCommit`, `worldRows.ts`; texture levels through the `texture_*` calls, `materialTextures.ts`), which the module
 * takes and keeps no copy of. The module's memory hands each to this outbox as the caller's bytes copied into a buffer
 * of their own (`CoreMemory.tap`); the outbox holds them, in the order they were made, until the next frame that is
 * sent, which carries them with its packet (`take`) and transfers their buffers: the page keeps nothing.
 *
 * **Once each.** A mesh committed again before the frame that carries it was sent goes once, with its last bytes; a
 * texture's level written again likewise. A texture freed before its levels were sent sends none of them, and its free.
 *
 * **Bounded?** No: as on the page's own surface, where a World's first frame hands the core every mesh's bytes in its
 * `write` (`worldRows.ts`), the first frame sent carries every upload made before it. Each is one copy out of the
 * module (a `memcpy`) and a transfer (no copy), beside the vertices the row writer builds on either path.
 *
 * **Sent again**: never by the outbox itself. After a device replaced in the worker, or a worker started again, the page
 * host's `CoreHost.deviceReplacedElsewhere` moves `deviceAttaches`, and the writers hand their bytes over again, as on
 * the page path after a replaced device (`WorkerSurface.ts`).
 *
 * A frame with nothing to carry allocates nothing here.
 */
import type { UploadTap } from "../CoreMemory";
import type { Upload } from "./protocol";

/** What a texture is, as the page module was asked for it: what the worker's core makes one with. */
interface TextureShape {
  readonly width: number;
  readonly height: number;
  readonly format: number;
  readonly mips: number;
}

/** See the file's header. One a page half. */
export class PageUploads implements UploadTap {
  private uploads: Upload[] = [];
  private transfer: ArrayBuffer[] = [];
  private readonly shapes = new Map<number, TextureShape>();
  /** What {@link take} returns: the outbox's lists, handed over (the outbox starts new ones). */
  private readonly taken: { uploads: readonly Upload[]; transfer: ArrayBuffer[] } = { uploads: [], transfer: [] };

  meshCommitted(mesh: number, layout: number, vertexBytes: number, indexBytes: number, bytes: ArrayBuffer): void {
    this.drop((u) => u.kind === "mesh" && u.mesh === mesh);
    this.push({ kind: "mesh", mesh, layout, vertexBytes, indexBytes, bytes });
  }

  textureAllocated(texture: number, width: number, height: number, format: number, mips: number): void {
    this.shapes.set(texture, { width, height, format, mips });
  }

  textureWritten(texture: number, mip: number, bytes: ArrayBuffer): void {
    const shape = this.shapes.get(texture);
    if (!shape) return; // not a texture this outbox saw made: the module refuses such a write
    this.drop((u) => u.kind === "texture" && u.texture === texture && u.mip === mip);
    this.push({ kind: "texture", texture, width: shape.width, height: shape.height, format: shape.format, mips: shape.mips, mip, bytes });
  }

  textureFreed(texture: number): void {
    this.shapes.delete(texture);
    this.drop((u) => u.kind === "texture" && u.texture === texture);
    this.uploads.push({ kind: "textureFree", texture });
  }

  /**
   * The uploads made since the last call, in order, and their buffers to transfer; null when there are none. The lists
   * are handed over: post them before the next call.
   */
  take(): { readonly uploads: readonly Upload[]; readonly transfer: ArrayBuffer[] } | null {
    if (this.uploads.length === 0) return null;
    const taken = this.taken;
    taken.uploads = this.uploads;
    taken.transfer = this.transfer;
    this.uploads = [];
    this.transfer = [];
    return taken;
  }

  /** Everything held is dropped (the page half is let go). */
  clear(): void {
    this.uploads = [];
    this.transfer = [];
    this.shapes.clear();
  }

  private push(upload: Extract<Upload, { bytes: ArrayBuffer }>): void {
    this.uploads.push(upload);
    this.transfer.push(upload.bytes);
  }

  /** Takes out the uploads held that `which` names (a later one replaces them), with their buffers. */
  private drop(which: (u: Upload) => boolean): void {
    const uploads = this.uploads;
    let kept = 0;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (!which(u)) uploads[kept++] = u;
      else if (u.kind === "mesh" || u.kind === "texture") this.transfer.splice(this.transfer.indexOf(u.bytes), 1);
    }
    uploads.length = kept;
  }
}
