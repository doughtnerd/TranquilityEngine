// ADR 0675: volumetric fog's froxel grid, renderer-neutral: the tier grids, the atlas the slices tile, the exponential
// slices, the Halton depth jitter, a camera packed for the shaders, and fog particle spheres binned into screen tiles.
import { describe, expect, it } from "vitest";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import {
  FRAME_SPHERES,
  JITTER_STEPS,
  SLICE_START_MIN,
  SPHERE_TEXTURE,
  SPHERES_PER_ROW,
  SphereList,
  TILE_SPHERES,
  TILE_TEXELS,
  binSpheres,
  froxelAtlas,
  froxelGrid,
  halton,
  matrixRows,
  projectionTerms,
  scanPasses,
  sliceDepth,
  sliceJitter,
  sliceOf,
  slicePoints,
  sliceRange,
  sphereBins,
  tileCounts,
  toView,
  viewToUv,
  type FroxelCamera,
  type FroxelGrid,
} from "../render/volumetricGrid";

/** A camera at `eye` looking along +Z (Babylon's left-handed view), perspective or orthographic, packed as the shaders read it. */
function camera(eye: [number, number, number], start: number, end: number, ortho = false): FroxelCamera {
  const view = Matrix.LookAtLH(new Vector3(...eye), new Vector3(eye[0], eye[1], eye[2] + 1), Vector3.Up());
  const proj = ortho ? Matrix.OrthoLH(20, 20, 0.1, 100) : Matrix.PerspectiveFovLH(Math.PI / 2, 16 / 9, 0.1, 100);
  const rows = new Array<number>(12), p = new Array<number>(4), q = new Array<number>(4);
  matrixRows(view.m, rows);
  projectionTerms(proj.m, p, q);
  return { view: rows, proj: p, proj2: q, start, end };
}

describe("the froxel grid (ADR 0675)", () => {
  it("each tier quality has its grid, and off has none", () => {
    expect(froxelGrid("off")).toBeNull();
    expect(froxelGrid("low")).toEqual([96, 54, 32]);
    expect(froxelGrid("medium")).toEqual([128, 72, 48]);
    expect(froxelGrid("high")).toEqual([160, 90, 64]);
  });

  it("tiles a grid's slices into a nearly square 2D atlas holding every slice", () => {
    expect(froxelAtlas([160, 90, 64])).toEqual({ tilesX: 8, tilesY: 8, width: 1280, height: 720 });
    expect(froxelAtlas([128, 72, 48])).toEqual({ tilesX: 7, tilesY: 7, width: 896, height: 504 });
    expect(froxelAtlas([96, 54, 32])).toEqual({ tilesX: 6, tilesY: 6, width: 576, height: 324 });
    for (const z of [1, 2, 7, 32, 48, 64, 100]) {
      const a = froxelAtlas([4, 4, z]);
      expect(a.tilesX * a.tilesY).toBeGreaterThanOrEqual(z);
      expect(a.tilesX * (a.tilesY - 1)).toBeLessThan(z); // no empty row of tiles
    }
  });

  it("integrates Z slices in ⌈log₂ Z⌉ scan passes", () => {
    expect(scanPasses(32)).toBe(5);
    expect(scanPasses(48)).toBe(6);
    expect(scanPasses(64)).toBe(6);
    expect(scanPasses(2)).toBe(1);
    // Offsets 1, 2, 4 … 2^(n−1) reach back over every earlier slice: 2^n ≥ Z.
    for (const z of [3, 5, 17, 33, 63, 65]) expect(2 ** scanPasses(z)).toBeGreaterThanOrEqual(z);
  });
});

describe("the depth slices (ADR 0675)", () => {
  it("start at the near plane (not nearer than SLICE_START_MIN) and end at the volumetric distance (not past the far plane)", () => {
    expect(sliceRange(0.01, 1000, 100)).toEqual({ start: SLICE_START_MIN, end: 100 });
    expect(sliceRange(0.5, 1000, 100)).toEqual({ start: 0.5, end: 100 });
    expect(sliceRange(0.5, 60, 100)).toEqual({ start: 0.5, end: 60 });
    // A distance before the near plane still leaves a range.
    const r = sliceRange(5, 1000, 1);
    expect(r.end).toBeGreaterThan(r.start);
  });

  it("are exponential: each slice the same ratio deeper than the one before, with sliceOf the inverse of sliceDepth", () => {
    const [Z, s, e] = [64, 0.1, 100];
    expect(sliceDepth(0, Z, s, e)).toBeCloseTo(s, 12);
    expect(sliceDepth(Z, Z, s, e)).toBeCloseTo(e, 9);
    const ratio = sliceDepth(1, Z, s, e) / sliceDepth(0, Z, s, e);
    for (let k = 1; k < Z; k++) expect(sliceDepth(k + 1, Z, s, e) / sliceDepth(k, Z, s, e)).toBeCloseTo(ratio, 9);
    for (const w of [0, 0.25, 7.5, 63.9, 64]) expect(sliceOf(sliceDepth(w, Z, s, e), Z, s, e)).toBeCloseTo(w, 9);
    expect(sliceOf(0.05, Z, s, e)).toBeLessThan(0);
    expect(sliceOf(200, Z, s, e)).toBeGreaterThan(Z);
  });
});

