// ADR 0783 §3: the sampling maths, run as the JavaScript twin of the KSL the sampling kernel compiles. Hand cases for
// the importance, the reservoir step and its warping, the 20 % (and 50 %) clamp, the merged probabilities and weights,
// the stratified numbers, the grid stride and the sample-pixel rotation; then an end-to-end check that the two
// reservoirs, merged, pick each light with exactly the probability the shading weight divides by.
import { describe, expect, it } from "vitest";
import { SAMPLING_MATH, UNLISTED_SHARE, UNLISTED_SHARE_CUT } from "./samplingMath";

const js = SAMPLING_MATH.js();
type F = (...a: (number | number[])[]) => unknown;
const importance = js.fn("mlImportance") as F as (l: number, t: number) => number;
const candidateWeight = js.fn("mlCandidateWeight") as F as (w: number, stride: number) => number;
const start = js.fn("mlReservoirStart") as F as (u: number) => number[];
const step = js.fn("mlReservoirStep") as F as (s: number[], i: number, w: number) => number[];
const unlistedScale = js.fn("mlUnlistedScale") as F as (l: number, u: number, cut: number) => number;
const pickListed = js.fn("mlPickListed") as F as (l: number, u: number, x: number) => boolean;
const probability = js.fn("mlProbability") as F as (w: number, listed: number, s: number, total: number) => number;
const sampleWeight = js.fn("mlSampleWeight") as F as (p: number, n: number) => number;
const sampleNumber = js.fn("mlSampleNumber") as F as (noise: number, k: number, n: number) => number;
const gridStride = js.fn("mlGridStride") as F as (count: number, grid: number, cut: number) => number;
const samplePixel = js.fn("mlSamplePixel") as F as (x: number, y: number, frame: number) => number;

/** Runs a reservoir over `weights` (light i has weight weights[i]) with the number `u`; returns the pick. */
function reservoir(weights: readonly number[], u: number, first = 0): { pick: number; sum: number; weight: number } {
  let s = start(u);
  for (let i = 0; i < weights.length; i++) s = step(s, first + i, weights[i]!);
  return { pick: s[2]!, sum: s[0]!, weight: s[3]! };
}

describe("importance (ADR 0783 §3)", () => {
  it("is the talk's log2(luminance + 1): in proportion to a dim light, compressing a strong one", () => {
    expect(importance(1, 0.01)).toBeCloseTo(1, 12);
    expect(importance(7, 0.01)).toBeCloseTo(3, 12);
    expect(importance(0.02, 0.01) / importance(0.01, 0.01)).toBeCloseTo(2, 1);
    expect(importance(1023, 0.01) / importance(1, 0.01)).toBeCloseTo(10, 12);
  });
  it("does not depend on the threshold, which only drops", () => {
    expect(importance(0.5, 0.001)).toBe(importance(0.5, 0.1));
    expect(importance(0.01, 0.01)).toBeGreaterThan(0);
  });
  it("drops a light under the threshold, and one that adds nothing", () => {
    expect(importance(0.0099, 0.01)).toBe(0);
    expect(importance(0, 0.01)).toBe(0);
    expect(importance(-1, 0.01)).toBe(0);
  });
  it("scales an unlisted candidate by its stride", () => {
    expect(candidateWeight(3, 4)).toBe(12);
    expect(candidateWeight(3, 0)).toBe(3);
  });
});

