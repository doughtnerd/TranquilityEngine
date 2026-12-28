/**
 * Meshes uploaded through the render core, with what the core keeps of them (ADR 0827, task C8;
 * `api-and-models.md` section 5.4 and ruling R12, the mesh table's `residency`): the mesh's bytes go to the core with
 * `mesh_alloc` and `mesh_commit` (`CoreHost.meshAlloc`, `meshCommit`), and its residency says whether the core keeps a
 * CPU copy for its queries.
 *
 * **Residency** ({@link AssetResidency}, the names of `feature/services.ts`'s `MeshResidency`):
 * - `gpuOnly`: nothing is kept. The core's queries answer on the mesh's box, and the TypeScript picker measures it.
 * - `keptForPicking`: the core's geometry store keeps the positions and 32-bit indices (12 bytes a vertex and 4 an
 *   index) when the bytes are committed, and its ray query answers on the mesh's triangles (task B10's store).
 * - `keptGenerated`: as `keptForPicking`, for generated content (terrain patches, procedural meshes), which has no
 *   source to fetch again after a lost device.
 *
 * The core decides at the commit from the mesh row's `MESH_FLAGS.HAS_CPU_COPY` (B10's hook in `mesh_commit`): a
 * commit with the bit keeps the copy, a commit without it drops what the store held. So a hand-over writes the row's
 * flags and its `residency` column first (the row whole, through `MeshWriter.writeMesh`, so it is logged as any write)
 * and then hands the bytes over; a mesh whose residency changes is handed over again, which is how a copy goes when
 * its flag says `gpuOnly`. The `residency` column holds {@link MESH_RESIDENCY}'s numbers (unused by the core so far;
 * revision 8 declares them).
 *
 * **The bytes.** A {@link VertexFormat} lays the vertices out: {@link POSITIONS}, position alone, is what the queries
 * read and the least the core stages; the cascades' layout (`babylon/casterGeometry.ts`) is another. The indices go in
 * the row's `index_format`, 16 or 32 bits.
 *
 * **When** ({@link MeshAssets.sync}): a mesh's bytes go once after its row is made, again when its row's handle, its
 * data or its residency changed, and again, every mesh, for another device (a number the caller changes with each
 * device the core is given; 0 while the core has none). A mesh no longer listed is forgotten.
 *
 * **What it counts** ({@link MeshAssets.measure}): the bytes committed on the current device and the CPU copies the
 * core keeps. A commit without a device stages nothing: the core takes its copy for the queries and gives the room
 * back (task C8b, `Geometry::unstage`).
 *
 * **Only the row's flag** ({@link MeshAssets.mark}): where another hands a mesh's bytes over (the cascades' geometry on
 * the core's device, `babylon/casterGeometry.ts`), the row's `HAS_CPU_COPY` and `residency` are still the residency's,
 * written before that commit reads them.
 *
 * **With `extraction` alone** the core has no device, and no mesh's bytes reached it before this task (only the
 * cascades' feed hands geometry over, on a device): {@link PickingGeometryFeed} hands the positions of every mesh
 * marked `keptForPicking` to the core, so the editor's picking is answered on triangles (`babylon/editorViewport.ts`).
 *
 * Per frame nothing is allocated: {@link MeshAssets.sync} runs when the source's version or the device changed, and
 * the feed's other frames compare two numbers. Internal to the render core: never part of the public API. Imports
 * nothing of the renderer.
 */
import { MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION } from "./abi";
import type { CoreHost } from "./CoreHost";
import type { CoreFeed } from "./feeds";
import { renderCoreSwitches } from "./flags";
import { HANDLE_INDEX_MASK } from "./MeshWriter";

/** What the core keeps of a mesh's bytes on the CPU after upload (§5.4, R12): `feature/services.ts`'s `MeshResidency`. */
export type AssetResidency = "gpuOnly" | "keptForPicking" | "keptGenerated";

/** The mesh row's `residency` column, by residency (revision 8 declares these numbers). */
export const MESH_RESIDENCY: Readonly<Record<AssetResidency, number>> = { gpuOnly: 0, keptForPicking: 1, keptGenerated: 2 };

/** Bytes a vertex and an index the core's geometry store keeps of a kept mesh: three `f32` and one `u32`. */
export const KEPT_VERTEX_BYTES = 12;
export const KEPT_INDEX_BYTES = 4;

