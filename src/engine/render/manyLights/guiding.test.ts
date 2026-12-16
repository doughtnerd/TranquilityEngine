// ADR 0783 §3 (wave 2): where a pixel reads last frame's visible list, run as the JavaScript twin of the KSL the
// sampling kernel compiles. Reprojection through last frame's clip, the stochastic bilinear pick of the 4 nearest list
// tiles (its frequencies are the bilinear weights), the cut rule, and the hash's spread.
import { describe, expect, it } from "vitest";
import { GUIDING } from "./guiding";
import { LIST_TILE } from "./layout";

type F = (...a: (number | boolean | number[])[]) => unknown;
const js = GUIDING.js();
const previousPixel = js.fn("mlPreviousPixel") as F as (clip: number[], size: number[]) => number[];
const listTile = js.fn("mlListTile") as F as (pixel: number[], u: number, tx: number, ty: number) => number;
const guideCut = js.fn("mlGuideCut") as F as (cut: boolean, previous: number[]) => number;
const hashNumber = js.fn("mlHashNumber") as F as (x: number, y: number, k: number, frame: number) => number;

describe("reprojection to last frame's pixel", () => {
  it("maps clip to pixels, row 0 at the bottom (NDC y −1)", () => {
    expect(previousPixel([0, 0, 0.5, 2], [800, 600])).toEqual([400, 300, 1]);
    const p = previousPixel([-2, -2, 0, 2], [800, 600]);
    expect(p[0]).toBeCloseTo(0, 6);
    expect(p[1]).toBeCloseTo(0, 6);
    expect(p[2]).toBe(1);
    expect(previousPixel([0.5, -0.5, 0, 1], [100, 100])).toEqual([75, 25, 1]);
  });
  it("finds nothing behind last frame's camera or off its screen", () => {
    expect(previousPixel([0, 0, 0, -1], [800, 600])[2]).toBe(0);
    expect(previousPixel([1.2, 0, 0, 1], [800, 600])[2]).toBe(0);
    expect(previousPixel([0, -1.01, 0, 1], [800, 600])[2]).toBe(0);
  });
  it("samples as after a cut where the view was cut or the pixel wasn't on screen", () => {
    expect(guideCut(true, [10, 10, 1])).toBe(1);
    expect(guideCut(false, [10, 10, 0])).toBe(1);
    expect(guideCut(false, [10, 10, 1])).toBe(0);
  });
});

describe("the list tile a pixel reads", () => {
  it("is the pixel's own at a tile's centre", () => {
    const c = LIST_TILE / 2;
    for (const u of [0, 0.3, 0.99]) expect(listTile([3 * LIST_TILE + c, 2 * LIST_TILE + c], u, 10, 10)).toBe(2 * 10 + 3);
  });
  it("picks the 4 nearest tiles as often as their bilinear weights", () => {
    // A pixel a quarter of a tile right and up from tile (3, 2)'s centre: 3/4 · 3/4 own, 1/4 · 3/4 each side, 1/16 diagonal.
    const pixel = [3 * LIST_TILE + LIST_TILE * 0.75, 2 * LIST_TILE + LIST_TILE * 0.75];
    const n = 4096;
    const seen = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const t = listTile(pixel, (i + 0.5) / n, 10, 10);
      seen.set(t, (seen.get(t) ?? 0) + 1);
    }
    expect(seen.get(23)! / n).toBeCloseTo(9 / 16, 2);
    expect(seen.get(24)! / n).toBeCloseTo(3 / 16, 2);
    expect(seen.get(33)! / n).toBeCloseTo(3 / 16, 2);
    expect(seen.get(34)! / n).toBeCloseTo(1 / 16, 2);
    expect(seen.size).toBe(4);
  });
  it("stays on the grid at its edges", () => {
    expect(listTile([0, 0], 0, 10, 4)).toBe(0);
    expect(listTile([10 * LIST_TILE - 0.01, 4 * LIST_TILE - 0.01], 0.999, 10, 4)).toBe(39);
  });
});

describe("the hash number", () => {
  it("is uniform in [0, 1) and differs by pixel, sample and frame", () => {
    const n = 20000;
    let sum = 0;
    const bins = new Array(10).fill(0);
    for (let i = 0; i < n; i++) {
      const v = hashNumber(i % 173, Math.floor(i / 173), i % 3, 7);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      sum += v;
      bins[Math.floor(v * 10)]++;
    }
    expect(sum / n).toBeCloseTo(0.5, 1);
    for (const b of bins) expect(Math.abs(b / n - 0.1)).toBeLessThan(0.01);
    expect(hashNumber(1, 2, 0, 5)).not.toBe(hashNumber(1, 2, 1, 5));
    expect(hashNumber(1, 2, 0, 5)).not.toBe(hashNumber(1, 2, 0, 6));
    expect(hashNumber(1, 2, 0, 5)).not.toBe(hashNumber(2, 1, 0, 5));
  });
});
