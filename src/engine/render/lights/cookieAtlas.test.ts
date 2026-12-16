import { describe, expect, it } from "vitest";
import { CookieAtlas, cookieMipCount, cookieTexels } from "./cookieAtlas";
import { COOKIE_BORDER, type CookieRect } from "./cookies";

const texels = (w: number, h: number): number[] => {
  const out = [0, 0];
  cookieTexels(w, h, out);
  return out;
};

/** Every rectangle inside the atlas with its border, and no two borders overlapping. */
function expectPacked(atlas: CookieAtlas, rects: CookieRect[]): void {
  const B = COOKIE_BORDER;
  for (const r of rects) {
    expect(r.x).toBeGreaterThanOrEqual(B);
    expect(r.y).toBeGreaterThanOrEqual(B);
    expect(r.x + r.width + B).toBeLessThanOrEqual(atlas.size);
    expect(r.y + r.height + B).toBeLessThanOrEqual(atlas.size);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const apart = a.x + a.width + B <= b.x - B || b.x + b.width + B <= a.x - B || a.y + a.height + B <= b.y - B || b.y + b.height + B <= a.y - B;
      expect(apart).toBe(true);
    }
  }
}

/** How many 512² cookies fit: each takes 512 + 2 × 4 texels a side. */
const capacity512 = (size: number): number => Math.floor(size / (512 + 2 * COOKIE_BORDER)) ** 2;

