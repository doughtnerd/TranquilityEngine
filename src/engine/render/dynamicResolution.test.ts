import { describe, expect, it } from "vitest";
import { DynamicResolution, DynamicResolutionFeed, type DynamicResolutionOptions } from "./dynamicResolution";

// ADR 0780 §2.3: every rule of the controller, fed timings.
const AT_60: DynamicResolutionOptions = { targetFrameRate: 60, min: 0.5, max: 1 };
/** Budget 16.67 ms, target 15 ms (10 % headroom), panic above 20 ms. */
const TARGET = 15;

/** Feed `frames` frames of GPU time `gpu` (CPU time small); returns the scale after each. */
function feed(d: DynamicResolution, frames: number, gpu: number | ((scale: number) => number), cpu = 2, frame = 16.7): number[] {
  const out: number[] = [];
  for (let i = 0; i < frames; i++) out.push(d.step(typeof gpu === "number" ? gpu : gpu(d.scale), cpu, frame));
  return out;
}

/** A GPU whose time scales with pixels: `full` ms at scale 1. */
const pixels = (full: number) => (s: number) => full * s * s;

describe("DynamicResolution: bounds", () => {
  it("starts at the max, and holds inside new bounds", () => {
    const d = new DynamicResolution({ targetFrameRate: 60, min: 0.5, max: 2 / 3 });
    expect(d.scale).toBeCloseTo(2 / 3, 12);
    expect(d.atFloor).toBe(false);
    d.configure({ targetFrameRate: 60, min: 0.5, max: 0.5 });
    expect(d.scale).toBe(0.5);
    expect(d.atFloor).toBe(true);
    d.configure({ targetFrameRate: 60, min: 0.5, max: 1 });
    d.reset();
    expect(d.scale).toBe(1);
  });
});

describe("DynamicResolution: the budget", () => {
  it("holds the scale while GPU time is inside the target", () => {
    const d = new DynamicResolution(AT_60);
    expect(feed(d, 60, 14)).toEqual(Array(60).fill(1));
  });

  it("drops to the scale whose pixels fit the target (cost ∝ scale²), and stays there", () => {
    const d = new DynamicResolution(AT_60);
    feed(d, 120, pixels(18)); // 18 ms at full scale: under panic (20 ms), over the target
    expect(d.scale).toBeCloseTo(Math.sqrt(TARGET / 18), 2);
    const settled = d.scale;
    feed(d, 60, pixels(18));
    expect(d.scale).toBeCloseTo(settled, 6);
  });

  it("follows the target frame rate: at 30 fps the same GPU fits", () => {
    const d = new DynamicResolution({ targetFrameRate: 30, min: 0.5, max: 1 });
    feed(d, 60, 18);
    expect(d.scale).toBe(1);
  });

  it("takes the median of the last 6 timings: one spike doesn't move it", () => {
    const d = new DynamicResolution(AT_60);
    const spiky = (i: number) => (i % 6 === 0 ? 19 : 12);
    for (let i = 0; i < 60; i++) d.step(spiky(i), 2, 16.7);
    expect(d.scale).toBe(1);
  });
});

describe("DynamicResolution: hysteresis", () => {
  it("waits at least 8 frames, and the 6-timing history, before a change", () => {
    const d = new DynamicResolution(AT_60);
    const scales = feed(d, 12, 18);
    const first = scales.findIndex((s) => s < 1);
    // 3 latency frames are skipped, then 6 timings: the first change is on the 9th frame (index 8), the 8-frame period having passed.
    expect(first).toBe(8);
  });

  it("leaves at least 8 frames between changes", () => {
    const d = new DynamicResolution(AT_60);
    const scales = feed(d, 200, 19); // over the target whatever the scale, under panic (20 ms): step after step down
    const changes: number[] = [];
    for (let i = 1; i < scales.length; i++) if (scales[i] !== scales[i - 1]) changes.push(i);
    expect(changes.length).toBeGreaterThan(3);
    for (let k = 1; k < changes.length; k++) expect(changes[k]! - changes[k - 1]!).toBeGreaterThanOrEqual(8);
  });

  it("ignores a change under 0.02 of scale", () => {
    const d = new DynamicResolution(AT_60);
    feed(d, 100, TARGET * 1.03); // wanted ≈ 0.985: under the threshold
    expect(d.scale).toBe(1);
  });

  it("takes a small change that reaches a bound", () => {
    const d = new DynamicResolution({ targetFrameRate: 60, min: 0.5, max: 1 });
    d.configure({ targetFrameRate: 60, min: 0.5, max: 0.99 });
    // At 0.99 with plenty of room, the wanted scale clamps to the max (no change): bound equals current.
    feed(d, 40, 5);
    expect(d.scale).toBe(0.99);
    // Down near the floor: a want just below 0.51 reaches 0.5 though it's under the threshold.
    const e = new DynamicResolution({ targetFrameRate: 60, min: 0.5, max: 0.51 });
    feed(e, 40, TARGET * 1.1);
    expect(e.scale).toBe(0.5);
    expect(e.atFloor).toBe(true);
  });

  it("rises at most 0.05 a change", () => {
    const d = new DynamicResolution(AT_60);
    d.configure({ targetFrameRate: 60, min: 0.5, max: 0.5 });
    d.configure(AT_60);
    expect(d.scale).toBe(0.5);
    const scales = feed(d, 200, 2); // far under budget
    let last = 0.5;
    for (const s of scales) {
      expect(s - last).toBeLessThanOrEqual(0.05 + 1e-12);
      last = s;
    }
    expect(d.scale).toBe(1);
  });
});

