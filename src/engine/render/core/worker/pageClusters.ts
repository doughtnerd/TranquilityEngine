/**
 * @internal What the worker's core says of its cluster store, as its page half knows it (task W12b, protocol 13): from
 * the worker's answers alone (`protocol.ts`' `WorkerClusterStore`), what `cluster_state` and the answers of
 * `cluster_records` and `cluster_page` say of a core on the page. `frame/clusterRows.ts` reads it through the port
 * (`workerCalls.ts`' `clusters`): the marks its streaming goes by, the pool's limit on the worker's device, how often
 * the pool was lost, and, once each, the records and pages that were handed over and did not go in after all.
 *
 * **By id** (`pageCarried.ts`): a refusal of bytes handed over before the last ones under their model and page says
 * nothing of these.
 *
 * **What is not known yet** ({@link PageClusters.unanswered}): bytes whose answer has not come or was not heard. While the
 * worker holds any its core has yet to take (it says how many, not which), nothing on its way is known to be taken. A frame built while
 * something was asked for in vain is followed by another ({@link PageClusters.waits}), which goes by the answer.
 *
 * **The kernels** ({@link PageClusters.kernelsRefused}, FX36): whether the worker's device refused a cluster kernel's
 * pipeline, as its last answer said; the rows keep every cluster mesh plain while it does.
 *
 * **Another device or worker, or another page module** ({@link PageClusters.again}): the answers of the frames before say
 * nothing any more (no kernel is known to be refused), and the count of the pool's losses is the next core's, whose first answer sets where it is counted
 * from. (The rows hand everything over again for the replacement itself.)
 *
 * A steady frame, with nothing on its way, costs a few numbers here.
 */
import type { ClusterRefusal, ClusterWord } from "../workerCalls";
import { LOST, PageCarried, REFUSED, TAKEN } from "./pageCarried";
import type { WorkerClusterStore } from "./protocol";

/** More pages than a model has: what a page's key is made with. */
const PAGES = 2 ** 20;

/** Page `page` of the model row with handle `model`, as one number (a handle's 32 bits, and 20 of the page's). */
export function clusterPageKey(model: number, page: number): number {
  return model * PAGES + page;
}

/** Records by their model's handle, or pages by their key, on their way or refused. */
class Handed extends PageCarried {
  /** Whether nothing is on its way and no refusal is unheard. */
  get quiet(): boolean {
    return this.states.size === 0;
  }

  /**
   * {@link PageCarried.answered}. `some`: the worker holds bytes its core has yet to take, and does not say which: none
   * is taken for taken then, or the refusal that may follow would find nobody waiting for it.
   */
  heard(id: number, refused: readonly number[] | null, lost: readonly number[] | null, some: boolean): void {
    this.answered(id, refused, null, lost);
    this.held = some;
    this.states.forEach(this.hear);
  }

  /** A refusal nobody was told of. */
  refused = false;
  /** {@link heard}'s `some`, of the answer being read. */
  private held = false;

  private readonly hear = (state: number, key: number): void => {
    if (state === REFUSED || state === LOST) this.refused = true;
    else if (state === TAKEN && !this.held) this.states.delete(key);
  };

  /** Whether `key` is on its way, or refused and not heard of. */
  open(key: number): boolean {
    return this.states.has(key);
  }

  /** Hands each refusal over once, and forgets it. */
  tell(each: (key: number, state: number) => void): void {
    if (!this.refused) return;
    this.refused = false;
    this.states.forEach((state, key) => {
      if (state !== REFUSED && state !== LOST) return;
      this.states.delete(key);
      each(key, state);
    });
  }

  /** Every page of model `model` is freed. */
  freedOf(model: number): void {
    if (this.states.size !== 0) for (const key of this.states.keys()) if (Math.floor(key / PAGES) === model) this.states.delete(key);
  }

  override clear(): void {
    super.clear();
    this.refused = false;
  }
}

/** See the file's header. One a page half, across its restarts. */
export class PageClusters implements ClusterWord {
  lost = 0;
  marks = 0;
  wanted = 0;
  limit = 0;
  kernelsRefused = false;
  readonly records = new Handed();
  readonly pages = new Handed();
  /** The first frame message whose answer counts, and the worker's count of losses as last answered (-1: not yet). */
  private from = 0;
  private lostThere = -1;
  private lastSent = 0;
  /** The records and pages the worker holds that its core has yet to take. */
  private waiting = 0;
  /** Whether {@link unanswered} answered true since the last frame sent, and in the building of that one. */
  private asked = false;
  private asking = false;

  get refused(): boolean {
    return this.records.refused || this.pages.refused;
  }

  take(each: (what: ClusterRefusal, model: number, page: number) => void): void {
    this.records.tell((model) => each("records", model, 0));
    this.pages.tell((key, state) => each(state === LOST ? "unwritten" : "full", Math.floor(key / PAGES), key % PAGES));
  }

  unanswered(model: number, page: number): boolean {
    const open = this.records.open(model) || this.pages.open(clusterPageKey(model, page));
    if (open) this.asked = true;
    return open;
  }

  /** The frame just built went to the worker as message `id`. */
  sent(id: number): void {
    this.asking = this.asked;
    this.asked = false;
    this.lastSent = id;
    this.records.sent(id);
    this.pages.sent(id);
  }

  /** Whether the worker's device refused a cluster kernel, as the answer to frame message `id` says (`protocol.ts`' `kernelsRefused`). */
  kernels(id: number, refused: boolean): void {
    if (id >= this.from) this.kernelsRefused = refused;
  }

  /** The worker's store as of frame message `id` (null: it holds nothing). False for an answer that says nothing any more. */
  answered(id: number, store: WorkerClusterStore | null): boolean {
    if (id < this.from) return false;
    this.waiting = store?.waiting ?? 0;
    this.records.heard(id, store?.refusedRecords ?? null, null, this.waiting !== 0);
    this.pages.heard(id, store?.refusedPages ?? null, store?.unwrittenPages ?? null, this.waiting !== 0);
    if (store === null) return true;
    this.limit = store.limit;
    if (this.lostThere >= 0 && store.lost !== this.lostThere) this.lost++;
    this.lostThere = store.lost;
    return true;
  }

  /** The marks the page rows' `wanted` and `drawn` are now up to: the ones copied into them (`pageFrame.ts`). */
  marked(store: WorkerClusterStore): void {
    this.marks = store.marks;
    this.wanted = store.wanted;
  }

  /**
   * Whether the worker's core has yet to take, or to answer for, what was handed over, or the last frame was built
   * before it had: it goes on with a frame of the page's.
   */
  waits(): boolean {
    return this.asking || this.waiting !== 0 || !this.records.quiet || !this.pages.quiet;
  }

  /** Another core answers from the next frame on (the file's header). */
  again(): void {
    this.from = this.lastSent + 1;
    this.lostThere = -1;
    this.marks = this.wanted = this.limit = this.waiting = 0;
    this.asked = this.asking = this.kernelsRefused = false;
    this.records.clear();
    this.pages.clear();
  }
}
