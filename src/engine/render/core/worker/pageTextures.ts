/**
 * @internal Which textures the worker's core has, as its page half knows them (task W12b, Q34): what `texture_answer`
 * says of a core on the page, from the worker's answers (`pageCarried.ts`). The page-side module has no such call, so
 * this half answers it in its place while its host lives (`pageFrame.ts`), and the writers that ask it on the page
 * (`frame/materialTextures.ts`, `frame/lightmapRows.ts`) ask it here: one whose device had no memory for it, known only
 * a frame or more after its level was taken, is decoded and handed over again.
 *
 * A texture's state is that of its last levels: a level written again, or another layer's, waits for its own answer. One
 * the device never takes is not waited for (the worker says so by its material's name, `workerAssets.ts`).
 *
 * **What a paused World is asked for frames for** ({@link PageTextures.waits}): levels on their way, or that the worker's
 * core has yet to take or its device to vouch for, and one frame for a texture that is gone, in which its writer hears
 * it. No more than that one: a terrain's maps have a writer that never asks, on the page as here.
 */
import { LOST, PageCarried, TAKEN, WAITS } from "./pageCarried";

/** `texture_answer`'s answers (`render_core::gpu::texture_answer`). */
const ANSWER_WAITING = 0, ANSWER_MADE = 1, ANSWER_AGAIN = 2;

const counts = (state: number): boolean => state > TAKEN || state === WAITS;

/** See the file's header. One a page half, across its restarts. */
export class PageTextures extends PageCarried {
  /** The frame last sent as the first texture not heard of yet was lost; -1: no texture was lost since the last one heard. */
  private lostAt = -1;

  override answered(id: number, refused: readonly number[] | null, waits: readonly number[] | null, lost: readonly number[] | null): void {
    const before = this.count(LOST);
    super.answered(id, refused, waits, lost);
    this.states.forEach(this.forgetTaken); // (nobody is told of one taken: the answer for one not here says it)
    if (this.count(LOST) > before) this.lostAt = this.lastSent;
  }

  private count(state: number): number {
    if (this.states.size === 0) return 0;
    this.counting = state;
    this.counted = 0;
    this.states.forEach(this.countOne);
    return this.counted;
  }

  private counting = 0;
  private counted = 0;
  private readonly countOne = (state: number): void => {
    if (state === this.counting) this.counted++;
  };

  private readonly forgetTaken = (state: number, texture: number): void => {
    if (state === TAKEN) this.states.delete(texture);
  };

  /** Whether a texture waits for the worker, or its loss for the frame in which its writer hears of it. */
  waits(): boolean {
    return this.lostAt === this.lastSent || this.any(counts);
  }

  /** `texture_answer(texture)`, of the worker's core; that a texture is gone is said once. */
  readonly answer = (texture: number): number => {
    const state = this.states.get(texture);
    if (state === undefined) return ANSWER_MADE;
    if (state !== LOST) return ANSWER_WAITING;
    this.states.delete(texture);
    return ANSWER_AGAIN;
  };

  override clear(): void {
    super.clear();
    this.lostAt = -1;
  }
}
