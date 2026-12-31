/**
 * @internal The page's outbox for the worker's core (tasks W11 and W12a; `protocol.ts`' `Upload`): what the page's row
 * writers hand the page-side module on a World drawn in a worker (mesh bytes through `CoreHost.meshAlloc` and
 * `meshCommit`, `worldRows.ts`; a mesh's geometry freed; texture levels through the `texture_*` calls,
 * `materialTextures.ts`), which the module takes and keeps no copy of, and what the page's host code asks of the
 * worker's buffers (`pageBuffers.ts`: buffers made, written and freed, readbacks asked, and the readbacks' buffers handed
 * back) and of the calls only a core has (`pageCalls.ts`: registrations, host passes, clusters, occluders). The
 * module's memory hands each byte upload to this outbox as the caller's bytes copied into a buffer of their own
 * (`CoreMemory.tap`); the outbox holds them, in the order they were made, until the next frame that is sent, which
 * carries them with its packet ({@link PageUploads.take}) and transfers their buffers: the page keeps nothing. What it
 * takes and frees of a mesh or a texture it tells `pageMeshes.ts` and `pageTextures.ts`, which await the worker's answer.
 *
 * **Once each.** A mesh committed again before the frame that carries it was sent goes once, with its last bytes; a
 * mesh freed before then sends only its free; a texture's level written again likewise (a level is of one layer:
 * each layer of a 2D array sends its own, CM3's seam S0i). A texture freed before its levels were sent sends none of
 * them, and its free. Buffers keep their order whole (made, written, read back, freed:
 * the worker applies them in that order).
 *
 * **Bounded?** No: as on the page's own surface, where a World's first frame hands the core every mesh's bytes in its
 * `write` (`worldRows.ts`), the first frame sent carries every upload made before it. Each is one copy out of the
 * module (a `memcpy`) and a transfer (no copy), beside the vertices the row writer builds on either path.
 *
 * **Sent again**: never by the outbox itself. After a device replaced in the worker, or a worker started again, the page
 * host's `CoreHost.deviceReplacedElsewhere` moves `deviceAttaches`, and the writers hand their bytes over again, as on
 * the page path after a replaced device (`WorkerSurface.ts`). After the page module itself died, the outbox of the next
 * one begins by freeing what this one left in the worker ({@link PageUploads.succeed}).
 *
 * **A steady frame allocates nothing here:** a frame with nothing to carry costs nothing, and one that carries only the
 * steady traffic (a buffer written, a readback asked, a readback's buffer handed back, the skin palettes, each frame)
 * reuses its records and its lists (`reuse.ts`: a list is filled again {@link RING} frames sent after it was posted).
 */
import type { UploadTap } from "../CoreMemory";
import type { PageMeshes } from "./pageMeshes";
import type { PageTextures } from "./pageTextures";
import type { Upload } from "./protocol";
import { RING, ReusedList } from "./reuse";

/** What a texture is, as the page module was asked for it: what the worker's core makes one with. */
interface TextureShape {
  readonly width: number;
  readonly height: number;
  /** 1: a plain texture; more: a 2D array of that many layers (CM3's seam S0i). */
  readonly layers: number;
  readonly format: number;
  readonly mips: number;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type BufferUpload = Mutable<Extract<Upload, { kind: "buffer" }>>;
type BufferFreeUpload = Mutable<Extract<Upload, { kind: "bufferFree" }>>;
type ReadbackUpload = Mutable<Extract<Upload, { kind: "readback" }>>;
type PaletteUpload = Mutable<Extract<Upload, { kind: "palette" }>>;
const EMPTY = new ArrayBuffer(0);

/** One frame's worth of the outbox: its uploads, every buffer to transfer with them, and the spares among those. */
interface Slot {
  readonly uploads: ReusedList<Upload>;
  readonly transfer: ReusedList<ArrayBuffer>;
  readonly spares: ReusedList<ArrayBuffer>;
}

/** What {@link PageUploads.take} hands over: lists to post with the frame (null: none of that kind). */
export interface TakenUploads {
  /** The uploads, in the order they were made. */
  uploads: readonly Upload[] | null;
  /** Every buffer the frame's message transfers for them: the uploads' bytes and the spares. */
  transfer: readonly ArrayBuffer[] | null;
  /** The readbacks' buffers the page is done with, for the worker to answer into again (`protocol.ts`' `spares`). */
  spares: readonly ArrayBuffer[] | null;
}

/** The buffer of bytes `u` carries, if it carries one. */
function carried(u: Upload): ArrayBuffer | null {
  return "bytes" in u ? u.bytes : "record" in u ? u.record : null;
}

/** See the file's header. One a page half. */
export class PageUploads implements UploadTap {
  private readonly ring: Slot[] = Array.from({ length: RING }, () => ({ uploads: new ReusedList<Upload>(), transfer: new ReusedList<ArrayBuffer>(), spares: new ReusedList<ArrayBuffer>() }));
  /** The slot being filled. */
  private filling = 0;
  private readonly shapes = new Map<number, TextureShape>();
  /** The mesh rows whose bytes, and the buffers whose making, went through here and were not freed since. */
  private readonly meshes = new Set<number>();
  private readonly buffers = new Set<number>();
  /** The records of the steady kinds, kept to be filled again. */
  private readonly freeBuffers = new ReusedList<BufferUpload>();
  private readonly freeFrees = new ReusedList<BufferFreeUpload>();
  private readonly freeReadbacks = new ReusedList<ReadbackUpload>();
  private readonly freePalettes = new ReusedList<PaletteUpload>();
  /** What {@link take} returns: one object, filled again. */
  private readonly taken: TakenUploads = { uploads: null, transfer: null, spares: null };

