/**
 * Retrying a failed step on later frames, waiting longer after each failure in a row (ADR 0641): the first retry
 * waits `first` frames, each further one twice as long as the last, up to `max`. A success, or `reset` (the inputs
 * changed, so the next try is a new one), clears the count. The owner calls `due` once per frame while it has a
 * failure to retry.
 */
export class FrameBackoff {
  private wait = 0;
  private left = 0;
  private failing = false;

  constructor(
    private readonly first = 30,
    private readonly max = 1920,
  ) {}

  /** Whether the last try failed and hasn't been retried successfully or reset since. */
  get pending(): boolean {
    return this.failing;
  }

  /** A try failed: the next waits `first` frames, or twice the last wait when the try before failed too (up to `max`). */
  failed(): void {
    this.wait = this.failing ? Math.min(this.wait * 2, this.max) : this.first;
    this.left = this.wait;
    this.failing = true;
  }

  /** A try succeeded, or the inputs changed: the next failure waits `first` frames again. */
  reset(): void {
    this.failing = false;
    this.wait = 0;
    this.left = 0;
  }

  /** One frame passed: true when a pending failure's wait is over and it should be tried again now. */
  due(): boolean {
    if (!this.failing) return false;
    if (this.left > 0) this.left--;
    return this.left === 0;
  }
}