/** A handle's generation is the bits above its row (ruling R6). */
const GENERATION_SHIFT = 22;

/** What a mesh's bytes are made from: its positions (three a vertex) and its indices. */
export interface MeshPositions {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

/** How a mesh's vertices are laid out for the core: the vertex layout `mesh_alloc` is told, and the floats. */
export interface VertexFormat<D extends MeshPositions = MeshPositions> {
  /** The vertex layout (`MESH_VERTEX_LAYOUT_*`) of `data`'s vertices. */
  layout(data: D): number;
  /** The floats a vertex of `data` takes. */
  floats(data: D): number;
  /** `data`'s vertices into `out`, interleaved, `floats(data)` a vertex. */
  fill(data: D, out: Float32Array): void;
}

/** Position alone (`MESH_VERTEX_LAYOUT_POSITION`): what the core's queries read. */
export const POSITIONS: VertexFormat = {
  layout: () => MESH_VERTEX_LAYOUT_POSITION,
  floats: () => 3,
  fill(data, out) {
    const p = data.positions;
    for (let i = 0; i < out.length; i++) out[i] = p[i]!;
  },
};

/** A mesh to hand over: its data, its mesh row's handle (0: not made yet) and its residency. */
export interface MeshAsset<D extends MeshPositions = MeshPositions> {
  readonly data: D;
  readonly handle: number;
  readonly residency: AssetResidency;
}

/** What the meshes take, in bytes (see {@link MeshAssets.measure}). */
export interface MeshMemory {
  /** Meshes whose bytes the core holds for the current device or for its queries. */
  meshes: number;
  /** Vertex and index bytes committed on the current device. */
  gpuBytes: number;
  /** The CPU copies the core keeps for its queries (12 bytes a vertex, 4 an index). */
  keptBytes: number;
}

/** The core's calls a hand-over makes (`CoreHost`). */
export type MeshPort = Pick<CoreHost, "meshAlloc" | "meshCommit" | "buffer" | "table" | "meshes">;

/** What the core was handed for one mesh row. */
interface Sent<D> {
  data: D;
  residency: AssetResidency;
  device: number;
  vertexBytes: number;
  indexBytes: number;
  kept: number;
}

/** `bytes` up to the next multiple of 4. */
const padded = (bytes: number): number => Math.ceil(bytes / 4) * 4;

/** See the file's header. One per core host. */
export class MeshAssets<D extends MeshPositions = MeshPositions> {
  /** By mesh row handle: what was handed over for it. */
  private readonly sent = new Map<number, Sent<D>>();
  /** By mesh row handle: the residency {@link mark} wrote its row with. */
  private readonly marked = new Map<number, AssetResidency>();
  private readonly seen = new Set<number>();
  private readonly bounds = new Float32Array(6);
  private missing = 0;

  constructor(private readonly format: VertexFormat<D>) {}

  /**
   * Hands over the bytes of every mesh in `meshes` the core lacks as listed on device `device` (0: the core has
   * none, so the bytes reach its queries and no GPU). Returns how many it handed over. A mesh the core refused room
   * for is tried again the next time; a mesh no longer listed is forgotten. Between `frame_begin` and `plan` (the
   * rows are written, which opens the write window); calls on the may-grow list.
   */
  sync(port: MeshPort, meshes: Iterable<MeshAsset<D>>, device: number): number {
    const seen = this.seen;
    seen.clear();
    this.missing = 0;
    let handed = 0;
    for (const { data, handle, residency } of meshes) {
      if (handle === 0) continue;
      seen.add(handle);
      const was = this.sent.get(handle);
      if (was && was.data === data && was.residency === residency && was.device === device) continue;
      if (device === 0 && residency === "gpuOnly") {
        // No GPU to hand it to: only a copy the core kept is dropped (a commit without the flag, of the least room).
        if (was && was.kept > 0 && !this.drop(port, handle)) this.missing++;
        else this.sent.delete(handle);
        continue;
      }
      if (!this.hand(port, data, handle, residency, device)) {
        this.sent.delete(handle);
        this.missing++;
        continue;
      }
      handed++;
    }
    for (const handle of this.sent.keys()) if (!seen.has(handle)) this.sent.delete(handle);
    return handed;
  }

