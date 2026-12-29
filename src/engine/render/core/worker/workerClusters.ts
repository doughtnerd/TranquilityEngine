/**
 * @internal The worker's end of the page's cluster bytes (CM3 task W12b; `protocol.ts`' uploads `clusterRecords`,
 * `clusterPage` and their frees, and `clusterPixelError`): each model's records and pages handed to the worker core's
 * store through the port the page's own path hands them through (`CoreClusterBytes`), and the token the core gives a
 * model's records kept by the page's handle of its row ({@link WorkerClusters.tokens}), which `workerAssets.ts` puts in
 * the row's `data`. The page's end is `pageCalls.ts`, over `frame/clusterRows.ts`' `WorkerClusterBytes`.
 *
 * **In a frame:** {@link WorkerClusters.take} the uploads as they arrive, whether or not the core has a device then (a
 * free is a free), the frees at once; {@link WorkerClusters.apply} after `frame_begin`, where the store has a place for
 * each row the packet writes, and before the rows are mapped; {@link WorkerClusters.look} once the frame was drawn,
 * whose marks the core has then written into the page rows; {@link WorkerClusters.answer} into its `framed`.
 *
 * **What waits, and what ends it.** Bytes the core takes no more of before its next frame, or has no memory for, wait
 * here in their order, said once for want of memory, and are offered again each frame: until the core takes them, the
 * page frees them or sends the model's records anew, or the worker ends.
 *
 * **What the core refuses is the page's to answer** (protocol 13): it chose what goes in, by the views' marks, and
 * chooses what leaves. So nothing refused is kept or tried again here. Records it refuses, with the pages that came
 * after them; a page its pool has no room for; and a page whose write the device refused in the frame after
 * (`cluster_state`), which is taken out: each is counted, and named in every `framed` until the page frees it or hands
 * it over again.
 *
 * **A device replaced** empties the pool and keeps the records; the page sends both again, once, and records that arrive
 * take the place of the model's before, with its pages. A new worker starts with none and is sent the same.
 */
import type { CoreHost } from "../CoreHost";
import { CoreClusterBytes, PAGE_FULL, PAGE_NO_MEMORY, PAGE_TAKEN, type ClusterState } from "../frame/clusterRows";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { clusterPageKey } from "./pageClusters";
import type { Upload, WorkerClusterStore } from "./protocol";
import { ReusedList } from "./reuse";
import { HandleMap } from "./workerHandles";
import type { WorkerRefusals } from "./workerRefusals";

type ClusterUpload = Extract<Upload, { kind: "clusterRecords" | "clusterPage" }>;
/** An upload the core is yet to take, and one view of its bytes. */
interface Waiting {
  readonly u: ClusterUpload;
  readonly block: Uint8Array;
}
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** One answer's store, filled again {@link WorkerClusters.answer} by answer (`reuse.ts`). */
export class ClusterAnswer {
  readonly store: Mutable<WorkerClusterStore> = { lost: 0, marks: 0, wanted: 0, limit: 0, waiting: 0, refusedRecords: null, refusedPages: null, unwrittenPages: null };
  readonly refusedRecords = new ReusedList<number>();
  readonly refusedPages = new ReusedList<number>();
  readonly unwrittenPages = new ReusedList<number>();
}

/** See the file's header. One a worker's core. */
export class WorkerClusters {
  /** The page's handle of a model's row → the core's token for its records. */
  readonly tokens = new HandleMap();
  private readonly waiting: Waiting[] = [];
  /** The models whose records the core holds: the page's handle by row, as the core names a page by its row. */
  private readonly models = new Map<number, number>();
  /** What the core refused and the page has not answered: models, and pages by key (`pageClusters.ts`). */
  private readonly refusedRecords = new Set<number>();
  private readonly refusedPages = new Set<number>();
  private readonly unwrittenPages = new Set<number>();
  private host: CoreHost | null = null;
  private bytes: CoreClusterBytes | null = null;
  /** The attach count the pool's limit was set for, and the limit. */
  private attaches = -1;
  private limit = 0;
  private readonly state: ClusterState = { lost: 0, marks: 0, wanted: 0, unwritten: 0, limit: 0 };
  private readonly named = new Uint32Array(32);

  /** @param refusals where what the core refuses is counted and said */
  constructor(private readonly refusals: WorkerRefusals) {}

  private of(host: CoreHost): CoreClusterBytes {
    if (this.host !== host) {
      this.host = host;
      this.bytes = new CoreClusterBytes(host);
    }
    return this.bytes!;
  }

  /** Whether there is a cluster model to answer for. */
  get any(): boolean {
    return this.models.size !== 0 || this.waiting.length !== 0 || this.refusedRecords.size !== 0;
  }

  /** The frame of the marks the page rows were last written from ({@link look}); 0: none yet. */
  get marks(): number {
    return this.state.marks;
  }

