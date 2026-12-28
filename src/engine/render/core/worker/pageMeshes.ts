/**
 * @internal Which meshes the worker's core has taken, as its page half knows them (task FX25, Q13 and Q20): from the
 * worker's answers alone, as `pagePipelines.ts` knows its pipelines. It answers the page host's `CoreHost.meshCommit`
 * (`CoreHostOptions.meshTaken`), so a mesh counts as sent for the page's writers (`worldRows.ts`; a static cell and an
 * HLOD proxy wait for it) when the core that draws holds its vertices, as on the page's own surface, and not while that
 * core refuses them.
 *
 * **From the outbox to the answer.** A mesh handed over ({@link PageMeshes.committed}) waits for the answer of the
 * `frame` message that carries its bytes, or of a later one: each `framed` that applied its uploads says every mesh the
 * worker's core refuses as of that frame (`protocol.ts`' `refusedMeshes`), so a mesh carried by then and not among them
 * was taken. The writers ask again each frame meanwhile (a call alone, no byte: `worldRows.ts`' `send`), and the first
 * question after says yes, once.
 *
 * **By id and by handle.** An answer to a frame before the one that carries a mesh says nothing of it, so a mesh handed
 * over again under its handle waits for its own bytes' answer; a mesh freed is forgotten, and an answer that comes later
 * finds nothing; a row used again has another handle (its generation).
 *
 * **Another device or worker, or another page module** ({@link PageMeshes.clear}): what was carried is gone with the core
 * that had it, taken or not, and the writers hand every mesh's bytes over again (`worldRows.ts`' `sendAgain`), each of
 * which then waits for its own answer. None is said to be taken meanwhile (task FX28, D36).
 *
 * **A World that builds no frame of its own** (a paused game drawn again after an edit; task FX28, Q28): the writers ask
 * in a frame only, so the surface asks for one while a mesh waits ({@link PageMeshes.waits}). A mesh the core refuses
 * does not count: only what waits for it knows how long that is worth (`staticBlockRows.ts`' `REFUSED_FRAMES`).
 *
 * A steady frame, with no mesh waiting, costs a size check here.
 */

/** Taken by the worker's core; the writers have not asked since. */
const TAKEN = 0;
/** Refused by the worker's core as of the last answer. */
const REFUSED = -1;

/** See the file's header. One a page half, across its restarts: the ids go on. */
export class PageMeshes {
  /** Each mesh the writers have not been told of: the id of the first `frame` message that can carry its bytes, {@link TAKEN} or {@link REFUSED}. */
  private readonly waiting = new Map<number, number>();
  private lastSent = 0;
  /** The answer being read ({@link answered}). */
  private answer = 0;

  /** Mesh `mesh`'s bytes are in the outbox, for the next frame sent. */
  committed(mesh: number): void {
    this.waiting.set(mesh, this.lastSent + 1);
  }

  /** Mesh `mesh`'s geometry was freed. */
  freed(mesh: number): void {
    this.waiting.delete(mesh);
  }

  /** The frame just built went to the worker as message `id`, with everything the outbox held. */
  sent(id: number): void {
    this.lastSent = id;
  }

  /** The worker applied the uploads up to frame message `id`; its core then refused `refused` (null: none). */
  answered(id: number, refused: readonly number[] | null): void {
    if (this.waiting.size === 0) return;
    this.answer = id;
    this.waiting.forEach(this.settle);
    // Of the settled ones alone: a refusal of bytes before the ones on their way is no answer to these.
    if (refused) for (let i = 0; i < refused.length; i++) if (this.waiting.get(refused[i]!) === TAKEN) this.waiting.set(refused[i]!, REFUSED);
  }

  private readonly settle = (carrier: number, mesh: number): void => {
    if (carrier <= this.answer) this.waiting.set(mesh, TAKEN);
  };

  /** Whether a mesh waits for its answer, or for the frame in which its writer hears of it. */
  waits(): boolean {
    if (this.waiting.size === 0) return false;
    this.some = false;
    this.waiting.forEach(this.look);
    return this.some;
  }

  private some = false;
  private readonly look = (carrier: number): void => {
    if (carrier !== REFUSED) this.some = true;
  };

  /** Whether the worker's core holds mesh `mesh`'s last bytes (the writers' question; a yes is said once and then forgotten). */
  taken(mesh: number): boolean {
    const carrier = this.waiting.get(mesh);
    if (carrier === undefined) return true;
    if (carrier !== TAKEN) return false;
    this.waiting.delete(mesh);
    return true;
  }

  /** The page's module, or the core that draws, is another one: the writers hand every mesh over anew (the file's header). */
  clear(): void {
    this.waiting.clear();
  }
}
