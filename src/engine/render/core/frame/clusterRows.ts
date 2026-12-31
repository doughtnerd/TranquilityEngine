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
 * is the model row's `data` (revision 11's reserved column). A page the port took is flagged resident. A page it did
 * not take is one of three things ({@link ClusterBytes.page}): *not now* (the core keeps a bounded number of bytes
 * between two frames), handed again the next frame; *no memory* in the module to take it with, which is "not now" said
 * once; or *no room* (its pool is full), after which no page that large is handed again, copied over to be refused,
 * until a page has left the pool or every page is handed again.
 *
 * **The pool's limit** is the device's: the port says it at the first frame and whenever the core's device is
 * replaced ({@link ClusterBytes.limit}; the core's own port sets the core's limit from the device's largest storage
 * binding and largest buffer then, 128 MiB where the device names none). The budget in effect is never more than
 * it, which is said once when the tier's is.
 *
 * **The views' threshold** (`write`'s second argument: the tier's `clusterPixelError` over its `lodBias`) is handed
 * to the port when it changes ({@link ClusterBytes.threshold}).
 *
 * **Drawn.** A mesh is drawn by its clusters ({@link drawn}) once its records and every page of its coarsest level
 * are in: those pages are the roots every cut ends in, so from then on there is always something to draw. Until
 * then the caller does not flag its drawables `CLUSTERED`, and they draw as the plain mesh and its LOD levels.
 *
 * **Not before the kernels are made** (the register's K57). The core asks for the kernels that cull and cut clusters
 * once it has a model row and a view that draws clusters (`clusters_early.rs`, "The kernels are asked for ahead"), and
 * makes a few pipelines a frame; a drawable flagged before that would be drawn by neither path. So the rows are written
 * at once and nothing is {@link drawn} until the core has no pipeline left to make for them (`corePipelines.ts`: on the
 * page and in a worker alike). That is waited for twice ({@link awaitKernels}): the first frame on a device makes the
 * layouts the kernels' keys are made of and asks for none, so its "nothing left to make" says nothing of them; the
 * frame after it asks. Once a device: a mesh that comes later finds them made, and a device replaced starts the wait again. The
 * answer is for every pipeline of the core, not the kernels' alone, so whatever else compiles meanwhile keeps the first
 * meshes plain longer (whole, only not by clusters); a pipeline that failed is not waited for.
 * - *Nor before a bin's own pipelines are* (task FX35, K57's end): its material's, over the clusters' vertices, in the
 *   geometry pass, the colour pass and the cascades. The core asks for them from the frame a drawable's mesh row names
 *   the model (`worldRows.ts` writes it as soon as both rows are made, and says so: {@link ClusterRows.linked}), while
 *   the drawable still draws plain; {@link ClusterRows.drawn} answers yes for that row only once the core has had a
 *   frame with it and has no pipeline left to make. So a row is plain for one frame at least, also where the device
 *   has the kernels and the very pipelines already (the answer is of a frame, and a frame later). A row that is not
 *   shown (its renderer disabled) names its model and is flagged the same way: the core asks for the bins of a
 *   hidden row too (FX36), so the frame it is first shown in draws it by its clusters. The wait is a row's own: one
 *   begun later never puts it off (FX37), and a row resolved again keeps what it had while it is drawn with the same
 *   batch and material rows (`worldRows.ts`' `useClusters`).
 * - *The wait starts again when the core asks for more* (FX34's third gap): the first frame a camera draws clusters
 *   after one in which none did (`Graphics.clusters` switched on, a first camera), and the first frame of a tier with
 *   cascades after one without (the shadow views' kernels are asked for only then). Every mesh draws plain meanwhile.
 * - *A kernel the device refused* never draws, and a mesh flagged then would be a hole. The core says which in its
 *   error ring and in a `PipelineDone` record that failed, of the early kernels' key range (`clusterKernels.ts`;
 *   {@link ClusterRows.prepare} reads the results ring while it waits): every mesh then draws plain until the device
 *   is replaced, said once. A core in a worker reads its own ring and says so in each frame's answer (FX36, protocol
 *   16: {@link LaterAnswers.kernelsRefused}), and the same holds for as long as it does.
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
 *   reads travel at once at most, and no more than find room together with those on their way). A page that lands is
 *   handed to the port when the budget has room for it, or once room is made.
 * - *Room is made* by taking out the page drawn longest ago, the finest first among equals: never a root, a page a
 *   resident or travelling page depends on, a page the wanted page itself depends on, a page the latest marks drew, or
 *   one placed in the last {@link GRACE} frames (its `drawn` is not of a frame it was in yet). Where all that may go is
 *   too little for the wanted page, nothing goes, it is neither read nor placed (the mesh draws its coarser clusters
 *   there: never a hole) and a warning says so once a budget. Room is made the same way where the pool, not the budget,
 *   has none: for a page a view wanted and for a root (a mesh whose root finds none draws plain, said once), never for
 *   a page of the first fill that no view asked for. (Only there may pages go in vain: a pool whose free bytes are
 *   enough but lie apart is found out by handing the page again after each.)
 * - *What may go is remembered* (that no page may, and how many bytes may in all) until a page comes in, leaves or
 *   travels, the marks step, or the grace of a page that only its grace kept in ends: a frame over its budget with
 *   nothing to take out looks at no page row, nor does a second page that finds no room under the same marks.
 * - *A read that fails* leaves its page out until every page is handed again. So does *a page the port took whose
 *   write the device refused* in the frame after ({@link ClusterBytes.unwritten}): it is out of the core already, and
 *   leaves here with the pages that rest on it.
 * - *A mesh whose roots can never all be in* (the read of one failed, the device refused one, or together they are more
 *   than the pool's limit) is given up once, by its name: it draws plain, its roots that are in leave the pool (with
 *   what rests on them), and nothing of it is handed, read or walked again until every page is handed again.
 *   Where only other meshes' roots leave its own no room, they wait for one of those to go, and no page is taken out
 *   for them meanwhile.
 *
 * **A device replaced, a pool lost.** The core's pool goes with its device, and the core says when it found its
 * pages' bytes gone (`cluster_state`): either way every page is out and the roots, then the rest as above, are
 * handed again, in the same {@link write}.
 *
 * **In a worker** (task W12b; {@link WorkerClusterBytes} over the port `workerCalls(host)`) records and pages go with
 * the frame's uploads, are counted in at once, and what the core says of them comes with the worker's answers, a frame or
 * more later (protocol 13). Everything above holds, with these differences:
 * - *the marks* are the worker core's, its page rows' `wanted` and `drawn` copied into the ones here, so many frames
 *   later that a page placed is kept as many more ({@link LaterAnswers.lag});
 * - *the pool's limit* is the one every WebGPU device has ({@link POOL_BYTES_DEFAULT}) until the worker has said its
 *   device's, with its first answer after a mesh's bytes;
 * - *a refusal* ({@link LaterAnswers.take}) undoes then what a refusal in the call never did: records refused take the
 *   mesh back to its plain mesh, and a page refused leaves again, as if it had been answered {@link PAGE_FULL};
 * - *a mesh is drawn by its clusters* ({@link ClusterRows.drawn}) only once the worker has said that its records and
 *   roots are in ({@link LaterAnswers.unanswered}): its plain mesh is drawn until then, a frame or two longer than on
 *   the page, so no frame has neither (K57);
 * - *after a device replaced*, which may be a worker replaced, the records are handed again with the pages.
 *
 * **Cost.** A World with no cluster mesh costs nothing a frame beyond a length check. A frame in which no mesh came
 * or went, no page landed and no marks wanted a page makes one call (`cluster_state`), writes nothing and allocates
 * nothing; marks that want a page cost a pass over the held meshes' page rows.
 */
