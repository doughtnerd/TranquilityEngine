// ADR 0783 §2 and D37: the light grid's cell maths, run as the JavaScript twin of the KSL the grid kernels compile.
// Slices, cell boxes (checked to hold every point of their frustum piece), the sphere, cone and half-space tests
// (checked never to miss a light that reaches a point of the box), the depth skip, and the per-cell cap and the pool's
// cut, with a crowded cell kept at the cap and a full pool cutting the farthest cells.
import { describe, expect, it } from "vitest";
import { CHAIN_EMPTY } from "./depthChain";
import { GRID_MATH } from "./gridMath";
import { GRID_SLICES } from "./layout";
import { MANY_LIGHTS_TIERS } from "../lights/manyLightRules";

const js = GRID_MATH.js();
type V = number[];
type F = (...a: (number | number[])[]) => unknown;
const sliceDepth = js.fn("mlSliceDepth") as F as (k: number, near: number, far: number) => number;
const depthSlice = js.fn("mlDepthSlice") as F as (z: number, near: number, far: number) => number;
const boxMin = js.fn("mlCellBoxMin") as F as (p0: V, p1: V, z0: number, z1: number, size: V, px: number, py: number) => V;
const boxMax = js.fn("mlCellBoxMax") as F as (p0: V, p1: V, z0: number, z1: number, size: V, px: number, py: number) => V;
const sphereHits = js.fn("mlSphereHitsBox") as F as (c: V, r: number, lo: V, hi: V) => boolean;
const coneHits = js.fn("mlConeHitsBox") as F as (apex: V, axis: V, cos: number, sin: number, range: number, lo: V, hi: V) => boolean;
const frontHits = js.fn("mlFrontHitsBox") as F as (c: V, n: V, lo: V, hi: V) => boolean;
const hidden = js.fn("mlCellHidden") as F as (near: number, far: number, tileNearest: number, tileFarthest: number) => boolean;
const cellKeep = js.fn("mlCellKeep") as F as (found: number, cap: number) => number;
const poolKeep = js.fn("mlPoolKeep") as F as (offset: number, count: number, capacity: number) => number;

/** A seeded generator, so a failure repeats. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const SIZE = [1707, 960];
const PX = Math.tan((70 * Math.PI) / 360) * (1707 / 960);
const PY = Math.tan((70 * Math.PI) / 360);
const NEAR = 0.1;
const FAR = 500;

/** The view-space point of pixel (x, y) at depth z (the convention `mlCellBoxMin` documents: rows up from the bottom). */
function unproject(x: number, y: number, z: number): V {
  return [(x / SIZE[0]! * 2 - 1) * PX * z, ((y / SIZE[1]!) * 2 - 1) * PY * z, z];
}

const inside = (p: V, lo: V, hi: V, eps = 1e-4) => p.every((v, i) => v >= lo[i]! - eps * Math.max(1, Math.abs(v)) && v <= hi[i]! + eps * Math.max(1, Math.abs(v)));
const sub = (a: V, b: V) => a.map((v, i) => v - b[i]!);
const dot = (a: V, b: V) => a.reduce((s, v, i) => s + v * b[i]!, 0);
const norm = (a: V) => {
  const l = Math.hypot(...a);
  return a.map((v) => v / l);
};

describe("slices (ADR 0783 §2)", () => {
  it("run from near to far, exponentially", () => {
    expect(sliceDepth(0, NEAR, FAR)).toBeCloseTo(NEAR, 10);
    expect(sliceDepth(GRID_SLICES, NEAR, FAR)).toBeCloseTo(FAR, 6);
    const ratio = sliceDepth(1, NEAR, FAR) / sliceDepth(0, NEAR, FAR);
    for (let k = 1; k < GRID_SLICES; k++) expect(sliceDepth(k + 1, NEAR, FAR) / sliceDepth(k, NEAR, FAR)).toBeCloseTo(ratio, 8);
  });
  it("put every depth in the slice that holds it, clamped at the ends", () => {
    for (let k = 0; k < GRID_SLICES; k++) {
      const mid = Math.sqrt(sliceDepth(k, NEAR, FAR) * sliceDepth(k + 1, NEAR, FAR));
      expect(depthSlice(mid, NEAR, FAR)).toBe(k);
    }
    expect(depthSlice(0.01, NEAR, FAR)).toBe(0);
    expect(depthSlice(1e6, NEAR, FAR)).toBe(GRID_SLICES - 1);
  });
});

