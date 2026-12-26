/**
 * @internal The worker's end of a frame's uploads (task W11; `protocol.ts`' `Upload`): the mesh bytes and texture levels
 * the page's row writers handed the page-side module, handed here to the worker's core, and the page's texture handles
 * in the material rows mapped to the core's own.
 *
 * **Meshes** keep their handle: the packet writes the page's mesh rows by the page's handles, so `mesh_alloc` and
 * `mesh_commit` take the handle the page sent. The core keys its geometry by the handle (`render-core`'s
 * `passes/geometry.rs`), so the bytes may come before or after the row; they come with the frame whose rows first name
 * them, before its packet is applied. A mesh of several streams (ruling R108) is the same upload with its stream bits in
 * `layout`'s high 16 bits, handed over as it came (`protocol.ts`). A mesh's geometry the page freed (`meshFree`) is
 * freed here through `mesh_free` on a build that has it (task D24's); on one without, its buffers go when its row's
 * next mesh is committed, as on the page's own surface.
 *
 * **Textures are mapped.** The page's texture handles are the page module's (`render-page`'s `textures.rs`); the
 * worker's core hands out its own. A level of a page texture the worker has no texture for makes one (`texture_alloc`
 * with the shape the upload carries), whose handle the map keeps; a free frees it. The page's handles reach the core in
 * the material rows' four texture columns, written by the packet: after each packet is applied (inside the frame's write
 * window) {@link WorkerAssets.mapRows} keeps the page's handle of each row the packet wrote, and writes the core's in its
 * place (0, the fallback, for one with no texture here yet). When the map moves (a texture made or freed), every row that
 * names a page handle is written again and marked written, so the core reads it this frame. A frame whose packet wrote
 * no material row and whose map did not move reads the material log's count and nothing more.
 *
 * **Why mapped, not the same:** a worker started again has a new core with no texture, and the page keeps its handles;
 * a texture the worker's core refuses (larger than its device takes) would put two allocators out of step for good.
 *
 * **A replaced device** keeps the map: the core keeps every handle across an attach (the fallback is bound until the
 * level is written again, `render-core`'s `gpu/textures.rs`), and the page sends every level again
 * (`CoreHost.deviceReplacedElsewhere`). A new worker starts with a new map.
 */
import { MATERIAL } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { Upload } from "./protocol";

/** `MeshWriter`'s one group of tables 2 to 5: a written row travels whole. */
const ALL = 0x1;

/** The texture table's calls (`render-wasm/src/exports/textures.rs`), read as a partial record of the host's calls. */
interface TextureCalls {
  texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
  texture_stage(length: number): number;
  texture_write(texture: number, mip: number, ptr: number, length: number): number;
  texture_free(texture: number): number;
}

/** `mesh_free` (task D24's, on a build that has it), read as a partial record of the host's calls. */
interface MeshFreeCall {
  mesh_free(mesh: number): number;
}

/** See the file's header. One a worker's core. */
export class WorkerAssets {
  /** The page's texture handle → the core's. */
  private readonly textures = new Map<number, number>();
  /** By material row, its four texture columns as the page wrote them (`baseColor`, `normal`, `metalRough`, `emissive`). */
  private pageIds = new Uint32Array(0);
  /** The map moved since the rows were last mapped. */
  private moved = false;
  private refusedSaid = false;
  /** The material table's four texture columns as last listed. */
  private columns: Uint32Array[] = [];

