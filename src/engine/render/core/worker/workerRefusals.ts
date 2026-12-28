/**
 * @internal What the worker's core refuses of the calls the page's uploads carry (CM3 task W12b, ruling R141;
 * `protocol.ts`' `framed.hostRefusals`): counted here by each builder of the worker's side, since the page never sees a
 * call's status, and said on the page's console (`warned`) in the words the builder has for it.
 *
 * **What counts as one refusal:** a thing of the page's the core did not take (a mesh, a texture, a buffer, a
 * registration, a pass, a cluster model or page, an occluder's declaration), once, however often it is tried again
 * while nothing about it changes. The count only grows, for the worker's life.
 */

/** See the file's header. One a worker's core. */
export class WorkerRefusals {
  /** How many refusals were counted since the worker started. */
  count = 0;
  private readonly said = new Set<string>();

  /** @param warn a line for the page's console */
  constructor(private readonly warn: (text: string) => void = () => {}) {}

  /** One refusal with nothing to say of it: the page says it itself, or it is tried again. */
  counted(): void {
    this.count++;
  }

  /** One refusal, said once a `key`. */
  refuse(key: string, text: string): void {
    this.count++;
    this.say(key, text);
  }

  /**
   * `text`, once a `key`: of a refusal counted already. A text that begins with `material row N` reads on the page with
   * the material's file there (`errorWords.ts`).
   */
  say(key: string, text: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.warn(`[myco] the core frame's worker reported an error: ${text}`);
  }
}
