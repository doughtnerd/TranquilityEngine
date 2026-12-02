// ADR 0670 §1: the cutout polygon fit (`cutout.ts`): containment of every opaque texel, vertex counts, the full-quad
// fallback, flipbook unions in per-tile UV, and the alpha threshold.
import { describe, expect, it } from "vitest";
import { FULL_QUAD, MIN_SAVING, cutoutPolygon } from "./cutout";

/** An RGBA image whose alpha is `alpha(x, y)` (0–255). */
function image(w: number, h: number, alpha: (x: number, y: number) => number): Uint8Array {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[(y * w + x) * 4 + 3] = alpha(x, y);
  return d;
}

/** A soft round blob: 255 at the centre, 0 at radius `r` texels. */
const blob = (w: number, h: number, r: number, cx = w / 2, cy = h / 2) => image(w, h, (x, y) => Math.round(Math.max(0, 1 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r) * 255));

function area(p: readonly number[]): number {
  let a = 0;
  const n = p.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
  }
  return Math.abs(a) / 2;
}

/** Whether (u, v) is inside the convex polygon (or on its edge). */
function inside(p: readonly number[], u: number, v: number): boolean {
  const n = p.length / 2;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const c = (p[j * 2] - p[i * 2]) * (v - p[i * 2 + 1]) - (p[j * 2 + 1] - p[i * 2 + 1]) * (u - p[i * 2]);
    if (Math.abs(c) < 1e-9) continue;
    const s = Math.sign(c);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Every opaque texel's square (in per-tile UV) is inside the polygon. */
function containsOpaque(p: readonly number[], rgba: Uint8Array, w: number, h: number, threshold: number, cols = 1, rows = 1): boolean {
  const tw = w / cols;
  const th = h / rows;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!(rgba[(y * w + x) * 4 + 3] > threshold * 255)) continue;
      const col = Math.floor(x / tw);
      const row = Math.floor(y / th);
      for (const [cx, cy] of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]) {
        if (!inside(p, cx / tw - col, cy / th - row)) return false;
      }
    }
  }
  return true;
}