import type { ClusterMesh, ClusterPageLanded, ClusterPageSource } from "../../../models/clusters/types";
import { CLUSTER_MODEL, CLUSTER_MODEL_FLAGS, CLUSTER_PAGE, CLUSTER_PAGE_FLAGS, TABLE_CLUSTER_MODEL, TABLE_CLUSTER_PAGE } from "../abi";
import { kernelRefused } from "../clusterKernels";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost, FrameCapacities } from "../CoreHost";
import type { ClusterCalls } from "../CoreMemory";
import { corePipelines } from "../corePipelines";
import { HostBuffers } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import type { RingVisitor } from "../rings";
import { workerCalls, type ClusterRefusal, type WorkerCalls } from "../workerCalls";
import { clusterRecords } from "./clusterRecords";

/** What the core says of its cluster store (`cluster_state`). */
export interface ClusterState {
  /** How many times the core found its pages' bytes gone: every page is handed again when it steps. */
  lost: number;
  /** The frame (the core's number) of the latest marks the page rows' `wanted` and `drawn` are up to; 0: none yet. */
  marks: number;
  /** The pages those marks wanted and found out of the pool. */
  wanted: number;
  /** The pages {@link ClusterBytes.unwritten} has to name. */
  unwritten: number;
  /**
   * What the port knows of the pool's limit beyond what {@link ClusterBytes.limit} answered: 0, nothing (that stands);
   * -1, that it was a guess, the core having said nothing yet; else the limit.
   */
  limit: number;
}

/** What a port whose core answers a frame or more after the call (a core in a worker) has to say, beyond {@link ClusterBytes.state}. */
export interface LaterAnswers {
  /** How many frames later than on the page the marks may come: a page placed is kept as many more ({@link GRACE}). */
  readonly lag: number;
  /** Whether {@link take} has a refusal to say. */
  readonly refused: boolean;
  /** Whether the core last said that the device it draws on refused a cluster kernel's pipeline (`clusterKernels.ts`). */
  readonly kernelsRefused: boolean;
  /** Says once each what the core did not take of what {@link ClusterBytes.records} and {@link ClusterBytes.page} answered taken. */
  take(each: (what: ClusterRefusal, model: number, page: number) => void): void;
  /** Whether the core has yet to say if it took model row `model`'s records and its page `page`, as last handed over. */
  unanswered(model: number, page: number): boolean;
}

/**
 * What a port answers of a page handed ({@link ClusterBytes.page}): not now, taken, no room until a page leaves, or no
 * memory to hand it over with, which a page that leaves gives none back of.
 */
export const PAGE_LATER = 0, PAGE_TAKEN = 1, PAGE_FULL = 2, PAGE_NO_MEMORY = 3;
export type PageAnswer = typeof PAGE_LATER | typeof PAGE_TAKEN | typeof PAGE_FULL | typeof PAGE_NO_MEMORY;

/** How a model's records and a page's bytes reach the core. */
export interface ClusterBytes {
  /** Why nothing crosses, for the path's list of what it cannot draw; `null` for a port that carries bytes. */
  readonly refusal: string | null;
  /**
   * Of a port whose core answers later (the file's header, "In a worker"); a device replaced may then have taken the
   * records too. Left out: every call answers for itself.
   */
  readonly later?: LaterAnswers;
  /**
   * Hands the core `mesh`'s node, group and cluster records for model row `model` (a handle). Returns what the row's
   * `data` column is to hold (not 0), or 0 when they did not cross.
   */
  records(model: number, mesh: ClusterMesh): number;
  /**
   * Hands the core page `index` of model row `model`: `bytes`, as the model pipeline built the page. {@link PAGE_TAKEN}
   * when it is in; {@link PAGE_LATER} when the core takes no more bytes before its next frame (the page is handed
   * again after it); {@link PAGE_FULL} when its pool has no room for a page this size: no page this large is handed
   * again until one has left; {@link PAGE_NO_MEMORY} when the module has no memory to take its bytes with: said once,
   * then as "not now".
   */
  page(model: number, index: number, bytes: Uint8Array): PageAnswer;
  /**
   * The most bytes of pages the core's pool holds on the device it draws on now: asked at the first frame and each
   * time that device is replaced (the core's own port sets its pool's limit from the device's then). `Infinity` for a
   * port with no bound to say.
   */
  limit(): number;
  /**
   * The error, in pixels, under which every cluster view draws a cluster and does not refine it (the quality tier's
   * `clusterPixelError` over its `lodBias`): handed when it changes, and again after a device is replaced.
   */
  threshold(pixels: number): void;
  /** Page `index` of model row `model` is taken out of the core's pool (nothing happens for one that is not in). */
  evict(model: number, index: number): void;
  /** Model row `model` is given back: the core forgets its records and its pages. */
  forget(model: number): void;
  /** The core's state, into `out`. */
  state(out: ClusterState): void;
  /**
   * The pages that were taken ({@link PAGE_TAKEN}) and are out all the same, because the device refused the write of
   * their bytes: as many as fit in `out`, two words each (the index of the model's row, the page's index). Returns how
   * many. Each is named until it is taken out ({@link evict}) or handed again.
   */
  unwritten(out: Uint32Array): number;
  /** The core's words for its last refusal ("" when it refused nothing). */
  why(): string;
}

/** What is said once when the module has no memory for a page's bytes. */
const NO_MEMORY = "the render core's module has no memory to take a cluster page with: the page is handed again each frame, and its mesh draws its coarser clusters, or as a plain mesh, until it is in";

/** Page reads travelling at once, at most (`render/clusters/streaming.ts`' default). */
export const FETCHES = 16;

/**
 * Frames ({@link ClusterRows.write}s) a page placed is kept before it may be taken out: the core's marks come back a
 * frame or more late, and a device drops an answer it held eight frames (`render-device`'s `READBACK_KEEP_FRAMES`), so
 * marks seen later than this were written with the page in.
 */
export const GRACE = 8;

/**
 * The views a frame draws clusters in at most, and the bins a frame has at most, each drawn in every cluster view
 * (`render-core`'s `clusters::layout::VIEWS_MOST` and `clusters::plan::BINS_A_FRAME`): what bounds the room
 * {@link ClusterRows.prepare} counts for the bins.
 */
const CLUSTER_VIEWS = 16;
const BINS_A_FRAME = 4096;
/**
 * The material rows a frame may draw by clusters (FX37), a row once for each lightmap atlas its meshes are of and once
 * for those of none: each is a bin a winding, and what turns an instance over is a
 * scale a script may change in any frame, so each counts as two of the frame's bins. A mesh whose rows would be more
 * draws plain (`worldRows.ts`): with a surface that has no bin it would have a hole, and none of its pipelines asked for.
 */
export const CLUSTER_SURFACES = BINS_A_FRAME / 2;
/**
 * The records a bin takes in a cluster view's draw list at most: one a phase, or, for each of the four keys its meshes may
 * make of it (with colours or not, with tangents or not; its lightmapped meshes are another bin's), one that asks for the pipeline ahead (`clusters/plan.rs`, "A
 * bin to come"); a bin that is drawn has three more keys.
 */
const RECORDS_A_BIN = 2 + 3;

const REFUSAL_BYTES = 256;
/** `cluster_state`'s words (`render-wasm/src/exports/clusters.rs`): the ones read here, and how many are asked for. */
const STATE_LOST = 0, STATE_MARKS = 6, STATE_WANTED = 8, STATE_REFUSAL = 10, STATE_UNWRITTEN = 11, STATE_WORDS = 12;
/** The pages the device refused that are asked for at once: two words each, after {@link STATE_WORDS}. */
const UNWRITTEN_AT_ONCE = 16;
/** `store::Refusal::NoMemory` and `StagingFull` (`render-core/src/clusters/store.rs`): {@link STATE_REFUSAL} says a refusal plus 1. */
const REFUSAL_NO_MEMORY = 4, REFUSAL_STAGING_FULL = 7;
/**
 * The pool's limit on a device that names no limit (`store::POOL_BYTES_MOST`: `maxStorageBufferBindingSize`'s default
 * in WebGPU, 128 MiB), and the most the core takes (`store::POOL_BYTES_EVER`: a cluster's index bytes are addressed by
 * a `u32` byte offset).
 */
