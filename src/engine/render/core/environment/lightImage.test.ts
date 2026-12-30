// The rows of an environment's map (task D13a): a larger image is averaged by area, in linear light, energy kept.
import { describe, expect, it } from "vitest";
import { fromHalf } from "../../probeVolume/halfFloat";
import { LARGEST_SIDE, LightRows, panorama, panoramaRows } from "./lightImage";

/** Rows of `width` × `height` from `red`, given to rows kept to `most`; the red kept, row by row. */
function kept(width: number, height: number, most: [number, number], red: (x: number, y: number) => number): number[][] {
  const rows = new LightRows(width, height, ...most);
  for (let y = 0; y < height; y++) rows.push(Array.from({ length: width * 3 }, (_, i) => (i % 3 === 0 ? red(i / 3, y) : 0)));
  const texels = rows.finish();
  return Array.from({ length: rows.height }, (_, y) => Array.from({ length: rows.width }, (_, x) => fromHalf(texels[(y * rows.width + x) * 4]!)));
}

describe("LightRows", () => {
  it("keeps an image that fits as it is, with an alpha of 1", () => {
    expect(kept(3, 2, [4, 4], (x, y) => x + y * 10)).toEqual([[0, 1, 2], [10, 11, 12]]);
    const rows = new LightRows(1, 1, 1, 1);
    rows.push([0.5, 2, 1000]);
    expect([...rows.finish()].map(fromHalf)).toEqual([0.5, 2, 1000, 1]);
  });

  it("averages a larger one by area, by halves and by parts of a texel", () => {
    expect(kept(4, 2, [2, 1], (x, y) => x + y * 4)).toEqual([[2.5, 4.5]]);
    // 3 texels to 2: each kept one is a whole texel and half of the middle one
    expect(kept(3, 1, [2, 1], (x) => [3, 6, 30][x]!)).toEqual([[4, 22]]);
    expect(kept(1, 3, [1, 2], (_, y) => [3, 6, 30][y]!)).toEqual([[4], [22]]);
  });

  it("keeps a lamp's energy at any size", () => {
    for (const [width, height] of [[37, 19], [64, 33], [100, 50]] as const) {
      const out = kept(width, height, [16, 8], (x, y) => (x === 21 && y === 11 ? 4096 : 0));
      const total = out.flat().reduce((a, b) => a + b, 0) / (16 * 8);
      expect(total / (4096 / (width * height))).toBeCloseTo(1, 2);
    }
  });

  it("takes light that is no number, or below 0, as none, and the brightest as a half float's largest", () => {
    expect(kept(4, 1, [4, 1], (x) => [NaN, -5, Infinity, 1e9][x]!)).toEqual([[0, 0, 65504, 65504]]);
  });

  it("refuses a size no image has, before it makes anything, and an image with rows missing", () => {
    for (const [w, h] of [[0, 1], [1, 0], [-4, 4], [1.5, 1], [NaN, 1]] as const) expect(() => new LightRows(w, h, 8, 8)).toThrow("has no size");
    expect(() => new LightRows(LARGEST_SIDE + 1, 1, 8, 8)).toThrow("larger than");
    const rows = new LightRows(1, 2, 1, 2);
    rows.push([1, 1, 1]);
    expect(() => rows.finish()).toThrow("cut short");
  });

  it("keeps a panorama to 2,048 by 1,024, however large its file", () => {
    const rows = panoramaRows(LARGEST_SIDE, 2);
    for (let y = 0; y < 2; y++) rows.push(new Float32Array(LARGEST_SIDE * 3).fill(1));
    const image = panorama(rows);
    expect([image.width, image.height, image.levels.length, image.levels[0]!.length]).toEqual([2048, 2, 1, 1]);
    expect(image.levels[0]![0]!.every((v) => v === 0x3c00)).toBe(true);
  });
});
