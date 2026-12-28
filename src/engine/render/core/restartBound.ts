/**
 * @internal How often in a row a core that failed is started again (tasks FX13 and FX17; `layouts.md`, "A core instance
 * that threw or trapped"): {@link MAX_RESTARTS} times, and one that then drew {@link HEALTHY_FRAMES} frames counts no
 * more. A fault that survives three fresh instances is the machine's or the scene's: never a core restarted every frame.
 * One counter a thing that is restarted: the page's core frame (`frame/CoreSurface.ts`) and the page half of a World
 * drawn in a worker (`worker/pageFrame.ts`); that World's workers (`worker/WorkerSurface.ts`) keep the same two numbers.
 * Imports nothing.
 */

/** The most restarts in a row; the next failure is the last. */
export const MAX_RESTARTS = 3;
/** The frames drawn after which the failures before them no longer count (ten seconds at 60 Hz). */
export const HEALTHY_FRAMES = 600;

/** See the file's header. */
export class RestartBound {
  private count = 0;
  private healthy = 0;

  /** The failures in a row so far: the number of the restart after the last {@link failed} that allowed one. */
  get inARow(): number {
    return this.count;
  }

  /** It failed: counted. Whether it may be started again. */
  failed(): boolean {
    this.healthy = 0;
    return ++this.count <= MAX_RESTARTS;
  }

  /** It drew a frame (a steady frame's call: nothing is made). */
  drew(): void {
    if (this.count !== 0 && ++this.healthy >= HEALTHY_FRAMES) this.count = 0;
  }
}