describe("DynamicResolution: panic", () => {
  it("3 frames over 1.2 × the budget drop the scale by 0.1 at once", () => {
    const d = new DynamicResolution(AT_60);
    const scales = feed(d, 3, 25);
    expect(scales[0]).toBe(1);
    expect(scales[1]).toBe(1);
    expect(scales[2]).toBeCloseTo(0.9, 12);
  });

  it("needs the frames consecutive", () => {
    const d = new DynamicResolution(AT_60);
    for (const ms of [25, 25, 12, 25, 25, 12, 25]) d.step(ms, 2, 16.7);
    expect(d.scale).toBe(1);
  });

  it("stops at the floor", () => {
    const d = new DynamicResolution({ targetFrameRate: 60, min: 0.85, max: 1 });
    feed(d, 9, 40);
    expect(d.scale).toBe(0.85);
    expect(d.atFloor).toBe(true);
  });
});

describe("DynamicResolution: without GPU time", () => {
  it("uses frame time: frames that miss the budget lower the scale", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 40; i++) d.step(Number.NaN, 4, 19);
    expect(d.scale).toBeLessThan(1);
  });

  it("holds on vsync: frames that meet a 60 Hz budget measure it whatever they spare, and don't creep to the floor", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 2000; i++) d.step(Number.NaN, 4, 16.7 + (i % 3) * 0.4);
    expect(d.scale).toBe(1);
    // After a drop (missed frames), frames on budget hold the lower scale for the probe's wait.
    for (let i = 0; i < 3; i++) d.step(Number.NaN, 4, 33.3);
    expect(d.scale).toBeCloseTo(0.9, 9);
    for (let i = 0; i < 100; i++) d.step(Number.NaN, 4, 16.7);
    expect(d.scale).toBeCloseTo(0.9, 9);
  });

  it("frame times under the target are headroom (a faster display), so the scale rises", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 3; i++) d.step(Number.NaN, 2, 33.3);
    expect(d.scale).toBeCloseTo(0.9, 9);
    for (let i = 0; i < 40; i++) d.step(Number.NaN, 2, 8.3); // 120 Hz
    expect(d.scale).toBe(1);
  });

  it("tries a step up after 120 steady frames below the max, and waits twice as long after a try that didn't hold", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 3; i++) d.step(Number.NaN, 4, 33.3); // to 0.9
    const ups = (frames: number, missAbove: number) => {
      const at: number[] = [];
      for (let i = 0; i < frames; i++) {
        const before = d.scale;
        // A display at 60 Hz: the frame makes it below `missAbove`, else takes two refreshes.
        d.step(Number.NaN, 4, d.scale > missAbove + 1e-9 ? 33.3 : 16.7);
        if (d.scale > before) at.push(i);
      }
      return at;
    };
    // Every scale fits: one step up per 120 frames, to the max.
    expect(ups(300, 1)).toEqual([119, 239]);
    expect(d.scale).toBe(1);
    // Now only 0.9 fits: the last try (to 1) is dropped again within its wait, so the wait doubles (240), and doubles
    // again after each try above 0.9 that drops (0.95 → 0.85 by the panic): three tries in 1200 frames, not ten.
    for (let i = 0; i < 3; i++) d.step(Number.NaN, 4, 33.3);
    expect(d.scale).toBeCloseTo(0.9, 9);
    const tries = ups(1200, 0.9);
    expect(tries[0]).toBeGreaterThanOrEqual(239);
    expect(tries[1]! - tries[0]!).toBeGreaterThanOrEqual(480);
    expect(tries.length).toBeLessThanOrEqual(3);
  });

  it("holds the scale on CPU-bound frames (renderer CPU over 90 % of the frame), panic included", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 60; i++) d.step(Number.NaN, 24, 25);
    expect(d.scale).toBe(1);
  });

  it("never rises into a CPU miss (D23): GPU headroom doesn't add pixels while the CPU is over the budget", () => {
    const d = new DynamicResolution(AT_60);
    feed(d, 120, pixels(30)); // a heavy view takes the scale down
    const low = d.scale;
    expect(low).toBeLessThan(0.8);
    // The view lightens (GPU well under the target at any scale), but the CPU misses the budget: the scale holds.
    expect(feed(d, 200, 4, 24, 33.3).every((s) => s === low)).toBe(true);
    // The CPU fits again: the scale climbs.
    feed(d, 200, 4, 6, 16.7);
    expect(d.scale).toBe(1);
  });

  it("still lowers the scale for a GPU over the target while the CPU misses too", () => {
    const d = new DynamicResolution(AT_60);
    feed(d, 120, pixels(18), 24, 33.3);
    expect(d.scale).toBeCloseTo(Math.sqrt(TARGET / 18), 2);
  });

  it("ignores a frame with no usable time", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 40; i++) d.step(Number.NaN, 0, 0);
    expect(d.scale).toBe(1);
  });
});

