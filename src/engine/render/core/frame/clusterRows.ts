/**
 * @internal Cluster meshes (`models/clusters/types.ts`' `ClusterMesh`, ADR 0781) as rows of the core's cluster model
 * and cluster page tables on the core frame's path (ADR 0834; tasks D8b′ and D8b″ of CM3): a model's shape (how many
 * nodes, groups, clusters, pages and surfaces it has) and each page (which groups it holds, its level, its bytes,
 * whether it is resident and pinned), from which the core's cluster kinds tell what a view may draw
 * (`native/render/crates/render-core/src/clusters/plan.rs`).
 *
 * **Rows.** A cluster mesh has one model row and a page row a page while something holds it ({@link acquire},
 * {@link release}: counted, so two renderers of one mesh share the rows). The rows are made and written between
 * `frame_begin` and `plan` ({@link write}); a mesh the tables had no room for is asked for again the next frame.
 *
 * **Bytes.** The rows say what a model is; its node, group and cluster records and its pages' bytes cross to the
 * core through a {@link ClusterBytes} port: {@link CoreClusterBytes}, the core's `cluster_records` and
 * `cluster_page` exports, unless the module is made with another. The token the core answers for a model's records
 * is the model row's `data` (revision 11's reserved column). A page the port took is flagged resident; a page it
 * refused (the core keeps a bounded number of bytes between two frames, and its pool has a limit) is handed again
 * the next frame, the coarsest level's pages first.
 *
 * **Drawn.** A mesh is drawn by its clusters ({@link drawn}) once its records and every page of its coarsest level
 * are in: those pages are the roots every cut ends in, so from then on there is always something to draw. Until
 * then the caller does not flag its drawables `CLUSTERED`, and they draw as the plain mesh and its LOD levels.
 *
 * **A device replaced, a pool lost.** The core's pool goes with its device, and the core says when it found its
 * pages' bytes gone (`cluster_state`): either way every page is handed again, in the same {@link write}.
 *
 * **In a worker** the page-side module has no store: the port refuses by name (cluster pages cross in the frame's
 * packet with task W12b), {@link drawn} answers false, and the path's `clusters` row in `cannotDraw.ts` says so.
 *
 * **Cost.** A World with no cluster mesh costs nothing a frame beyond a length check. A frame in which no mesh came
 * or went and no page landed makes one call (`cluster_state`), writes nothing and allocates nothing.
 */
import type { ClusterMesh } from "../../../models/clusters/types";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS, TABLE_CLUSTER_MODEL, TABLE_CLUSTER_PAGE } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import type { ClusterCalls } from "../CoreMemory";
import { HostBuffers } from "../HostBuffers";
import { clusterRecords } from "./clusterRecords";

/** How a model's records and a page's bytes reach the core. */
export interface ClusterBytes {
  /** Why nothing crosses, for the path's list of what it cannot draw; `null` for a port that carries bytes. */
  readonly refusal: string | null;
  /**
   * Hands the core `mesh`'s node, group and cluster records for model row `model` (a handle). Returns what the row's
   * `data` column is to hold (not 0), or 0 when they did not cross.
   */
  records(model: number, mesh: ClusterMesh): number;
  /** Hands the core page `index` of `mesh` (its bytes are in `mesh.pageBytes`), of model row `model`. False when it did not cross. */
  page(model: number, mesh: ClusterMesh, index: number): boolean;
  /** Page `index` of model row `model` is taken out of the core's pool (nothing happens for one that is not in). */
  evict(model: number, index: number): void;
  /** Model row `model` is given back: the core forgets its records and its pages. */
  forget(model: number): void;
  /** How many times the core found its pages' bytes gone: every page is handed again when it steps. */
  lost(): number;
  /** The core's words for its last refusal ("" when it refused nothing). */
  why(): string;
}

/** Why a core in a worker draws no cluster. */
export const WORKER_REFUSAL = "cluster bytes: a core frame drawn in a worker takes no cluster model's records or pages yet (task W12b carries them in the frame's packet)";

const REFUSAL_BYTES = 256;
const decoder = new TextDecoder();