  /**
   * What the page half knows of the meshes and the textures the worker took (`pageMeshes.ts`, `pageTextures.ts`): told
   * of each handed over and freed here.
   */
  constructor(
    private readonly told: PageMeshes,
    private readonly toldTextures: PageTextures,
  ) {}

  private get slot(): Slot {
    return this.ring[this.filling]!;
  }

  meshCommitted(mesh: number, layout: number, vertexBytes: number, indexBytes: number, bytes: ArrayBuffer): void {
    this.dropMesh(mesh);
    this.meshes.add(mesh);
    this.told.committed(mesh);
    this.add({ kind: "mesh", mesh, layout, vertexBytes, indexBytes, bytes }, bytes);
  }

  /**
   * This outbox takes the place of `before`, whose page module died (task FX17; `pageFrame.ts`): the module after it
   * hands out the same handles and numbers from the first again, and the worker still maps them to what they named. So
   * the first uploads here free, in the worker, whatever `before` may have left in it: what it sent and did not free,
   * and what it freed and had not sent yet. A free of what the worker does not hold does nothing. A World's end not
   * sent yet is told by this one.
   */
  succeed(before: PageUploads): void {
    const meshes = new Set(before.meshes), textures = new Set(before.shapes.keys()), buffers = new Set(before.buffers);
    const unsent = before.slot.uploads;
    for (let i = 0; i < unsent.length; i++) {
      const u = unsent.at(i);
      if (u.kind === "meshFree") meshes.add(u.mesh);
      else if (u.kind === "textureFree") textures.add(u.texture);
      else if (u.kind === "bufferFree") buffers.add(u.buffer);
      else if (u.kind === "worldGone") this.worldGone();
      // (what the worker holds of these kinds, `pageCalls.ts` frees; what they registered, it keeps)
      else if (u.kind === "hostPassFree" || u.kind === "clusterRecordsFree" || u.kind === "occluderFree") this.add(u, null);
      else if (u.kind === "shader" || u.kind === "plugin" || u.kind === "shaderFeature") this.add(u, carried(u));
    }
    for (const mesh of meshes) this.meshFreed(mesh);
    for (const texture of textures) this.textureFreed(texture);
    for (const buffer of buffers) this.bufferFree(buffer);
  }

  /** Mesh row `mesh`'s geometry was freed (`mesh_free`): its bytes not sent yet are not sent, and the worker frees its own. */
  meshFreed(mesh: number): void {
    this.dropMesh(mesh);
    this.withdraw((u) => u.kind === "meshField" && u.mesh === mesh);
    this.meshes.delete(mesh);
    this.told.freed(mesh);
    this.slot.uploads.push({ kind: "meshFree", mesh });
  }

  textureAllocated(texture: number, width: number, height: number, format: number, mips: number, layers: number): void {
    this.shapes.set(texture, { width, height, layers, format, mips });
  }

  /** A level of one layer: the same level of the same layer not sent yet is not sent; another layer's is its own upload. */
  textureWritten(texture: number, mip: number, bytes: ArrayBuffer, layer: number): void {
    const shape = this.shapes.get(texture);
    if (!shape) return; // not a texture this outbox saw made: the module refuses such a write
    this.withdraw((u) => u.kind === "texture" && u.texture === texture && u.mip === mip && u.layer === layer);
    this.toldTextures.committed(texture);
    this.add({ kind: "texture", texture, width: shape.width, height: shape.height, layers: shape.layers, format: shape.format, mips: shape.mips, mip, layer, bytes }, bytes);
  }

  textureFreed(texture: number): void {
    this.shapes.delete(texture);
    this.withdraw((u) => u.kind === "texture" && u.texture === texture);
    this.toldTextures.freed(texture);
    this.slot.uploads.push({ kind: "textureFree", texture });
  }

  /** The page's buffer `buffer` (`size` bytes, `usage`): made in the worker, then `bytes` written at `offset` (null: only made). */
  buffer(buffer: number, size: number, usage: number, offset: number, bytes: ArrayBuffer | null): void {
    const u = this.freeBuffers.length > 0 ? this.freeBuffers.pop() : ({ kind: "buffer" } as BufferUpload);
    u.buffer = buffer;
    u.size = size;
    u.usage = usage;
    u.offset = offset;
    u.bytes = bytes;
    this.buffers.add(buffer);
    const slot = this.slot;
    slot.uploads.push(u);
    if (bytes) slot.transfer.push(bytes);
  }