describe("DynamicResolution: the floor and reset", () => {
  it("is at its floor only at min, where automatic quality may step a tier", () => {
    const d = new DynamicResolution(AT_60);
    expect(d.atFloor).toBe(false);
    feed(d, 300, 40);
    expect(d.scale).toBe(0.5);
    expect(d.atFloor).toBe(true);
    feed(d, 300, 2);
    expect(d.atFloor).toBe(false);
  });

  it("reset returns to the max and forgets the history", () => {
    const d = new DynamicResolution(AT_60);
    feed(d, 30, 18);
    expect(d.scale).toBeLessThan(1);
    d.reset();
    expect(d.scale).toBe(1);
    // A fresh history: no change before the latency and 6 timings again.
    expect(feed(d, 8, 18)).toEqual(Array(8).fill(1));
  });
});

describe("DynamicResolutionFeed: the renderer's loop (tier setting off, on, and its bounds)", () => {
  /** `frames` frames of a GPU whose time scales with pixels (`full` ms at scale 1), at max `max` and floor `min`. */
  const run = (f: DynamicResolutionFeed, frames: number, full: number, max: number, min: number, fps = 60) => {
    for (let i = 0; i < frames; i++) f.frame(max, min, fps, full * f.scale * f.scale, 2, 16.7);
    return f.scale;
  };

  it("off (no camera resolves dynamically): scale 1, no GPU timing wanted, at its floor for automatic quality", () => {
    const f = new DynamicResolutionFeed();
    expect(f.scale).toBe(1);
    expect(f.active).toBe(false);
    expect(f.atFloor).toBe(true);
    for (let i = 0; i < 100; i++) expect(f.frame(0, 0.5, 60, 40, 2, 40)).toBe(1);
    expect(f.active).toBe(false);
    expect(f.atFloor).toBe(true);
  });

  it("on: starts at the camera's max (the mode's scale) and moves with GPU time inside [min, max]", () => {
    const f = new DynamicResolutionFeed();
    f.frame(2 / 3, 0.5, 60, 10, 2, 16.7);
    expect(f.active).toBe(true);
    expect(f.scale).toBeCloseTo(2 / 3, 12);
    expect(f.atFloor).toBe(false);
    // 30 ms at full scale is 13.3 ms at 2/3: fits, holds at the max.
    expect(run(f, 100, 30, 2 / 3, 0.5)).toBeCloseTo(2 / 3, 12);
    // 45 ms at full scale: settles where it fits the 15 ms target, above the floor.
    const settled = run(f, 300, 45, 2 / 3, 0.5);
    expect(settled).toBeLessThan(2 / 3);
    expect(settled).toBeCloseTo(Math.sqrt(15 / 45), 1);
    expect(f.atFloor).toBe(false);
  });

  it("its bounds: never below the tier's dynamicResolutionMin, never above the mode's scale", () => {
    for (const min of [0.33, 0.5, 1]) {
      const f = new DynamicResolutionFeed();
      expect(run(f, 400, 500, 1, min)).toBeCloseTo(min, 9); // far too slow: to the floor
      expect(f.atFloor).toBe(true);
      expect(run(f, 600, 1, 1, min)).toBe(1); // far too fast: back to the max, no further
    }
    // A min above the max is held to the max (Ultra Performance's 1/3 with a floor of 0.5).
    const f = new DynamicResolutionFeed();
    expect(run(f, 400, 500, 1 / 3, 0.5)).toBeCloseTo(1 / 3, 9);
  });

  it("starts again at the new max when the mode changes, and turns off and on again cleanly", () => {
    const f = new DynamicResolutionFeed();
    run(f, 300, 60, 1, 0.33);
    expect(f.scale).toBeLessThan(0.9);
    f.frame(0.5, 0.33, 60, 10, 2, 16.7); // Performance mode
    expect(f.scale).toBe(0.5);
    run(f, 300, 200, 0.5, 0.33);
    expect(f.scale).toBeLessThan(0.5);
    f.frame(0, 0.33, 60, 10, 2, 16.7);
    expect(f.scale).toBe(1);
    f.frame(0.5, 0.33, 60, 10, 2, 16.7);
    expect(f.scale).toBe(0.5);
  });

  it("follows the project's target frame rate", () => {
    const at60 = new DynamicResolutionFeed();
    const at30 = new DynamicResolutionFeed();
    expect(run(at60, 300, 25, 1, 0.5)).toBeLessThan(1);
    expect(run(at30, 300, 25, 1, 0.5, 30)).toBe(1);
  });

  it("allocates nothing per frame", () => {
    const f = new DynamicResolutionFeed();
    run(f, 50, 30, 1, 0.5);
    const gc = globalThis as { gc?: () => void };
    if (!gc.gc) return; // the heap check needs --expose-gc
    gc.gc();
    const before = process.memoryUsage().heapUsed;
    run(f, 100000, 30, 1, 0.5);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(256 * 1024);
  });
});