describe("cell boxes", () => {
  it("hold every point of the cell's frustum piece", () => {
    const next = random(7);
    for (let n = 0; n < 200; n++) {
      const x0 = Math.floor(next() * 53) * 32;
      const y0 = Math.floor(next() * 30) * 32;
      const p0 = [x0, y0];
      const p1 = [Math.min(x0 + 32, SIZE[0]!), Math.min(y0 + 32, SIZE[1]!)];
      const k = Math.floor(next() * GRID_SLICES);
      const z0 = sliceDepth(k, NEAR, FAR);
      const z1 = sliceDepth(k + 1, NEAR, FAR);
      const lo = boxMin(p0, p1, z0, z1, SIZE, PX, PY);
      const hi = boxMax(p0, p1, z0, z1, SIZE, PX, PY);
      for (let m = 0; m < 20; m++) {
        const p = unproject(p0[0]! + next() * (p1[0]! - p0[0]!), p0[1]! + next() * (p1[1]! - p0[1]!), z0 + next() * (z1 - z0));
        expect(inside(p, lo, hi)).toBe(true);
      }
    }
  });
  it("are tight: the whole screen at one depth spans the frustum's width there", () => {
    const lo = boxMin([0, 0], SIZE, 10, 10, SIZE, PX, PY);
    const hi = boxMax([0, 0], SIZE, 10, 10, SIZE, PX, PY);
    expect(lo[0]).toBeCloseTo(-PX * 10, 8);
    expect(hi[0]).toBeCloseTo(PX * 10, 8);
    expect(lo[1]).toBeCloseTo(-PY * 10, 8);
    expect(hi[1]).toBeCloseTo(PY * 10, 8);
  });
  it("put row 0 at the bottom of the view (−Y), as Babylon's WebGPU targets store it", () => {
    const hi = boxMax([0, 0], [SIZE[0]!, 32], 10, 10, SIZE, PX, PY);
    const lo = boxMin([0, 0], [SIZE[0]!, 32], 10, 10, SIZE, PX, PY);
    expect(hi[1]).toBeLessThan(0);
    expect(lo[1]).toBeCloseTo(-PY * 10, 8);
  });
  it("a pixel's centre goes to view space and back", () => {
    const at = js.fn("mlPixelPosition") as F as (p: V, jitter: V, z: number, size: V, px: number, py: number) => V;
    const back = js.fn("mlViewPixel") as F as (p: V, jitter: V, size: V, px: number, py: number) => V;
    const p = at([10, 700], [0, 0], 7, SIZE, PX, PY);
    expect(p[2]).toBeCloseTo(7, 9);
    expect(p[1]).toBeGreaterThan(0); // row 700 of 960 is above the middle
    const px = back(p, [0, 0], SIZE, PX, PY);
    expect(px[0]).toBeCloseTo(10.5, 6);
    expect(px[1]).toBeCloseTo(700.5, 6);
  });
  it("under TAA's jitter, a pixel holds the surface the jittered rasterizer put there, and a point lands where it was drawn", () => {
    const at = js.fn("mlPixelPosition") as F as (p: V, jitter: V, z: number, size: V, px: number, py: number) => V;
    const back = js.fn("mlViewPixel") as F as (p: V, jitter: V, size: V, px: number, py: number) => V;
    // Babylon's TAA plugin adds `jitter × w` to the clip position (taaJitter.ts): NDC moves by the clip-space offset,
    // `2 × pixels / size` on each axis (temporalAA.ts, upscaler.ts), rows counting up from NDC y = −1.
    const rasterPixel = (q: V, jitterPx: V) => {
      const ndcX = q[0]! / (q[2]! * PX) + (2 * jitterPx[0]!) / SIZE[0]!;
      const ndcY = q[1]! / (q[2]! * PY) + (2 * jitterPx[1]!) / SIZE[1]!;
      return [((ndcX + 1) / 2) * SIZE[0]!, ((ndcY + 1) / 2) * SIZE[1]!];
    };
    const next = random(11);
    for (let k = 0; k < 200; k++) {
      const jitter = [next() - 0.5, next() - 0.5];
      const pixel = [Math.floor(next() * SIZE[0]!), Math.floor(next() * SIZE[1]!)];
      const z = 0.5 + next() * 200;
      // The surface the depth texel at `pixel` holds: the one the jittered rasterizer drew at its centre.
      const q = at(pixel, jitter, z, SIZE, PX, PY);
      const drawn = rasterPixel(q, jitter);
      expect(drawn[0]).toBeCloseTo(pixel[0]! + 0.5, 6);
      expect(drawn[1]).toBeCloseTo(pixel[1]! + 0.5, 6);
      // A point projects to where the jittered pass drew it, so a march compares it with the right texel.
      const marched = back(q, jitter, SIZE, PX, PY);
      expect(marched[0]).toBeCloseTo(drawn[0]!, 6);
      expect(marched[1]).toBeCloseTo(drawn[1]!, 6);
      // Without the jitter the rebuilt surface is off by the jitter: up to half a pixel at the edges of everything.
      const unjittered = rasterPixel(at(pixel, [0, 0], z, SIZE, PX, PY), jitter);
      expect(Math.hypot(unjittered[0]! - drawn[0]!, unjittered[1]! - drawn[1]!)).toBeCloseTo(Math.hypot(jitter[0]!, jitter[1]!), 6);
    }
  });
});

