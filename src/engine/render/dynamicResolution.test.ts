import { describe, expect, it } from "vitest";
import { DynamicResolution, type DynamicResolutionOptions } from "./dynamicResolution";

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
  it("uses frame time", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 40; i++) d.step(Number.NaN, 4, 18);
    expect(d.scale).toBeLessThan(1);
  });

  it("holds the scale on CPU-bound frames (renderer CPU over 90 % of the frame), panic included", () => {
    const d = new DynamicResolution(AT_60);
    for (let i = 0; i < 60; i++) d.step(Number.NaN, 24, 25);
    expect(d.scale).toBe(1);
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
