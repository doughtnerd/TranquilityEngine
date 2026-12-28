/**
 * @internal The pipelines of a core in a worker, as its page half knows them (task FX23, Q2; the port of
 * `corePipelines.ts`): from the worker's answers alone. Each `framed` says how many pipelines its core was still to
 * make after that frame's draws (`protocol.ts`' `pipelinesPending`), so an answer of none says that everything asked
 * for up to that frame is made. A mark is therefore the id of the first `frame` message that can carry the rows being
 * written: the ids go up by the message, where the packet's frame number is the World's and a redraw repeats it.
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

  mark(): number {
    return this.lastSent + 1;
  }

  settled(): number {
    return this.made;
  }

  /** The frame just built went to the worker as message `id`. */
  sent(id: number): void {
    this.lastSent = id;
  }

  /** The worker drew frame message `id`, with `pending` pipelines still to be made after it. */
  drew(id: number, pending: number): void {
    if (pending === 0 && id > this.lacking) this.made = id;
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
