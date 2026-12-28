/**
 * @internal The worker's end of the page's cluster bytes (CM3 task W12b; `protocol.ts`' uploads `clusterRecords`,
 * `clusterPage` and their frees): each model's records and pages handed to the worker core's store through the port the
 * page's own path hands them through (`CoreClusterBytes`), and the token the core gives a model's records kept by the
 * page's handle of its row ({@link WorkerClusters.tokens}), which `workerAssets.ts` puts in the row's `data`. The page's
 * end is `pageCalls.ts`, over `frame/clusterRows.ts`' `WorkerClusterBytes`.
 *
 * **In a frame:** {@link WorkerClusters.take} the uploads as they arrive, whether or not the core has a device then (a
 * free is a free), the frees at once; {@link WorkerClusters.apply} after `frame_begin`, where the store has a place for
 * each row the packet writes, and before the rows are mapped.
 *
 * **What waits, and what ends it.** Bytes the core takes no more of before its next frame, or has no memory for, wait
 * here in their order, said once for want of memory, and are offered again each frame. Records it refuses, with the
 * model's pages, and a page its pool has no room for (the page counts on a pool every device has, but free room may lie
 * apart) are offered again only once a page or a model has left, as on the page. Either ends when the core takes it, when
 * the page frees it or sends the model's records anew, or with the worker.
 *
 * **What the core refuses** is counted and said: records (the model's instances are not drawn, as the page took them for
 * drawn by clusters), a page with no room, and a page whose write the device refused in the frame after
 * (`cluster_state`), which is taken out: its mesh draws its coarser clusters there.
 *
 * **A device replaced** empties the pool and keeps the records; the page sends both again, once, and records that arrive
 * take the place of the model's before, with its pages. A new worker starts with none and is sent the same.
 */
import type { CoreHost } from "../CoreHost";
import { CoreClusterBytes, PAGE_FULL, PAGE_LATER, PAGE_NO_MEMORY, PAGE_TAKEN, type ClusterState } from "../frame/clusterRows";
import type { Upload } from "./protocol";
import { HandleMap } from "./workerHandles";
import type { WorkerRefusals } from "./workerRefusals";

type ClusterUpload = Extract<Upload, { kind: "clusterRecords" | "clusterPage" }>;

/** Bytes to hand the core. */
interface Waiting {
  readonly u: ClusterUpload;
  /** What {@link WorkerClusters.left} was when the core refused it; -1: it may be offered. */
  fullAt: number;
  /** Its refusal was counted. */
  counted: boolean;
}

/** Frames after bytes were handed in which the device's refusal of a write may show. */
const WRITES_SEEN_IN = 3;

/** See the file's header. One a worker's core. */
export class WorkerClusters {
  /** The page's handle of a model's row → the core's token for its records. */
  readonly tokens = new HandleMap();
  private readonly waiting: Waiting[] = [];
  /** How many times a page or a model left the store. */
  private left = 0;
  private host: CoreHost | null = null;
  private bytes: CoreClusterBytes | null = null;
  /** The attach count the pool's limit was set for. */
  private attaches = -1;
  private looks = 0;
  private readonly state: ClusterState = { lost: 0, marks: 0, wanted: 0, unwritten: 0 };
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

