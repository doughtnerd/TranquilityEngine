// ADR 0760 §1: coverage-preserving mips keep a cutout's share of passing texels at every level, and leave what needs no
// help (an opaque image's alpha, a flat colour) as it was.
import { describe, expect, it } from "vitest";
import { coverageMips, type CoverageLevel } from "./coverageMips";

/** The share of a level's texels whose alpha passes the test at `cutoff`, as the GPU tests it (alpha / 255 ≥ cutoff). */
function coverage(level: CoverageLevel, cutoff: number): number {
  let passing = 0;
  const n = level.width * level.height;
  for (let i = 0; i < n; i++) if (level.data[i * 4 + 3] / 255 >= cutoff) passing++;
  return passing / n;
}

/**
 * A leaf card: a few hundred small, thin leaves (a few texels across, as a distant tree's are), hard-edged with a
 * one-texel soft rim, green on a transparent black ground. Seeded, so it is the same every run.
 */
function leaves(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const alpha = new Float32Array(width * height);
  const count = Math.round((width * height) / 50);
  for (let k = 0; k < count; k++) {
    const cx = rand() * width, cy = rand() * height;
    const rx = 1.5 + rand() * 3, ry = 0.6 + rand() * 0.9, rot = rand() * Math.PI;
    const r = Math.ceil(rx + 1);
    for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(height, cy + r); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(width, cx + r); x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        const px = dx * Math.cos(rot) + dy * Math.sin(rot);
        const py = -dx * Math.sin(rot) + dy * Math.cos(rot);
        const d = Math.sqrt((px / rx) ** 2 + (py / ry) ** 2);
        alpha[y * width + x] = Math.max(alpha[y * width + x], Math.min(1, Math.max(0, (1.25 - d) / 0.5)));
      }
    }
  }
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 40;
    data[i * 4 + 1] = 140 + (i % 60);
    data[i * 4 + 2] = 30;
    data[i * 4 + 3] = Math.round(alpha[i] * 255);
  }
  return data;
}