  /** The page freed its buffer `buffer`. */
  bufferFree(buffer: number): void {
    const u = this.freeFrees.length > 0 ? this.freeFrees.pop() : ({ kind: "bufferFree" } as BufferFreeUpload);
    u.buffer = buffer;
    this.buffers.delete(buffer);
    this.slot.uploads.push(u);
  }

  /** `size` bytes of buffer `buffer` from `offset`, asked for after the frame that carries this, under `channel`. */
  readback(buffer: number, offset: number, size: number, channel: number): void {
    const u = this.freeReadbacks.length > 0 ? this.freeReadbacks.pop() : ({ kind: "readback" } as ReadbackUpload);
    u.buffer = buffer;
    u.offset = offset;
    u.size = size;
    u.channel = channel;
    this.slot.uploads.push(u);
  }

  /** The skin palettes' first `joints` joints, at the start of `bytes`, for the frame being sent (`pagePalettes.ts`). */
  palette(joints: number, bytes: ArrayBuffer): void {
    const u = this.freePalettes.length > 0 ? this.freePalettes.pop() : ({ kind: "palette" } as PaletteUpload);
    u.joints = joints;
    u.bytes = bytes;
    this.add(u, bytes);
  }

  /** Every buffer number so far is dead (`pageBuffers.ts`): what was asked of them and is not sent yet is not sent. */
  buffersGone(): void {
    this.buffers.clear();
    const slot = this.slot;
    slot.uploads.filter(
      (u) => u.kind !== "buffer" && u.kind !== "readback",
      (u) => {
        if (u.kind === "readback") this.freeReadbacks.push(u as ReadbackUpload);
        if (u.kind !== "buffer") return;
        const bytes = u.bytes;
        if (bytes) slot.transfer.filter((b) => b !== bytes);
        (u as BufferUpload).bytes = null;
        this.freeBuffers.push(u as BufferUpload);
      },
    );
  }

  /** The page let its World go: the worker's core says again, for the next one, what it says once a World (V7). */
  worldGone(): void {
    this.slot.uploads.push({ kind: "worldGone" });
  }

  /** A readback's buffer the page's reader is done with: back to the worker with the next frame sent. */
  spare(bytes: ArrayBuffer): void {
    if (bytes.byteLength === 0) return;
    const slot = this.slot;
    slot.spares.push(bytes);
    slot.transfer.push(bytes);
  }

  /**
   * What was made since the last call, to post with the frame being sent (its lists, null where empty), or null when
   * there is nothing at all. The lists are the caller's to post now; the outbox fills them again {@link RING} calls later.
   */
  take(): TakenUploads | null {
    const slot = this.slot;
    if (slot.uploads.length === 0 && slot.spares.length === 0) return null;
    const taken = this.taken;
    taken.uploads = slot.uploads.posted();
    taken.transfer = slot.transfer.posted();
    taken.spares = slot.spares.posted();
    this.filling = (this.filling + 1) % RING;
    this.recycle(this.slot);
    return taken;
  }

  /** Everything held is dropped (the page half is let go). */
  clear(): void {
    for (const slot of this.ring) this.recycle(slot);
    this.shapes.clear();
    this.meshes.clear();
    this.buffers.clear();
  }

  /** A slot posted {@link RING} frames ago, emptied for filling again: its steady records go back to be reused. */
  private recycle(slot: Slot): void {
    const uploads = slot.uploads;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads.at(i);
      if (u.kind === "buffer") {
        (u as BufferUpload).bytes = null;
        this.freeBuffers.push(u as BufferUpload);
      } else if (u.kind === "bufferFree") this.freeFrees.push(u as BufferFreeUpload);
      else if (u.kind === "readback") this.freeReadbacks.push(u as ReadbackUpload);
      else if (u.kind === "palette") {
        (u as PaletteUpload).bytes = EMPTY;
        this.freePalettes.push(u as PaletteUpload);
      }
    }
    uploads.clear();
    slot.transfer.clear();
    slot.spares.clear();
  }

  /** One more upload after those held, with the buffer of bytes it carries (null: none), which is transferred. */
  add(upload: Upload, bytes: ArrayBuffer | null): void {
    const slot = this.slot;
    slot.uploads.push(upload);
    if (bytes) slot.transfer.push(bytes);
  }

  /** Takes out the uploads held that `which` names (freed, or a later one replaces them), with the buffers they carry. */
  withdraw(which: (u: Upload) => boolean): void {
    const slot = this.slot;
    slot.uploads.filter(
      (u) => !which(u),
      (u) => {
        const bytes = carried(u);
        if (bytes) slot.transfer.filter((b) => b !== bytes);
      },
    );
  }

  /** The bytes the uploads of `kind` held carry. */
  bytesOf(kind: Upload["kind"]): number {
    const uploads = this.slot.uploads;
    let bytes = 0;
    for (let i = 0; i < uploads.length; i++) if (uploads.at(i).kind === kind) bytes += carried(uploads.at(i))?.byteLength ?? 0;
    return bytes;
  }

  private dropMesh(mesh: number): void {
    this.withdraw((u) => u.kind === "mesh" && u.mesh === mesh);
  }
}