/** The port of the render core: its `cluster_records` and `cluster_page` exports (`render-wasm/src/exports/clusters.rs`). */
export class CoreClusterBytes implements ClusterBytes {
  private readonly asked = new Uint8Array(REFUSAL_BYTES);

  constructor(private readonly host: CoreHost) {}

  get refusal(): string | null {
    return this.calls().cluster_records === undefined ? WORKER_REFUSAL : null;
  }

  records(model: number, mesh: ClusterMesh): number {
    const call = this.calls().cluster_records;
    if (call === undefined) return 0;
    const block = clusterRecords(mesh);
    const at = this.staged(new Uint8Array(block.buffer));
    return at === 0 ? 0 : call(model, at, block.byteLength) >>> 0;
  }

  page(model: number, mesh: ClusterMesh, index: number): boolean {
    const call = this.calls().cluster_page, bytes = mesh.pageBytes;
    if (call === undefined || bytes === null) return false;
    const from = mesh.pages.byteOffset[index]!, length = mesh.pages.byteLength[index]!;
    const at = this.staged(bytes.subarray(from, from + length));
    return at !== 0 && call(model, index, at, length) >>> 0 === 1;
  }

  evict(model: number, index: number): void {
    this.calls().cluster_page?.(model, index, 0, 0);
  }

  forget(model: number): void {
    this.calls().cluster_records?.(model, 0, 0);
  }

  lost(): number {
    return (this.calls().cluster_state?.(0, 0) ?? 0) >>> 0;
  }

  why(): string {
    const call = this.calls().cluster_refusals;
    if (call === undefined) return "";
    const at = this.staged(this.asked);
    if (at === 0 || call(at, REFUSAL_BYTES) >>> 0 === 0) return "";
    const heap = new Uint8Array(this.host.buffer(), at, REFUSAL_BYTES);
    const length = Math.min(new DataView(heap.buffer, at, 4).getUint32(0, true), REFUSAL_BYTES - 4);
    return decoder.decode(heap.slice(4, 4 + length));
  }

  /** The module's cluster calls: each absent on a build without them (the page-side module of a core in a worker). */
  private calls(): Partial<ClusterCalls> {
    return this.host.memory.call;
  }

  /** `bytes` in the buffers' staging block (`HostBuffers.staged`): their address until the buffers' next call, 0 when there is no room. */
  private staged(bytes: Uint8Array): number {
    const buffers = coreBuffers(this.host);
    return buffers instanceof HostBuffers ? buffers.staged(bytes) : 0;
  }
}

interface Held {
  uses: number;
  /** The model row's handle; 0 until the table has room. */
  model: number;
  /** The page rows' handles, by page index; empty until the model has its row. */
  pages: Uint32Array;
  /** The model row's `data`: 0 until the port took the records. */
  data: number;
  /** What {@link ClusterRows.changes} was when the port last refused the records; -1: not refused. */
  refusedAt: number;
  /** Pages the port has not taken yet, and those of them that are of the coarsest level. */
  pending: number;
  roots: number;
  /** By page index: 1 once the port took it. */
  resident: Uint8Array;
}

/** See the file's header. One per core host. */
export class ClusterRows {
  private readonly held = new Map<ClusterMesh, Held>();
  /** Meshes whose rows are still to make or whose bytes are still to cross. */
  private readonly waiting = new Set<ClusterMesh>();
  private readonly bytes: ClusterBytes;
  private readonly warned = new Set<string>();
  private models = 0;
  private pages = 0;
  private reservedModels = 0;
  private reservedPages = 0;
  private versionNow = 0;
  /** Steps when a mesh's rows are given back or everything is handed again: records the core refused are offered again then. */
  private changes = 0;
  private attaches: number;
  private lost = 0;

  constructor(
    private readonly host: CoreHost,
    bytes?: ClusterBytes,
  ) {
    this.bytes = bytes ?? new CoreClusterBytes(host);
    this.attaches = host.deviceAttaches;
  }

  /** Moves whenever {@link modelOf} or {@link drawn} may answer otherwise for some mesh. */
  get version(): number {
    return this.versionNow;
  }

  /** Why no cluster is drawn, or `null` when the bytes cross. */
  get refusal(): string | null {
    return this.bytes.refusal;
  }

