import { describe, expect, it } from "vitest";
import { tileAnimationTiming, tileFrameAt, tileFrameRemaining, tileLoopTime, type TileAnimationTiming } from "./tileAnimation";

const frames = (...durations: number[]) => ({ frames: durations.map((duration, i) => ({ sprite: `t.png#${i}`, duration })) });
const timing = (...durations: number[]): TileAnimationTiming => tileAnimationTiming(frames(...durations))!;

describe("tile animation timing (ADR 0477)", () => {
  it("walks the durations and loops, backwards too", () => {
    const t = timing(0.1, 0.1, 0.3);
    expect(t.total).toBeCloseTo(0.5);
    expect([0, 0.05, 0.15, 0.45, 0.55, -0.05, -0.35].map((s) => tileFrameAt(t, s))).toEqual([0, 0, 1, 2, 0, 2, 1]);
  });

  it("shows the next frame on a boundary, whatever noise the durations carry", () => {
    // 0.25 - 0.2 is 0.04999999999999999, under 0.05: the editor's preview used to subtract its way to frame 1 here.
    const t = timing(0.2, 0.05, 0.1);
    expect(tileFrameAt(t, 0.25)).toBe(2);
    expect(tileFrameAt(t, 0.25 + t.total)).toBe(2);
    expect(tileFrameAt(t, 0.2)).toBe(1);
    // (0.1 % 0.4 + 0.4) % 0.4 is 0.09999999999999998: the renderer's old wrap put this boundary back in frame 0.
    expect(tileFrameAt(timing(0.1, 0.3), 0.1)).toBe(1);
    expect(tileFrameRemaining(timing(0.1, 0.3), 0.1)).toBeCloseTo(0.3);
  });

  it("wraps a negative time that rounds up to a whole loop to the start", () => {
    const t = timing(0.1, 0.2);
    expect(tileLoopTime(t, -1e-18)).toBe(0);
    expect(tileFrameAt(t, -1e-18)).toBe(0);
  });

  it("has no timing without frames or time", () => {
    expect(tileAnimationTiming(undefined)).toBeNull();
    expect(tileAnimationTiming({ frames: [] })).toBeNull();
    expect(tileAnimationTiming(frames(0, 0))).toBeNull();
    expect(tileAnimationTiming(frames(-1, 0))).toBeNull();
  });

  it("gives a frame that isn't a positive duration no time, keeping the other frames' indexes", () => {
    const t = timing(0.1, -1, 0.2, NaN, 0.1);
    expect(t.ends).toHaveLength(5);
    expect(t.total).toBeCloseTo(0.4);
    expect([0, 0.1, 0.2, 0.35].map((s) => tileFrameAt(t, s))).toEqual([0, 2, 2, 4]);
  });

  it("shows the last frame at a time that isn't finite", () => {
    const t = timing(0.1, 0.2);
    expect(tileFrameAt(t, NaN)).toBe(1);
    expect(tileFrameAt(t, Infinity)).toBe(1);
  });

  it("says where a time falls in the loop and how long until the frame changes", () => {
    const t = timing(0.1, 0.2, 0.1);
    expect(tileLoopTime(t, 0.9)).toBeCloseTo(0.1);
    expect(tileFrameRemaining(t, 0.15)).toBeCloseTo(0.15);
    expect(tileFrameRemaining(t, -0.05)).toBeCloseTo(0.05);
  });
});