describe("the depth jitter (ADR 0675)", () => {
  it("is the base-2 Halton sequence", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((i) => halton(i, 2))).toEqual([0.5, 0.25, 0.75, 0.125, 0.625, 0.375, 0.875, 0.0625]);
    expect(halton(1, 3)).toBeCloseTo(1 / 3, 12);
    expect(halton(0, 2)).toBe(0);
  });

  it("cycles through the centres of 8 equal parts of the slice in Halton order when temporal, averaging to the middle, and is the middle otherwise", () => {
    const steps = Array.from({ length: JITTER_STEPS }, (_, f) => sliceJitter(f, true));
    expect(steps).toEqual([1, 9, 5, 13, 3, 11, 7, 15].map((k) => k / 16));
    expect(steps.reduce((a, b) => a + b, 0) / 8).toBe(0.5);
    expect(sliceJitter(8, true)).toBe(sliceJitter(0, true));
    expect(sliceJitter(1003, true)).toBe(sliceJitter(3, true));
    expect(sliceJitter(5, false)).toBe(0.5);
  });

  it("says where froxels read the media for each sampling method (ADR 0677): count, jitter, per-froxel turn, lighting at the point", () => {
    const at = (m: Parameters<typeof slicePoints>[0], temporal: boolean, frame: number) => [...slicePoints(m, temporal, frame)];
    // Stable: four fixed points, the quarters' centres, every frame.
    for (const f of [0, 3, 7]) expect(at("stable", true, f)).toEqual([4, 0.5, 0, 0]);
    // Jittered: one point at the frame's Halton step, turned per froxel, lit there.
    expect(at("jittered", true, 0)).toEqual([1, sliceJitter(0, true), 1, 1]);
    expect(at("jittered", true, 5)).toEqual([1, sliceJitter(5, true), 1, 1]);
    // Jittered supersampled: four points, each jittered within its quarter by the same step, lit at the middle.
    expect(at("jitteredSupersampled", true, 2)).toEqual([4, sliceJitter(2, true), 1, 0]);
    // Without the temporal blend nothing jitters.
    expect(at("jittered", false, 5)).toEqual([1, 0.5, 0, 1]);
    expect(at("jitteredSupersampled", false, 5)).toEqual([4, 0.5, 0, 0]);
    // It fills the array it's given.
    const out = new Float32Array(4);
    expect(slicePoints("jittered", true, 1, out)).toBe(out);
  });
});

describe("a camera packed for the froxel shaders (ADR 0675)", () => {
  it("puts a world point in view space and on screen as Babylon's matrices do", () => {
    const cam = camera([1, 2, 3], 0.1, 100);
    const view = Matrix.LookAtLH(new Vector3(1, 2, 3), new Vector3(1, 2, 4), Vector3.Up());
    const proj = Matrix.PerspectiveFovLH(Math.PI / 2, 16 / 9, 0.1, 100);
    const world = new Vector3(4, -1, 13);
    const v = toView(cam, [world.x, world.y, world.z]);
    const bv = Vector3.TransformCoordinates(world, view);
    expect(v[0]).toBeCloseTo(bv.x, 9);
    expect(v[1]).toBeCloseTo(bv.y, 9);
    expect(v[2]).toBeCloseTo(10, 9); // view depth
    const ndc = Vector3.TransformCoordinates(world, view.multiply(proj));
    const uv = viewToUv(cam, v);
    expect(uv[0]).toBeCloseTo(ndc.x * 0.5 + 0.5, 9);
    expect(uv[1]).toBeCloseTo(ndc.y * 0.5 + 0.5, 9);
  });
});