  /** Whether any cluster mesh is held: the views' passes are flagged to draw clusters only then. */
  get any(): boolean {
    return this.models !== 0;
  }

  /** `mesh` is drawn by something: its rows are made at the next {@link write}. */
  acquire(mesh: ClusterMesh): void {
    const held = this.held.get(mesh);
    if (held !== undefined) {
      held.uses++;
      return;
    }
    this.held.set(mesh, { uses: 1, model: 0, pages: new Uint32Array(0), data: 0, refusedAt: -1, pending: 0, roots: 0, resident: new Uint8Array(mesh.pages.count) });
    this.models++;
    this.pages += mesh.pages.count;
    this.waiting.add(mesh);
  }

  /** One user of `mesh` less; with none left its rows are given back and the core forgets its records and pages. */
  release(mesh: ClusterMesh): void {
    const held = this.held.get(mesh);
    if (held === undefined || --held.uses > 0) return;
    this.held.delete(mesh);
    this.waiting.delete(mesh);
    this.models--;
    this.pages -= mesh.pages.count;
    if (held.data !== 0) this.bytes.forget(held.model);
    for (const page of held.pages) if (page !== 0) this.host.free(TABLE_CLUSTER_PAGE, page);
    if (held.model !== 0) this.host.free(TABLE_CLUSTER_MODEL, held.model);
    this.versionNow++;
    this.changes++;
  }

  /** The handle of `mesh`'s model row, for the `cluster_model` column of the mesh row that draws it; 0 while it has none. */
  modelOf(mesh: ClusterMesh): number {
    return this.held.get(mesh)?.model ?? 0;
  }

  /**
   * Whether `mesh` is drawn by its clusters: its records and the pages of its coarsest level are in the core. Its
   * drawables are flagged `CLUSTERED` only then.
   */
  drawn(mesh: ClusterMesh): boolean {
    const held = this.held.get(mesh);
    return held !== undefined && held.data !== 0 && held.roots === 0;
  }

  /** Before `frame_begin`: the tables' rows reserved and counted. */
  prepare(capacities: FrameCapacities): void {
    if (this.models === 0) return;
    capacities.clusterModels = Math.max(capacities.clusterModels ?? 0, this.models);
    capacities.clusterPages = Math.max(capacities.clusterPages ?? 0, this.pages);
    if (this.models > this.reservedModels && this.host.reserve(TABLE_CLUSTER_MODEL, this.models - this.reservedModels)) this.reservedModels = this.models;
    if (this.pages > this.reservedPages && this.host.reserve(TABLE_CLUSTER_PAGE, this.pages - this.reservedPages)) this.reservedPages = this.pages;
  }

  /** Between `frame_begin` and `plan`: rows made for meshes that have none, records and loaded pages handed to the port. */
  write(): void {
    if (this.models === 0) return;
    // the pool went with the device, or the core found its pages' bytes gone: every page again
    const attaches = this.host.deviceAttaches, lost = this.bytes.lost();
    if (attaches !== this.attaches || lost !== this.lost) {
      this.attaches = attaches;
      this.lost = lost;
      this.again();
    }
    if (this.waiting.size === 0) return;
    for (const mesh of this.waiting) {
      const held = this.held.get(mesh)!;
      if (held.model === 0 && !this.make(mesh, held)) continue;
      if (held.data === 0 && held.refusedAt !== this.changes) {
        held.data = this.bytes.records(held.model, mesh) >>> 0;
        if (held.data !== 0) {
          this.host.table(CLUSTER_MODEL).data[this.host.meshes.markWritten(CLUSTER_MODEL, held.model)] = held.data;
          held.refusedAt = -1;
          this.versionNow++;
        } else {
          // offered again when a mesh's rows are given back: until then the core has no more room than it had
          held.refusedAt = this.changes;
          this.warn(`a cluster mesh's records did not reach the render core (${this.bytes.refusal ?? (this.bytes.why() || "the module has no memory for them")}): it draws as a plain mesh`);
        }
      }
      if (held.data !== 0 && mesh.pageBytes !== null && held.pending !== 0) this.land(mesh, held);
      if (held.data !== 0 && held.pending === 0) this.waiting.delete(mesh);
    }
  }