describe("light tests never miss a light that reaches the box", () => {
  const lo = [-1, -1, 9];
  const hi = [1, 1, 11];
  it("the sphere: inside, touching, past", () => {
    expect(sphereHits([0, 0, 10], 0.1, lo, hi)).toBe(true);
    expect(sphereHits([3, 0, 10], 2, lo, hi)).toBe(true);
    expect(sphereHits([3, 0, 10], 1.99, lo, hi)).toBe(false);
    expect(sphereHits([3, 3, 10], 2.8, lo, hi)).toBe(false);
    expect(sphereHits([3, 3, 10], 2.83, lo, hi)).toBe(true);
  });
  it("the cone: toward, away, behind its apex", () => {
    const c = Math.cos(Math.PI / 8);
    const s = Math.sin(Math.PI / 8);
    expect(coneHits([0, 0, 0], [0, 0, 1], c, s, 20, lo, hi)).toBe(true);
    expect(coneHits([0, 0, 0], [0, 0, -1], c, s, 20, lo, hi)).toBe(false);
    expect(coneHits([0, 0, 0], [1, 0, 0], c, s, 20, lo, hi)).toBe(false);
    expect(coneHits([0, 0, 0], [0, 0, 1], c, s, 5, lo, hi)).toBe(false);
    expect(coneHits([0, 0, 20], [0, 0, 1], c, s, 50, lo, hi)).toBe(false);
  });
  it("the cone, against points sampled in random boxes", () => {
    const next = random(11);
    let hits = 0;
    for (let n = 0; n < 3000; n++) {
      const centre = [next() * 20 - 10, next() * 20 - 10, next() * 20 + 1];
      const half = [next() * 2 + 0.1, next() * 2 + 0.1, next() * 2 + 0.1];
      const blo = sub(centre, half);
      const bhi = centre.map((v, i) => v + half[i]!);
      const apex = [next() * 20 - 10, next() * 20 - 10, next() * 20 - 5];
      const axis = norm([next() * 2 - 1, next() * 2 - 1, next() * 2 - 1]);
      const angle = (next() * 80 + 2) * (Math.PI / 180);
      const range = next() * 20 + 1;
      let reaches = false;
      for (let m = 0; m < 64 && !reaches; m++) {
        const p = blo.map((v, i) => v + next() * (bhi[i]! - v));
        const d = sub(p, apex);
        const l = Math.hypot(...d);
        reaches = l <= range && dot(d, axis) >= Math.cos(angle) * l;
      }
      if (reaches) {
        hits++;
        expect(coneHits(apex, axis, Math.cos(angle), Math.sin(angle), range, blo, bhi)).toBe(true);
      }
    }
    expect(hits).toBeGreaterThan(50);
  });
  it("one-sided area lights reach only their front", () => {
    expect(frontHits([0, 0, 5], [0, 0, 1], lo, hi)).toBe(true);
    expect(frontHits([0, 0, 15], [0, 0, 1], lo, hi)).toBe(false);
    expect(frontHits([0, 0, 10], [0, 0, -1], lo, hi)).toBe(true);
    expect(frontHits([0, 0, 15], norm([1, 0, -1]), lo, hi)).toBe(true);
    expect(frontHits([5, 0, 10], [1, 0, 0], lo, hi)).toBe(false);
  });
});

