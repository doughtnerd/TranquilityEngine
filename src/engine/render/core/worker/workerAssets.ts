/**
 * @internal The worker's end of a frame's uploads (task W11; `protocol.ts`' `Upload`): the mesh bytes and texture levels
 * the page's row writers handed the page-side module, handed here to the worker's core, and the page's texture handles
 * and buffer numbers in the rows mapped to the core's own.
 *
 * **Meshes** keep their handle: the packet writes the page's mesh rows by the page's handles, so `mesh_alloc` and
 * `mesh_commit` take the handle the page sent. The core keys its geometry by the handle (`render-core`'s
 * `passes/geometry.rs`), so the bytes may come before or after the row; they come with the frame whose rows first name
 * them, before its packet is applied. A mesh of several streams (ruling R108) is the same upload with its stream bits in
 * `layout`'s high 16 bits, handed over as it came (`protocol.ts`). A mesh's geometry the page freed (`meshFree`) is
 * freed here through `mesh_free` on a build that has it (task D24's); on one without, its buffers go when its row's
 * next mesh is committed, as on the page's own surface. **A mesh the core refuses** (tasks FX25 and FX28; `layouts.md`,
 * "A mesh the device refuses") is named in every `framed` until it is taken, freed or handed over anew ({@link
 * WorkerAssets.refusedMeshes}), so the page does not count it as sent. What is kept of it is by the core's answer:
 * - **no room for its bytes in the core** (`mesh_alloc`): the upload, whole, since nobody else has it; tried again each
 *   frame, after the frame's frees;
 * - **no room for its buffers on the device** (`mesh_commit`, refused for now): its handle; the core keeps the bytes, and
 *   the commit is tried again each frame;
 * - **a mesh the device can never hold** (`mesh_commit`, refused for good: past its `maxBufferSize`): its handle alone,
 *   and no try: the core let the bytes go. The page hands every mesh over again for another device, that one too.
 *
 * **Textures are mapped.** The page's texture handles are the page module's (`render-page`'s `textures.rs`); the
 * worker's core hands out its own. A level of a page texture the worker has no texture for makes one (`texture_alloc`
 * with the shape the upload carries: its size, its layer count, its format and mips), whose handle the map keeps; a
 * free frees it. A level names its layer (protocol 12, CM3's seam S0i): 0 of a plain texture, any of a 2D array's.
 *
 * **The rows are mapped** ({@link WorkerAssets.mapRows}, `workerHandles.ts`): the page's handles reach the core in the
 * rows the packet writes, a texture's here and a host buffer's in `workerBuffers.ts`' map. Every column that names
 * either, of the tables a page writes today:
 *
 * | Table | Textures | Host buffers |
 * |---|---|---|
 * | Material (5) | `base_color_texture`, `normal_texture`, `metal_rough_texture`, `emissive_texture`, `textures` (8) | `values`' first word |
 * | CrowdArchetype (26) | | `clips` |
 * | Lightmap (31) | `light`, `direction` | |
 *
 * After each packet is applied (inside the frame's write window) the page's handle of each row the packet wrote is kept,
 * and the core's written in its place (0, none, for one the core has nothing for yet). When a map moves (a texture or a
 * buffer made or freed), every row that names a page handle is written again and marked written, so the core reads it
 * this frame. A frame whose packet wrote no such row and whose maps did not move reads three logs' counts and nothing
 * more. **Not mapped, no page writes them in a worker yet:** the terrain's height, splat, albedo and normal textures and
 * its details' instances (D17a), the cluster models' `data` (a handle of the cluster store's), each its task's to add
 * here. A row's `MeshId`s and the ids of rows are the page's own in the worker too.
 *
 * **Why mapped, not the same:** a worker started again has a new core with no texture, and the page keeps its handles;
 * a texture the worker's core refuses (larger than its device takes) would put two allocators out of step for good.
 *
 * **A replaced device** keeps the map: the core keeps every handle across an attach (the fallback is bound until the
 * level is written again, `render-core`'s `gpu/textures.rs`), and the page sends every level again
 * (`CoreHost.deviceReplacedElsewhere`). A new worker starts with a new map.
 */
import { CROWD_ARCHETYPE, LIGHTMAP, MATERIAL } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { Upload } from "./protocol";
import type { ReusedList } from "./reuse";
import { HandleMap, TableHandles } from "./workerHandles";

/** The texture table's calls (`render-wasm/src/exports/textures.rs`), read as a partial record of the host's calls. */
interface TextureCalls {
  texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
  texture_stage(length: number): number;
  texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
  texture_free(texture: number): number;
}

/** `mesh_free` (task D24's, on a build that has it), read as a partial record of the host's calls. */
interface MeshFreeCall {
  mesh_free(mesh: number): number;
}

type MeshUpload = Extract<Upload, { kind: "mesh" }>;

/** A refused mesh whose bytes the core keeps for the next commit; one whose bytes nobody keeps, since no commit can take them. */
const STAGED = 0, NEVER = 1;

/** See the file's header. One a worker's core. */
export class WorkerAssets {
  /** The page's texture handle → the core's. */
  private readonly textures = new HandleMap();
  /** The tables whose rows hold the page's handles (the file's header). */
  private readonly tables: readonly TableHandles[];
  /** The meshes whose last bytes the core refuses, with what is kept of each (the file's header). */
  private readonly refused = new Map<number, MeshUpload | typeof STAGED | typeof NEVER>();
  /** The core {@link again} asks, and where {@link name} writes: a walk of the map with one function kept makes nothing. */
  private asked: CoreHost | null = null;
  private named: ReusedList<number> | null = null;
  private refusedSaid = false;

