import { describe, expect, it } from "vitest";
import { deepEqual } from "./deepEqual";

describe("deepEqual", () => {
  it("ignores key order and treats an undefined key as absent", () => {
    expect(deepEqual({ a: 1, b: [1, { c: "x" }] }, { b: [1, { c: "x" }], a: 1 })).toBe(true);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
  });

  it("compares arrays by length and order, NaN equal to NaN", () => {
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual([1], [1, 1])).toBe(false);
    expect(deepEqual(NaN, NaN)).toBe(true);
    expect(deepEqual([1], { 0: 1 })).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
  });

  it("keeps apart what JSON text would merge: NaN and null, undefined and null in a list", () => {
    expect(deepEqual(NaN, null)).toBe(false);
    expect(deepEqual({ v: [NaN] }, { v: [null] })).toBe(false);
    expect(deepEqual([undefined], [null])).toBe(false);
    expect(deepEqual(0, -0)).toBe(true);
  });

  it("reads only own keys", () => {
    expect(deepEqual({ toString: 1 }, {})).toBe(false);
    expect(deepEqual({}, { toString: 1 })).toBe(false);
  });
});