const POOL_BYTES_DEFAULT = 128 * 1024 * 1024, POOL_BYTES_EVER = 2 ** 31;
/** The frames that may be with a worker unanswered (`worker/pacing.ts`' `MAX_FRAMES_IN_FLIGHT`). */
const WORKER_LAG = 2;
const decoder = new TextDecoder();

/** The port of the render core: its `cluster_records` and `cluster_page` exports (`render-wasm/src/exports/clusters.rs`). */
export class CoreClusterBytes implements ClusterBytes {
  private readonly asked = new Uint8Array(REFUSAL_BYTES);
  private readonly words = new Uint8Array(STATE_WORDS * 4);
  /** {@link words} with room for {@link UNWRITTEN_AT_ONCE} pages after them. */
  private readonly wordsAndPages = new Uint8Array((STATE_WORDS + 2 * UNWRITTEN_AT_ONCE) * 4);
  private view: DataView | null = null;

  constructor(private readonly host: CoreHost) {}

  readonly refusal = null;

  records(model: number, mesh: ClusterMesh): number {
    return this.block(model, new Uint8Array(clusterRecords(mesh).buffer)) ?? 0;
  }

  /** {@link records} of a mesh whose block is written already (`clusterRecords.ts`); null: the module has no memory to stage it. */
  block(model: number, block: Uint8Array): number | null {
    const at = this.staged(block);
    return at === 0 ? null : (this.calls().cluster_records?.(model, at, block.byteLength) ?? 0) >>> 0;
  }

  page(model: number, index: number, bytes: Uint8Array): PageAnswer {
    const call = this.calls().cluster_page;
    if (call === undefined) return PAGE_FULL;
    const at = this.staged(bytes);
    // (no room in the module's memory to copy the page to)
    if (at === 0) return PAGE_NO_MEMORY;
    if (call(model, index, at, bytes.byteLength) >>> 0 === 1) return PAGE_TAKEN;
    // the store's last refusal is this one: only bytes waiting for the core's frame are a "not now"
    const refusal = this.word(STATE_REFUSAL) - 1;
    return refusal === REFUSAL_STAGING_FULL ? PAGE_LATER : refusal === REFUSAL_NO_MEMORY ? PAGE_NO_MEMORY : PAGE_FULL;
  }

  limit(): number {
    const call = this.calls().cluster_pool_limit;
    if (call === undefined) return Infinity;
    // The pool is one buffer, bound whole as a storage binding: the device's smaller of the two limits. A device
    // that says neither (the null device) has WebGPU's default binding size, which is also the core's own default.
    const host = this.host, binding = host.deviceLimit("maxStorageBufferBindingSize"), buffer = host.deviceLimit("maxBufferSize");
    const device = binding !== 0 && buffer !== 0 ? Math.min(binding, buffer) : binding !== 0 ? binding : buffer;
    return call(device === 0 ? POOL_BYTES_DEFAULT : Math.min(device, POOL_BYTES_EVER)) >>> 0;
  }

  threshold(pixels: number): void {
    this.calls().cluster_pixel_error?.(pixels);
  }

  evict(model: number, index: number): void {
    this.calls().cluster_page?.(model, index, 0, 0);
  }

  forget(model: number): void {
    this.calls().cluster_records?.(model, 0, 0);
  }

  state(out: ClusterState): void {
    out.lost = out.marks = out.wanted = out.unwritten = out.limit = 0;
    const call = this.calls().cluster_state;
    if (call === undefined) return;
    const at = this.stateAt();
    if (at === 0) {
      // no room to be answered in: the count alone, which the call returns
      out.lost = call(0, 0) >>> 0;
      return;
    }
    const view = this.view!;
    out.lost = view.getUint32(at + STATE_LOST * 4, true);
    out.marks = view.getUint32(at + STATE_MARKS * 4, true);
    out.wanted = view.getUint32(at + STATE_WANTED * 4, true);
    out.unwritten = view.getUint32(at + STATE_UNWRITTEN * 4, true);
  }

  unwritten(out: Uint32Array): number {
    const at = this.stateAt(this.wordsAndPages);
    if (at === 0) return 0;
    const view = this.view!;
    const count = Math.min(view.getUint32(at + STATE_UNWRITTEN * 4, true), UNWRITTEN_AT_ONCE, out.length >> 1);
    for (let k = 0; k < 2 * count; k++) out[k] = view.getUint32(at + (STATE_WORDS + k) * 4, true);
    return count;
  }

  /** `cluster_state`'s words as the core says them now, as many as `words` holds: their address ({@link view} reads them), 0 when there was no room to be answered in. */
  private stateAt(words = this.words): number {
    const call = this.calls().cluster_state;
    if (call === undefined) return 0;
    // (the words handed over are zeros: a build of the module that says fewer words leaves the rest 0)
    const at = this.staged(words);
    if (at === 0) return 0;
    call(at, words.byteLength);
    const buffer = this.host.buffer();
    if (this.view === null || this.view.buffer !== buffer) this.view = new DataView(buffer);
    return at;
  }