  /** The frame's cluster uploads: what is freed goes now, bytes wait for {@link apply}. */
  take(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "clusterRecordsFree") {
        this.forgetModel(u.model);
        this.models.delete(u.model & HANDLE_INDEX_MASK);
        this.tokens.take(u.model);
        this.of(host).forget(u.model);
      } else if (u.kind === "clusterPageFree") {
        this.forgetPage(u.model, u.page);
        this.of(host).evict(u.model, u.page);
      } else if (u.kind === "clusterRecords") {
        this.forgetModel(u.model);
        this.waiting.push({ u, block: new Uint8Array(u.bytes) });
      } else if (u.kind === "clusterPage") {
        this.forgetPage(u.model, u.page);
        // (the page has yet to hear that the records did not go in: it hands both again)
        if (!this.refusedRecords.has(u.model)) this.waiting.push({ u, block: new Uint8Array(u.bytes) });
      } else if (u.kind === "clusterPixelError") this.of(host).threshold(u.pixels);
    }
  }

  /** What waits of `model` is not wanted any more, and what was refused of it is answered. */
  private forgetModel(model: number): void {
    const waiting = this.waiting;
    for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i]!.u.model === model) waiting.splice(i, 1);
    this.refusedRecords.delete(model);
    const first = clusterPageKey(model, 0), end = clusterPageKey(model + 1, 0);
    for (const keys of [this.refusedPages, this.unwrittenPages]) for (const key of keys) if (key >= first && key < end) keys.delete(key);
  }

  private forgetPage(model: number, page: number): void {
    const waiting = this.waiting;
    for (let i = waiting.length - 1; i >= 0; i--) {
      const { u } = waiting[i]!;
      if (u.kind === "clusterPage" && u.model === model && u.page === page) waiting.splice(i, 1);
    }
    const key = clusterPageKey(model, page);
    this.refusedPages.delete(key);
    this.unwrittenPages.delete(key);
  }

  /** After the frame's `frame_begin`, before its rows are mapped: what waits, offered to the core in order. */
  apply(host: CoreHost): void {
    const waiting = this.waiting;
    if (waiting.length === 0) return;
    const bytes = this.of(host);
    if (this.attaches !== host.deviceAttaches) {
      this.attaches = host.deviceAttaches;
      this.limit = bytes.limit(); // (sets the pool's from the device's)
    }
    let done = 0;
    while (done < waiting.length && this.offer(bytes, waiting[done]!)) done++; // (nothing is offered before what waits)
    if (done !== 0) waiting.splice(0, done);
  }

  /** One record block or page, taken or refused; false when it is to wait. */
  private offer(bytes: CoreClusterBytes, { u, block }: Waiting): boolean {
    if (u.kind === "clusterRecords") {
      this.models.delete(u.model & HANDLE_INDEX_MASK);
      this.tokens.take(u.model); // (those before them are not the page's any more)
      const token = bytes.block(u.model, block);
      if (token === null) {
        this.noMemory();
        return false;
      }
      if (token !== 0) {
        this.tokens.set(u.model, token);
        this.models.set(u.model & HANDLE_INDEX_MASK, u.model);
        return true;
      }
      // (the page says which mesh, `clusterRows.ts`; only here is it known why)
      this.refusals.refuse(`cluster records ${u.model}`, `a cluster mesh's records did not reach the worker's render core (${bytes.why()}): it draws as a plain mesh`);
      this.refusedRecords.add(u.model);
      return true;
    }
    if (this.refusedRecords.has(u.model)) return true; // (goes with its records)
    const answer = this.tokens.get(u.model) === 0 ? PAGE_FULL : bytes.page(u.model, u.page, block);
    if (answer === PAGE_TAKEN) return true;
    if (answer === PAGE_NO_MEMORY) this.noMemory();
    if (answer !== PAGE_FULL) return false;
    this.refusals.counted();
    this.refusedPages.add(clusterPageKey(u.model, u.page));
    return true;
  }

  private noMemory(): void {
    this.refusals.say("cluster memory", "the worker's render core has no memory to take a cluster mesh's bytes with: they are handed again each frame, and the mesh is drawn as far as they are in");
  }

  /** After a frame was drawn: the store's state, and the pages whose write the device refused, taken out. */
  look(host: CoreHost): void {
    if (this.models.size === 0) return;
    const bytes = this.of(host), state = this.state;
    bytes.state(state);
    while (state.unwritten !== 0) {
      const count = bytes.unwritten(this.named);
      if (count === 0) return;
      for (let k = 0; k < count; k++) {
        const row = this.named[2 * k]!, page = this.named[2 * k + 1]!, model = this.models.get(row);
        bytes.evict(model ?? row, page);
        if (model === undefined) continue;
        this.refusals.counted();
        this.unwrittenPages.add(clusterPageKey(model, page));
      }
      const before = state.unwritten;
      bytes.state(state);
      if (state.unwritten >= before) return; // (none left with its page: the next frame looks again)
    }
  }

  /** What `framed` says of the store, in `into`'s; null when there is nothing to say anything of. */
  answer(into: ClusterAnswer): WorkerClusterStore | null {
    if (!this.any) return null;
    const store = into.store, state = this.state;
    store.lost = state.lost;
    store.marks = state.marks;
    store.wanted = state.wanted;
    store.limit = this.limit;
    store.waiting = this.waiting.length;
    store.refusedRecords = this.list(this.refusedRecords, into.refusedRecords);
    store.refusedPages = this.list(this.refusedPages, into.refusedPages);
    store.unwrittenPages = this.list(this.unwrittenPages, into.unwrittenPages);
    return store;
  }

  private list(of: ReadonlySet<number>, into: ReusedList<number>): readonly number[] | null {
    into.clear();
    if (of.size === 0) return null;
    this.listing = into;
    of.forEach(this.name);
    return into.posted();
  }

  private listing: ReusedList<number> | null = null;
  private readonly name = (key: number): void => this.listing!.push(key);
}