  /** @param buffers the page's buffer numbers → the core's handles (`WorkerBuffers.handles`) */
  constructor(buffers: HandleMap) {
    const textures = this.textures;
    this.tables = [
      new TableHandles(MATERIAL, [
        { column: "baseColorTexture", lanes: 1, map: textures },
        { column: "normalTexture", lanes: 1, map: textures },
        { column: "metalRoughTexture", lanes: 1, map: textures },
        { column: "emissiveTexture", lanes: 1, map: textures },
        { column: "textures", lanes: 8, map: textures },
        { column: "values", lanes: 1, map: buffers },
      ]),
      new TableHandles(CROWD_ARCHETYPE, [{ column: "clips", lanes: 1, map: buffers }]),
      new TableHandles(LIGHTMAP, [
        { column: "light", lanes: 1, map: textures },
        { column: "direction", lanes: 1, map: textures },
      ]),
    ];
  }

  /**
   * A frame's uploads, before `frame_begin` (each is a call on the may-grow list): the meshes it frees first, whose room
   * the ones refused before are then tried again in, then the rest in order (a handle's free never follows its bytes in
   * one frame: `pageUploads.ts`). Called for every frame the core has a device for, with null for one that carries nothing.
   */
  apply(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (uploads) this.freeMeshes(host, uploads);
    if (this.refused.size !== 0) {
      this.asked = host;
      this.refused.forEach(this.again);
      this.asked = null;
    }
    if (!uploads) return;
    const calls = host.memory.call as unknown as Partial<TextureCalls>;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "mesh") this.mesh(host, u);
      else if (u.kind === "texture") this.texture(host, calls, u);
      else if (u.kind === "textureFree") this.free(calls, u.texture);
      // the buffers' and readbacks' kinds are `workerBuffers.ts`'s, the World's end `WorkerCore.ts`'s
    }
  }

  private freeMeshes(host: CoreHost, uploads: readonly Upload[]): void {
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind !== "meshFree") continue;
      this.refused.delete(u.mesh);
      (host.memory.call as unknown as Partial<MeshFreeCall>).mesh_free?.(u.mesh);
    }
  }

  /** One mesh's bytes into the core's room for them, committed; {@link refused} where the core refuses (the file's header). */
  private mesh(host: CoreHost, u: MeshUpload): void {
    const at = host.meshAlloc(u.mesh, u.vertexBytes, u.indexBytes, u.layout);
    if (at === 0) return void this.refused.set(u.mesh, u);
    const length = Math.min(u.bytes.byteLength, Math.ceil(u.vertexBytes / 4) * 4 + u.indexBytes);
    new Uint8Array(host.buffer(), at, length).set(new Uint8Array(u.bytes, 0, length));
    this.commit(host, u.mesh);
  }

  private commit(host: CoreHost, mesh: number): void {
    if (host.meshCommit(mesh)) this.refused.delete(mesh);
    else this.refused.set(mesh, host.meshRefusedForGood ? NEVER : STAGED);
  }

  /** One mesh refused before, tried again where a try can be taken. */
  private readonly again = (kept: MeshUpload | typeof STAGED | typeof NEVER, mesh: number): void => {
    if (kept === NEVER) return;
    if (kept === STAGED) this.commit(this.asked!, mesh);
    else this.mesh(this.asked!, kept);
  };

  /** The handles of the meshes the core refuses now, into `into`: what `framed` says of them (`refusedMeshes`). */
  refusedMeshes(into: ReusedList<number>): void {
    into.clear();
    if (this.refused.size === 0) return;
    this.named = into;
    this.refused.forEach(this.name);
    this.named = null;
  }

  private readonly name = (_kept: unknown, mesh: number): void => {
    this.named!.push(mesh);
  };

  /** One level of a page texture, into the core's texture for it (made first when there is none). */
  private texture(host: CoreHost, calls: Partial<TextureCalls>, u: Extract<Upload, { kind: "texture" }>): void {
    if (!calls.texture_alloc || !calls.texture_stage || !calls.texture_write) return;
    let handle = this.textures.get(u.texture);
    if (handle === 0) {
      handle = calls.texture_alloc(u.width, u.height, u.layers, u.format, u.mips) >>> 0;
      if (handle === 0) {
        if (!this.refusedSaid) {
          this.refusedSaid = true;
          const layers = u.layers > 1 ? ` of ${u.layers} layers` : "";
          console.warn(`[myco] the core frame's worker could not make a ${u.width} × ${u.height} texture${layers}: it draws as the fallback. Said once.`);
        }
        return;
      }
      this.textures.set(u.texture, handle);
    }
    const length = u.bytes.byteLength;
    const at = calls.texture_stage(length) >>> 0;
    if (at === 0) return;
    new Uint8Array(host.buffer(), at, length).set(new Uint8Array(u.bytes));
    calls.texture_write(handle, u.mip, at, length, u.layer);
  }

  private free(calls: Partial<TextureCalls>, page: number): void {
    const handle = this.textures.take(page);
    if (handle !== 0) calls.texture_free?.(handle);
  }

  /**
   * After the packet is applied, inside the frame's write window: the rows it wrote (`whole`: every row, a full resync)
   * get the core's handles in place of the page's, and every row a moved map changes is written again (the file's
   * header; `workerHandles.ts`).
   */
  mapRows(host: CoreHost, whole: boolean): void {
    host.memory.sync();
    for (let i = 0; i < this.tables.length; i++) this.tables[i]!.map(host, whole);
  }
}