  /** Word `index` of the core's state now; 0 when it could not be read. */
  private word(index: number): number {
    const at = this.stateAt();
    return at === 0 ? 0 : this.view!.getUint32(at + index * 4, true);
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

/**
 * The port of a core in a worker (the file's header, "In a worker"): what the page's module has no call for goes with the
 * frame's uploads, and what the core says of it comes with the worker's answers. The model row's handle stands for the
 * token the worker's core will give, which the worker puts in the row's `data` in its place. The pool's room is counted
 * here too, so that a page there is none for is known to be before it is sent.
 */
export class WorkerClusterBytes implements ClusterBytes {
  readonly refusal = null;
  readonly later: LaterAnswers;
  /** The bytes of each page handed and not taken out, by model row and page index, and their sum. */
  private readonly sizes = new Map<number, Map<number, number>>();
  private used = 0;

  constructor(private readonly calls: WorkerCalls) {
    const { clusters } = calls;
    this.later = {
      lag: WORKER_LAG,
      get refused() {
        return clusters.refused;
      },
      get kernelsRefused() {
        return clusters.kernelsRefused;
      },
      take: (each) => clusters.take(each),
      unanswered: (model, page) => clusters.unanswered(model, page),
    };
  }

  records(model: number, mesh: ClusterMesh): number {
    this.empty(model); // (the core lets the pages of a model whose records it takes anew go)
    this.calls.clusterRecords(model, new Uint8Array(clusterRecords(mesh).buffer));
    return model;
  }

  page(model: number, index: number, bytes: Uint8Array): PageAnswer {
    const size = Math.ceil(bytes.byteLength / 4) * 4;
    this.evictCount(model, index);
    if (this.used + size > this.limit()) return PAGE_FULL;
    if (!this.calls.clusterPage(model, index, bytes)) return PAGE_LATER;
    let pages = this.sizes.get(model);
    if (pages === undefined) this.sizes.set(model, (pages = new Map()));
    pages.set(index, size);
    this.used += size;
    return PAGE_TAKEN;
  }

  /** What the worker said its device's pool holds; until it has, what every device's does. */
  limit(): number {
    return this.calls.clusters.limit || POOL_BYTES_DEFAULT;
  }

  threshold(pixels: number): void {
    this.calls.clusterPixelError(pixels);
  }

  evict(model: number, index: number): void {
    this.evictCount(model, index);
    this.calls.clusterPageFree(model, index);
  }

  private evictCount(model: number, index: number): void {
    const pages = this.sizes.get(model), size = pages?.get(index);
    if (size === undefined) return;
    pages!.delete(index);
    this.used -= size;
  }

  private empty(model: number): void {
    const pages = this.sizes.get(model);
    if (pages === undefined) return;
    for (const size of pages.values()) this.used -= size;
    this.sizes.delete(model);
  }

  forget(model: number): void {
    this.empty(model);
    this.calls.clusterRecordsFree(model);
  }

  state(out: ClusterState): void {
    const { lost, marks, wanted, limit } = this.calls.clusters;
    out.lost = lost;
    out.marks = marks;
    out.wanted = wanted;
    out.unwritten = 0; // (said by {@link later})
    out.limit = limit || -1;
  }

  unwritten(): number {
    return 0;
  }

  why(): string {
    return "";
  }
}

/** Bytes as whole megabytes, for a warning. */
const megabytes = (bytes: number): number => Math.round(bytes / (1024 * 1024));

/** A page's place: out, its read travelling, in the core, or out because its read failed or the device refused its write. */
const ABSENT = 0, LOADING = 1, RESIDENT = 2, FAILED = 3;
/** A read slot: free, its read travelling, or landed and waiting for the next {@link ClusterRows.write}. */
const SLOT_FREE = 0, SLOT_TRAVELLING = 1, SLOT_LANDED = 2;

/**
 * The cluster kernels on the core's device ({@link ClusterRows.awaitKernels}): no frame with a model row and a camera
 * yet; their layouts being made by such a frame; asked for by a frame after it; made; one of them refused by the device.
 */
const KERNELS_UNASKED = 0, KERNELS_LAID_OUT = 1, KERNELS_ASKED = 2, KERNELS_MADE = 3, KERNELS_REFUSED = 4;
/** What a frame's rows make the core ask the kernels for ({@link ClusterRows.awaitKernels}): a camera's views, the cascades' shadow views. */
const FOR_CAMERAS = 1, FOR_CASCADES = 2;

interface Held {
  readonly mesh: ClusterMesh;
  /** What a warning calls the mesh. */
  readonly called: string;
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
  /** The core has said, in its call or later, that it took the records and the roots that are in ({@link ClusterRows.hear}). */
  known: boolean;
  /** The pages in memory are still to be offered, the coarsest first, while the budget has room. */
  fill: boolean;
  /** By page index: `ABSENT`, `LOADING`, `RESIDENT` or `FAILED`. */
  readonly state: Uint8Array;
  /** By page index: the resident or travelling pages that depend on it. It stays in while there is one. */
  readonly holders: Uint32Array;
  /** By page index: the {@link ClusterRows.write} it was placed in. */
  readonly placed: Uint32Array;
  /** By page index: whether it may go once those that depend on it have ({@link ClusterRows.countFree}: 1, else 0). */
  readonly mayGo: Uint8Array;
}

/** See the file's header. One per core host. */
export class ClusterRows {
  private readonly held = new Map<ClusterMesh, Held>();
  /** The held meshes again, to walk without an iterator. */
  private readonly all: Held[] = [];
  /** Meshes whose rows are still to make or whose bytes are still to cross. */
  private readonly waiting = new Set<ClusterMesh>();
  private readonly bytes: ClusterBytes;
  /** A mesh has all its roots in, of which the core has yet to say so ({@link hear}). */
  private unheard = false;
  /** How far the kernels are (`KERNELS_*`), and the mark of the rows the step waits for (`corePipelines.ts`). */
  private kernels = KERNELS_UNASKED;
  private kernelsMark = 0;
  /** What the rows of the frame before made the core ask the kernels for (`FOR_*`). */
  private asked = 0;
  /** The cameras that draw clusters in the frame ({@link prepare}). */
  private cameras = 0;
  /**
   * The waits of the mesh rows that began to name their models ({@link linked}), each the {@link write} it began after
   * and the mark of that frame's rows: the one whose answer is out (`waitAt`, 0: none), kept until it is answered
   * however many begin meanwhile (a core in a worker answers a frame or two later, FX37); and the last begun since
   * (`nextAt`, 0: none), which ends with it those begun between. `madeAt`: the last whose pipelines are all made.
   */
  private waitAt = 0;
  private waitMark = 0;
  private nextAt = 0;
  private nextMark = 0;
  private madeAt = 0;
  /** Reads the results ring for an early kernel the device refused, into {@link refused} ({@link prepare}). Made once. */
  private readonly refusedKernel: RingVisitor = (opcode, data, at) => {
    if (kernelRefused(opcode, data, at)) this.refused = true;
  };
  private refused = false;
  /** {@link GRACE}, and what the port's marks may be later still. */
  private readonly grace: number;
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
  /** The roots' share of {@link residentBytes}: what no page wanted can take the place of. */
  private pinnedBytes = 0;
  private budget = Infinity;
  /**
   * The most bytes of pages the port's pool holds ({@link ClusterBytes.limit}): asked at the first {@link write} and
   * when the core's device was replaced (-1: not asked yet). The budget in effect is never more.
   */
  private poolLimit = -1;
  /** The budget in effect is the pool's limit, not the one {@link write} was given. */
  private clamped = false;
  /** The budget and the limit a larger budget was last said of, the budget {@link full} last warned of, and the limits {@link full} and {@link rootless} did. */
  private clampedBudget = -1;
  private clampedLimit = -1;
  private fullAt = -1;
  private fullPoolAt = -1;
  private rootlessAt = -1;
  /**
   * The smallest page the port had no room for ({@link PAGE_FULL}) since a page last left it; `Infinity`: none. A page
   * this large is not handed (copied over to be refused) until one has left.
   */
  private refusedBytes = Infinity;
  /** The threshold the port was last handed ({@link ClusterBytes.threshold}); 0: none. */
  private pixelError = 0;
  /**
   * Steps whenever a page comes in, leaves, or starts or stops travelling. What {@link pickVictim} answers changes
   * only when it does, when the marks step, or when a page's {@link GRACE} ends: until then "no page may go" stands
   * (`noVictim*`), and no page row is looked at.
   */
  private moves = 0;
  private noVictimMoves = -1;
  private noVictimMarks = -1;
  /** The {@link write} from which a page that only its grace keeps in may go. */
  private noVictimUntil = 0;
  /** What {@link countFree} last counted, and what it stands by, as `noVictim*`. */
  private freeBytes = 0;
  private freeMoves = -1;
  private freeMarks = -1;
  private freeUntil = 0;
  /** The core's marks the wanted pages were last asked for from. */
  private marks = 0;
  private readonly state: ClusterState = { lost: 0, marks: 0, wanted: 0, unwritten: 0, limit: 0 };
  /** What {@link ClusterBytes.unwritten} answers in. */
  private readonly named = new Uint32Array(2 * UNWRITTEN_AT_ONCE);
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
    const worker = workerCalls(host);
    this.bytes = bytes ?? (worker ? new WorkerClusterBytes(worker) : new CoreClusterBytes(host));
    this.grace = GRACE + (this.bytes.later?.lag ?? 0);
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

  /**
   * `mesh` is drawn by something: its rows are made at the next {@link write}. `name`: what a warning calls it (the
   * mesh asset of the renderer that draws it first).
   */
  acquire(mesh: ClusterMesh, name = ""): void {
    const held = this.held.get(mesh);
    if (held !== undefined) {
      held.uses++;
      return;
    }
    const count = mesh.pages.count;
    const made: Held = {
      mesh,
      called: name === "" ? "a cluster mesh" : `the cluster mesh "${name}"`,
      uses: 1,
      model: 0,
      pages: new Uint32Array(0),
      data: 0,
      refusedAt: -1,
      roots: 0,
      known: false,
      fill: true,
      state: new Uint8Array(count),
      holders: new Uint32Array(count),
      placed: new Uint32Array(count),
      mayGo: new Uint8Array(count),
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
    for (let i = 0; i < held.state.length; i++) if (held.state[i] === RESIDENT) this.count(held, i, -1);
    // its pages leave the pool with its records: a page the pool had no room for may fit now
    this.refusedBytes = Infinity;
    this.moves++;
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
   * A drawable's mesh row names a cluster model from this frame on (the caller wrote `Mesh.cluster_model`, after this
   * frame's {@link write}), so the core asks for the pipelines of the bins the drawable will draw in. Returns the wait
   * that begins, for {@link drawn}: over once the core has had a frame with the row and has no pipeline left to make.
   */
  linked(): number {
    const at = this.frames, mark = corePipelines(this.host).mark();
    if (this.waitAt === 0 || this.waitAt === at) {
      this.waitAt = at;
      this.waitMark = mark;
    } else {
      this.nextAt = at;
      this.nextMark = mark;
    }
    return at;
  }

  /**
   * Whether `mesh` is drawn by its clusters: its records and the pages of its coarsest level are known to be in the core,
   * which has made its cluster kernels and, for a drawable whose wait is `since` ({@link linked}), every pipeline it
   * asked for since. Its drawables are flagged `CLUSTERED` only then.
   */
  drawn(mesh: ClusterMesh, since = 0): boolean {
    const held = this.held.get(mesh);
    return held !== undefined && this.kernels === KERNELS_MADE && this.madeAt >= since && held.data !== 0 && held.roots === 0 && held.known;
  }

  /**
   * Before `frame_begin`: the tables' rows reserved and counted, and the room the cluster views' bins take in the
   * cameras' draw list (`listRoom.ts`: a kind's draws that are no range are its feed's to count into
   * `Capacities.ranges`, which gives a list two records a row). `surfaces`: the material rows that may be drawn by
   * clusters this frame, flagged yet or not; `cameras`: the cameras the frame draws. A material row is a bin, and a
   * second where an instance mirrors; a cluster view has {@link RECORDS_A_BIN} records of each at most, within what
   * the core's cluster plan has of each.
   */
  prepare(capacities: FrameCapacities, surfaces = 0, cameras = 0): void {
    this.cameras = cameras;
    if (this.models === 0) return;
    const later = this.bytes.later;
    if (later !== undefined) {
      // a core in a worker says in its answers whether the device it draws on now refused one (FX36): for as long
      // as it says so (the answers of another device say otherwise, and the kernels are waited for anew)
      if (later.kernelsRefused) {
        if (this.kernels !== KERNELS_REFUSED) this.refuse();
      } else if (this.kernels === KERNELS_REFUSED) this.kernels = KERNELS_UNASKED;
    } else if (this.kernels === KERNELS_LAID_OUT || this.kernels === KERNELS_ASKED) {
      // while the kernels are waited for: whether the frame before said that the device refused one (its records are
      // still the ring's until `frame_begin`)
      this.host.readResults(this.refusedKernel);
      if (this.refused) {
        this.refused = false;
        this.refuse();
      }
    }
    // (a row gives a list two records, and a surface may be two bins)
    capacities.ranges += Math.min(surfaces, CLUSTER_SURFACES) * RECORDS_A_BIN * Math.min(cameras, CLUSTER_VIEWS);
    capacities.clusterModels = Math.max(capacities.clusterModels ?? 0, this.models);
    capacities.clusterPages = Math.max(capacities.clusterPages ?? 0, this.pages);
    if (this.models > this.reservedModels && this.host.reserve(TABLE_CLUSTER_MODEL, this.models - this.reservedModels)) this.reservedModels = this.models;
    if (this.pages > this.reservedPages && this.host.reserve(TABLE_CLUSTER_PAGE, this.pages - this.reservedPages)) this.reservedPages = this.pages;
  }

  /**
   * Between `frame_begin` and `plan`: rows made for meshes that have none, records handed to the port, and the pages
   * streamed (the file's header): the pages in the core stay under `budgetBytes` (the tier's `clusterMemory`; none
   * when left out) and under what the core's pool holds on its device, roots apart. `pixelError`: the error in pixels
   * under which the views draw a cluster and do not refine it (the tier's `clusterPixelError` over its `lodBias`),
   * handed to the core when it changes; 0 (left out) says none, and the core keeps its own.
   */
  write(budgetBytes = Infinity, pixelError = 0): void {
    if (this.models === 0) {
      if (this.kernels !== KERNELS_MADE && this.kernels !== KERNELS_REFUSED) this.kernels = KERNELS_UNASKED;
      return;
    }
    this.frames++;
    const attaches = this.host.deviceAttaches, state = this.state;
    const replaced = attaches !== this.attaches;
    if (replaced) this.unask();
    // the pool's limit is its device's: asked once a device
    if (replaced || this.poolLimit < 0) this.poolLimit = this.bytes.limit();
    this.bytes.state(state);
    if (state.limit > 0 && state.limit !== this.poolLimit) {
      this.poolLimit = state.limit;
      this.refusedBytes = Infinity; // (a page was held against another)
    }
    this.clamped = budgetBytes > this.poolLimit;
    if (this.clamped) {
      // (a budget left out is none of the tier's: nothing to say)
      if (state.limit >= 0 && budgetBytes !== Infinity && (budgetBytes !== this.clampedBudget || this.poolLimit !== this.clampedLimit)) {
        this.clampedBudget = budgetBytes;
        this.clampedLimit = this.poolLimit;
        const mb = megabytes(this.poolLimit);
        this.warn(`the quality tier's clusterMemory (${megabytes(budgetBytes)} MB) is more than the render core's cluster pool holds on this device (${mb} MB): cluster pages stream within ${mb} MB`);
      }
      budgetBytes = this.poolLimit;
    }
    this.budget = budgetBytes;
    if (pixelError > 0 && (replaced || pixelError !== this.pixelError)) {
      this.pixelError = pixelError;
      this.bytes.threshold(pixelError);
    }
    // the pool went with the device, or the core found its pages' bytes gone: every page again
    if (replaced || state.lost !== this.lost) {
      this.attaches = attaches;
      this.lost = state.lost;
      this.again(replaced);
    } else if (state.unwritten !== 0) this.drop();
    const later = this.bytes.later;
    if (later?.refused) later.take(this.refusedLater);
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
          } else this.recordless(held, this.bytes.refusal ?? (this.bytes.why() || "the module has no memory for them"));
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
    if (this.unheard) this.hear();
    if (this.kernels !== KERNELS_REFUSED) this.awaitKernels();
    // the rows that named their model in an earlier frame: what the core asked for with them is made
    if (this.waitAt !== 0) {
      const settled = corePipelines(this.host).settled();
      while (this.waitAt !== 0 && settled >= this.waitMark) {
        this.madeAt = this.waitAt;
        this.waitAt = this.nextAt;
        this.waitMark = this.nextMark;
        this.nextAt = 0;
        this.versionNow++;
      }
    }
  }

  /** The device refused a cluster kernel's pipeline: no mesh is {@link drawn} on it, which is said once. */
  private refuse(): void {
    if (this.kernels === KERNELS_MADE) this.versionNow++;
    this.kernels = KERNELS_REFUSED;
    this.warn("the device refused the pipeline of a cluster kernel (the render core's error names it): meshes with clusters draw as plain meshes on this device");
  }

  /** The kernels are to be waited for anew (another device, or a frame the core asked for none in): no mesh is {@link drawn} meanwhile. */
  private unask(): void {
    if (this.kernels === KERNELS_MADE) this.versionNow++;
    this.kernels = KERNELS_UNASKED;
  }

  /**
   * A step nearer to the cluster kernels being made on the core's device (the file's header, "Not before the kernels
   * are made"), after the frame's rows were written: a frame with a model row and a camera that draws clusters lays
   * the kernels out, one after it asks for them, and each is waited for until the core has nothing left to make. A
   * frame with neither, before they are made, starts again: the core asked for nothing in it. So does a frame that
   * makes the core ask for what the frame before did not, made or not (FX34's third gap): the views' kernels and
   * bins after a frame no camera drew clusters in (`Graphics.clusters` switched on), the shadow views' in the first
   * frame of a tier with cascades. Every mesh draws plain until that is made too.
   */
  private awaitKernels(): void {
    let listed = false;
    for (let i = 0; i < this.all.length && !listed; i++) listed = this.all[i]!.model !== 0;
    // (`CoreHost.settings` is the frame's by now: the core gives the sun cascades on a tier of more than one)
    const asks = !listed || this.cameras === 0 ? 0 : FOR_CAMERAS | ((this.host.settings.shadowCascades ?? 0) > 1 ? FOR_CASCADES : 0);
    const more = (asks & ~this.asked) !== 0;
    this.asked = asks;
    if (more) this.unask();
    if (this.kernels === KERNELS_MADE) return;
    if (asks === 0) {
      this.kernels = KERNELS_UNASKED;
      return;
    }
    const pipelines = corePipelines(this.host);
    if (this.kernels !== KERNELS_UNASKED && pipelines.settled() < this.kernelsMark) return;
    if (++this.kernels === KERNELS_MADE) this.versionNow++;
    else this.kernelsMark = pipelines.mark();
  }

  /** Meshes with every root in are drawn by their clusters from here on, once the core is known to have taken what was handed. */
  private hear(): void {
    const later = this.bytes.later;
    this.unheard = false;
    for (const held of this.all) {
      if (held.known || held.data === 0 || held.roots !== 0) continue;
      if (later !== undefined && this.open(later, held)) this.unheard = true;
      else {
        held.known = true;
        this.versionNow++;
      }
    }
  }

  /** Whether the core has yet to answer for `held`'s records or one of its roots. */
  private open(later: LaterAnswers, held: Held): boolean {
    const { count, level } = held.mesh.pages, top = held.mesh.levels - 1;
    for (let i = 0; i < count; i++) if (level[i] === top && later.unanswered(held.model, i)) return true;
    return false;
  }

  /** The host is gone, and its rows and the core's records with it: nothing is held, and nothing is given back. */
  forget(): void {
    this.held.clear();
    this.all.length = 0;
    this.waiting.clear();
    this.models = this.pages = this.reservedModels = this.reservedPages = 0;
    this.residentBytes = this.pinnedBytes = 0;
    this.refusedBytes = Infinity;
    this.poolLimit = -1;
    this.pixelError = 0;
    this.kernels = KERNELS_UNASKED;
    this.asked = 0;
    this.waitAt = this.nextAt = 0;
    this.moves++;
    this.versionNow++;
    this.changes++;
  }

  /**
   * Every page the port took is to be handed again: none is resident, here or in the core (a page the core still
   * counted in, whose bytes this frame cannot hand it, would be found lost by its next frame, and everything handed a
   * second time). A page whose read failed is read again. `replaced`: the device was.
   */
  private again(replaced: boolean): void {
    for (const held of this.all) {
      if (held.model === 0) continue;
      this.allOut(held);
      if (replaced && this.bytes.later) held.data = 0; // the records too: the core may be another
    }
    // what the pool refused was another's to refuse: a page that large is offered to this one (with nothing in, no
    // page leaves to say so)
    this.refusedBytes = Infinity;
    this.versionNow++;
    this.changes++;
  }

  /** Every page of `held` is out, here and in the core, and is to be handed again. */
  private allOut(held: Held): void {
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

  /** What a core in a worker did not take after all ({@link LaterAnswers}): done here as when a core on the page answers so in the call. */
  private readonly refusedLater = (what: ClusterRefusal, model: number, i: number): void => {
    const held = this.all.find((one) => one.model === model);
    if (held === undefined || held.data === 0) return;
    if (what === "records") {
      this.allOut(held);
      this.bytes.forget(model);
      held.data = 0;
      this.host.table(CLUSTER_MODEL).data[this.host.meshes.markWritten(CLUSTER_MODEL, model)] = 0;
      this.versionNow++;
      return this.recordless(held, "its worker says why");
    }
    if (held.state[i] !== RESIDENT) return;
    if (what === "unwritten") return this.writeRefused(held, i);
    this.takeWith(held, i);
    this.refusedBytes = Math.min(this.refusedBytes, held.mesh.pages.byteLength[i]!);
    if (held.mesh.pages.level[i] !== held.mesh.levels - 1) return; // (the marks ask for it, as for any page out)
    if (held.roots++ === 0) this.versionNow++;
    this.waiting.add(held.mesh);
  };

  /** The core refused `held`'s records: they are offered again when a mesh's rows are given back; until then it has no more room than it had. */
  private recordless(held: Held, why: string): void {
    held.refusedAt = this.changes;
    this.warn(`${held.called}'s records did not reach the render core (${why}): it draws as a plain mesh`);
  }

  /** The device refused the write of resident page `i`, which is out of the core. */
  private writeRefused(held: Held, i: number): void {
    if (held.state[i] === RESIDENT) this.takeWith(held, i);
    if (held.mesh.pages.level[i] === held.mesh.levels - 1) {
      this.giveUp(held, `the device refused ${held.called}'s coarsest page: it draws as a plain mesh`);
    } else {
      held.state[i] = FAILED;
      this.warn(`the device refused a page of ${held.called}: it draws its coarser clusters there`);
    }
  }

  /**
   * Takes out here what is out in the core: the pages the port took whose write the device refused, each with the
   * pages that rest on it. None is handed again until every page is: a device refuses a write for what it is (its
   * buffer is no more), not for want of room.
   */
  private drop(): void {
    for (let count = this.bytes.unwritten(this.named); count !== 0; count = this.bytes.unwritten(this.named)) {
      let dropped = false;
      for (let k = 0; k < count; k++) {
        const row = this.named[2 * k]!, i = this.named[2 * k + 1]!;
        const held = this.all.find((one) => (one.model & HANDLE_INDEX_MASK) === row);
        // (out already: it rested on one named before it)
        if (held === undefined || held.state[i] === FAILED) continue;
        dropped = true;
        this.writeRefused(held, i);
      }
      // (nothing here answers for what is left)
      if (!dropped) return;
    }
  }

  /** {@link take}s resident page `i`, after the resident pages that rest on it. */
  private takeWith(held: Held, i: number): void {
    const pages = held.mesh.pages;
    for (let on = 0; on < pages.count && held.holders[i] !== 0; on++) {
      if (held.state[on] !== RESIDENT) continue;
      for (let k = pages.dependencyStart[on]!; k < pages.dependencyStart[on + 1]!; k++) {
        if (pages.dependencies[k] !== i) continue;
        this.takeWith(held, on);
        break;
      }
    }
    this.take(held, i);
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
   * Hands the port each root that is out: from the mesh's bytes, else by a read. A root goes in whatever is in: where
   * the pool has no room for it, pages that may go are taken out first. Stops at the first one that is not taken or
   * there is no read slot for: not now (the core takes more after its next frame), or no room and nothing to take out
   * (said once: the mesh draws plain until a page leaves). None is handed while they cannot all be in: with more
   * bytes than the pool ever holds the mesh is given up ({@link giveUp}), and with more than the roots that are in
   * leave of it they wait for some of those to go.
   */
  private handRoots(held: Held): void {
    const mesh = held.mesh, pages = mesh.pages, top = mesh.levels - 1, source = mesh.pageSource;
    let all = 0, out = 0;
    for (let i = 0; i < pages.count; i++) {
      if (pages.level[i] !== top) continue;
      all += pages.byteLength[i]!;
      if (held.state[i] !== RESIDENT) out += pages.byteLength[i]!;
    }
    // (a limit that is a guess gives no mesh up: the core says its own with the answer to the records)
    if (this.state.limit < 0 && this.pinnedBytes + out > this.poolLimit) return;
    if (all > this.poolLimit) {
      const mb = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);
      return this.giveUp(held, `${held.called} has coarsest pages of ${mb(all)} MB, more than the render core's cluster pool ever holds on this device (${mb(this.poolLimit)} MB): it draws as a plain mesh`);
    }
    if (this.pinnedBytes + out > this.poolLimit) return this.rootless();
    for (let i = 0; i < pages.count; i++) {
      if (pages.level[i] !== top || held.state[i] !== ABSENT) continue;
      if (mesh.pageBytes !== null) {
        const answer = this.placeEvicting(held, i, null);
        if (answer === PAGE_FULL) this.rootless();
        if (answer !== PAGE_TAKEN) return;
      } else {
        // (not read to be refused: the pool has no room for it once the reads on their way have landed. It waits for
        // those, one of which may fail; with none on its way there is no room for good)
        const travelling = this.travelling();
        if (this.hopeless(held, i, travelling) || !this.enough(held, i, this.poolLimit, travelling)) {
          if (travelling === 0) this.rootless();
          return;
        }
        if (source === undefined || !this.read(held, i, source)) return;
      }
    }
  }

  /**
   * `held`'s roots can never all be in: `why` is said, those that are in leave the pool, one that travels is not
   * placed when it lands, and the mesh waits for nothing until every page is handed again ({@link again}).
   */
  private giveUp(held: Held, why: string): void {
    const pages = held.mesh.pages, top = held.mesh.levels - 1;
    let roots = 0;
    for (let i = 0; i < pages.count; i++) {
      if (pages.level[i] !== top) continue;
      roots++;
      if (held.state[i] === RESIDENT) this.takeWith(held, i);
      else if (held.state[i] === LOADING) this.hold(held, i, -1);
      held.state[i] = FAILED;
    }
    if (held.roots === 0) this.versionNow++;
    held.roots = roots;
    this.waiting.delete(held.mesh);
    this.warn(why);
  }

  /**
   * Hands the port the pages in memory that are not roots, the coarsest levels first, each while its dependencies are
   * in and the budget has room for it; a page the pool has no room for is left to the marks (nothing is taken out for
   * a page no view asked for). False when the port took one not now (the rest are offered the next frame) or the
   * mesh's bytes are not in memory (yet).
   */
  private handRest(held: Held): boolean {
    const mesh = held.mesh, pages = mesh.pages;
    if (mesh.pageBytes === null) return mesh.pageSource !== undefined;
    for (let level = mesh.levels - 2; level >= 0; level--) {
      for (let i = 0; i < pages.count; i++) {
        if (pages.level[i] !== level || held.state[i] !== ABSENT) continue;
        if (!this.dependenciesIn(held, i)) continue; // (left out with what it rests on)
        if (this.residentBytes + pages.byteLength[i]! > this.budget) continue;
        if (this.place(held, i, null) === PAGE_LATER) return false;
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
      if (!this.room(held, i)) this.full(this.clamped);
      else if (this.placeEvicting(held, i, null) === PAGE_FULL) this.full(true);
    } else if (mesh.pageSource !== undefined) {
      // (not read to find no room: neither within the budget nor in the pool, once the reads on their way have landed)
      const travelling = this.travelling();
      if (!this.enough(held, i, this.budget, travelling)) this.full(this.clamped);
      else if (this.hopeless(held, i, travelling)) this.full(true);
      else this.read(held, i, mesh.pageSource);
    }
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
      if (held.data === 0) {
        this.abandon(held, i, ABSENT); // (its records went, or are to go again: no page goes before them)
        continue;
      }
      const mesh = held.mesh, root = mesh.pages.level[i] === mesh.levels - 1;
      if (bytes === null && root) this.giveUp(held, `${held.called}'s coarsest page could not be read: it draws as a plain mesh`);
      else if (bytes === null) {
        this.abandon(held, i, FAILED);
        this.warn(`${held.called}'s page could not be read: it draws its coarser clusters there`);
      } else if (!this.dependenciesIn(held, i)) this.abandon(held, i, ABSENT);
      else if (!root && !this.room(held, i)) {
        this.abandon(held, i, ABSENT);
        this.full(this.clamped);
      } else {
        const answer = this.placeEvicting(held, i, bytes);
        if (answer === PAGE_TAKEN) continue;
        this.abandon(held, i, ABSENT);
        if (answer === PAGE_FULL) {
          if (root) this.rootless();
          else this.full(true);
        }
      }
    }
  }

  /** A travelling page that is not placed. */
  private abandon(held: Held, i: number, state: number): void {
    held.state[i] = state;
    this.hold(held, i, -1);
  }

  /**
   * Hands the port page `i` (`bytes`; null: from the mesh's memory) and counts it in when it is taken. Not taken:
   * nothing changes, but that a page the pool had no room for ({@link PAGE_FULL}) is remembered by its size, and no
   * page that large is handed (copied over to be refused) until a page has left. A module with no memory for its bytes
   * is no full pool: the answer is then {@link PAGE_LATER}, and it is said once.
   */
  private place(held: Held, i: number, bytes: Uint8Array | null): PageAnswer {
    const mesh = held.mesh, size = mesh.pages.byteLength[i]!;
    if (size >= this.refusedBytes) return PAGE_FULL;
    const answer = this.bytes.page(held.model, i, bytes ?? this.inMemory(mesh, i));
    if (answer !== PAGE_TAKEN) {
      if (answer === PAGE_FULL) this.refusedBytes = size;
      if (answer !== PAGE_NO_MEMORY) return answer;
      this.warn(NO_MEMORY);
      return PAGE_LATER;
    }
    if (held.state[i] !== LOADING) this.hold(held, i, 1);
    held.state[i] = RESIDENT;
    held.placed[i] = this.frames;
    this.moves++;
    this.count(held, i, 1);
    if (mesh.pages.level[i] === mesh.levels - 1 && --held.roots === 0) {
      held.known = false;
      this.unheard = true; // ({@link hear}, at the end of this {@link write})
    }
    const at = this.host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!);
    this.host.table(CLUSTER_PAGE).flags[at]! |= CLUSTER_PAGE_FLAGS.RESIDENT;
    return PAGE_TAKEN;
  }

  /**
   * {@link place} for a page that is to go in whatever is in (a root, a page a view wanted that the budget has room
   * for): while the pool has no room for it, the page that may go next is taken out ({@link pickVictim}) and it is
   * handed again. {@link PAGE_FULL} when nothing more may go. The pages it depends on are not taken out for it.
   */
  private placeEvicting(held: Held, i: number, bytes: Uint8Array | null): PageAnswer {
    let answer = this.place(held, i, bytes);
    // (asked before anything is held for it: "nothing may go" stands from frame to frame, and costs no look at a row)
    if (answer !== PAGE_FULL || this.hopeless(held, i)) return answer;
    // (a travelling page holds what it depends on already)
    const travelling = held.state[i] === LOADING;
    if (!travelling) this.hold(held, i, 1);
    while (answer === PAGE_FULL && this.pickVictim()) {
      this.take(this.victim!, this.victimPage);
      answer = this.place(held, i, bytes);
    }
    // (`place` counted a page taken among its dependencies' holders itself)
    if (!travelling) this.hold(held, i, -1);
    return answer;
  }

  /** Takes resident page `i` out of the core. */
  private take(held: Held, i: number): void {
    this.bytes.evict(held.model, i);
    held.state[i] = ABSENT;
    this.hold(held, i, -1);
    this.count(held, i, -1);
    // a page left: one the pool had no room for may fit now
    this.refusedBytes = Infinity;
    const at = this.host.meshes.markWritten(CLUSTER_PAGE, held.pages[i]!);
    this.host.table(CLUSTER_PAGE).flags[at]! &= ~CLUSTER_PAGE_FLAGS.RESIDENT;
  }

  /** Page `i`'s bytes come into the core (`by` 1) or leave it (-1). */
  private count(held: Held, i: number, by: 1 | -1): void {
    const pages = held.mesh.pages, bytes = by * pages.byteLength[i]!;
    this.residentBytes += bytes;
    if (pages.level[i] === held.mesh.levels - 1) this.pinnedBytes += bytes;
  }

  /**
   * Takes pages out until page `i`, which is out or travels, fits the budget: never one it depends on, and none at all
   * when all that may go is too little ({@link enough}). False when it does not fit.
   */
  private room(held: Held, i: number): boolean {
    const most = this.budget - held.mesh.pages.byteLength[i]!;
    if (this.residentBytes <= most) return true;
    if (!this.enough(held, i, this.budget)) return false;
    // (a travelling page holds what it depends on already)
    const travelling = held.state[i] === LOADING;
    if (!travelling) this.hold(held, i, 1);
    while (this.residentBytes > most && this.pickVictim()) this.take(this.victim!, this.victimPage);
    if (!travelling) this.hold(held, i, -1);
    return this.residentBytes <= most;
  }

  /** The bytes of the pages whose reads travel, or landed and wait to be placed. */
  private travelling(): number {
    let bytes = 0;
    for (let slot = 0; slot < FETCHES; slot++) {
      if (this.slotState[slot] === SLOT_FREE) continue;
      const held = this.slotHeld[slot]!, i = this.slotPage[slot]!;
      // (one whose mesh was given back or given up meanwhile is not placed: `arrive`)
      if (held.state[i] === LOADING && this.held.get(held.mesh) === held) bytes += held.mesh.pages.byteLength[i]!;
    }
    return bytes;
  }

  /**
   * Whether page `i` fits within `limit` bytes of pages once every page that may go for it has gone, beside `coming`
   * bytes that are to come in too (what a read is asked after: {@link travelling}). Takes nothing out.
   */
  private enough(held: Held, i: number, limit: number, coming = 0): boolean {
    const over = this.residentBytes + coming + held.mesh.pages.byteLength[i]! - limit;
    if (over <= 0) return true;
    const all = this.countFree();
    if (all < over) return false;
    const kept = this.freeUnder(held, i, 1, 2);
    this.freeUnder(held, i, 2, 1);
    return all - kept >= over;
  }

  /** Whether the pool refused a page of page `i`'s size or less since one left it, and all that may go is too little for it (with the `coming` bytes of {@link enough}): it is neither handed nor read. */
  private hopeless(held: Held, i: number, coming = 0): boolean {
    return held.mesh.pages.byteLength[i]! >= this.refusedBytes && (!this.pickVictim() || !this.enough(held, i, this.poolLimit, coming));
  }

  /**
   * The bytes of every page that {@link pickVictim} would take out were it asked until it had none ({@link Held.mayGo}
   * says which). One look at the page rows, remembered as "no page may go" is: until a page moves, the marks step, or
   * a page's grace ends.
   */
  private countFree(): number {
    const marks = this.marks, frames = this.frames, all = this.all;
    if (this.freeMoves === this.moves && this.freeMarks === marks && frames < this.freeUntil) return this.freeBytes;
    const drawn = this.host.table(CLUSTER_PAGE).drawn;
    let soonest = Infinity, bytes = 0;
    for (let h = 0; h < all.length; h++) {
      const held = all[h]!, level = held.mesh.pages.level, top = held.mesh.levels - 1, handles = held.pages;
      for (let i = 0; i < handles.length; i++) {
        held.mayGo[i] = 0;
        if (held.state[i] !== RESIDENT || level[i] === top || drawn[handles[i]! & HANDLE_INDEX_MASK]! >= marks) continue;
        const until = held.placed[i]! + this.grace + 1;
        if (frames >= until) held.mayGo[i] = 1;
        else soonest = Math.min(soonest, until);
      }
    }
    for (let h = 0; h < all.length; h++) {
      const held = all[h]!, sizes = held.mesh.pages.byteLength;
      // what a page that stays (or is on its way) depends on stays
      for (let i = 0; i < held.mayGo.length; i++) if (held.mayGo[i] === 0 && (held.state[i] === RESIDENT || held.state[i] === LOADING)) this.freeUnder(held, i, 1, 0);
      for (let i = 0; i < held.mayGo.length; i++) if (held.mayGo[i] !== 0) bytes += sizes[i]!;
    }
    this.freeMoves = this.moves;
    this.freeMarks = marks;
    this.freeUntil = soonest;
    return (this.freeBytes = bytes);
  }

  /** Marks `to` each page under page `i` (its dependencies, and theirs) that {@link Held.mayGo} marks `from`. Their bytes. */
  private freeUnder(held: Held, i: number, from: number, to: number): number {
    const p = held.mesh.pages;
    let bytes = 0;
    for (let k = p.dependencyStart[i]!; k < p.dependencyStart[i + 1]!; k++) {
      const on = p.dependencies[k]!;
      // (one with another mark was met already, or stays, and so does all under it)
      if (held.mayGo[on] !== from) continue;
      held.mayGo[on] = to;
      bytes += p.byteLength[on]! + this.freeUnder(held, on, from, to);
    }
    return bytes;
  }

  /**
   * The page to take out next ({@link victim}, {@link victimPage}): resident, not a root, held by no page, not drawn by
   * the latest marks, placed more than {@link GRACE} frames ago; the one drawn longest ago, then the finest. False when
   * there is none, which is remembered: the page rows are not looked at again until a page moved ({@link moves}), the
   * marks stepped, or the grace of a page that only its grace kept in has ended.
   */
  private pickVictim(): boolean {
    const marks = this.marks, frames = this.frames;
    this.victim = null;
    if (this.noVictimMoves === this.moves && this.noVictimMarks === marks && frames < this.noVictimUntil) return false;
    const drawn = this.host.table(CLUSTER_PAGE).drawn, all = this.all;
    let best = Infinity, bestLevel = Infinity, soonest = Infinity;
    for (let h = 0; h < all.length; h++) {
      const held = all[h]!;
      const level = held.mesh.pages.level, top = held.mesh.levels - 1, handles = held.pages;
      for (let i = 0; i < handles.length; i++) {
        if (held.state[i] !== RESIDENT || held.holders[i] !== 0 || level[i] === top) continue;
        const last = drawn[handles[i]! & HANDLE_INDEX_MASK]!;
        if (last >= marks) continue;
        if (frames - held.placed[i]! <= this.grace) {
          soonest = Math.min(soonest, held.placed[i]! + this.grace + 1);
          continue;
        }
        if (last < best || (last === best && level[i]! < bestLevel)) {
          best = last;
          bestLevel = level[i]!;
          this.victim = held;
          this.victimPage = i;
        }
      }
    }
    if (this.victim !== null) return true;
    this.noVictimMoves = this.moves;
    this.noVictimMarks = marks;
    this.noVictimUntil = soonest;
    return false;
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
    this.moves++;
  }

  /** Page `i`'s bytes in the mesh's memory. */
  private inMemory(mesh: ClusterMesh, i: number): Uint8Array {
    const from = mesh.pages.byteOffset[i]!;
    return mesh.pageBytes!.subarray(from, from + mesh.pages.byteLength[i]!);
  }

  /**
   * A page wanted had no room and nothing could go: said once a budget, by what had no room: the core's pool (`pool`:
   * it refused the page, or its limit is the budget in effect) or the tier's `clusterMemory`.
   */
  private full(pool: boolean): void {
    if (pool) {
      if (this.fullPoolAt === this.poolLimit) return;
      this.fullPoolAt = this.poolLimit;
      this.warn(`cluster pages a view wanted found no room in the render core's cluster pool (${megabytes(this.poolLimit)} MB on this device): the meshes draw their coarser clusters there`);
    } else {
      if (this.fullAt === this.budget) return;
      this.fullAt = this.budget;
      this.warn(`cluster pages a view wanted found no room within the quality tier's clusterMemory (${megabytes(this.budget)} MB): the meshes draw their coarser clusters there`);
    }
  }

  /** A mesh's coarsest page found no room in the pool and nothing could go: said once a limit. */
  private rootless(): void {
    if (this.rootlessAt === this.poolLimit) return;
    this.rootlessAt = this.poolLimit;
    this.warn(`a cluster mesh's coarsest pages found no room in the render core's cluster pool (${megabytes(this.poolLimit)} MB on this device), which holds other meshes' coarsest pages and pages the views draw: it draws as a plain mesh`);
  }

  /**
   * Says once, by `material` (its name in quotes, as the caller words it), that the material has vertex code and what
   * a mesh drawn by clusters does with it (ruling R132): the code runs for what it hands the fragment code, and the
   * clusters' own position, normal and motion are the ones drawn, so nothing it moves is moved.
   */
  tellVertexCode(material: string): void {
    this.warn(`the material ${material} has vertex code, which moves nothing where its mesh draws by clusters (the code runs for what it hands the fragment code; the mesh's shadow, cast by its plain mesh, still moves by it)`);
  }

  /** Says once that a mesh with clusters draws plain because the frame's materials have taken every bin ({@link CLUSTER_SURFACES}). */
  tellNoBins(): void {
    this.warn(`a frame draws the surfaces of ${CLUSTER_SURFACES.toLocaleString("en-US")} materials by clusters: meshes with clusters past them draw as plain meshes until there is room (fewer, shared materials give each more)`);
  }

  private warn(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    console.warn(`[myco] ${message}`);
  }
}
