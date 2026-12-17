// ADR 0782 §3 step 4 (T20): the pool-pressure rule against hand cases.
import { describe, expect, it } from "vitest";
import { PRESSURE_FRAMES, PRESSURE_MOST, PRESSURE_STEP, RELIEF_FRAMES, RELIEF_STEP, VsmPoolPressure } from "./pressure";

/** Steps `p` `n` frames with these counters; returns its offset. */
const run = (p: VsmPoolPressure, n: number, requested: number, failures: number): number => {
  for (let i = 0; i < n; i++) p.step(requested, failures);
  return p.offset;
};

describe("the pool-pressure rule (ADR 0782 §3 step 4)", () => {
  it("raises lodBias by 0.5 after 8 frames in a row with failures over 1 % of requests", () => {
    const p = new VsmPoolPressure();
    expect(run(p, PRESSURE_FRAMES - 1, 1000, 11)).toBe(0);
    expect(run(p, 1, 1000, 11)).toBe(PRESSURE_STEP);
    // Another 8 for the next step.
    expect(run(p, PRESSURE_FRAMES - 1, 1000, 50)).toBe(PRESSURE_STEP);
    expect(run(p, 1, 1000, 50)).toBe(2 * PRESSURE_STEP);
  });

  it("needs the frames in a row: a frame at or under 1 % (or clean) starts the count again", () => {
    const p = new VsmPoolPressure();
    run(p, PRESSURE_FRAMES - 1, 1000, 20);
    expect(run(p, 1, 1000, 10)).toBe(0); // exactly 1 %: not pressed
    expect(run(p, PRESSURE_FRAMES - 1, 1000, 20)).toBe(0);
    expect(run(p, 1, 1000, 0)).toBe(0);
    expect(run(p, PRESSURE_FRAMES, 1000, 20)).toBe(PRESSURE_STEP);
  });

  it("lowers it by 0.25 after 120 frames in a row without a failure, never below 0", () => {
    const p = new VsmPoolPressure();
    run(p, 2 * PRESSURE_FRAMES, 100, 50);
    expect(p.offset).toBe(1);
    expect(run(p, RELIEF_FRAMES - 1, 100, 0)).toBe(1);
    expect(run(p, 1, 100, 0)).toBe(1 - RELIEF_STEP);
    // A single failure breaks the clean run.
    run(p, RELIEF_FRAMES - 1, 100, 0);
    expect(run(p, 1, 100, 1)).toBe(1 - RELIEF_STEP);
    expect(run(p, RELIEF_FRAMES * 10, 100, 0)).toBe(0);
  });

  it("stops at PRESSURE_MOST", () => {
    const p = new VsmPoolPressure();
    expect(run(p, PRESSURE_FRAMES * 100, 10, 10)).toBe(PRESSURE_MOST);
  });

  it("counts no requests and no failures as clean", () => {
    const p = new VsmPoolPressure();
    run(p, PRESSURE_FRAMES, 10, 10);
    expect(run(p, RELIEF_FRAMES, 0, 0)).toBe(PRESSURE_STEP - RELIEF_STEP);
  });
});
