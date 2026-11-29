import { describe, expect, it } from "vitest";
import { canonicalQuat, tidy } from "./tidy";

describe("tidy", () => {
  it("rounds to the given decimals without float noise or -0", () => {
    expect(tidy(0.1 + 0.2, 7)).toBe(0.3);
    expect(tidy(1.23456789, 7)).toBe(1.2345679);
    expect(tidy(1.23456789, 3)).toBe(1.235);
    expect(tidy(2.5, 0)).toBe(3);
    expect(Object.is(tidy(-0.00000001, 7), 0)).toBe(true);
    expect(Object.is(tidy(-0, 4), 0)).toBe(true);
  });

  it("leaves what isn't finite alone", () => {
    expect(tidy(NaN, 7)).toBeNaN();
    expect(tidy(Infinity, 7)).toBe(Infinity);
  });
});

describe("canonicalQuat", () => {
  it("keeps w ≥ 0", () => {
    expect(canonicalQuat([0.1, -0.2, 0.3, -0.9])).toEqual([-0.1, 0.2, -0.3, 0.9]);
    expect(canonicalQuat([0.1, -0.2, 0.3, 0.9])).toEqual([0.1, -0.2, 0.3, 0.9]);
  });

  it("picks one sign for a half turn: the first of x, y, z that isn't 0 is positive", () => {
    expect(canonicalQuat([0, 0, -1, 0])).toEqual([0, 0, 1, 0]);
    expect(canonicalQuat([-0.6, 0.8, 0, 0])).toEqual([0.6, -0.8, 0, 0]);
    expect(canonicalQuat([0, -0.6, 0.8, 0])).toEqual([0, 0.6, -0.8, 0]);
  });

  it("writes no -0", () => {
    const q = canonicalQuat([0, 0, 0.5, -0.5]);
    expect(q).toEqual([0, 0, -0.5, 0.5]);
    expect(q.map((v) => Object.is(v, -0))).toEqual([false, false, false, false]);
  });
});
