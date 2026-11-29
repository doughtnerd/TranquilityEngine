import { describe, expect, it } from "vitest";
import { mulberry32, mulberry32Step, mulberry32Value } from "./random";

describe("mulberry32 (ADR 0491)", () => {
  it("draws mulberry32's reference numbers, bit for bit", () => {
    const zero = mulberry32(0);
    expect([zero(), zero(), zero()]).toEqual([0.26642920868471265, 0.0003297457005828619, 0.2232720274478197]);
    const impulse = mulberry32(0x4d59434f);
    expect([impulse(), impulse()]).toEqual([0.20565401553176343, 0.5787263810634613]);
  });

  it("repeats for a seed, differs between seeds, and stays in [0, 1)", () => {
    const a = mulberry32(1), b = mulberry32(1), c = mulberry32(2);
    const xs = Array.from({ length: 50 }, () => a());
    expect(Array.from({ length: 50 }, () => b())).toEqual(xs);
    expect(c()).not.toBe(xs[0]);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it("truncates the seed to a u32", () => {
    expect(mulberry32(2.7)()).toBe(mulberry32(2)());
    expect(mulberry32(-1)()).toBe(mulberry32(0xffffffff)());
    expect(mulberry32(2 ** 32)()).toBe(mulberry32(0)());
    expect(mulberry32(Number.NaN)()).toBe(mulberry32(0)());
  });

  it("stepping a kept state draws the same sequence", () => {
    const draw = mulberry32(42);
    let state = 42;
    for (let i = 0; i < 20; i++) {
      state = mulberry32Step(state);
      expect(mulberry32Value(state)).toBe(draw());
    }
  });
});
