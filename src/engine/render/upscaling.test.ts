import { describe, expect, it } from "vitest";
import { halton, haltonOffset, internalSize, jitterPhaseCount, mipBias, stepPhaseCount, UPSCALE_MODES, upscaleRatio, upscaleScale } from "./upscaling";

// ADR 0780 §1.2 and §1.5: the mode table, internal sizes, jitter and mip bias, against FSR 2.2's formulas.
describe("upscaling modes", () => {
  it("have FSR 2's ratios, and their scales are the inverse", () => {
    expect(UPSCALE_MODES.map(upscaleRatio)).toEqual([1, 1.5, 1.7, 2, 3]);
    for (const m of UPSCALE_MODES) expect(upscaleScale(m) * upscaleRatio(m)).toBeCloseTo(1, 12);
    expect(UPSCALE_MODES.map((m) => Math.round(100 * upscaleScale(m) ** 2))).toEqual([100, 44, 35, 25, 11]); // pixels drawn
  });

  it("each mode's phase count and mip bias at 3840 wide (exact ratios) match the ADR's table", () => {
    const rows = UPSCALE_MODES.map((m) => {
      const w = internalSize(3840, upscaleScale(m));
      return [m, jitterPhaseCount(w, 3840), Number(mipBias(w, 3840).toFixed(2))];
    });
    expect(rows).toEqual([
      ["nativeAA", 8, 0],
      ["quality", 18, -1.58],
      ["balanced", 23, -1.77],
      ["performance", 32, -2],
      ["ultraPerformance", 72, -2.58],
    ]);
  });
});

describe("internalSize", () => {
  it("is the output at native, even on an odd size, and above", () => {
    expect(internalSize(1921, 1)).toBe(1921);
    expect(internalSize(1080, 1.2)).toBe(1080);
  });
  it("rounds to even pixels below native, within 2 and the output", () => {
    expect(internalSize(2560, 1 / 1.5)).toBe(1706);
    expect(internalSize(1440, 1 / 1.5)).toBe(960);
    expect(internalSize(1080, 1 / 1.7)).toBe(636);
    expect(internalSize(1080, 0.5)).toBe(540);
    expect(internalSize(1081, 0.999)).toBe(1080);
    expect(internalSize(3, 0.01)).toBe(2);
    expect(internalSize(1, 0.5)).toBe(1);
    for (let s = 0.33; s < 1; s += 0.01) expect(internalSize(1366, s) % 2).toBe(0);
  });
});

describe("the jitter", () => {
  it("is FSR 2's Halton (2, 3), centred on 0", () => {
    expect([1, 2, 3, 4].map((i) => halton(i, 2))).toEqual([0.5, 0.25, 0.75, 0.125]);
    expect(halton(1, 3)).toBeCloseTo(1 / 3, 12);
    expect(halton(2, 3)).toBeCloseTo(2 / 3, 12);
    expect(halton(3, 3)).toBeCloseTo(1 / 9, 12);
    expect(haltonOffset(0, 8, 2)).toBe(0);
    expect(haltonOffset(1, 8, 2)).toBe(-0.25);
    expect(haltonOffset(0, 8, 3)).toBeCloseTo(1 / 3 - 0.5, 12);
  });
  it("repeats every phase count frames, and every offset is inside the pixel", () => {
    for (const n of [8, 18, 23, 32, 72]) {
      for (let i = 0; i < 3 * n; i++) {
        for (const base of [2, 3] as const) {
          const o = haltonOffset(i, n, base);
          expect(o).toBeGreaterThanOrEqual(-0.5);
          expect(o).toBeLessThan(0.5);
          expect(haltonOffset(i + n, n, base)).toBe(o);
        }
      }
    }
  });
  it("covers the pixel evenly over a cycle (mean near 0)", () => {
    for (const n of [8, 32]) {
      let x = 0;
      let y = 0;
      for (let i = 0; i < n; i++) {
        x += haltonOffset(i, n, 2);
        y += haltonOffset(i, n, 3);
      }
      expect(Math.abs(x / n)).toBeLessThan(0.07);
      expect(Math.abs(y / n)).toBeLessThan(0.07);
    }
  });
});

describe("jitterPhaseCount and stepPhaseCount", () => {
  it("is 8 × ratio², truncated, from the actual widths", () => {
    expect(jitterPhaseCount(1920, 1920)).toBe(8);
    expect(jitterPhaseCount(960, 1920)).toBe(32);
    expect(jitterPhaseCount(640, 1920)).toBe(72);
    expect(jitterPhaseCount(1000, 1100)).toBe(9); // 9.68
    expect(jitterPhaseCount(0, 1920)).toBe(8);
  });
  it("steps one phase a frame toward the target, and jumps on a reset", () => {
    expect(stepPhaseCount(8, 18)).toBe(9);
    expect(stepPhaseCount(18, 8)).toBe(17);
    expect(stepPhaseCount(18, 18)).toBe(18);
    expect(stepPhaseCount(8, 18, true)).toBe(18);
    expect(stepPhaseCount(0, 23)).toBe(23);
  });
});

describe("mipBias (decision D5)", () => {
  it("is 0 at native and log2(internal / output) − 1 while upscaling", () => {
    expect(mipBias(1920, 1920)).toBe(0);
    expect(mipBias(960, 1920)).toBe(-2);
    expect(mipBias(1919, 1920)).toBeCloseTo(Math.log2(1919 / 1920) - 1, 12);
  });
  it("adds the project's textureMipBias", () => {
    expect(mipBias(1920, 1920, 0.5)).toBe(0.5);
    expect(mipBias(960, 1920, -1)).toBe(-3);
  });
});
