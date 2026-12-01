// ADR 0641: retrying a failed step on later frames, the wait doubling with each failure in a row.
import { describe, expect, it } from "vitest";
import { FrameBackoff } from "./frameBackoff";

/** The frames (1-based, counted from the failure) on which `due` says to retry, failing each retry again. */
function retryFrames(b: FrameBackoff, frames: number): number[] {
  const at: number[] = [];
  for (let f = 1; f <= frames; f++) {
    if (b.due()) {
      at.push(f);
      b.failed();
    }
  }
  return at;
}

describe("FrameBackoff", () => {
  it("isn't due without a failure", () => {
    const b = new FrameBackoff(2, 8);
    expect(b.pending).toBe(false);
    expect([b.due(), b.due(), b.due()]).toEqual([false, false, false]);
  });

  it("retries after `first` frames, then waits twice as long after each failure in a row, up to `max`", () => {
    const b = new FrameBackoff(2, 8);
    b.failed();
    expect(b.pending).toBe(true);
    // Waits 2, 4, 8, 8: retries on frames 2, 6, 14, 22.
    expect(retryFrames(b, 22)).toEqual([2, 6, 14, 22]);
  });

  it("starts again from `first` after a reset (a success, or new inputs)", () => {
    const b = new FrameBackoff(2, 8);
    b.failed();
    retryFrames(b, 6); // two failed retries: the wait is 8 now
    b.reset();
    expect(b.pending).toBe(false);
    expect(b.due()).toBe(false);
    b.failed();
    expect(retryFrames(b, 2)).toEqual([2]);
  });
});
