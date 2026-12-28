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
 * **Another device or worker** ({@link PageMeshes.elsewhere}): what was carried is gone with the core that had it, taken
 * or not. The writers hand over again only what they count as sent (`worldRows.ts`' `sendAgain`; the bytes of the rest
 * they believe the core keeps), so these are said to be taken first, and `pageFrame.ts` runs one frame of the page that
 * asks before the writers are told of the device. What the outbox still holds goes with the next frame as it is.
 *
 * A steady frame, with no mesh waiting, costs a size check here.
 */

/** Taken by the worker's core; the writers have not asked since. */
const TAKEN = 0;

/** See the file's header. One a page half, across its restarts: the ids go on. */
export class PageMeshes {
  /** Each mesh the writers have not been told of: the id of the first `frame` message that can carry its bytes, or {@link TAKEN}. */
  private readonly waiting = new Map<number, number>();
  private lastSent = 0;
  /** The answer being read ({@link answered}). */
  private answer = 0;
  private readonly refused = new Set<number>();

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
    if (refused) for (let i = 0; i < refused.length; i++) this.refused.add(refused[i]!);
    this.waiting.forEach(this.settle);
    if (refused) this.refused.clear();
  }

  private readonly settle = (carrier: number, mesh: number): void => {
    if (carrier <= this.answer && !this.refused.has(mesh)) this.waiting.set(mesh, TAKEN);
  };

  /** Whether the worker's core holds mesh `mesh`'s last bytes (the writers' question; a yes is said once and then forgotten). */
  taken(mesh: number): boolean {
    const carrier = this.waiting.get(mesh);
    if (carrier === undefined) return true;
    if (carrier !== TAKEN) return false;
    this.waiting.delete(mesh);
    return true;
  }

  /** The core that draws is another one (the file's header). Whether a mesh must be asked for before the writers hear of it. */
  elsewhere(): boolean {
    let asks = false;
    this.waiting.forEach((carrier, mesh) => {
      if (carrier > this.lastSent) return;
      this.waiting.set(mesh, TAKEN);
      asks = true;
    });
    return asks;
  }

  /** The page's module is another one: its writers hand every mesh over anew. */
  clear(): void {
    this.waiting.clear();
  }
}