  /**
   * Writes the row of every mesh in `meshes` whose residency its row was not last written with here: `HAS_CPU_COPY`
   * and `residency` as the residency says, and nothing handed over. For a core whose meshes' bytes another hands over
   * (the cascades' geometry on its device): its commit keeps the copy or drops it by the flag written here, so this
   * runs before it in the frame. Returns how many rows it wrote; a freed row's handle is tried again the next time.
   * Between `frame_begin` and `plan`.
   */
  mark(port: MeshPort, meshes: Iterable<MeshAsset<D>>): number {
    const seen = this.seen;
    seen.clear();
    this.missing = 0;
    let written = 0;
    for (const { handle, residency } of meshes) {
      if (handle === 0) continue;
      seen.add(handle);
      if (this.marked.get(handle) === residency) continue;
      if (this.writeRow(port, handle, residency) === 0) {
        this.marked.delete(handle);
        this.missing++;
        continue;
      }
      this.marked.set(handle, residency);
      written++;
    }
    for (const handle of this.marked.keys()) if (!seen.has(handle)) this.marked.delete(handle);
    return written;
  }

  /** Whether every mesh of the last {@link sync} or {@link mark} was handed over or written. */
  get complete(): boolean {
    return this.missing === 0;
  }

  /**
   * The device the meshes were committed to is lost: nothing is on any GPU. The CPU copies stay (the core keeps them
   * across devices); the next {@link sync} with the new device's number hands every mesh over again.
   */
  deviceLost(): void {
    for (const sent of this.sent.values()) sent.device = -1;
  }

  /** The core was dropped: it holds nothing. */
  forget(): void {
    this.sent.clear();
    this.marked.clear();
    this.seen.clear();
    this.missing = 0;
  }

  /** Adds what the meshes take to `out` (see {@link MeshMemory}). */
  measure(out: MeshMemory): void {
    for (const sent of this.sent.values()) {
      if (sent.device > 0) out.gpuBytes += sent.vertexBytes + sent.indexBytes;
      out.keptBytes += sent.kept;
      if (sent.device > 0 || sent.kept > 0) out.meshes++;
    }
  }

  private hand(port: MeshPort, data: D, handle: number, residency: AssetResidency, device: number): boolean {
    const format = this.format;
    const vertices = data.positions.length / 3;
    const count = data.indices.length;
    const row = this.writeRow(port, handle, residency);
    if (row === 0) return false;
    const wide = port.table(MESH).indexFormat[row] === MESH_INDEX_FORMAT_U32;
    const vertexBytes = vertices * format.floats(data) * 4;
    const indexBytes = count * (wide ? 4 : 2);
    if (vertexBytes === 0 || indexBytes === 0) return false;
    const kept = residency !== "gpuOnly";
    const at = port.meshAlloc(handle, vertexBytes, indexBytes, format.layout(data)) >>> 0;
    if (at === 0) return false;
    const buffer = port.buffer();
    format.fill(data, new Float32Array(buffer, at, vertexBytes / 4));
    const indexAt = at + padded(vertexBytes);
    (wide ? new Uint32Array(buffer, indexAt, count) : new Uint16Array(buffer, indexAt, count)).set(data.indices);
    if (!port.meshCommit(handle)) return false; // the device refused them: handed over again the next time
    this.sent.set(handle, {
      data,
      residency,
      device,
      vertexBytes,
      indexBytes,
      kept: kept ? vertices * KEPT_VERTEX_BYTES + count * KEPT_INDEX_BYTES : 0,
    });
    return true;
  }

  /** With no device: drops the copy the core kept of mesh `handle` by a commit without the flag, of one vertex and one index. */
  private drop(port: MeshPort, handle: number): boolean {
    if (this.writeRow(port, handle, "gpuOnly") === 0) return false;
    if (port.meshAlloc(handle, 12, 4, MESH_VERTEX_LAYOUT_POSITION) >>> 0 === 0) return false;
    port.meshCommit(handle);
    this.sent.delete(handle);
    return true;
  }

