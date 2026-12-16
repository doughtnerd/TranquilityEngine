import { describe, expect, it } from "vitest";
import { quantile, roundSummary, sig, summarize } from "./stats.ts";

describe("quantile", () => {
  it("interpolates between ranks", () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([10, 20], 0.95)).toBeCloseTo(19.5);
  });
  it("clamps q and handles one sample and none", () => {
    expect(quantile([5], 0.95)).toBe(5);
    expect(quantile([1, 9], -1)).toBe(1);
    expect(quantile([1, 9], 2)).toBe(9);
    expect(quantile([], 0.5)).toBeNaN();
  });
});

describe("summarize", () => {
  it("sorts, ignores non-finite samples and gives the sample deviation", () => {
    const s = summarize([4, 2, Number.NaN, 6, Number.POSITIVE_INFINITY, 8]);
    expect(s).toEqual({ n: 4, median: 5, p95: expect.closeTo(7.7, 10), min: 2, max: 8, mean: 5, stdev: Math.sqrt(20 / 3) });
  });
  it("is null without samples and has no deviation for one", () => {
    expect(summarize([])).toBeNull();
    expect(summarize([Number.NaN])).toBeNull();
    expect(summarize([3])?.stdev).toBe(0);
  });
});

describe("sig", () => {
  it("rounds to significant digits across magnitudes", () => {
    expect(sig(0.000123456, 3)).toBe(0.000123);
    expect(sig(123456, 2)).toBe(120000);
    expect(sig(-2.71828, 3)).toBe(-2.72);
  });
  it("passes zero and non-finite values through", () => {
    expect(sig(0)).toBe(0);
    expect(sig(Number.NaN)).toBeNaN();
  });
  it("rounds every field of a summary", () => {
    expect(roundSummary({ n: 2, median: 1.23456, p95: 2.34567, min: 1.11111, max: 3.33333, mean: 2.22222, stdev: 0.123456 }, 2)).toEqual({ n: 2, median: 1.2, p95: 2.3, min: 1.1, max: 3.3, mean: 2.2, stdev: 0.12 });
    expect(roundSummary(null)).toBeNull();
  });
});
