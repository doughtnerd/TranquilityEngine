/**
 * @internal Cluster meshes (`models/clusters/types.ts`' `ClusterMesh`, ADR 0781) as rows of the core's cluster model
 * and cluster page tables on the core frame's path (ADR 0834; task D8b′ of CM3): a model's shape (how many nodes,
 * groups, clusters, pages and surfaces it has) and each page (which groups it holds, its level, its bytes, whether it
 * is resident and pinned), from which the core's cluster kinds size their buffers and tell what a view may draw
 * (`native/render/crates/render-core/src/clusters/plan.rs`).
 *
 * **Rows.** A cluster mesh has one model row and a page row a page while something holds it ({@link acquire},
 * {@link release}: counted, so two renderers of one mesh share the rows). The rows are made and written between
 * `frame_begin` and `plan` ({@link write}); a mesh the tables had no room for is asked for again the next frame.
 *
 * **Bytes.** The rows say what a model is; its node, group and cluster records and its pages' bytes cross to the
 * core through a {@link ClusterBytes} port. The core has no export that takes them yet (revision 12 gives the model
 * row a reserved `data` column and the page row none), so the port this module is made with by default,
 * {@link NO_CLUSTER_BYTES}, refuses by name, and while a model's records are refused its `data` stays 0:
 * {@link drawn} answers false, the caller does not flag its drawables `CLUSTERED`, and they draw as the plain mesh
 * and its LOD levels, as the path's `clusters` row in `cannotDraw.ts` says. A model whose records the port took is
 * drawn by its clusters; a page the port took is flagged resident.
 *
 * **Cost.** A World with no cluster mesh costs nothing a frame beyond two length checks. A frame in which no mesh
 * came or went and no page landed writes nothing and allocates nothing.
 */
import type { ClusterMesh } from "../../../models/clusters/types";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS, TABLE_CLUSTER_MODEL, TABLE_CLUSTER_PAGE } from "../abi";
import type { CoreHost, FrameCapacities } from "../CoreHost";

/** How a model's records and a page's bytes reach the core. */
export interface ClusterBytes {
  /** Why nothing crosses, for the path's list of what it cannot draw; `null` for a port that carries bytes. */
  readonly refusal: string | null;
  /**
   * Hands the core `mesh`'s node, group and cluster records for model row `model` (a handle). Returns what the row's
   * `data` column is to hold (not 0), or 0 when they did not cross (asked again the next frame).
   */
  records(model: number, mesh: ClusterMesh): number;
  /** Hands the core page `index` of `mesh` (its bytes are in `mesh.pageBytes`) for page row `page`. False when it did not cross. */
  page(page: number, mesh: ClusterMesh, index: number): boolean;
}

/** The port of a core with no export for cluster bytes: it refuses, and says why. */
export const NO_CLUSTER_BYTES: ClusterBytes = {
  refusal: "cluster bytes: the render core has no export that takes a cluster model's records or a page's bytes (task D8b′)",
  records: () => 0,
  page: () => false,
};

interface Held {
  uses: number;
  /** The model row's handle; 0 until the table has room. */
  model: number;
  /** The page rows' handles, by page index; empty until the model has its row. */
  pages: Uint32Array;
  /** The model row's `data`: 0 until the port took the records. */
  data: number;
  /** Pages the port has not taken yet (of those whose bytes are loaded). */
  pending: number;
  /** By page index: 1 once the port took it. */
  resident: Uint8Array;
}

/** See the file's header. One per core host. */
export class ClusterRows {
  private readonly held = new Map<ClusterMesh, Held>();
  /** Meshes whose rows are still to make or whose bytes are still to cross. */
  private readonly waiting = new Set<ClusterMesh>();
  private models = 0;
  private pages = 0;
  private reservedModels = 0;
  private reservedPages = 0;
  private versionNow = 0;

  constructor(
    private readonly host: CoreHost,
    private readonly bytes: ClusterBytes = NO_CLUSTER_BYTES,
  ) {}

  /** Moves whenever {@link modelOf} or {@link drawn} may answer otherwise for some mesh. */
  get version(): number {
    return this.versionNow;
  }

  /** Why no cluster is drawn, or `null` when the bytes cross. */
  get refusal(): string | null {
    return this.bytes.refusal;
  }

