// ADR 0742: a water surface's grid, drawn coarser far from the view: the triangles still cover it once, without cracks.
import { describe, expect, it } from "vitest";
import { BLOCK_CELLS, WaterGrid, type WaterGridView } from "./waterGrid";

/** The triangles a grid writes, as vertex indices. */
const triangles = (g: WaterGrid): Uint32Array => {
  const out = new Uint32Array((g.vertices - 1) ** 2 * 6);
  return out.subarray(0, g.write(out));
};

/** Twice the area (in cells) the triangles cover, and how many triangles wind the wrong way (one `expect` per grid, not
 * per triangle: this runs over hundreds of thousands of triangles). */
function doubleArea(t: Uint32Array, n: number): { area: number; backwards: number } {
  let area = 0;
  let backwards = 0;
  for (let k = 0; k < t.length; k += 3) {
    const a = t[k]!, b = t[k + 1]!, c = t[k + 2]!;
    const twice = ((b % n) - (a % n)) * (Math.floor(c / n) - Math.floor(a / n)) - ((c % n) - (a % n)) * (Math.floor(b / n) - Math.floor(a / n));
    if (twice < 0) backwards++;
    area += twice;
  }
  return { area, backwards };
}

/** Edges used by one triangle only, in cells: the grid's outline when there is no crack. */
function openLength(t: Uint32Array, n: number): number {
  const count = n * n;
  const edges = new Map<number, number>();
  for (let k = 0; k < t.length; k += 3) {
    for (let e = 0; e < 3; e++) {
      const a = t[k + e]!, b = t[k + ((e + 1) % 3)]!;
      const back = b * count + a;
      if (edges.has(back)) edges.delete(back);
      else edges.set(a * count + b, Math.abs((a % n) - (b % n)) + Math.abs(Math.floor(a / n) - Math.floor(b / n)));
    }
  }
  let sum = 0;
  for (const l of edges.values()) sum += l;
  return sum;
}

const view = (o: Partial<WaterGridView> = {}): WaterGridView => ({ x: 0, y: 5, z: 0, pixelsPerUnit: 1000, orthographic: false, ...o });

describe("a water surface's grid", () => {
  it("draws every vertex without a view", () => {
    const g = new WaterGrid(70, 69);
    expect(g.select(null, 1)).toBe(false);
    expect(triangles(g).length).toBe(69 * 69 * 6);
  });

  it("draws fewer triangles far from the view, covers the surface once and leaves no crack", () => {
    for (const n of [257, 300, 34]) {
      const g = new WaterGrid(n, 2 * (n - 1));
      for (const v of [view(), view({ x: -n, z: n }), view({ x: 40, z: 90, pixelsPerUnit: 4000 })]) {
        g.select(v, 0.05);
        const t = triangles(g);
        expect(t.length).toBeLessThanOrEqual((n - 1) ** 2 * 6);
        expect(doubleArea(t, n)).toEqual({ area: 2 * (n - 1) ** 2, backwards: 0 });
        expect(openLength(t, n)).toBe(4 * (n - 1));
      }
    }
    const g = new WaterGrid(1024, 2048);
    g.select(view(), 0.11);
    expect(triangles(g).length).toBeLessThan((1023 * 1023 * 6) / 4);
  });

  it("keeps the full grid where a coarser one would show", () => {
    const g = new WaterGrid(8 * BLOCK_CELLS + 1, 512);
    g.select(view(), 0.11);
    const near = new Set(triangles(g));
    expect(near.has(4 * BLOCK_CELLS * g.vertices + 4 * BLOCK_CELLS + 1)).toBe(true); // beside the view, an odd vertex
    g.select(view(), 0);
    expect(new Set(triangles(g)).size).toBe(9 * 9); // flat water: only the blocks' corners
  });

  it("chooses again only once the view has moved some way", () => {
    const g = new WaterGrid(1024, 2048);
    expect(g.select(view(), 0.11)).toBe(true);
    expect(g.select(view(), 0.11)).toBe(false);
    expect(g.select(view({ x: 0.5 }), 0.11)).toBe(false);
    expect(g.select(view({ x: 200 }), 0.11)).toBe(true);
    expect(g.select(view({ x: 200, orthographic: true, pixelsPerUnit: 1 }), 0.11)).toBe(true);
  });
});