  /** The frame's cluster uploads: what is freed goes now, bytes wait for {@link apply}. */
  take(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "clusterRecordsFree") {
        this.forget(u.model);
        this.tokens.take(u.model);
        this.of(host).forget(u.model);
        this.left++;
      } else if (u.kind === "clusterPageFree") {
        this.forget(u.model, u.page);
        this.of(host).evict(u.model, u.page);
        this.left++;
      } else if (u.kind === "clusterRecords") {
        this.forget(u.model);
        this.left++; // (the pages of the records it replaces go)
        this.waiting.push({ u, fullAt: -1, counted: false });
      } else if (u.kind === "clusterPage") {
        this.forget(u.model, u.page);
        this.waiting.push({ u, fullAt: -1, counted: false });
      }
    }
  }

  /** What waits of `model` (of its page `page` alone when given) is not wanted any more. */
  private forget(model: number, page?: number): void {
    const waiting = this.waiting;
    for (let i = waiting.length - 1; i >= 0; i--) {
      const u = waiting[i]!.u;
      if (u.model === model && (page === undefined || (u.kind === "clusterPage" && u.page === page))) waiting.splice(i, 1);
    }
  }

  /** After the frame's `frame_begin`, before its rows are mapped: what waits, offered to the core in order. */
  apply(host: CoreHost): void {
    if (this.waiting.length !== 0) this.hand(this.of(host), host);
    if (this.looks !== 0) {
      this.looks--;
      this.unwritten(this.of(host));
    }
  }

  private hand(bytes: CoreClusterBytes, host: CoreHost): void {
    if (this.attaches !== host.deviceAttaches) {
      this.attaches = host.deviceAttaches;
      bytes.limit(); // (sets the pool's from the device's)
    }
    const waiting = this.waiting;
    let kept = 0, later = false;
    for (let i = 0; i < waiting.length; i++) {
      const w = waiting[i]!;
      if (later || w.fullAt === this.left || !this.offer(bytes, w)) {
        // (nothing after it is offered before it, but for a page that waits for room)
        later ||= w.fullAt !== this.left;
        waiting[kept++] = w;
      }
    }
    if (kept !== waiting.length) waiting.length = kept;
    this.looks = WRITES_SEEN_IN;
  }

  /** One record block or page: false when it is to wait. */
  private offer(bytes: CoreClusterBytes, w: Waiting): boolean {
    const u = w.u, block = new Uint8Array(u.bytes);
    if (u.kind === "clusterRecords") {
      const token = bytes.block(u.model, block);
      if (token === null) {
        this.tokens.take(u.model); // (those before them are not the page's any more)
        this.noMemory();
        return false;
      }
      if (token !== 0) {
        this.tokens.set(u.model, token);
        return true;
      }
      this.tokens.take(u.model);
      if (!w.counted) this.refusals.refuse(`cluster records ${u.model}`, `a cluster mesh's records did not reach the worker's render core (${bytes.why()}): it is not drawn until another leaves`);
      w.counted = true;
      w.fullAt = this.left;
      return false;
    }
    if (this.tokens.get(u.model) === 0) {
      w.fullAt = this.left; // (a page of a model whose records wait waits with them)
      return false;
    }
    const answer = bytes.page(u.model, u.page, block);
    if (answer === PAGE_TAKEN) return true;
    if (answer === PAGE_NO_MEMORY) this.noMemory();
    if (answer === PAGE_LATER || answer === PAGE_NO_MEMORY) return false;
    if (answer === PAGE_FULL && !w.counted) this.refusals.refuse("cluster pool", `a cluster page found no room in the worker's render core (${bytes.why()}): its mesh draws its coarser clusters there until another page leaves`);
    w.counted = true;
    w.fullAt = this.left;
    return false;
  }

  private noMemory(): void {
    this.refusals.say("cluster memory", "the worker's render core has no memory to take a cluster mesh's bytes with: they are handed again each frame, and the mesh is drawn as far as they are in");
  }

  /** The pages whose write the device refused: counted, said once, and taken out. */
  private unwritten(bytes: CoreClusterBytes): void {
    bytes.state(this.state);
    if (this.state.unwritten === 0) return;
    const count = bytes.unwritten(this.named);
    for (let k = 0; k < count; k++) {
      this.refusals.refuse("cluster write", "the worker's GPU device refused a cluster page: its mesh draws its coarser clusters there");
      bytes.evict(this.named[2 * k]!, this.named[2 * k + 1]!);
      this.left++;
    }
    if (count !== 0) this.looks = WRITES_SEEN_IN; // (more than were asked for at once)
  }
}
