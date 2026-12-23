// ADR 0675: volumetric fog's froxel grid, renderer-neutral: the tier grids (ADR 0771: sized by the view), the atlas the
// slices tile, the slices (ADR 0771: Unreal's depth distribution), the Halton depth and column jitter, a camera packed for the shaders, and fog particle spheres binned into screen tiles.
import { describe, expect, it } from "vitest";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import {
  CELL_SLICES,
  DEPTH_DISTRIBUTION_SCALE,
  FRAME_SPHERES,
  FROXEL_TEXTURE_MAX,
  JITTER_STEPS,
  SLICE_START_MIN,
  SPHERE_TEXTURE,
  SPHERES_PER_ROW,
  SphereList,
  TILE_SPHERES,
  TILE_TEXELS,
  binSpheres,
  cellJitter,
  froxelAtlas,
  froxelGridFor,
  froxelViewGrid,
  froxelQuality,
  gpuCellsSize,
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
  VOLUMETRIC_GPU_SYSTEMS,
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
  it("each tier quality has its froxel size and slices (ADR 0771, as Unreal's GridPixelSize and GridSizeZ), and off has none", () => {
    expect(froxelQuality("off")).toBeNull();
    expect(froxelQuality("low")).toEqual({ pixels: 16, slices: 64 });
    expect(froxelQuality("medium")).toEqual({ pixels: 12, slices: 96 });
    expect(froxelQuality("high")).toEqual({ pixels: 8, slices: 128 });
  });

  it("sizes the grid from the view: a column per froxel of pixels, rounded up to cover it (ADR 0771)", () => {
    const grid = (w: number, h: number, q: "low" | "medium" | "high") => froxelGridFor({ width: w, height: h }, froxelQuality(q)!);
    expect(grid(1920, 1080, "low")).toEqual([120, 68, 64]);
    expect(grid(1920, 1080, "medium")).toEqual([160, 90, 96]);
    expect(grid(1920, 1080, "high")).toEqual([240, 135, 128]);
    expect(grid(2560, 1440, "low")).toEqual([160, 90, 64]);
    expect(grid(2560, 1440, "medium")).toEqual([214, 120, 96]);
    expect(grid(2560, 1440, "high")).toEqual([320, 180, 128]);
    // Their atlases.
    expect(froxelAtlas(grid(1920, 1080, "high"))).toEqual({ tilesX: 12, tilesY: 11, width: 2880, height: 1485 });
    expect(froxelAtlas(grid(2560, 1440, "high"))).toEqual({ tilesX: 12, tilesY: 11, width: 3840, height: 1980 });
    expect(froxelAtlas(grid(2560, 1440, "medium"))).toEqual({ tilesX: 10, tilesY: 10, width: 2140, height: 1200 });
    // A tiny or empty view still has a froxel.
    expect(froxelGridFor({ width: 0, height: 0 }, { pixels: 8, slices: 16 })).toEqual([1, 1, 16]);
  });

  it("gives a frame drawn smaller than its targets the froxels its pixels make, within the grid the textures are sized for (ADR 0821 gap 34)", () => {
    const high = froxelQuality("high")!;
    const resource = froxelGridFor({ width: 1920, height: 1080 }, high);
    const out: [number, number, number] = [0, 0, 0];
    // At the size the textures were made for: the same grid.
    expect(froxelViewGrid(resource, { width: 1920, height: 1080 }, high, out)).toEqual([240, 135, 128]);
    // Dynamic resolution at half: a quarter of the columns × rows, every slice.
    expect(froxelViewGrid(resource, { width: 960, height: 540 }, high, out)).toEqual([120, 68, 128]);
    expect(froxelViewGrid(resource, { width: 1344, height: 756 }, high, out)).toEqual([168, 95, 128]);
    // Written into the array handed over (it runs every frame).
    expect(froxelViewGrid(resource, { width: 960, height: 540 }, high, out)).toBe(out);
    // Never more than the textures hold, whatever the size; never less than a froxel.
    expect(froxelViewGrid(resource, { width: 3840, height: 2160 }, high, out)).toEqual([240, 135, 128]);
    expect(froxelViewGrid(resource, { width: 0, height: 0 }, high, out)).toEqual([1, 1, 128]);
    // A grid whose froxels grew to fit its textures: a smaller frame's froxels are the quality's again, up to that grid.
    const tight = froxelGridFor({ width: 7680, height: 4320 }, high);
    expect(froxelViewGrid(tight, { width: 7680, height: 4320 }, high, out)).toEqual([...tight]);
    expect(froxelViewGrid(tight, { width: 1920, height: 1080 }, high, out)).toEqual([240, 135, 128]);
    // Every texture a smaller grid sizes fits within the larger one's.
    for (const [w, h] of [[960, 540], [1344, 756], [1919, 1079], [8, 8]]) {
      const g = froxelViewGrid(resource, { width: w!, height: h! }, high, [0, 0, 0]);
      expect(froxelAtlas(g).width).toBeLessThanOrEqual(froxelAtlas(resource).width);
      expect(froxelAtlas(g).height).toBeLessThanOrEqual(froxelAtlas(resource).height);
      expect(gpuCellsSize(g).width).toBeLessThanOrEqual(gpuCellsSize(resource).width);
      expect(gpuCellsSize(g).height).toBeLessThanOrEqual(gpuCellsSize(resource).height);
    }
  });

  it("grows the froxels until every texture the grid sizes fits the GPU's limit (ADR 0771)", () => {
    const fits = (g: FroxelGrid, limit: number) => {
      const a = froxelAtlas(g), [tx, ty] = tileCounts(g), c = gpuCellsSize(g);
      return a.width <= limit && a.height <= limit && tx * ty <= limit && c.width <= limit && c.height <= limit;
    };
    for (const [w, h] of [[7680, 4320], [15360, 8640], [3840, 2160]] as const)
      for (const q of ["low", "medium", "high"] as const) {
        const g = froxelGridFor({ width: w, height: h }, froxelQuality(q)!);
        expect(fits(g, FROXEL_TEXTURE_MAX)).toBe(true);
        expect(g[2]).toBe(froxelQuality(q)!.slices); // the slices are kept; the froxels grow
        // Square froxels, no larger than they need to be: a pixel smaller wouldn't fit (or is the quality's own).
        const px = Math.max(Math.ceil(w / g[0]), Math.ceil(h / g[1]));
        expect(px).toBeGreaterThanOrEqual(froxelQuality(q)!.pixels);
      }
    // 8K at high doesn't fit at 8 px: 960 columns × 12 tiles is past 8192.
    expect(froxelGridFor({ width: 7680, height: 4320 }, froxelQuality("high")!)[0]).toBeLessThan(960);
    // A smaller GPU limit (and never past FROXEL_TEXTURE_MAX, whatever the GPU allows).
    expect(fits(froxelGridFor({ width: 2560, height: 1440 }, froxelQuality("high")!, 4096), 4096)).toBe(true);
    expect(froxelGridFor({ width: 7680, height: 4320 }, froxelQuality("high")!, 16384)).toEqual(froxelGridFor({ width: 7680, height: 4320 }, froxelQuality("high")!));
  });

  it("lays the GPU particle cells out in two dimensions: a tile's texels across, tile rows by depth cells by systems down (ADR 0750, 0771)", () => {
    const g: FroxelGrid = [240, 135, 128];
    const [tx, ty] = tileCounts(g);
    expect(gpuCellsSize(g)).toEqual({ width: tx * 8, height: ty * Math.ceil(128 / CELL_SLICES) * VOLUMETRIC_GPU_SYSTEMS });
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

  it("follow Unreal's depth distribution (ADR 0771), with sliceOf the inverse of sliceDepth", () => {
    const [Z, s, e] = [128, 0.1, 180];
    const S = DEPTH_DISTRIBUTION_SCALE;
    expect(S).toBe(32);
    expect(sliceDepth(0, Z, s, e)).toBeCloseTo(s, 12);
    expect(sliceDepth(Z, Z, s, e)).toBeCloseTo(e, 9);
    // Unreal's form: slice = S · log2(z · B + O), with B and O solved for the first and last slice's depths.
    const B = (2 ** (Z / S) - 1) / (e - s), O = 1 - B * s;
    for (const z of [0.1, 1, 5, 20, 100, 180]) expect(sliceOf(z, Z, s, e)).toBeCloseTo(S * Math.log2(z * B + O), 9);
    for (const w of [0, 0.25, 7.5, 63.9, 127.5, 128]) expect(sliceOf(sliceDepth(w, Z, s, e), Z, s, e)).toBeCloseTo(w, 9);
    expect(sliceOf(0.05, Z, s, e)).toBeLessThan(0);
    expect(sliceOf(200, Z, s, e)).toBeGreaterThan(Z);
    // Every S slices are twice as deep as the S before them (beyond the near ones' even spacing).
    const depthOf = (k: number) => sliceDepth(k + 1, Z, s, e) - sliceDepth(k, Z, s, e);
    for (const k of [0, 10, 50, 90]) expect(depthOf(k + S) / depthOf(k)).toBeCloseTo(2, 9);
    // Near the camera nearly even, not wasted on the first metre as exponential slices were: the 180 m tavern fog's first
    // slice is ~0.28 m deep (exponential: 0.006 m), and at 5 m ~0.4 m.
    expect(depthOf(0)).toBeCloseTo((Math.LN2 / S) * ((e - s) / (2 ** (Z / S) - 1)), 2);
    expect(depthOf(0)).toBeGreaterThan(0.25);
    expect(depthOf(Math.floor(sliceOf(5, Z, s, e)))).toBeLessThan(0.45);
    expect(sliceOf(1, Z, s, e)).toBeLessThan(4);
    // Few slices are nearly linear.
    const [z4, s4, e4] = [4, 1, 9];
    for (let k = 0; k <= z4; k++) expect(sliceDepth(k, z4, s4, e4)).toBeCloseTo(s4 + 2 * k, 0);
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

  it("moves each froxel's sample across its column when temporal, every step a different place, averaging to the middle (ADR 0771)", () => {
    const steps = Array.from({ length: JITTER_STEPS }, (_, f) => [...cellJitter(f, true)]);
    const mean = (c: number) => steps.reduce((a, p) => a + p[c]!, 0) / JITTER_STEPS;
    expect(mean(0)).toBeCloseTo(0.5, 6);
    expect(mean(1)).toBeCloseTo(0.5, 6);
    expect(steps.map((p) => p[0])).toEqual(Array.from({ length: JITTER_STEPS }, (_, f) => sliceJitter(f, true)));
    expect(steps.map((p) => p[1]!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((i) => halton(i, 3)).map((v) => Math.fround(v)));
    // Eight distinct places, each row and column of a 8 × 8 split of the froxel once at most across.
    expect(new Set(steps.map((p) => p.map((v) => v.toFixed(4)).join())).size).toBe(JITTER_STEPS);
    for (const p of steps) for (const v of p) expect(v).toBeGreaterThan(0), expect(v).toBeLessThan(1);
    expect([...cellJitter(8, true)]).toEqual(steps[0]);
    expect([...cellJitter(-1, true)]).toEqual(steps[7]);
    expect([...cellJitter(3, false)]).toEqual([0.5, 0.5]);
    const out = [0, 0];
    expect(cellJitter(2, true, out)).toBe(out);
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