  /** The host is gone, and its rows and the core's records with it: nothing is held, and nothing is given back. */
  forget(): void {
    this.held.clear();
    this.waiting.clear();
    this.models = this.pages = this.reservedModels = this.reservedPages = 0;
    this.versionNow++;
    this.changes++;
  }

  /**
   * Every page the port took is to be handed again: none is resident, here or in the core (a page the core still
   * counted in, whose bytes this frame cannot hand it, would be found lost by its next frame, and everything handed a
   * second time).
   */
  private again(): void {
    const p = this.host.table(CLUSTER_PAGE);
    for (const [mesh, held] of this.held) {
      if (held.model === 0) continue;
      for (let i = 0; i < held.pages.length; i++) {
        if (held.resident[i] === 0) continue;
        this.bytes.evict(held.model, i);
        held.resident[i] = 0;
        held.pending++;
        if (mesh.pages.level[i] === mesh.levels - 1) held.roots++;
        p.flags[this.host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!)]! &= ~CLUSTER_PAGE_FLAGS.RESIDENT;
      }
      this.waiting.add(mesh);
    }
    this.versionNow++;
    this.changes++;
  }

  /** Makes `mesh`'s model row and its page rows, none resident. False when a table had no room: nothing is kept. */
  private make(mesh: ClusterMesh, held: Held): boolean {
    const host = this.host, pages = mesh.pages;
    const model = host.alloc(TABLE_CLUSTER_MODEL);
    if (model === 0) return false;
    const handles = new Uint32Array(pages.count);
    for (let i = 0; i < pages.count; i++) {
      handles[i] = host.alloc(TABLE_CLUSTER_PAGE);
      if (handles[i] !== 0) continue;
      for (let j = 0; j < i; j++) host.free(TABLE_CLUSTER_PAGE, handles[j]!);
      host.free(TABLE_CLUSTER_MODEL, model);
      return false;
    }
    const row = host.meshes.markWritten(CLUSTER_MODEL, model);
    const m = host.table(CLUSTER_MODEL);
    m.flags[row] = CLUSTER_MODEL_FLAGS.LIVE;
    m.nodes[row] = mesh.bvh.count;
    m.groups[row] = mesh.groups.count;
    m.clusters[row] = mesh.clusters.count;
    m.pages[row] = pages.count;
    m.surfaces[row] = mesh.surfaces;
    m.data[row] = 0;
    const p = host.table(CLUSTER_PAGE);
    let roots = 0;
    for (let i = 0; i < pages.count; i++) {
      const at = host.meshes.markWritten(CLUSTER_PAGE, handles[i]!);
      // the coarsest level's pages are the roots every cut ends in: never evicted (`streaming.ts` pins them too)
      const root = pages.level[i] === mesh.levels - 1;
      p.flags[at] = CLUSTER_PAGE_FLAGS.LIVE | (root ? CLUSTER_PAGE_FLAGS.PINNED : 0);
      p.model[at] = model;
      p.index[at] = i;
      p.firstGroup[at] = pages.firstGroup[i]!;
      p.groupCount[at] = pages.groupCount[i]!;
      p.level[at] = pages.level[i]!;
      p.bytes[at] = pages.byteLength[i]!;
      if (root) roots++;
    }
    held.model = model;
    held.pages = handles;
    held.pending = pages.count;
    held.roots = roots;
    this.versionNow++;
    return true;
  }

  /**
   * Hands the port each page it has not taken, the coarsest level's first, and flags the ones it takes resident. Stops
   * at the first one refused: the core has no room for more until its next frame.
   */
  private land(mesh: ClusterMesh, held: Held): void {
    const top = mesh.levels - 1;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < held.pages.length; i++) {
        if (held.resident[i] !== 0 || (mesh.pages.level[i] === top) !== (pass === 0)) continue;
        if (!this.bytes.page(held.model, mesh, i)) return;
        held.resident[i] = 1;
        held.pending--;
        if (pass === 0 && --held.roots === 0) this.versionNow++;
        const at = this.host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!);
        this.host.table(CLUSTER_PAGE).flags[at]! |= CLUSTER_PAGE_FLAGS.RESIDENT;
      }
    }
  }

  private warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    console.warn(`[myco] ${message}`);
  }
}
