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
 * the next frame.
 *
 * **Drawn.** A mesh is drawn by its clusters ({@link drawn}) once its records and every page of its coarsest level
 * are in: those pages are the roots every cut ends in, so from then on there is always something to draw. Until
 * then the caller does not flag its drawables `CLUSTERED`, and they draw as the plain mesh and its LOD levels.
 *
 * **Streaming** (what `render/clusters/streaming.ts` is for the TypeScript renderer, by the core's page rows here).
 * - *Roots* (the coarsest level's pages) are handed first and whatever the budget: from the mesh's bytes in memory
 *   (`pageBytes`), else read from its file (`pageSource`). They are pinned: never taken out.
 * - *A mesh whose pages are in memory* then has its other pages handed, the coarsest levels first, while the
 *   budget has room (`write`'s argument: the tier's `clusterMemory`).
 * - *The core's marks* do the rest. Its cuts mark each page a view drew and each finer page a view would have drawn
 *   had it been in; the core reads the marks back and writes the page rows' `wanted` and `drawn` (its frame numbers),
 *   and `cluster_state` says which frame's marks they are up to. When that steps and a page was wanted, each page
 *   wanted by those marks is asked for: its dependencies first when one is out (pages load top-down: a page is in only
 *   while the coarser pages its groups were made into are), else itself, from memory or by a read ({@link FETCHES}
 *   reads travel at once at most). A page that lands is handed to the port when the budget has room for it, or once
 *   room is made.
 * - *Room is made* by taking out the page drawn longest ago, the finest first among equals: never a root, a page a
 *   resident or travelling page depends on, a page the latest marks drew, or one placed in the last {@link GRACE}
 *   frames (its `drawn` is not of a frame it was in yet). With no such page the wanted page is not placed (the mesh
 *   draws its coarser clusters there: never a hole) and a warning says so once a budget.
 * - *A read that fails* leaves its page out until every page is handed again; a root's leaves the mesh plain.
 *
 * **A device replaced, a pool lost.** The core's pool goes with its device, and the core says when it found its
 * pages' bytes gone (`cluster_state`): either way every page is out and the roots, then the rest as above, are
 * handed again, in the same {@link write}.
 *
 * **In a worker** the page-side module has no store: the port refuses by name (cluster pages cross in the frame's
 * packet with task W12b), {@link drawn} answers false, and the path's `clusters` row in `cannotDraw.ts` says so.
 *
 * **Cost.** A World with no cluster mesh costs nothing a frame beyond a length check. A frame in which no mesh came
 * or went, no page landed and no marks wanted a page makes one call (`cluster_state`), writes nothing and allocates
 * nothing; marks that want a page cost a pass over the held meshes' page rows.
 */
import type { ClusterMesh, ClusterPageLanded, ClusterPageSource } from "../../../models/clusters/types";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS, TABLE_CLUSTER_MODEL, TABLE_CLUSTER_PAGE } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import type { ClusterCalls } from "../CoreMemory";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { clusterRecords } from "./clusterRecords";

/** What the core says of its cluster store (`cluster_state`). */
export interface ClusterState {
  /** How many times the core found its pages' bytes gone: every page is handed again when it steps. */
  lost: number;
  /** The frame (the core's number) of the latest marks the page rows' `wanted` and `drawn` are up to; 0: none yet. */
  marks: number;
  /** The pages those marks wanted and found out of the pool. */
  wanted: number;
}

/** How a model's records and a page's bytes reach the core. */
export interface ClusterBytes {
  /** Why nothing crosses, for the path's list of what it cannot draw; `null` for a port that carries bytes. */
  readonly refusal: string | null;
  /**
   * Hands the core `mesh`'s node, group and cluster records for model row `model` (a handle). Returns what the row's
   * `data` column is to hold (not 0), or 0 when they did not cross.
   */
  records(model: number, mesh: ClusterMesh): number;
  /** Hands the core page `index` of model row `model`: `bytes`, as the model pipeline built the page. False when it did not cross. */
  page(model: number, index: number, bytes: Uint8Array): boolean;
  /** Page `index` of model row `model` is taken out of the core's pool (nothing happens for one that is not in). */
  evict(model: number, index: number): void;
  /** Model row `model` is given back: the core forgets its records and its pages. */
  forget(model: number): void;
  /** The core's state, into `out`. */
  state(out: ClusterState): void;
  /** The core's words for its last refusal ("" when it refused nothing). */
  why(): string;
}

/** Why a core in a worker draws no cluster. */
export const WORKER_REFUSAL = "cluster bytes: a core frame drawn in a worker takes no cluster model's records or pages yet (task W12b carries them in the frame's packet)";

/** Page reads travelling at once, at most (`render/clusters/streaming.ts`' default). */
export const FETCHES = 16;

/**
 * Frames ({@link ClusterRows.write}s) a page placed is kept before it may be taken out: the core's marks come back a
 * frame or more late, and a device drops an answer it held eight frames (`render-device`'s `READBACK_KEEP_FRAMES`), so
 * marks seen later than this were written with the page in.
 */
export const GRACE = 8;

const REFUSAL_BYTES = 256;
/** `cluster_state`'s words (`render-wasm/src/exports/clusters.rs`): the ones read here, and how many are asked for. */
const STATE_LOST = 0, STATE_MARKS = 6, STATE_WANTED = 8, STATE_WORDS = 9;
const decoder = new TextDecoder();

/** The port of the render core: its `cluster_records` and `cluster_page` exports (`render-wasm/src/exports/clusters.rs`). */
export class CoreClusterBytes implements ClusterBytes {
  private readonly asked = new Uint8Array(REFUSAL_BYTES);
  private readonly words = new Uint8Array(STATE_WORDS * 4);
  private view: DataView | null = null;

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

  page(model: number, index: number, bytes: Uint8Array): boolean {
    const call = this.calls().cluster_page;
    if (call === undefined) return false;
    const at = this.staged(bytes);
    return at !== 0 && call(model, index, at, bytes.byteLength) >>> 0 === 1;
  }

  evict(model: number, index: number): void {
    this.calls().cluster_page?.(model, index, 0, 0);
  }

  forget(model: number): void {
    this.calls().cluster_records?.(model, 0, 0);
  }

  state(out: ClusterState): void {
    out.lost = out.marks = out.wanted = 0;
    const call = this.calls().cluster_state;
    if (call === undefined) return;
    const at = this.staged(this.words);
    if (at === 0) {
      // no room to be answered in: the count alone, which the call returns
      out.lost = call(0, 0) >>> 0;
      return;
    }
    call(at, STATE_WORDS * 4);
    const buffer = this.host.buffer();
    let view = this.view;
    if (view === null || view.buffer !== buffer) view = this.view = new DataView(buffer);
    out.lost = view.getUint32(at + STATE_LOST * 4, true);
    out.marks = view.getUint32(at + STATE_MARKS * 4, true);
    out.wanted = view.getUint32(at + STATE_WANTED * 4, true);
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

/** A page's place: out, its read travelling, in the core, or out because its read failed. */
const ABSENT = 0, LOADING = 1, RESIDENT = 2, FAILED = 3;
/** A read slot: free, its read travelling, or landed and waiting for the next {@link ClusterRows.write}. */
const SLOT_FREE = 0, SLOT_TRAVELLING = 1, SLOT_LANDED = 2;

interface Held {
  readonly mesh: ClusterMesh;
  uses: number;
  /** The model row's handle; 0 until the table has room. */
  model: number;
  /** The page rows' handles, by page index; empty until the model has its row. */
  pages: Uint32Array;
  /** The model row's `data`: 0 until the port took the records. */
  data: number;
  /** What {@link ClusterRows.changes} was when the port last refused the records; -1: not refused. */
  refusedAt: number;
  /** Pages of the coarsest level that are not in. */
  roots: number;
  /** The pages in memory are still to be offered, the coarsest first, while the budget has room. */
  fill: boolean;
  /** By page index: `ABSENT`, `LOADING`, `RESIDENT` or `FAILED`. */
  readonly state: Uint8Array;
  /** By page index: the resident or travelling pages that depend on it. It stays in while there is one. */
  readonly holders: Uint32Array;
  /** By page index: the {@link ClusterRows.write} it was placed in. */
  readonly placed: Uint32Array;
}

/** See the file's header. One per core host. */
export class ClusterRows {
  private readonly held = new Map<ClusterMesh, Held>();
  /** The held meshes again, to walk without an iterator. */
  private readonly all: Held[] = [];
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
  /** {@link write}s so far. */
  private frames = 0;
  /** The bytes of the pages in the core, roots among them, and what they are to stay under. */
  private residentBytes = 0;
  private budget = Infinity;
  /** The budget {@link full} last warned of. */
  private fullAt = -1;
  /** The core's marks the wanted pages were last asked for from. */
  private marks = 0;
  private readonly state: ClusterState = { lost: 0, marks: 0, wanted: 0 };
  // The read slots, {@link FETCHES} of them: whose page each reads, its bytes once landed.
  private readonly slotHeld: (Held | null)[] = new Array<Held | null>(FETCHES).fill(null);
  private readonly slotPage = new Int32Array(FETCHES);
  private readonly slotBytes: (Uint8Array | null)[] = new Array<Uint8Array | null>(FETCHES).fill(null);
  private readonly slotState = new Uint8Array(FETCHES);
  /** The free slots, a stack of `freeSlots`. */
  private readonly free = Int32Array.from({ length: FETCHES }, (_, i) => FETCHES - 1 - i);
  private freeSlots = FETCHES;
  /** The slots that landed since they were last taken, `landedSlots` of them. */
  private readonly landedAt = new Int32Array(FETCHES);
  private landedSlots = 0;
  /** Every read's callback, made once: a read's tag is its slot. A tag that is not travelling is not listened to. */
  private readonly landed: ClusterPageLanded = (slot, bytes) => {
    if (this.slotState[slot] !== SLOT_TRAVELLING) return;
    this.slotState[slot] = SLOT_LANDED;
    this.slotBytes[slot] = bytes;
    this.landedAt[this.landedSlots++] = slot;
  };
  // `pickVictim`'s answer.
  private victim: Held | null = null;
  private victimPage = -1;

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
    const count = mesh.pages.count;
    const made: Held = {
      mesh,
      uses: 1,
      model: 0,
      pages: new Uint32Array(0),
      data: 0,
      refusedAt: -1,
      roots: 0,
      fill: true,
      state: new Uint8Array(count),
      holders: new Uint32Array(count),
      placed: new Uint32Array(count),
    };
    this.held.set(mesh, made);
    this.all.push(made);
    this.models++;
    this.pages += count;
    this.waiting.add(mesh);
  }

  /** One user of `mesh` less; with none left its rows are given back and the core forgets its records and pages. */
  release(mesh: ClusterMesh): void {
    const held = this.held.get(mesh);
    if (held === undefined || --held.uses > 0) return;
    this.held.delete(mesh);
    this.all.splice(this.all.indexOf(held), 1);
    this.waiting.delete(mesh);
    this.models--;
    this.pages -= mesh.pages.count;
    for (let i = 0; i < held.state.length; i++) if (held.state[i] === RESIDENT) this.residentBytes -= mesh.pages.byteLength[i]!;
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

  /**
   * Between `frame_begin` and `plan`: rows made for meshes that have none, records handed to the port, and the pages
   * streamed (the file's header): the pages in the core stay under `budgetBytes` (the tier's `clusterMemory`; none
   * when left out), roots apart.
   */
  write(budgetBytes = Infinity): void {
    if (this.models === 0) return;
    this.frames++;
    this.budget = budgetBytes;
    // the pool went with the device, or the core found its pages' bytes gone: every page again
    const attaches = this.host.deviceAttaches, state = this.state;
    this.bytes.state(state);
    if (attaches !== this.attaches || state.lost !== this.lost) {
      this.attaches = attaches;
      this.lost = state.lost;
      this.again();
    }
    if (this.landedSlots !== 0) this.arrive();
    if (this.waiting.size !== 0) {
      for (const mesh of this.waiting) {
        const held = this.held.get(mesh)!;
        if (held.model === 0 && !this.make(held)) continue;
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
        if (held.data === 0) continue;
        if (held.roots !== 0) this.handRoots(held);
        if (held.roots === 0 && held.fill && this.handRest(held)) held.fill = false;
        if (held.roots === 0 && !held.fill) this.waiting.delete(mesh);
      }
    }
    if (state.marks !== this.marks) {
      this.marks = state.marks;
      if (state.wanted !== 0) this.ask();
    }
    // a read answered inside its call (pages in memory) is placed in this frame
    if (this.landedSlots !== 0) this.arrive();
    while (this.residentBytes > this.budget && this.pickVictim()) this.take(this.victim!, this.victimPage);
  }

  /** The host is gone, and its rows and the core's records with it: nothing is held, and nothing is given back. */
  forget(): void {
    this.held.clear();
    this.all.length = 0;
    this.waiting.clear();
    this.models = this.pages = this.reservedModels = this.reservedPages = 0;
    this.residentBytes = 0;
    this.versionNow++;
    this.changes++;
  }

  /**
   * Every page the port took is to be handed again: none is resident, here or in the core (a page the core still
   * counted in, whose bytes this frame cannot hand it, would be found lost by its next frame, and everything handed a
   * second time). A page whose read failed is read again.
   */
  private again(): void {
    for (const held of this.all) {
      if (held.model === 0) continue;
      const mesh = held.mesh, top = mesh.levels - 1;
      let roots = 0;
      for (let i = 0; i < held.pages.length; i++) {
        if (held.state[i] === RESIDENT) this.take(held, i);
        else if (held.state[i] === FAILED) held.state[i] = ABSENT;
        if (mesh.pages.level[i] === top) roots++;
      }
      held.roots = roots;
      held.fill = true;
      this.waiting.add(mesh);
    }
    this.versionNow++;
    this.changes++;
  }

  /** Makes `held`'s model row and its page rows, none resident. False when a table had no room: nothing is kept. */
  private make(held: Held): boolean {
    const host = this.host, mesh = held.mesh, pages = mesh.pages;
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
    held.roots = roots;
    this.versionNow++;
    return true;
  }

  /**
   * Hands the port each root that is out: from the mesh's bytes, else by a read. Stops at the first one the port
   * refuses or there is no read slot for: the core has no room for more until its next frame.
   */
  private handRoots(held: Held): void {
    const mesh = held.mesh, pages = mesh.pages, top = mesh.levels - 1, source = mesh.pageSource;
    for (let i = 0; i < pages.count; i++) {
      if (pages.level[i] !== top || held.state[i] !== ABSENT) continue;
      if (mesh.pageBytes !== null) {
        if (!this.place(held, i, this.inMemory(mesh, i))) return;
      } else if (source === undefined || !this.read(held, i, source)) return;
    }
  }

  /**
   * Hands the port the pages in memory that are not roots, the coarsest levels first, each while its dependencies are
   * in and the budget has room for it. False when the port refused one (the rest are offered the next frame) or the
   * mesh's bytes are not in memory (yet).
   */
  private handRest(held: Held): boolean {
    const mesh = held.mesh, pages = mesh.pages;
    if (mesh.pageBytes === null) return mesh.pageSource !== undefined;
    for (let level = mesh.levels - 2; level >= 0; level--) {
      for (let i = 0; i < pages.count; i++) {
        if (pages.level[i] !== level || held.state[i] !== ABSENT || !this.dependenciesIn(held, i)) continue;
        if (this.residentBytes + pages.byteLength[i]! > this.budget) continue;
        if (!this.place(held, i, this.inMemory(mesh, i))) return false;
      }
    }
    return true;
  }

  /** Asks for each page the core's latest marks wanted. */
  private ask(): void {
    const wanted = this.host.table(CLUSTER_PAGE).wanted, marks = this.marks;
    for (const held of this.all) {
      if (held.data === 0 || held.roots !== 0) continue;
      const handles = held.pages;
      for (let i = 0; i < handles.length; i++) {
        if (held.state[i] === ABSENT && wanted[handles[i]! & HANDLE_INDEX_MASK] === marks) this.want(held, i);
      }
    }
  }

  /** Page `i` is wanted: its dependencies first while one is out (the marks ask for it again once they are in), else itself. */
  private want(held: Held, i: number): void {
    if (held.state[i] !== ABSENT) return;
    const mesh = held.mesh, pages = mesh.pages;
    if (!this.dependenciesIn(held, i)) {
      for (let k = pages.dependencyStart[i]!; k < pages.dependencyStart[i + 1]!; k++) this.want(held, pages.dependencies[k]!);
      return;
    }
    if (mesh.pageBytes !== null) {
      if (this.room(pages.byteLength[i]!)) this.place(held, i, this.inMemory(mesh, i));
      else this.full();
    } else if (mesh.pageSource !== undefined) this.read(held, i, mesh.pageSource);
  }

  /** Starts the read of page `i`. False when every read slot is taken. */
  private read(held: Held, i: number, source: ClusterPageSource): boolean {
    if (this.freeSlots === 0) return false;
    const slot = this.free[--this.freeSlots]!;
    held.state[i] = LOADING;
    this.hold(held, i, 1);
    this.slotHeld[slot] = held;
    this.slotPage[slot] = i;
    this.slotState[slot] = SLOT_TRAVELLING;
    source.read(i, slot, this.landed);
    return true;
  }

  /** Takes the reads that landed: each page is handed to the port when its mesh is still held, its dependencies are in and there is room. */
  private arrive(): void {
    const count = this.landedSlots;
    this.landedSlots = 0;
    for (let k = 0; k < count; k++) {
      const slot = this.landedAt[k]!;
      const held = this.slotHeld[slot]!, i = this.slotPage[slot]!, bytes = this.slotBytes[slot]!;
      this.slotHeld[slot] = null;
      this.slotBytes[slot] = null;
      this.slotState[slot] = SLOT_FREE;
      this.free[this.freeSlots++] = slot;
      // its mesh was given back while it travelled
      if (this.held.get(held.mesh) !== held || held.state[i] !== LOADING) continue;
      const mesh = held.mesh, root = mesh.pages.level[i] === mesh.levels - 1;
      if (bytes === null) {
        this.abandon(held, i, FAILED);
        this.warn(root ? "a cluster mesh's coarsest page could not be read: it draws as a plain mesh" : "a cluster mesh's page could not be read: it draws its coarser clusters there");
      } else if (!this.dependenciesIn(held, i)) this.abandon(held, i, ABSENT);
      else if (!root && !this.room(mesh.pages.byteLength[i]!)) {
        this.abandon(held, i, ABSENT);
        this.full();
      } else if (!this.place(held, i, bytes)) this.abandon(held, i, ABSENT);
    }
  }

  /** A travelling page that is not placed. */
  private abandon(held: Held, i: number, state: number): void {
    held.state[i] = state;
    this.hold(held, i, -1);
  }

  /** Hands the port page `i`'s bytes and counts it in. False when the port refused: nothing changes. */
  private place(held: Held, i: number, bytes: Uint8Array): boolean {
    if (!this.bytes.page(held.model, i, bytes)) return false;
    const mesh = held.mesh;
    if (held.state[i] !== LOADING) this.hold(held, i, 1);
    held.state[i] = RESIDENT;
    held.placed[i] = this.frames;
    this.residentBytes += mesh.pages.byteLength[i]!;
    if (mesh.pages.level[i] === mesh.levels - 1 && --held.roots === 0) this.versionNow++;
    const at = this.host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!);
    this.host.table(CLUSTER_PAGE).flags[at]! |= CLUSTER_PAGE_FLAGS.RESIDENT;
    return true;
  }

  /** Takes resident page `i` out of the core. */
  private take(held: Held, i: number): void {
    this.bytes.evict(held.model, i);
    held.state[i] = ABSENT;
    this.hold(held, i, -1);
    this.residentBytes -= held.mesh.pages.byteLength[i]!;
    const at = this.host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!);
    this.host.table(CLUSTER_PAGE).flags[at]! &= ~CLUSTER_PAGE_FLAGS.RESIDENT;
  }

  /** Takes pages out until `bytes` more fit the budget. False when not enough can go. */
  private room(bytes: number): boolean {
    while (this.residentBytes + bytes > this.budget) {
      if (!this.pickVictim()) return false;
      this.take(this.victim!, this.victimPage);
    }
    return true;
  }

  /**
   * The page to take out next ({@link victim}, {@link victimPage}): resident, not a root, held by no page, not drawn by
   * the latest marks, placed more than {@link GRACE} frames ago; the one drawn longest ago, then the finest. False when
   * there is none.
   */
  private pickVictim(): boolean {
    const drawn = this.host.table(CLUSTER_PAGE).drawn, marks = this.marks;
    let best = Infinity, bestLevel = Infinity;
    this.victim = null;
    for (const held of this.all) {
      const level = held.mesh.pages.level, top = held.mesh.levels - 1, handles = held.pages;
      for (let i = 0; i < handles.length; i++) {
        if (held.state[i] !== RESIDENT || held.holders[i] !== 0 || level[i] === top) continue;
        const last = drawn[handles[i]! & HANDLE_INDEX_MASK]!;
        if (last >= marks || this.frames - held.placed[i]! <= GRACE) continue;
        if (last < best || (last === best && level[i]! < bestLevel)) {
          best = last;
          bestLevel = level[i]!;
          this.victim = held;
          this.victimPage = i;
        }
      }
    }
    return this.victim !== null;
  }

  /** Whether every page `i` depends on is in. */
  private dependenciesIn(held: Held, i: number): boolean {
    const p = held.mesh.pages;
    for (let k = p.dependencyStart[i]!; k < p.dependencyStart[i + 1]!; k++) if (held.state[p.dependencies[k]!] !== RESIDENT) return false;
    return true;
  }

  /** Page `i` holds (`by` 1) or lets go of (`by` -1) the pages it depends on. */
  private hold(held: Held, i: number, by: 1 | -1): void {
    const p = held.mesh.pages;
    for (let k = p.dependencyStart[i]!; k < p.dependencyStart[i + 1]!; k++) held.holders[p.dependencies[k]!]! += by;
  }

  /** Page `i`'s bytes in the mesh's memory. */
  private inMemory(mesh: ClusterMesh, i: number): Uint8Array {
    const from = mesh.pages.byteOffset[i]!;
    return mesh.pageBytes!.subarray(from, from + mesh.pages.byteLength[i]!);
  }

  /** A page wanted had no room and nothing could go: said once a budget. */
  private full(): void {
    if (this.fullAt === this.budget) return;
    this.fullAt = this.budget;
    this.warn(`cluster pages a view wanted found no room within the quality tier's clusterMemory (${Math.round(this.budget / (1024 * 1024))} MB): the meshes draw their coarser clusters there`);
  }

  /**
   * Says once, by `material` (its name in quotes, as the caller words it), that the material has vertex code and what
   * a mesh drawn by clusters does with it (ruling R132): the code runs for what it hands the fragment code, and the
   * clusters' own position, normal and motion are the ones drawn, so nothing it moves is moved.
   */
  tellVertexCode(material: string): void {
    this.warn(`the material ${material} has vertex code, which moves nothing where its mesh draws by clusters (the code runs for what it hands the fragment code; the mesh's shadow, cast by its plain mesh, still moves by it)`);
  }

  private warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    console.warn(`[myco] ${message}`);
  }
}