  /**
   * Writes mesh `handle`'s row again with `HAS_CPU_COPY` as `residency` says, and its `residency` column: the core
   * reads the flag at the commit. Returns the row, 0 for a handle whose row was freed (nothing written).
   */
  private writeRow(port: MeshPort, handle: number, residency: AssetResidency): number {
    const row = handle & HANDLE_INDEX_MASK;
    let t = port.table(MESH);
    if (row === 0 || row >= t.gen.length || t.gen[row] !== handle >>> GENERATION_SHIFT) return 0;
    const flags = residency !== "gpuOnly" ? t.flags[row]! | MESH_FLAGS.HAS_CPU_COPY : t.flags[row]! & ~MESH_FLAGS.HAS_CPU_COPY;
    const bounds = this.bounds;
    for (let i = 0; i < 6; i++) bounds[i] = t.localBounds[row * 6 + i]!;
    port.meshes.writeMesh(handle, flags, t.vertexLayout[row]!, t.indexFormat[row]!, t.vertexCount[row]!, t.indexCount[row]!, bounds, t.submeshFirst[row]!, t.submeshCount[row]!);
    t = port.table(MESH); // the write may have opened the window, a call on the may-grow list
    t.residency[row] = MESH_RESIDENCY[residency];
    return row;
  }
}

/** The meshes with rows, as the scene's rows list them (`babylon/coreMeshRows.ts`'s `geometryRows`). */
export interface MeshRowSource<D extends MeshPositions = MeshPositions> {
  /** Changes whenever {@link geometryRows} would list otherwise (a mesh row made or freed). */
  readonly geometryVersion: number;
  /** Every mesh with rows: its data and its mesh row's handle (0: not made yet). The object may be reused. */
  geometryRows(): Iterable<{ readonly data: D; readonly handle: number }>;
}

/**
 * With `extraction` on and no device in the core: the positions of every mesh `residencyOf` marks `keptForPicking`
 * (or `keptGenerated`) go to the core's geometry store, so its ray query answers on triangles. A mesh marked
 * `gpuOnly` is handed nothing (there is no GPU to hand it to), and a copy it had is dropped.
 *
 * **While `device()` is not 0** (the core may hold a device: the cascades' feed gives it one) the feed hands no bytes:
 * the cascades' geometry (`casterGeometry.ts`) goes to the core then, in its own layout, and a commit of positions
 * alone would put buffers the cascade pass cannot draw in its place. It still writes each mesh row's `HAS_CPU_COPY` as
 * the residency says ({@link MeshAssets.mark}), so the cascades' commit keeps the copy of a kept mesh and none of a
 * `gpuOnly` one (task C8b). So does it with `extraction` off, whoever commits.
 *
 * It runs whichever switch is on (`part` null), in `write`, after the scene's rows and before the cascades' feed (its
 * source's rows are made in the same `write`: it is offered right after the mesh feed, `babylon/coreFeeds.ts`).
 */
export class PickingGeometryFeed<D extends MeshPositions = MeshPositions> implements CoreFeed {
  readonly part = null;
  private readonly assets = new MeshAssets<D>(POSITIONS);
  private host: CoreHost | null = null;
  private at = -1;
  /** Whether the last look handed bytes over (else it wrote the rows' flags alone). */
  private sending = false;
  /** The asset object handed to `sync`, filled for each row (read before the next row is). */
  private readonly asset: { data: D; handle: number; residency: AssetResidency } = { data: null as unknown as D, handle: 0, residency: "gpuOnly" };

  constructor(
    private readonly source: MeshRowSource<D>,
    private readonly residencyOf: (data: D) => AssetResidency,
    private readonly device: () => number = () => 0,
  ) {}

  /** What the meshes this feed handed over take (see {@link MeshAssets.measure}). */
  measure(out: MeshMemory): void {
    this.assets.measure(out);
  }

  /**
   * What `residencyOf` answers for some mesh changed (the editor opened or closed, a mesh marked otherwise): every
   * mesh is looked at again in the next `write`, and handed over again where its residency changed.
   */
  residencyChanged(): void {
    this.at = -1;
  }

  prepare(): void {}

  write(host: CoreHost): void {
    if (host !== this.host) {
      this.assets.forget();
      this.host = host;
      this.at = -1;
    }
    const sending = renderCoreSwitches.extraction && this.device() === 0;
    const version = this.source.geometryVersion;
    if (version === this.at && sending === this.sending && this.assets.complete) return;
    this.at = version;
    this.sending = sending;
    if (sending) this.assets.sync(host, this.rows(), 0);
    else this.assets.mark(host, this.rows());
  }

  apply(): void {}

  detach(): void {
    this.assets.forget();
    this.host = null;
    this.at = -1;
  }

  private *rows(): Iterable<MeshAsset<D>> {
    const asset = this.asset;
    for (const { data, handle } of this.source.geometryRows()) {
      asset.data = data;
      asset.handle = handle;
      asset.residency = this.residencyOf(data);
      yield asset;
    }
  }
}