  /** `mesh` is drawn by something: its rows are made at the next {@link write}. */
  acquire(mesh: ClusterMesh): void {
    const held = this.held.get(mesh);
    if (held !== undefined) {
      held.uses++;
      return;
    }
    this.held.set(mesh, { uses: 1, model: 0, pages: new Uint32Array(0), data: 0, pending: 0, resident: new Uint8Array(mesh.pages.count) });
    this.models++;
    this.pages += mesh.pages.count;
    this.waiting.add(mesh);
  }

  /** One user of `mesh` less; with none left its rows are given back. */
  release(mesh: ClusterMesh): void {
    const held = this.held.get(mesh);
    if (held === undefined || --held.uses > 0) return;
    this.held.delete(mesh);
    this.waiting.delete(mesh);
    this.models--;
    this.pages -= mesh.pages.count;
    for (const page of held.pages) if (page !== 0) this.host.free(TABLE_CLUSTER_PAGE, page);
    if (held.model !== 0) this.host.free(TABLE_CLUSTER_MODEL, held.model);
    this.versionNow++;
  }

  /** The handle of `mesh`'s model row, for the `cluster_model` column of the mesh row that draws it; 0 while it has none. */
  modelOf(mesh: ClusterMesh): number {
    return this.held.get(mesh)?.model ?? 0;
  }

  /** Whether `mesh` is drawn by its clusters: its records are in the core. Its drawables are flagged `CLUSTERED` only then. */
  drawn(mesh: ClusterMesh): boolean {
    return (this.held.get(mesh)?.data ?? 0) !== 0;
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
    if (this.waiting.size === 0) return;
    for (const mesh of this.waiting) {
      const held = this.held.get(mesh)!;
      if (held.model === 0 && !this.make(mesh, held)) continue;
      if (held.data === 0) {
        held.data = this.bytes.records(held.model, mesh) >>> 0;
        if (held.data !== 0) {
          this.host.table(CLUSTER_MODEL).data[this.host.meshes.markWritten(CLUSTER_MODEL, held.model)] = held.data;
          this.versionNow++;
        }
      }
      if (held.data !== 0 && mesh.pageBytes !== null) this.land(mesh, held);
      if (held.data !== 0 && held.pending === 0) this.waiting.delete(mesh);
    }
  }

  /** The host's memory was replaced or its device lost with its rows: every mesh's rows are made and its bytes handed over again. */
  detach(): void {
    this.reservedModels = this.reservedPages = 0;
    for (const [mesh, held] of this.held) {
      held.model = 0;
      held.pages = new Uint32Array(0);
      held.data = 0;
      held.pending = 0;
      held.resident.fill(0);
      this.waiting.add(mesh);
    }
    this.versionNow++;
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
    let pending = 0;
    for (let i = 0; i < pages.count; i++) {
      const at = host.meshes.markWritten(CLUSTER_PAGE, handles[i]!);
      // the coarsest level's pages are the roots every cut ends in: never evicted (`streaming.ts` pins them too)
      p.flags[at] = CLUSTER_PAGE_FLAGS.LIVE | (pages.level[i] === mesh.levels - 1 ? CLUSTER_PAGE_FLAGS.PINNED : 0);
      p.model[at] = model;
      p.index[at] = i;
      p.firstGroup[at] = pages.firstGroup[i]!;
      p.groupCount[at] = pages.groupCount[i]!;
      p.level[at] = pages.level[i]!;
      p.bytes[at] = pages.byteLength[i]!;
      pending++;
    }
    held.model = model;
    held.pages = handles;
    held.pending = pending;
    this.versionNow++;
    return true;
  }

  /** Hands the port each page it has not taken, and flags the ones it takes resident. */
  private land(mesh: ClusterMesh, held: Held): void {
    const host = this.host;
    for (let i = 0; i < held.pages.length; i++) {
      if (held.resident[i] !== 0 || !this.bytes.page(held.pages[i]!, mesh, i)) continue;
      held.resident[i] = 1;
      held.pending--;
      const at = host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!);
      host.table(CLUSTER_PAGE).flags[at]! |= CLUSTER_PAGE_FLAGS.RESIDENT;
    }
  }
}