describe("the reservoir step and warping (Efraimidis 2006, Ogaki 2021)", () => {
  it("picks by hand: two equal lights, u = 0.25 then 0.75", () => {
    // Light 0: Σ=1, p=1, picked, u → 0.25. Light 1: Σ=2, p=0.5, 0.25 < 0.5: picked.
    expect(reservoir([1, 1], 0.25).pick).toBe(1);
    // u = 0.75: light 1's p = 0.5 ≤ 0.75, kept light 0.
    expect(reservoir([1, 1], 0.75).pick).toBe(0);
  });
  it("picks by hand: weights 1, 2, 1", () => {
    // u=0.1: L0 (u→0.1), L1 p=2/3 → picked, u→0.15, L2 p=1/4 → picked (0.15 < 0.25).
    expect(reservoir([1, 2, 1], 0.1).pick).toBe(2);
    // u=0.5: L0 (u→0.5), L1 p=2/3 → picked, u→0.75, L2 p=0.25: kept L1.
    expect(reservoir([1, 2, 1], 0.5).pick).toBe(1);
    // u=0.9: L0, L1 p=2/3 ≤ 0.9: kept, u→(0.9−2/3)/(1/3)=0.7, L2 p=0.25: kept L0.
    expect(reservoir([1, 2, 1], 0.9).pick).toBe(0);
  });
  it("skips lights of no weight and keeps nothing when all are 0", () => {
    expect(reservoir([0, 3, 0], 0.99).pick).toBe(1);
    expect(reservoir([0, 0], 0.3).pick).toBe(-1);
    expect(reservoir([0, 0], 0.3).sum).toBe(0);
  });
  it("sums the weights and keeps the pick's weight", () => {
    const r = reservoir([1, 2, 5], 0.4);
    expect(r.sum).toBe(8);
    expect(r.weight).toBe([1, 2, 5][r.pick]);
  });
  it("picks each light in proportion to its weight over a uniform sweep of u (one number, warped)", () => {
    const weights = [0.5, 3, 1, 0, 2.5, 1];
    const sum = weights.reduce((a, b) => a + b, 0);
    const n = 20000;
    const counts = new Array<number>(weights.length).fill(0);
    for (let i = 0; i < n; i++) counts[reservoir(weights, (i + 0.5) / n).pick]!++;
    for (let i = 0; i < weights.length; i++) expect(counts[i]! / n, `light ${i}`).toBeCloseTo(weights[i]! / sum, 3);
  });
  it("keeps the warped number in [0, 1) after a long stream", () => {
    let s = start(0.999999);
    for (let i = 0; i < 200; i++) {
      s = step(s, i, 1 + (i % 7));
      expect(s[1]).toBeGreaterThanOrEqual(0);
      expect(s[1]).toBeLessThan(1);
    }
  });
});

describe("the unlisted clamp (§3, the talk's p. 16)", () => {
  it("leaves unlisted lights alone under 20 % of the total", () => {
    expect(unlistedScale(8, 1, 0)).toBe(1); // 1 / 9 = 11 %
    expect(unlistedScale(8, 2, 0)).toBe(1); // exactly 20 %
  });
  it("scales a strong hidden light down to 20 % of the total", () => {
    const s = unlistedScale(8, 8, 0);
    expect(s).toBeCloseTo(0.25, 12);
    expect((8 * s) / (8 + 8 * s)).toBeCloseTo(UNLISTED_SHARE, 12);
    const t = unlistedScale(1, 1000, 0);
    expect((1000 * t) / (1 + 1000 * t)).toBeCloseTo(UNLISTED_SHARE, 12);
  });
  it("allows 50 % after a failed reprojection", () => {
    const s = unlistedScale(8, 100, 1);
    expect((100 * s) / (8 + 100 * s)).toBeCloseTo(UNLISTED_SHARE_CUT, 12);
    expect(unlistedScale(8, 4, 1)).toBe(1); // 33 % < 50 %
  });
  it("scales nothing when nothing is listed (the tile's list is empty) or nothing is unlisted", () => {
    expect(unlistedScale(0, 5, 0)).toBe(1);
    expect(unlistedScale(5, 0, 0)).toBe(1);
  });
});

