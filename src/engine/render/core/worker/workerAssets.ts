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
 * **A level the core does not take** (register's Q42), by `texture_write`'s answer, as `materialTextures.ts` has it on
 * the page: 0 (no memory for it now, on either side) keeps its bytes here and offers them again each frame, after the
 * frame's frees, which ends when the core takes it or never will, when the page frees the texture or sends the level
 * anew, or with the worker; 2 (or a texture the core would not make: a size or a layer count past the device's) lets the
 * bytes go, and is said once a texture on the page's console, by a material that names it. The page sends every level
 * again for another device, that one too.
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
 * | Terrain (28) | `height`, `splat` (2), `albedo`, `normal` | |
 * | TerrainDetail (30) | | `instances` |
 *
 * and the cluster models' `data`, in which the page puts the model row's own handle and the core reads the token it gave
 * for the model's records (`workerClusters.ts`' map).
 *
 * After each packet is applied (inside the frame's write window) the page's handle of each row the packet wrote is kept,
 * and the core's written in its place (0, none, for one the core has nothing for yet). When a map moves (a texture or a
 * buffer made or freed), every row that names a page handle is written again and marked written, so the core reads it
 * this frame. A frame whose packet wrote no such row and whose maps did not move reads each table's log's count and
 * nothing more. A row's `MeshId`s and the ids of rows are the page's own in the worker too.
 *
 * **Why mapped, not the same:** a worker started again has a new core with no texture, and the page keeps its handles;
 * a texture the worker's core refuses (larger than its device takes) would put two allocators out of step for good.
 *
 * **A replaced device** keeps the map: the core keeps every handle across an attach (the fallback is bound until the
 * level is written again, `render-core`'s `gpu/textures.rs`), and the page sends every level again
 * (`CoreHost.deviceReplacedElsewhere`). A new worker starts with a new map.
 */
import { CLUSTER_MODEL, CROWD_ARCHETYPE, LIGHTMAP, MATERIAL, TERRAIN, TERRAIN_DETAIL } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { Upload } from "./protocol";
import type { ReusedList } from "./reuse";
import { HandleMap, TableHandles } from "./workerHandles";
import { WorkerRefusals } from "./workerRefusals";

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
type TextureUpload = Extract<Upload, { kind: "texture" }>;

/** `texture_write`'s answers (`render-wasm/src/exports/textures.rs`). */
const LEVEL_LATER = 0, LEVEL_TAKEN = 1, LEVEL_NEVER = 2;

/** A level the core is yet to take: its upload, one view of its bytes, and whether its refusal was counted. */
interface Level {
  readonly u: TextureUpload;
  readonly bytes: Uint8Array;
  counted: boolean;
}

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
  /** The levels the core has yet to take, in the order they came (the file's header). */
  private readonly levels: Level[] = [];
  /** The page's textures the device never takes, and those of them nothing was said of yet. */
  private readonly never = new Set<number>();
  private readonly unsaid: TextureUpload[] = [];
  private heap: Uint8Array | null = null;
  private readonly materials: TableHandles;

  /**
   * @param buffers the page's buffer numbers → the core's handles (`WorkerBuffers.handles`)
   * @param refusals where what the core refuses is counted and said
   * @param clusters the page's cluster model rows → the core's tokens for their records (`WorkerClusters.tokens`)
   */
  constructor(
    buffers: HandleMap,
    private readonly refusals = new WorkerRefusals(),
    clusters = new HandleMap(),
  ) {
    const textures = this.textures;
    this.tables = [
      (this.materials = new TableHandles(MATERIAL, [
        { column: "baseColorTexture", lanes: 1, map: textures },
        { column: "normalTexture", lanes: 1, map: textures },
        { column: "metalRoughTexture", lanes: 1, map: textures },
        { column: "emissiveTexture", lanes: 1, map: textures },
        { column: "textures", lanes: 8, map: textures },
        { column: "values", lanes: 1, map: buffers },
      ])),
      new TableHandles(CROWD_ARCHETYPE, [{ column: "clips", lanes: 1, map: buffers }]),
      new TableHandles(LIGHTMAP, [
        { column: "light", lanes: 1, map: textures },
        { column: "direction", lanes: 1, map: textures },
      ]),
      new TableHandles(CLUSTER_MODEL, [{ column: "data", lanes: 1, map: clusters }]),
      new TableHandles(TERRAIN, [
        { column: "height", lanes: 1, map: textures },
        { column: "splat", lanes: 2, map: textures },
        { column: "albedo", lanes: 1, map: textures },
        { column: "normal", lanes: 1, map: textures },
      ]),
      new TableHandles(TERRAIN_DETAIL, [{ column: "instances", lanes: 1, map: buffers }]),
    ];
  }

  /**
   * A frame's uploads, before `frame_begin` (each is a call on the may-grow list): what it frees first, whose room the
   * ones refused before are then tried again in, then the meshes and the levels in order (a handle's free never follows
   * its bytes in one frame: `pageUploads.ts`). Called for every frame the core has a device for, with null for one that
   * carries nothing.
   */
  apply(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (uploads) this.frees(host, uploads);
    if (this.refused.size !== 0) {
      this.asked = host;
      this.refused.forEach(this.again);
      this.asked = null;
    }
    if (uploads) {
      for (let i = 0; i < uploads.length; i++) {
        const u = uploads[i]!;
        if (u.kind === "mesh") this.mesh(host, u);
        // the other kinds are the other builders' (`workerBuffers.ts`, …), the World's end `WorkerCore.ts`'s
      }
      this.takeLevels(uploads);
    }
    if (this.levels.length !== 0) this.writeLevels(host);
  }

  private frees(host: CoreHost, uploads: readonly Upload[]): void {
    const calls = host.memory.call as unknown as Partial<TextureCalls & MeshFreeCall>;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "textureFree") this.free(calls, u.texture);
      if (u.kind !== "meshFree") continue;
      this.refused.delete(u.mesh);
      calls.mesh_free?.(u.mesh);
    }
  }

  /** One mesh's bytes into the core's room for them, committed; {@link refused} where the core refuses (the file's header). */
  private mesh(host: CoreHost, u: MeshUpload): void {
    const at = host.meshAlloc(u.mesh, u.vertexBytes, u.indexBytes, u.layout);
    if (at === 0) return this.refuse(u.mesh, u);
    const length = Math.min(u.bytes.byteLength, Math.ceil(u.vertexBytes / 4) * 4 + u.indexBytes);
    new Uint8Array(host.buffer(), at, length).set(new Uint8Array(u.bytes, 0, length));
    this.commit(host, u.mesh);
  }

  private commit(host: CoreHost, mesh: number): void {
    if (host.meshCommit(mesh)) this.refused.delete(mesh);
    else this.refuse(mesh, host.meshRefusedForGood ? NEVER : STAGED);
  }

  private refuse(mesh: number, kept: MeshUpload | typeof STAGED | typeof NEVER): void {
    if (!this.refused.has(mesh)) this.refusals.counted(); // (once, however often it is tried)
    this.refused.set(mesh, kept);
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

  /** The frame's levels put with the ones waiting, each in the place of the same level's bytes before it. */
  private takeLevels(uploads: readonly Upload[]): void {
    const levels = this.levels, before = levels.length;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind !== "texture") continue;
      const level: Level = { u, bytes: new Uint8Array(u.bytes), counted: false };
      let at = 0;
      while (at < before && !(levels[at]!.u.texture === u.texture && levels[at]!.u.mip === u.mip && levels[at]!.u.layer === u.layer)) at++;
      if (at < before) levels[at] = level;
      else levels.push(level);
    }
  }

  /** Every level here offered to the core: the ones it takes, or never will, leave the list (the file's header). */
  private writeLevels(host: CoreHost): void {
    const calls = host.memory.call as unknown as TextureCalls, levels = this.levels;
    let kept = 0;
    for (let i = 0; i < levels.length; i++) {
      const level = levels[i]!, answer = this.writeLevel(host, calls, level);
      if (answer === LEVEL_LATER) {
        if (!level.counted) this.refusals.counted();
        level.counted = true;
        levels[kept++] = level;
      } else if (answer === LEVEL_TAKEN) this.never.delete(level.u.texture);
      else if (!this.never.has(level.u.texture)) {
        this.refusals.counted();
        this.never.add(level.u.texture);
        this.unsaid.push(level.u);
      }
    }
    if (kept !== levels.length) levels.length = kept;
  }

  /** One level into the core's texture for it (made first when there is none): `texture_write`'s answers. */
  private writeLevel(host: CoreHost, calls: TextureCalls, { u, bytes }: Level): number {
    let handle = this.textures.get(u.texture);
    if (handle === 0) {
      handle = calls.texture_alloc(u.width, u.height, u.layers, u.format, u.mips) >>> 0;
      if (handle === 0) return LEVEL_NEVER; // (with a device, only a size, a layer count or a format it has not is refused)
      this.textures.set(u.texture, handle);
    }
    const at = calls.texture_stage(bytes.length) >>> 0;
    if (at === 0) return LEVEL_LATER;
    this.heapOf(host).set(bytes, at);
    return calls.texture_write(handle, u.mip, at, bytes.length, u.layer) >>> 0;
  }

  /** The module's memory as bytes: made again only when it grew. */
  private heapOf(host: CoreHost): Uint8Array {
    const buffer = host.buffer();
    if (this.heap?.buffer !== buffer) this.heap = new Uint8Array(buffer);
    return this.heap;
  }

  /** The page freed its texture `page`: the core's goes, and what is kept or to be said of it. */
  private free(calls: Partial<TextureCalls>, page: number): void {
    const handle = this.textures.take(page);
    if (handle !== 0) calls.texture_free?.(handle);
    this.never.delete(page);
    for (let i = this.levels.length - 1; i >= 0; i--) if (this.levels[i]!.u.texture === page) this.levels.splice(i, 1);
  }

  /** Says of each texture refused for good since the last frame which material names it: its rows are known by now. */
  private sayNever(): void {
    for (const u of this.unsaid) {
      if (!this.never.has(u.texture)) continue; // (freed with the frame, or taken since)
      const row = this.materials.rowOf(this.textures, u.texture);
      const what = `a texture of ${u.width} × ${u.height}${u.layers > 1 ? ` with ${u.layers} layers` : ""} that this GPU device never takes`;
      this.refusals.say(`texture ${u.texture}`, row !== 0 ? `material row ${row} names ${what}: it draws as the fallback. Said once a texture.` : `${what} draws as the fallback. Said once a texture.`);
    }
    this.unsaid.length = 0;
  }

  /**
   * After the packet is applied, inside the frame's write window: the rows it wrote (`whole`: every row, a full resync)
   * get the core's handles in place of the page's, and every row a moved map changes is written again (the file's
   * header; `workerHandles.ts`).
   */
  mapRows(host: CoreHost, whole: boolean): void {
    host.memory.sync();
    for (let i = 0; i < this.tables.length; i++) this.tables[i]!.map(host, whole);
    if (this.unsaid.length !== 0) this.sayNever();
  }
}