describe("binning fog particle spheres (ADR 0675)", () => {
  const grid: FroxelGrid = [32, 16, 16];
  const [tilesX, tilesY] = tileCounts(grid);
  /** The sphere indices tile (tx, ty) lists. */
  const listed = (bins: ReturnType<typeof sphereBins>, tx: number, ty: number): number[] => {
    const row = (ty * tilesX + tx) * TILE_TEXELS * 4;
    return Array.from(bins.tiles.subarray(row + 4, row + 4 + bins.tiles[row]!));
  };
  /** A sphere's (x, y, z, R, r, g, b, density, falloff) as uploaded at `index`. */
  const uploaded = (bins: ReturnType<typeof sphereBins>, index: number): number[] => {
    const t = ((index % SPHERES_PER_ROW) * 3 + Math.floor(index / SPHERES_PER_ROW) * SPHERE_TEXTURE.width) * 4;
    return Array.from(bins.spheres.subarray(t, t + 9));
  };

  it("lists a sphere in the tiles its screen bounds touch, and uploads it", () => {
    const cam = camera([0, 0, 0], 0.1, 100);
    const list = new SphereList();
    list.push(0, 0, 10, 0.5, 1, 0.5, 0.25, 2, 1); // on the screen's centre
    const bins = sphereBins(grid);
    expect(binSpheres(list, cam, grid, bins)).toBe(1);
    expect(uploaded(bins, 0)).toEqual([0, 0, 10, 0.5, 1, 0.5, 0.25, 2, 1]);
    const tiles: [number, number][] = [];
    for (let ty = 0; ty < tilesY; ty++) for (let tx = 0; tx < tilesX; tx++) if (listed(bins, tx, ty).length) tiles.push([tx, ty]);
    // The centre falls between tiles 1 and 2 across and on tile 1's edge down: the sphere touches the tiles round it only.
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(tilesX * tilesY);
    for (const [tx, ty] of tiles) expect(listed(bins, tx, ty)).toEqual([0]);
    const uv = viewToUv(cam, [0, 0, 10]);
    expect(tiles).toContainEqual([Math.floor((uv[0]! * grid[0]) / 8), Math.floor((uv[1]! * grid[1]) / 8)]);
  });

  it("drops spheres before the grid, past its end and off screen; lists one reaching the camera everywhere", () => {
    const cam = camera([0, 0, 0], 1, 50);
    const list = new SphereList();
    list.push(0, 0, 0.2, 0.5, 1, 1, 1, 1, 0); // wholly before the start
    list.push(0, 0, 80, 5, 1, 1, 1, 1, 0); // past the end
    list.push(500, 0, 10, 1, 1, 1, 1, 1, 0); // off screen
    const bins = sphereBins(grid);
    expect(binSpheres(list, cam, grid, bins)).toBe(0);
    list.clear();
    list.push(0, 0, 0.5, 2, 1, 1, 1, 1, 0); // round the camera
    expect(binSpheres(list, cam, grid, bins)).toBe(1);
    for (let ty = 0; ty < tilesY; ty++) for (let tx = 0; tx < tilesX; tx++) expect(listed(bins, tx, ty)).toEqual([0]);
    // Empty or zero-density spheres are never pushed.
    list.clear();
    list.push(0, 0, 10, 0, 1, 1, 1, 1, 0);
    list.push(0, 0, 10, 1, 1, 1, 1, 0, 0);
    expect(list.count).toBe(0);
  });

  it("keeps the nearest spheres, nearest first, at most TILE_SPHERES a tile, and drops one no tile has room for", () => {
    const cam = camera([0, 0, 0], 0.1, 100);
    const list = new SphereList();
    for (let i = 0; i < 40; i++) list.push(0, 0, 50 - i, 0.1, 1, 1, 1, 1, 0); // the last pushed is the nearest
    const bins = sphereBins(grid);
    // All 40 cover the same tiles: the nearest 32 fill them, and the 8 farthest are neither listed nor uploaded.
    expect(binSpheres(list, cam, grid, bins)).toBe(TILE_SPHERES);
    expect(uploaded(bins, 0)[2]).toBe(11); // nearest first
    expect(uploaded(bins, TILE_SPHERES - 1)[2]).toBe(11 + TILE_SPHERES - 1);
    const uv = viewToUv(cam, [0, 0, 30]);
    const tx = Math.floor((uv[0]! * grid[0]) / 8), ty = Math.floor((uv[1]! * grid[1]) / 8);
    expect(listed(bins, tx, ty)).toEqual(Array.from({ length: TILE_SPHERES }, (_, i) => i));
  });

  it("uploads at most FRAME_SPHERES, growing its list as needed", () => {
    const cam = camera([0, 0, 0], 0.1, 100);
    const list = new SphereList();
    for (let i = 0; i < FRAME_SPHERES + 50; i++) list.push(((i % 64) - 32) * 0.4, (Math.floor(i / 64) - 9) * 0.4, 20 + (i % 7), 0.05, 1, 1, 1, 1, 0);
    expect(list.count).toBe(FRAME_SPHERES + 50);
    const bins = sphereBins(grid);
    expect(binSpheres(list, cam, grid, bins)).toBeLessThanOrEqual(FRAME_SPHERES);
  });

  it("bins with an orthographic camera too", () => {
    const cam = camera([0, 0, 0], 0.1, 100, true);
    const list = new SphereList();
    list.push(9, 0, 10, 0.5, 1, 1, 1, 1, 0); // near the right edge
    const bins = sphereBins(grid);
    expect(binSpheres(list, cam, grid, bins)).toBe(1);
    expect(listed(bins, tilesX - 1, 1).length + listed(bins, tilesX - 1, 0).length).toBeGreaterThan(0);
    expect(listed(bins, 0, 0)).toEqual([]);
  });
});
