// Rays cast straight down over a grid (ADR 0663 §2): heights of the nearest surface below each ray's start, and whether
// the start is inside a mesh, told by the facing of the surfaces around it.
import { describe, expect, it } from "vitest";
import { castDownRays, type DownRayGrid, type WorldTriangles } from "./downRays";

/** An axis-aligned box as triangles with outward normals (no bottom face with `open`). */
function box(min: [number, number, number], max: [number, number, number], open = false): WorldTriangles {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const face = (corners: [number, number, number][], n: [number, number, number]) => {
    const base = positions.length / 3;
    for (const c of corners) positions.push(...c), normals.push(...n);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  face([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [0, 1, 0]);
  if (!open) face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
  face([[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]], [-1, 0, 0]);
  face([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
  face([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1]);
  face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
  return { positions, normals, indices };
}

/** A plane over x, z ∈ [-r, r] at height `y(x)`, facing `up` (normals ±y). */
function slope(r: number, y: (x: number) => number, up = true): WorldTriangles {
  const n = up ? 1 : -1;
  return {
    positions: [-r, y(-r), -r, r, y(r), -r, r, y(r), r, -r, y(-r), r],
    normals: [0, n, 0, 0, n, 0, 0, n, 0, 0, n, 0],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

/** 20 × 20 rays over x, z ∈ (-10, 10), one metre apart at cell centres, from y 3 down to y -50. */
const GRID: DownRayGrid = { originX: -9.5, originZ: -9.5, iStep: [1, 0], jStep: [0, 1], columns: 20, rowStart: 0, rowEnd: 20, top: 3, bottom: -50 };
const xOf = (i: number) => -9.5 + i;
const at = (i: number, j: number) => j * 20 + i;
const ground = slope(10, (x) => 0.5 * x - 2);

describe("castDownRays (ADR 0663 §2)", () => {
  it("finds a sloped ground's height under every ray, outside any mesh", () => {
    const hits = castDownRays(GRID, [ground]);
    for (let j = 0; j < 20; j++) {
      for (let i = 0; i < 20; i++) {
        const y = 0.5 * xOf(i) - 2;
        if (y <= 3) expect(hits.height[at(i, j)]).toBeCloseTo(y, 5);
        else expect(hits.height[at(i, j)]).toBeNaN(); // above the rays' start
        expect(hits.inside[at(i, j)]).toBe(0);
      }
    }
  });

  it("reports no hit where nothing is under a ray, or it is deeper than the rays reach", () => {
    const hits = castDownRays(GRID, [box([-2, -60, -2], [2, -55, 2])]);
    expect([...hits.height].every(Number.isNaN)).toBe(true);
  });

  it("counts a ray starting inside a wall that rises above the start as inside, whatever is below it", () => {
    const wall = box([2, -10, -10], [4, 10, 10]);
    const hits = castDownRays(GRID, [ground, wall]);
    for (let i = 0; i < 20; i++) {
      const x = xOf(i);
      expect(hits.inside[at(i, 5)], `x ${x}`).toBe(x > 2 && x < 4 ? 1 : 0);
    }
    // A wall open at the bottom (a rock mesh sunk into the floor): its top, seen from below, still faces up.
    const rock = castDownRays(GRID, [ground, box([-6, -30, -1], [-4, 8, 1], true)]);
    expect(rock.inside[at(4, 10)]).toBe(1); // x -5.5
    expect(rock.inside[at(4, 2)]).toBe(0); // z -7.5: beside it
  });

  it("hits the top of a block below the start, outside it", () => {
    const hits = castDownRays(GRID, [ground, box([-4, -10, -4], [-2, 1, -2])]);
    expect(hits.height[at(7, 7)]).toBeCloseTo(1, 5); // x -2.5, z -2.5
    expect(hits.inside[at(7, 7)]).toBe(0);
  });

  it("keeps the water under a bridge deck above the start", () => {
    const deck = box([-10, 6, -1], [10, 7, 1]);
    const hits = castDownRays(GRID, [ground, deck]);
    expect(hits.inside[at(2, 9)]).toBe(0);
    expect(hits.height[at(2, 9)]).toBeCloseTo(0.5 * xOf(2) - 2, 5);
  });

  it("uses the winding where a mesh has no normals (Babylon's: cross(p1 − p2, p3 − p2))", () => {
    // Wound so the cross product points down: the start is above a face seen from behind.
    const down: WorldTriangles = { positions: [-10, -1, -10, 10, -1, 10, 10, -1, -10], normals: null, indices: null };
    expect(castDownRays(GRID, [down]).inside[at(15, 2)]).toBe(1);
    const up: WorldTriangles = { positions: [-10, -1, -10, 10, -1, -10, 10, -1, 10], normals: null, indices: null };
    const hits = castDownRays(GRID, [up]);
    expect(hits.inside[at(15, 2)]).toBe(0);
    expect(hits.height[at(15, 2)]).toBe(-1);
  });

  it("casts a few rows at a time with the same results, over a turned and scaled grid", () => {
    // Turned 90°: column i runs along +z, row j along -x, two metres apart.
    const turned: DownRayGrid = { ...GRID, originX: 9, originZ: -9, iStep: [0, 2], jStep: [-2, 0], columns: 10, rowStart: 0, rowEnd: 10 };
    const whole = castDownRays(turned, [ground]);
    for (let j = 0; j < 10; j++) {
      for (let i = 0; i < 10; i++) {
        const x = 9 - 2 * j;
        const y = 0.5 * x - 2;
        if (y <= 3) expect(whole.height[j * 10 + i]).toBeCloseTo(y, 5);
      }
    }
    const part = castDownRays({ ...turned, rowStart: 4, rowEnd: 7 }, [ground]);
    expect(part.height).toHaveLength(30);
    expect([...part.height]).toEqual([...whole.height.subarray(40, 70)]);
  });

  it("never loses a ray on an edge two triangles share", () => {
    // The ground's diagonal runs through grid points when the grid is on whole metres.
    const onPoints: DownRayGrid = { ...GRID, originX: -9, originZ: -9, columns: 19, rowEnd: 19 };
    const flat = slope(10, () => -1);
    const hits = castDownRays(onPoints, [flat]);
    expect([...hits.height].every((y) => y === -1)).toBe(true);
  });
});