describe("the cookie atlas's allocator (ADR 0785 §2.2)", () => {
  it("cookieTexels: rounds each side up to a power of two; scales a cookie above 512 down to 512 on its larger side, keeping its aspect; at least 4 a side", () => {
    expect(texels(256, 256)).toEqual([256, 256]);
    expect(texels(300, 100)).toEqual([512, 128]);
    expect(texels(1024, 1024)).toEqual([512, 512]);
    expect(texels(2048, 512)).toEqual([512, 128]);
    expect(texels(1000, 3000)).toEqual([256, 512]); // 1000 × 512/3000 ≈ 171 → 256
    expect(texels(2, 1)).toEqual([4, 4]);
    expect(texels(4096, 8)).toEqual([512, 4]);
  });

  it("cookieMipCount: down to the level whose shorter side is 4 texels (512² → 8 levels, 512 × 64 → 5)", () => {
    expect(cookieMipCount(512, 512)).toBe(8);
    expect(cookieMipCount(512, 64)).toBe(5);
    expect(cookieMipCount(64, 512)).toBe(5);
    expect(cookieMipCount(8, 8)).toBe(2);
    expect(cookieMipCount(4, 4)).toBe(1);
  });

  it("place: rectangles never overlap, keep a 4-texel border from each other and the atlas's edge, and stay inside the atlas", () => {
    const atlas = new CookieAtlas(2048);
    const sizes: [number, number][] = [[512, 512], [256, 64], [100, 100], [512, 128], [32, 32], [64, 256], [512, 512], [16, 16], [128, 128], [300, 300], [8, 512], [512, 512]];
    const rects: CookieRect[] = [];
    sizes.forEach(([w, h], i) => {
      const r = atlas.place(`c${i}`, w, h, 1, []);
      expect(r).not.toBeNull();
      const [tw, th] = texels(w, h);
      expect([r!.width, r!.height, r!.mips]).toEqual([tw, th, cookieMipCount(tw, th)]);
      rects.push(r!);
    });
    expect(atlas.count).toBe(sizes.length);
    expectPacked(atlas, rects);
  });

  it("place: the same id at the same size keeps its rectangle (and rectOf returns it) without a version change", () => {
    const atlas = new CookieAtlas(1024);
    const r = atlas.place("a", 256, 256, 1, []);
    const v = atlas.version;
    expect(atlas.place("a", 200, 200, 2, [])).toBe(r); // 200 rounds to 256 too
    expect(atlas.rectOf("a")).toBe(r);
    expect(atlas.version).toBe(v);
    expect(atlas.rectOf("b")).toBeNull();
    // A new size moves it.
    const bigger = atlas.place("a", 512, 512, 3, []);
    expect(bigger!.width).toBe(512);
    expect(atlas.rectOf("a")).toBe(bigger);
    expect(atlas.count).toBe(1);
    expect(atlas.version).toBeGreaterThan(v);
  });

  it("place: when full, evicts the least recently touched cookies first, reports them in `evicted`, and never one touched on the current frame", () => {
    const atlas = new CookieAtlas(2048); // nine 512² slots
    for (let i = 0; i < 9; i++) expect(atlas.place(`c${i}`, 512, 512, i, [])).not.toBeNull();
    // Touch them out of order: c4 is now the oldest, then c7.
    for (let i = 0; i < 9; i++) if (i !== 4 && i !== 7) atlas.touch(`c${i}`, 20 + i);
    atlas.touch("c7", 15);
    const evicted: string[] = [];
    expect(atlas.place("n0", 512, 512, 40, evicted)).not.toBeNull();
    expect(evicted).toEqual(["c4"]);
    expect(atlas.rectOf("c4")).toBeNull();
    expect(atlas.place("n1", 512, 512, 40, evicted)).not.toBeNull();
    expect(evicted).toEqual(["c4", "c7"]);
    // Everything touched on frame 41 is safe: the oldest untouched goes instead.
    for (let i = 0; i < 9; i++) atlas.touch(`c${i}`, 41);
    atlas.touch("n1", 41);
    const more: string[] = [];
    expect(atlas.place("n2", 512, 512, 41, more)).not.toBeNull();
    expect(more).toEqual(["n0"]);
  });

  it("place: returns null when the cookie can't fit even after evicting every cookie it may", () => {
    const atlas = new CookieAtlas(1024); // one 512² slot
    expect(atlas.place("a", 512, 512, 5, [])).not.toBeNull();
    const evicted: string[] = [];
    const v = atlas.version;
    expect(atlas.place("b", 512, 512, 5, evicted)).toBeNull();
    // Nothing was evicted for nothing.
    expect(evicted).toEqual([]);
    expect(atlas.rectOf("a")).not.toBeNull();
    expect(atlas.version).toBe(v);
    // Next frame "a" may go.
    expect(atlas.place("b", 512, 512, 6, evicted)).not.toBeNull();
    expect(evicted).toEqual(["a"]);
    // A cookie no atlas this small could hold never fits.
    const tiny = new CookieAtlas(256);
    expect(tiny.place("x", 512, 512, 1, [])).toBeNull();
  });

  it("evict and clear free the space for new cookies, and change version", () => {
    const atlas = new CookieAtlas(1024);
    atlas.place("a", 512, 512, 1, []);
    let v = atlas.version;
    expect(atlas.evict("a")).toBe(true);
    expect(atlas.evict("a")).toBe(false);
    expect(atlas.version).toBeGreaterThan(v);
    expect(atlas.count).toBe(0);
    expect(atlas.place("b", 512, 512, 1, [])).not.toBeNull();
    v = atlas.version;
    atlas.clear();
    expect(atlas.version).toBeGreaterThan(v);
    expect(atlas.count).toBe(0);
    expect(atlas.rectOf("b")).toBeNull();
    expect(atlas.place("c", 512, 512, 1, [])).not.toBeNull();
  });

  it("every atlas size the tier allows (1024, 2048, 4096) fills with 512² cookies to its capacity", () => {
    for (const size of [1024, 2048, 4096]) {
      const atlas = new CookieAtlas(size);
      const rects: CookieRect[] = [];
      const n = capacity512(size);
      for (let i = 0; i < n; i++) {
        const r = atlas.place(`c${i}`, 512, 512, 1, []);
        expect(r).not.toBeNull();
        rects.push(r!);
      }
      expectPacked(atlas, rects);
      expect(atlas.place("over", 512, 512, 1, [])).toBeNull();
      // Small cookies still fit in the gaps a 512 grid leaves.
      expect(atlas.place("small", 64, 64, 1, [])).not.toBeNull();
    }
  });

  it("allocates nothing on a repeated place of a placed cookie", () => {
    const atlas = new CookieAtlas(2048);
    const evicted: string[] = [];
    const r = atlas.place("a", 512, 256, 1, evicted);
    for (let frame = 2; frame < 50; frame++) {
      expect(atlas.place("a", 512, 256, frame, evicted)).toBe(r);
      expect(atlas.rectOf("a")).toBe(r);
    }
    expect(evicted).toEqual([]);
    expect(r).toEqual({ x: r!.x, y: r!.y, width: 512, height: 256, mips: 7 });
  });
});