describe("merging the two reservoirs", () => {
  it("picks the listed reservoir with probability ΣL / total", () => {
    expect(pickListed(8, 2, 0.79)).toBe(true);
    expect(pickListed(8, 2, 0.8)).toBe(false);
    expect(pickListed(0, 2, 0)).toBe(false);
    expect(pickListed(0, 0, 0.5)).toBe(false);
  });
  it("gives a light the probability the weight divides by: listed w/total, unlisted s·w/total", () => {
    expect(probability(2, 1, 0.25, 10)).toBeCloseTo(0.2, 12);
    expect(probability(2, 0, 0.25, 10)).toBeCloseTo(0.05, 12);
    expect(probability(2, 0, 0.25, 0)).toBe(0);
    expect(sampleWeight(0.2, 4)).toBeCloseTo(1.25, 12);
    expect(sampleWeight(0, 4)).toBe(0);
  });

  it("end to end: each light is picked as often as its probability says, every candidate counted once", () => {
    // Listed lights 2, 5, 9 (the tile's visible list), unlisted 1, 3, 4, 7 (the cell's others), weights by hand, a strong
    // hidden light (7) the clamp must hold to 20 %.
    const listed = new Map([
      [2, 3],
      [5, 1],
      [9, 2],
    ]);
    const unlisted = new Map([
      [1, 0.5],
      [3, 1],
      [4, 0.5],
      [7, 30],
    ]);
    const sumL = [...listed.values()].reduce((a, b) => a + b, 0);
    const sumU = [...unlisted.values()].reduce((a, b) => a + b, 0);
    const s = unlistedScale(sumL, sumU, 0);
    const total = sumL + s * sumU;
    const n = 400;
    const counts = new Map<number, number>();
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const ua = (a + 0.5) / n, ub = (b + 0.5) / n, um = ((a * 7 + b * 13) % n + 0.5) / n;
        const l = reservoir([...listed.values()], ua);
        const u = reservoir([...unlisted.values()], ub);
        const pick = pickListed(l.sum, s * u.sum, um) ? [...listed.keys()][l.pick]! : [...unlisted.keys()][u.pick]!;
        counts.set(pick, (counts.get(pick) ?? 0) + 1);
      }
    }
    let unlistedShare = 0;
    for (const [light, w] of [...listed, ...unlisted]) {
      const isListed = listed.has(light) ? 1 : 0;
      const p = probability(w, isListed, s, total);
      expect((counts.get(light) ?? 0) / (n * n), `light ${light}`).toBeCloseTo(p, 2);
      if (!isListed) unlistedShare += p;
    }
    expect(unlistedShare).toBeCloseTo(UNLISTED_SHARE, 12);
  });
});

describe("several samples, the grid stride and sample pixels", () => {
  it("offsets sample k of n by k / n, wrapping into [0, 1)", () => {
    expect(sampleNumber(0.1, 0, 4)).toBeCloseTo(0.1, 12);
    expect(sampleNumber(0.1, 1, 4)).toBeCloseTo(0.35, 12);
    expect(sampleNumber(0.9, 1, 4)).toBeCloseTo(0.15, 12);
    // Stratified: one number in each quarter.
    const quarters = [0, 1, 2, 3].map((k) => Math.floor(sampleNumber(0.63, k, 4) * 4)).sort();
    expect(quarters).toEqual([0, 1, 2, 3]);
  });
  it("weighs every N-th light so about gridLights are weighed, twice as many after a cut", () => {
    expect(gridStride(64, 16, 0)).toBe(4);
    expect(gridStride(65, 16, 0)).toBe(5);
    expect(gridStride(10, 16, 0)).toBe(1);
    expect(gridStride(0, 16, 0)).toBe(1);
    expect(gridStride(64, 16, 1)).toBe(2);
  });
  it("rotates the sample pixel of a 2 × 2 cell through all four over 4 frames, with a per-cell offset", () => {
    const offsets = new Set<number>();
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const seen = [0, 1, 2, 3].map((f) => samplePixel(x, y, f)).sort();
        expect(seen).toEqual([0, 1, 2, 3]);
        offsets.add(samplePixel(x, y, 0));
      }
    }
    expect(offsets.size).toBe(4);
  });
});

describe("the WGSL and GLSL the kernel compiles", () => {
  it("translates to both languages (KSL refuses names either reserves)", () => {
    const wgsl = SAMPLING_MATH.text("wgsl");
    for (const name of ["fn mlImportance(", "fn mlReservoirStep(", "fn mlUnlistedScale(", "fn mlPickListed(", "fn mlSamplePixel("]) expect(wgsl).toContain(name);
    expect(SAMPLING_MATH.text("glsl")).toContain("float mlUnlistedScale(");
  });
});

describe("where samples are stored", () => {
  const sampleIndex = js.fn("mlSampleIndex") as F as (x: number, y: number, k: number, w: number, h: number) => number;
  it("gives every sample of a sample grid its own row, one plane a sample number", () => {
    const seen = new Set<number>();
    for (let k = 0; k < 4; k++) for (let y = 0; y < 5; y++) for (let x = 0; x < 7; x++) seen.add(sampleIndex(x, y, k, 7, 5));
    expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 4 * 5 * 7 }, (_, i) => i));
    expect(sampleIndex(0, 0, 1, 7, 5)).toBe(35);
  });
});
