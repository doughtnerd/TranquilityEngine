import { describe, expect, it } from "vitest";
import { downsampleMinMax, type Viewport } from "./timelineModel";

const vp = (start: number, end: number, followLive = false): Viewport => ({ start, end, followLive });

function brute(times: number[], values: number[], v: Viewport, n: number) {
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  const filled = new Uint8Array(n);
  const span = v.end - v.start;
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    if (t < v.start || t >= v.end) continue;
    const b = Math.min(n - 1, Math.floor(((t - v.start) / span) * n));
    if (!filled[b]) {
      min[b] = values[i]!;
      max[b] = values[i]!;
      filled[b] = 1;
    } else {
      min[b] = Math.min(min[b]!, values[i]!);
      max[b] = Math.max(max[b]!, values[i]!);
    }
  }
  return { min, max, filled };
}

describe("downsampleMinMax", () => {
  it("matches the known ramp", () => {
    const times = Array.from({ length: 100 }, (_, i) => i / 100);
    const values = times.map((t) => t * 100);
    const b = downsampleMinMax(times, values, vp(0, 1), 10);
    for (let i = 0; i < 10; i++) {
      expect(b.filled[i]).toBe(1);
      expect(b.min[i]).toBeCloseTo(i * 10, 4);
      expect(b.max[i]).toBeCloseTo(i * 10 + 9, 4);
    }
  });
  it("matches a brute-force pass on a sine", () => {
    const times = Array.from({ length: 5000 }, (_, i) => i * 0.0013);
    const values = times.map((t) => Math.sin(t * 20));
    const v = vp(0.7, 5.3);
    const got = downsampleMinMax(times, values, v, 97);
    const want = brute(times, values, v, 97);
    expect(Array.from(got.min)).toEqual(Array.from(want.min));
    expect(Array.from(got.max)).toEqual(Array.from(want.max));
    expect(Array.from(got.filled)).toEqual(Array.from(want.filled));
  });
  it("marks empty buckets unfilled", () => {
    const b = downsampleMinMax([0.05, 0.95], [1, 2], vp(0, 1), 10);
    expect(Array.from(b.filled)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });
  it("includes a sample at start and excludes one at end", () => {
    const b = downsampleMinMax([1, 2, 3], [10, 20, 30], vp(1, 3), 2);
    expect(Array.from(b.filled)).toEqual([1, 1]);
    expect(b.min[0]).toBe(10);
    expect(b.max[1]).toBe(20);
  });
  it("reuses out when the length matches and resets it", () => {
    const first = downsampleMinMax([0.5], [7], vp(0, 1), 4);
    const second = downsampleMinMax([0.1], [3], vp(0, 1), 4, first);
    expect(second).toBe(first);
    expect(Array.from(second.filled)).toEqual([1, 0, 0, 0]);
    expect(second.max[2]).toBe(0);
    const other = downsampleMinMax([0.1], [3], vp(0, 1), 5, first);
    expect(other).not.toBe(first);
  });
});
