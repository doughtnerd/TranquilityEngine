// ADR 0783 §3 (T7): the blue-noise mask and its numbers. Every rank once; blue (a threshold of it has little energy at
// low frequencies, far less than white noise); the mask tiles the screen; and a pixel's numbers over frames are
// stratified (the golden-ratio walk), through the JavaScript twin of the KSL sampling compiles.
import { describe, expect, it } from "vitest";
import { BLUE_NOISE, BLUE_NOISE_SIZE, blueNoiseRanks } from "./noise";

const js = BLUE_NOISE.js();
const index = js.fn("mlNoiseIndex") as (x: number, y: number) => number;
const number = js.fn("mlNoiseNumber") as (rank: number, frame: number) => number;
const N = BLUE_NOISE_SIZE;

/** Energy of `on` (row-major N × N, 0 or 1, mean removed) at frequencies 1 ≤ |k| ≤ 4, as a share of its whole energy. */
function lowShare(on: Float64Array): number {
  const mean = on.reduce((a, b) => a + b, 0) / on.length;
  let total = 0;
  for (const v of on) total += (v - mean) ** 2;
  let low = 0;
  for (let ky = -4; ky <= 4; ky++) {
    for (let kx = -4; kx <= 4; kx++) {
      const r = Math.hypot(kx, ky);
      if (r < 1 || r > 4) continue;
      let re = 0;
      let im = 0;
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const a = (2 * Math.PI * (kx * x + ky * y)) / N;
          const v = on[y * N + x]! - mean;
          re += v * Math.cos(a);
          im += v * Math.sin(a);
        }
      }
      low += (re * re + im * im) / on.length;
    }
  }
  return low / total;
}

describe("the blue-noise mask", () => {
  it("holds every rank once", () => {
    const r = blueNoiseRanks();
    expect(r).toHaveLength(N * N);
    expect([...r].sort((a, b) => a - b)).toEqual(Array.from({ length: N * N }, (_, i) => i));
    expect(blueNoiseRanks()).toBe(r);
  });
  it("is blue: its thresholds have far less low-frequency energy than white noise", () => {
    const r = blueNoiseRanks();
    // White noise puts (frequencies in the ring) / (all frequencies) of its energy there: 48 / 4096 ≈ 1.2 %.
    for (const share of [0.1, 0.5]) {
      const on = Float64Array.from(r, (v) => (v < share * N * N ? 1 : 0));
      expect(lowShare(on)).toBeLessThan(0.012 / 10);
    }
  });
  it("tiles the screen", () => {
    expect(index(0, 0)).toBe(0);
    expect(index(N + 3, 2 * N + 5)).toBe(index(3, 5));
    expect(index(N - 1, N - 1)).toBe(N * N - 1);
  });
});

describe("a pixel's numbers", () => {
  it("are in [0, 1), at the rank's centre on frame 0", () => {
    expect(number(0, 0)).toBeCloseTo(0.5 / (N * N), 9);
    for (const rank of [0, 17, N * N - 1]) for (let f = 0; f < 2000; f += 37) expect(number(rank, f)).toBeGreaterThanOrEqual(0), expect(number(rank, f)).toBeLessThan(1);
  });
  it("are stratified over frames: 32 frames put 3 to 5 numbers in each eighth", () => {
    for (const rank of [0, 100, 2048, 4095]) {
      const bins = new Array(8).fill(0);
      for (let f = 0; f < 32; f++) bins[Math.floor(number(rank, f) * 8)]++;
      for (const b of bins) expect(b).toBeGreaterThanOrEqual(3), expect(b).toBeLessThanOrEqual(5);
    }
  });
});