describe("coverage-preserving mips (ADR 0760)", () => {
  it("builds every level down to 1×1, halving each side and stopping at 1, as the GPU sizes them", () => {
    const sizes = (w: number, h: number) => coverageMips(w, h, new Uint8Array(w * h * 4), 0.5).map((l) => [l.width, l.height]);
    expect(sizes(8, 8)).toEqual([[8, 8], [4, 4], [2, 2], [1, 1]]);
    expect(sizes(10, 3)).toEqual([[10, 3], [5, 1], [2, 1], [1, 1]]);
    expect(sizes(7, 5)).toEqual([[7, 5], [3, 2], [1, 1]]);
    expect(sizes(1, 1)).toEqual([[1, 1]]);
    for (const l of coverageMips(13, 6, new Uint8Array(13 * 6 * 4), 0.5)) expect(l.data.length).toBe(l.width * l.height * 4);
  });

  it("keeps level 0's coverage at every level of a leaf texture, where plain averaging loses it", () => {
    const size = 256;
    const data = leaves(size, size);
    for (const cutoff of [0.3, 0.5, 0.7]) {
      const levels = coverageMips(size, size, data, cutoff);
      const target = coverage(levels[0], cutoff);
      expect(target).toBeGreaterThan(0.05);
      for (const level of levels.slice(1)) {
        const n = level.width * level.height;
        // Within a texel of the target, or the histogram's resolution at the smallest levels.
        expect(Math.abs(coverage(level, cutoff) - target)).toBeLessThanOrEqual(Math.max(1 / n, 0.01) + 1e-9);
      }
    }
    // What it fixes: averaged alone, the leaves' coverage at a distant level falls well under level 0's.
    let plain = new Float32Array(size * size);
    for (let i = 0; i < plain.length; i++) plain[i] = data[i * 4 + 3] / 255;
    let w = size;
    for (let l = 0; l < 5; l++) {
      const next = new Float32Array((w / 2) * (w / 2));
      for (let y = 0; y < w / 2; y++) for (let x = 0; x < w / 2; x++) next[y * (w / 2) + x] = (plain[2 * y * w + 2 * x] + plain[2 * y * w + 2 * x + 1] + plain[(2 * y + 1) * w + 2 * x] + plain[(2 * y + 1) * w + 2 * x + 1]) / 4;
      plain = next;
      w /= 2;
    }
    const plainCoverage = plain.filter((a) => a >= 0.5).length / plain.length;
    expect(plainCoverage).toBeLessThan(coverage(coverageMips(size, size, data, 0.5)[0], 0.5) - 0.02);
  });

  it("keeps coverage on odd and non-square sizes", () => {
    const data = leaves(97, 41);
    const levels = coverageMips(97, 41, data, 0.5);
    const target = coverage(levels[0], 0.5);
    for (const level of levels.slice(1)) {
      const n = level.width * level.height;
      expect(Math.abs(coverage(level, 0.5) - target)).toBeLessThanOrEqual(Math.max(1 / n, 0.01) + 1e-9);
    }
  });

  it("leaves an opaque image's alpha at 255 on every level", () => {
    const data = new Uint8Array(32 * 16 * 4);
    for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (i * 37) % 256;
    for (const level of coverageMips(32, 16, data, 0.5)) {
      for (let i = 3; i < level.data.length; i += 4) expect(level.data[i]).toBe(255);
    }
  });

  it("keeps a uniform colour exactly, at every sRGB value", () => {
    for (let v = 0; v < 256; v += 1) {
      const data = new Uint8Array(4 * 4 * 4);
      for (let i = 0; i < data.length; i += 4) data.set([v, 255 - v, (v * 7) % 256, 200], i);
      for (const level of coverageMips(4, 4, data, 0.5).slice(1)) {
        for (let i = 0; i < level.data.length; i += 4) expect([...level.data.slice(i, i + 3)]).toEqual([v, 255 - v, (v * 7) % 256]);
      }
    }
  });

  it("averages colour in linear light: black and white make sRGB 188, not 128", () => {
    const data = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]);
    const [, level1] = coverageMips(2, 1, data, 0.5);
    expect(level1.data[0]).toBe(188);
  });

  it("weights colour by alpha: a transparent texel's colour doesn't bleed into the level (ADR 0766)", () => {
    // Brown opaque beside white with no alpha, and beside white at alpha 1/255.
    const data = new Uint8Array([120, 80, 50, 255, 255, 255, 255, 0, 120, 80, 50, 255, 255, 255, 255, 1]);
    const [, level1] = coverageMips(4, 1, data, null);
    expect([...level1.data.slice(0, 3)]).toEqual([120, 80, 50]);
    // Within a few steps of the brown (a plain average would be pale, over 150 in every channel): the white at 1/255
    // counts 1/256 of the average, in linear light.
    for (let k = 0; k < 3; k++) expect(Math.abs(level1.data[4 + k] - [120, 80, 50][k])).toBeLessThanOrEqual(4);
    // Four transparent texels keep their plain average.
    const clear = new Uint8Array([10, 10, 10, 0, 30, 30, 30, 0]);
    expect([...coverageMips(2, 1, clear, null)[1].data]).toEqual([22, 22, 22, 0]);
  });

  it("only filters without a cutoff: alpha is the plain average at every level", () => {
    const data = leaves(64, 64);
    const levels = coverageMips(64, 64, data, null);
    let alpha = Array.from({ length: 64 * 64 }, (_, i) => data[i * 4 + 3] / 255);
    let w = 64;
    for (const level of levels.slice(1)) {
      const h = w / 2;
      const next = new Array<number>(h * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) next[y * h + x] = (alpha[2 * y * w + 2 * x] + alpha[2 * y * w + 2 * x + 1] + alpha[(2 * y + 1) * w + 2 * x] + alpha[(2 * y + 1) * w + 2 * x + 1]) / 4;
      for (let i = 0; i < h * h; i++) expect(Math.abs(level.data[i * 4 + 3] - next[i] * 255)).toBeLessThanOrEqual(0.5 + 1e-6);
      alpha = next;
      w = h;
    }
  });

  it("returns level 0 as given", () => {
    const data = leaves(16, 16);
    expect(coverageMips(16, 16, data, 0.5)[0].data).toBe(data);
  });
});