describe("cutout polygons (ADR 0670 §1)", () => {
  it("fits an octagon around a round blob that contains every opaque texel and saves area", () => {
    const img = blob(64, 64, 20);
    const p = cutoutPolygon(img, 64, 64, { threshold: 0.02, vertices: 8 })!;
    expect(p).not.toBeNull();
    expect(p.length / 2).toBeLessThanOrEqual(8);
    expect(p.length / 2).toBeGreaterThanOrEqual(7);
    expect(containsOpaque(p, img, 64, 64, 0.02)).toBe(true);
    // A disc of radius 20/64: π·0.3125² ≈ 0.31 of the quad; its octagon ≈ 0.33.
    expect(area(p)).toBeLessThan(0.4);
    for (const c of p) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
  });

  it("fits at most four vertices when asked, still containing the opaque area", () => {
    const img = blob(64, 64, 20);
    const p = cutoutPolygon(img, 64, 64, { vertices: 4 })!;
    expect(p.length / 2).toBeLessThanOrEqual(4);
    expect(containsOpaque(p, img, 64, 64, 0.02)).toBe(true);
    expect(area(p)).toBeLessThan(0.9);
  });

  it("contains an off-centre, irregular shape (a smoke-like cluster of blobs)", () => {
    const w = 128;
    const h = 128;
    const a = blob(w, h, 30, 50, 60);
    const b = blob(w, h, 22, 85, 75);
    const c = blob(w, h, 15, 60, 95);
    const img = image(w, h, (x, y) => Math.max(a[(y * w + x) * 4 + 3], b[(y * w + x) * 4 + 3], c[(y * w + x) * 4 + 3]));
    for (const vertices of [4, 8] as const) {
      const p = cutoutPolygon(img, w, h, { vertices })!;
      expect(p).not.toBeNull();
      expect(p.length / 2).toBeLessThanOrEqual(vertices);
      expect(containsOpaque(p, img, w, h, 0.02)).toBe(true);
    }
  });

  it("falls back to the full quad when the polygon would save less than 10%", () => {
    // Opaque everywhere but the corners' few texels.
    const img = image(32, 32, (x, y) => ((x === 0 || x === 31) && (y === 0 || y === 31) ? 0 : 255));
    expect(cutoutPolygon(img, 32, 32)).toBeNull();
    // A fully opaque image, and an empty one, draw the full quad too.
    expect(cutoutPolygon(image(8, 8, () => 255), 8, 8)).toBeNull();
    expect(cutoutPolygon(image(8, 8, () => 0), 8, 8)).toBeNull();
    expect(MIN_SAVING).toBe(0.1);
    expect(FULL_QUAD).toEqual([0, 0, 1, 0, 1, 1, 0, 1]);
  });

  it("keeps the polygon inside the quad", () => {
    // A diamond touching all four edges' midpoints: four vertices fit (itself), and saves half the quad.
    const img = image(64, 64, (x, y) => (Math.abs(x + 0.5 - 32) + Math.abs(y + 0.5 - 32) < 30 ? 255 : 0));
    const p = cutoutPolygon(img, 64, 64, { vertices: 4 })!;
    expect(p.length / 2).toBe(4);
    expect(containsOpaque(p, img, 64, 64, 0.02)).toBe(true);
    for (const c of p) expect(c >= 0 && c <= 1).toBe(true);
  });

  it("uses the alpha threshold: a faint halo counts only under a low threshold", () => {
    // A solid core of radius 10 and a faint halo (alpha 20 ≈ 0.08) out to radius 28.
    const img = image(64, 64, (x, y) => {
      const d = Math.hypot(x + 0.5 - 32, y + 0.5 - 32);
      return d < 10 ? 255 : d < 28 ? 20 : 0;
    });
    const tight = cutoutPolygon(img, 64, 64, { threshold: 0.1 })!;
    const loose = cutoutPolygon(img, 64, 64, { threshold: 0.02 })!;
    expect(area(tight)).toBeLessThan(area(loose));
    expect(containsOpaque(tight, img, 64, 64, 0.1)).toBe(true);
    expect(containsOpaque(loose, img, 64, 64, 0.02)).toBe(true);
    expect(containsOpaque(tight, img, 64, 64, 0.02)).toBe(false); // the halo pokes out of the tight one
  });

  it("fits one polygon to the union of a flipbook's frames, in per-tile UV", () => {
    // 2×2 tiles of 32²: a small blob in a different corner of each tile.
    const w = 64;
    const h = 64;
    const spots: [number, number][] = [
      [10, 10],
      [32 + 22, 10],
      [10, 32 + 22],
      [32 + 22, 32 + 22],
    ];
    const blobs = spots.map(([cx, cy]) => blob(w, h, 6, cx, cy));
    const img = image(w, h, (x, y) => Math.max(...blobs.map((b) => b[(y * w + x) * 4 + 3])));
    const p = cutoutPolygon(img, w, h, { tiles: [2, 2], vertices: 8 })!;
    // The union spans every corner of the tile: an octagon around all four frames' blobs, far more than any one's.
    expect(p).not.toBeNull();
    expect(containsOpaque(p, img, w, h, 0.02, 2, 2)).toBe(true);
    expect(area(p)).toBeGreaterThan(0.5);
    // Every frame's blob in the same place (the tile's left half): the union is that half.
    const left = image(w, h, (x, y) => (x % 32 < 12 && y % 32 > 4 && y % 32 < 28 ? 255 : 0));
    const q = cutoutPolygon(left, w, h, { tiles: [2, 2] })!;
    expect(q).not.toBeNull();
    expect(containsOpaque(q, left, w, h, 0.02, 2, 2)).toBe(true);
    for (let i = 0; i < q.length; i += 2) expect(q[i]).toBeLessThan(0.45); // per-tile u, not the atlas's
    expect(area(q)).toBeLessThan(0.4);
  });
});
