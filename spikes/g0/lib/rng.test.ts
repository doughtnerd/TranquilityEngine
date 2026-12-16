import { describe, expect, it } from "vitest";
import { range, rng } from "./rng.ts";

describe("rng", () => {
  it("is deterministic per seed and differs between seeds", () => {
    const a = rng(42);
    const b = rng(42);
    const c = rng(43);
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(xs);
  });
  it("stays in [0, 1) with a mean near one half", () => {
    const next = rng(7);
    let sum = 0;
    for (let i = 0; i < 10000; i++) {
      const x = next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      sum += x;
    }
    expect(sum / 10000).toBeCloseTo(0.5, 1);
  });
  it("maps into a range", () => {
    const next = rng(1);
    for (let i = 0; i < 100; i++) {
      const x = range(next, -3, 5);
      expect(x).toBeGreaterThanOrEqual(-3);
      expect(x).toBeLessThan(5);
    }
  });
});
