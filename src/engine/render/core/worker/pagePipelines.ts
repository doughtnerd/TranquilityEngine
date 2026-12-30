/**
 * @internal The pipelines of a core in a worker, as its page half knows them (task FX23, Q2; the port of
 * `corePipelines.ts`): from the worker's answers alone. Each `framed` says how many pipelines its core was still to
 * make after that frame's draws (`protocol.ts`' `pipelinesPending`), so an answer of none says that everything asked
 * for up to that frame is made. A mark is therefore the id of the first `frame` message that can carry the rows being
 * written: the ids go up by the message, where the packet's frame number counts the frames planned, sent or not.
 *
 * Until such an answer comes nothing is settled: before the first, and after a device replaced in the worker or a
 * worker started again ({@link PagePipelines.forget}). A frame the worker missed ({@link PagePipelines.missed}) takes
 * its rows with it, and the frame in flight behind it lacks them too: only the frames sent after that one's answer,
 * whole ones, count again. Numbers only: no frame allocates here.
 */
import type { CorePipelines } from "../corePipelines";

/** See the file's header. One a page half, across its restarts: the ids go on. */
export class PagePipelines implements CorePipelines {
  private lastSent = 0;
  private made = -1;
  /** The answers up to this id are of a core that lacks rows sent it. */
  private lacking = 0;
  /** The last mark given out that no answer has settled yet (0: none), and whether one was settled since the last frame sent. */
  private asked = 0;
  private ripe = false;

  mark(): number {
    return (this.asked = this.lastSent + 1);
  }

  /**
   * Whether a row writer waits for a frame to go on: a mark it took is not settled yet, or was since the last frame
   * sent, and only a frame looks ({@link settled}). A World that builds no frame of its own is owed one meanwhile.
   */
  waiting(): boolean {
    return this.asked !== 0 || this.ripe;
  }

  settled(): number {
    return this.made;
  }

  /** The frame just built went to the worker as message `id`. */
  sent(id: number): void {
    this.lastSent = id;
    this.ripe = false;
  }

  /** The worker drew frame message `id`, with `pending` pipelines still to be made after it. */
  drew(id: number, pending: number): void {
    if (pending !== 0 || id <= this.lacking) return;
    this.made = id;
    if (this.asked === 0 || id < this.asked) return;
    this.asked = 0;
    this.ripe = true;
  }

  /** The worker missed a frame (it dropped its packet, or could not run it): the next packet brings the rows again. */
  missed(): void {
    this.lacking = this.lastSent;
  }

  /** The worker's core is on another device: it makes every pipeline again, and only a later frame's answer says when. */
  forget(): void {
    this.made = -1;
    this.missed();
  }
}
