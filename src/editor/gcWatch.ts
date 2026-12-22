// Counts the page's full garbage collections (ADR 0821, gap 20), which a browser doesn't report: a frame that stops
// for one looks like any other long frame. An object that has lived a few seconds sits in the heap's old part, which
// only a full collection clears; so this lets go of one such object each frame, and a finalizer says when a
// collection took some. An estimate: collections closer together than a frame count once, and it is told a little
// after the collection, not during it.

/** How long an object is held before it is let go: long enough to have moved to the old part of the heap. */
const HOLD_MS = 5000;
/** Finalizers told within this time of each other belong to one collection. */
const SAME_MS = 50;

/** What the watch needs of a `FinalizationRegistry`. */
export interface Finalizers {
  register(target: object, held: unknown): void;
}

function pageFinalizers(collected: () => void): Finalizers | null {
  return typeof FinalizationRegistry === "function" ? new FinalizationRegistry<unknown>(collected) : null;
}

export class GcWatch {
  private readonly held: { at: number; token: object }[] = [];
  private readonly seen: number[] = [];
  private readonly finalizers: Finalizers | null;

  /** `finalizers`: a registry that calls `collected` for each object it was given once that object is collected; null where there is none. */
  constructor(
    private readonly clock: () => number = () => performance.now(),
    finalizers: (collected: () => void) => Finalizers | null = pageFinalizers,
  ) {
    this.finalizers = finalizers(() => {
      const now = this.clock();
      if (!this.seen.length || now - this.seen[this.seen.length - 1]! > SAME_MS) this.seen.push(now);
    });
  }

  /** Once a frame: hold a new object, and let go of those held long enough. */
  tick(): void {
    if (!this.finalizers) return;
    const now = this.clock();
    const token = {};
    this.finalizers.register(token, 0);
    this.held.push({ at: now, token });
    while (this.held.length && now - this.held[0]!.at >= HOLD_MS) this.held.shift();
  }

  /** Full collections noticed in the last `windowMs`; null where the page can't tell. */
  count(windowMs: number): number | null {
    if (!this.finalizers) return null;
    const from = this.clock() - windowMs;
    while (this.seen.length && this.seen[0]! < from) this.seen.shift();
    return this.seen.length;
  }
}