describe("depth skip", () => {
  it("skips a cell wholly behind, or wholly before, what its tile shows", () => {
    expect(hidden(20, 25, 5, 18)).toBe(true);
    expect(hidden(1, 4, 5, 18)).toBe(true);
    expect(hidden(4, 6, 5, 18)).toBe(false);
    expect(hidden(17, 19, 5, 18)).toBe(false);
    expect(hidden(8, 9, 5, 18)).toBe(false);
  });
  it("skips every cell of a tile of sky (the chain's empty texel: nearest past everything, farthest 0)", () => {
    for (let k = 0; k < GRID_SLICES; k++) expect(hidden(sliceDepth(k, NEAR, FAR), sliceDepth(k + 1, NEAR, FAR), CHAIN_EMPTY, 0)).toBe(true);
  });
  it("keeps a cell holding the tile's only depth", () => {
    const k = depthSlice(42, NEAR, FAR);
    expect(hidden(sliceDepth(k, NEAR, FAR), sliceDepth(k + 1, NEAR, FAR), 42, 42)).toBe(false);
  });
});

describe("the cap and the pool (D37)", () => {
  it("a cell keeps at most the tier's lights", () => {
    expect(cellKeep(5, 128)).toBe(5);
    expect(cellKeep(128, 128)).toBe(128);
    expect(cellKeep(4000, 128)).toBe(128);
  });
  it("the pool stores what it has room for", () => {
    expect(poolKeep(0, 10, 100)).toBe(10);
    expect(poolKeep(95, 10, 100)).toBe(5);
    expect(poolKeep(100, 10, 100)).toBe(0);
    expect(poolKeep(150, 10, 100)).toBe(0);
  });
  it("a crowded scene: cells over the cap keep the cap, and a full pool cuts the farthest cells, at every tier", () => {
    for (const tier of Object.values(MANY_LIGHTS_TIERS)) {
      // 4,000 lights (the D37 spike's overflowing case) over 1,000 cells, near to far, as the slabs ask for room.
      const cells = 1000;
      const capacity = cells * tier.poolPerCell;
      const next = random(3);
      let cursor = 0;
      let capped = 0;
      let lastStored = Infinity;
      const stored: number[] = [];
      for (let c = 0; c < cells; c++) {
        const found = Math.floor(next() * 4000 * 0.05);
        const keep = cellKeep(found, tier.cellLights);
        expect(keep).toBeLessThanOrEqual(tier.cellLights);
        if (found > tier.cellLights) capped++;
        const s = poolKeep(cursor, keep, capacity);
        cursor += keep;
        stored.push(s);
        if (s < keep) lastStored = Math.min(lastStored, c);
      }
      expect(capped).toBeGreaterThan(0);
      expect(stored.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(capacity);
      // Once one cell is cut, every later (farther) one gets nothing or less: the near cells are whole.
      if (lastStored !== Infinity) for (let c = lastStored + 1; c < cells; c++) expect(stored[c]).toBe(0);
    }
  });
});
