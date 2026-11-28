import { describe, expect, it } from "vitest";
import { snapTo, stepDecimals } from "./snap";

describe("stepDecimals", () => {
  it("counts the places a step is written with, exponent form included", () => {
    expect([1, 10, 5, 0.5, 0.25, 0.1, 0.01, 0.001].map(stepDecimals)).toEqual([0, 0, 0, 1, 2, 1, 2, 3]);
    expect([1e-7, 2.5e-8, 1e-21, -0.25].map(stepDecimals)).toEqual([7, 9, 21, 2]);
    expect([NaN, Infinity].map(stepDecimals)).toEqual([0, 0]);
  });
});

describe("snapTo", () => {
  it("rounds to the nearest multiple of the step", () => {
    expect(snapTo(0.37, 0.25)).toBe(0.25);
    expect(snapTo(0.38, 0.25)).toBe(0.5);
    expect(snapTo(-1.13, 0.5)).toBe(-1);
    expect(snapTo(1.2345, 1)).toBe(1);
    expect(snapTo(17, 5)).toBe(15);
  });

  it("removes float noise by the step's decimals", () => {
    expect(snapTo(0.1 + 0.2, 0.1)).toBe(0.3);
    expect(snapTo(0.7, 0.1)).toBe(0.7); // 7 * 0.1 is 0.7000000000000001
    expect(snapTo(1.15, 0.05)).toBe(1.15);
    expect(snapTo(3 * 0.25, 0.25)).toBe(0.75);
  });

  it("keeps steps under 1e-6 (they used to collapse to 1e-6 rounding)", () => {
    expect(snapTo(1.23456789, 1e-7)).toBe(1.2345679);
    expect(snapTo(3.3e-7, 1e-7)).toBe(3e-7);
    expect(snapTo(2.6e-8, 2.5e-8)).toBe(2.5e-8);
    expect(snapTo(4e-9, 1e-9)).toBe(4e-9);
  });

  it("leaves the value alone without a usable step or value, and never returns -0", () => {
    expect(snapTo(1.234, 0)).toBe(1.234);
    expect(snapTo(1.234, -1)).toBe(1.234);
    expect(snapTo(1.234, NaN)).toBe(1.234);
    expect(snapTo(1.234, Infinity)).toBe(1.234);
    expect(snapTo(NaN, 0.1)).toBeNaN();
    expect(Object.is(snapTo(-0.1, 0.5), 0)).toBe(true);
  });
});
