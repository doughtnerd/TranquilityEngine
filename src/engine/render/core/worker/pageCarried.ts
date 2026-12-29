/**
 * @internal What became, in the worker's core, of bytes the page handed over under a handle (task FX25 for meshes, W12b
 * for textures too): the one bookkeeping behind `pageMeshes.ts` and `pageTextures.ts`, from the worker's answers alone.
 *
 * **From the outbox to the answer.** Bytes handed over ({@link PageCarried.committed}) wait for the answer of the `frame`
 * message that carries them, or of a later one: each `framed` that applied its uploads says, of what the worker's core
 * was handed by then, all it refuses, all its device has yet to vouch for, and all that is gone for want of memory
 * (`protocol.ts`, "The meshes the worker's core has not taken"). What was carried by then and is in none of the three
 * lists is taken.
 *
 * **By id and by handle.** An answer to a frame before the one that carries a handle's bytes says nothing of them, so
 * bytes handed over again wait for their own answer; a handle freed is forgotten, and an answer that comes later finds
 * nothing; a row used again has another handle (its generation).
 *
 * **Another device or worker, or another page module** ({@link PageCarried.clear}): what was carried is gone with the
 * core that had it, and the writers hand everything over again, which then waits for its own answer.
 *
 * A steady frame, with nothing waiting, costs a size check here.
 */

/** The worker's core has them. */
export const TAKEN = 0;
/** The worker's core refuses them as of the last answer, and tries again itself or never will. */
export const REFUSED = -1;
/** The worker's core took them, and its device has yet to say it had the memory. */
export const WAITS = -2;
/** The device had no memory for them, and they are gone: only handing them over again makes another state. */
export const LOST = -3;

/** See the file's header. One a kind of handle and page half, across its restarts: the ids go on. */
export class PageCarried {
  /** Each handle nobody has settled: the id of the first `frame` message that can carry its bytes, or one of the states above. */
  protected readonly states = new Map<number, number>();
  protected lastSent = 0;
  /** The answer being read ({@link answered}). */
  private upTo = 0;

  /** The bytes of `handle` are in the outbox, for the next frame sent. */
  committed(handle: number): void {
    this.states.set(handle, this.lastSent + 1);
  }

  /** What `handle` names was freed. */
  freed(handle: number): void {
    this.states.delete(handle);
  }

  /** The frame just built went to the worker as message `id`, with everything the outbox held. */
  sent(id: number): void {
    this.lastSent = id;
  }

  /** The worker applied the uploads up to frame message `id`; what its core then refused, waited for and lost (null: none). */
  answered(id: number, refused: readonly number[] | null, waits: readonly number[] | null, lost: readonly number[] | null): void {
    if (this.states.size === 0) return;
    this.upTo = id;
    this.states.forEach(this.settle);
    this.name(refused, REFUSED);
    this.name(waits, WAITS);
    this.name(lost, LOST);
  }

  /** Of the settled ones alone: what is said of bytes before the ones on their way is no answer to these. */
  private name(handles: readonly number[] | null, state: number): void {
    if (handles) for (let i = 0; i < handles.length; i++) if (this.states.get(handles[i]!) === TAKEN) this.states.set(handles[i]!, state);
  }

  private readonly settle = (state: number, handle: number): void => {
    if (state <= this.upTo && state !== LOST) this.states.set(handle, TAKEN);
  };

  /** Whether any handle's state is one `counts` answers true for. */
  protected any(counts: (state: number) => boolean): boolean {
    if (this.states.size === 0) return false;
    this.some = false;
    this.counts = counts;
    this.states.forEach(this.look);
    return this.some;
  }

  private some = false;
  private counts: (state: number) => boolean = () => false;
  private readonly look = (state: number): void => {
    if (this.counts(state)) this.some = true;
  };

  /** The page's module, or the core that draws, is another one: the writers hand everything over anew (the file's header). */
  clear(): void {
    this.states.clear();
  }
}