  /**
   * Hands the core a frame's uploads, in order (before `frame_begin`: each is a call on the may-grow list). Counts in
   * `meshes` and `textures` what the core took, for the caller's diagnostics.
   */
  apply(host: CoreHost, uploads: readonly Upload[]): void {
    const calls = host.memory.call as unknown as Partial<TextureCalls>;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "mesh") this.mesh(host, u);
      else if (u.kind === "meshFree") (host.memory.call as unknown as Partial<MeshFreeCall>).mesh_free?.(u.mesh);
      else if (u.kind === "texture") this.texture(host, calls, u);
      else if (u.kind === "textureFree") this.free(calls, u.texture);
      // the buffers' and readbacks' kinds are `workerBuffers.ts`'s
    }
  }

  /** One mesh's bytes into the core's room for them, committed. */
  private mesh(host: CoreHost, u: Extract<Upload, { kind: "mesh" }>): void {
    const at = host.meshAlloc(u.mesh, u.vertexBytes, u.indexBytes, u.layout);
    if (at === 0) return; // refused: the core counts it
    const length = Math.min(u.bytes.byteLength, Math.ceil(u.vertexBytes / 4) * 4 + u.indexBytes);
    new Uint8Array(host.buffer(), at, length).set(new Uint8Array(u.bytes, 0, length));
    host.meshCommit(u.mesh);
  }

  /** One level of a page texture, into the core's texture for it (made first when there is none). */
  private texture(host: CoreHost, calls: Partial<TextureCalls>, u: Extract<Upload, { kind: "texture" }>): void {
    if (!calls.texture_alloc || !calls.texture_stage || !calls.texture_write) return;
    let handle = this.textures.get(u.texture) ?? 0;
    if (handle === 0) {
      handle = calls.texture_alloc(u.width, u.height, 1, u.format, u.mips) >>> 0;
      if (handle === 0) {
        if (!this.refusedSaid) {
          this.refusedSaid = true;
          console.warn(`[myco] the core frame's worker could not make a ${u.width} × ${u.height} texture: it draws as the fallback. Said once.`);
        }
        return;
      }
      this.textures.set(u.texture, handle);
      this.moved = true;
    }
    const length = u.bytes.byteLength;
    const at = calls.texture_stage(length) >>> 0;
    if (at === 0) return;
    new Uint8Array(host.buffer(), at, length).set(new Uint8Array(u.bytes));
    calls.texture_write(handle, u.mip, at, length);
  }

  private free(calls: Partial<TextureCalls>, page: number): void {
    const handle = this.textures.get(page);
    if (handle === undefined) return;
    this.textures.delete(page);
    calls.texture_free?.(handle);
    this.moved = true;
  }

  /**
   * After the packet is applied, inside the frame's write window: the material rows it wrote (`whole`: every row, a
   * full resync or a table sent whole) keep the page's texture handles and get the core's; then, if the map moved, every
   * row naming a page handle is written again and marked written (the file's header).
   */
  mapRows(host: CoreHost, whole: boolean): void {
    const memory = host.memory;
    memory.sync();
    const t = memory.views(MATERIAL);
    // the four columns, listed again only when the views were made again (a steady frame makes no list)
    let columns = this.columns;
    if (columns.length === 0 || columns[0] !== t.baseColorTexture || columns[1] !== t.normalTexture || columns[2] !== t.metalRoughTexture || columns[3] !== t.emissiveTexture) {
      columns = this.columns = [t.baseColorTexture, t.normalTexture, t.metalRoughTexture, t.emissiveTexture];
    }
    const rows = columns[0].length;
    if (rows === 0) return;
    if (this.pageIds.length < rows * 4) {
      const grown = new Uint32Array(rows * 4);
      grown.set(this.pageIds);
      this.pageIds = grown;
    }
    const ids = this.pageIds, map = this.textures;
    const log = memory.log(MATERIAL.id), logRows = memory.logRows;
    const count = log.length ? log[0]! : 0;
    const all = whole || count > logRows;
    const written = all ? rows - 1 : count;
    for (let i = 0; i < written; i++) {
      const row = all ? i + 1 : log[1 + i]!;
      if (row >= rows) continue;
      for (let k = 0; k < 4; k++) {
        const page = columns[k]![row]!;
        ids[row * 4 + k] = page;
        columns[k]![row] = page === 0 ? 0 : (map.get(page) ?? 0);
      }
    }
    if (!this.moved) return;
    this.moved = false;
    for (let row = 1; row < rows; row++) {
      let changed = false;
      for (let k = 0; k < 4; k++) {
        const page = ids[row * 4 + k]!;
        if (page === 0) continue;
        const handle = map.get(page) ?? 0;
        if (columns[k]![row] !== handle) {
          columns[k]![row] = handle;
          changed = true;
        }
      }
      if (!changed) continue;
      const was = t.dirty[row]!;
      t.dirty[row] = was | ALL;
      if (was === 0 && log.length) {
        const n = log[0]!;
        if (n < logRows) log[1 + n] = row;
        log[0] = n + 1;
      }
    }
  }
}
