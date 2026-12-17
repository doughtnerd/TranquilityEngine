// ADR 0786 §1.9 (wave 4, T32): terrain tiles. Grid keys and the problems that keep tiles from meeting; edge levels
// matched across tiles (the per-frame table), so patches across a tile edge are at most one level apart and the finer
// side stitches; welded seams; and no allocation in a steady frame.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../../engine/tests/allocationProfile";
import { flatHeightmap, HEIGHT_MAX, type Heightmap } from "./heightmap";
import { PatchSelection, STITCH_NEG_X, STITCH_POS_X, TerrainTree, TileSide, type TerrainShape, type TerrainView } from "./quadtree";
import { packTileKey, readTileKey, tileProblems, TileSet, weldTileSeams } from "./tiles";

const N = 257;
const SIZE = 256;
const bumpy = (): Heightmap => {
  const m = flatHeightmap(N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) m.data[j * N + i] = Math.round((0.5 + 0.5 * Math.sin(i * 0.3) * Math.cos(j * 0.2)) * HEIGHT_MAX);
  return m;
};
const view = (eye: number[]): TerrainView => ({ eye, pixelsPerMetre: 40, orthographic: false, threshold: 4, planes: null });

/** The level of the patch over each finest cell of a selection. */
function levels(sel: PatchSelection): Uint8Array {
  const side = 1 << sel.tree.depth, out = new Uint8Array(side * side);
  for (let p = 0; p < sel.count; p++) {
    const cs = side >> sel.level[p]!;
    for (let z = sel.iz[p]! * cs; z < (sel.iz[p]! + 1) * cs; z++) for (let x = sel.ix[p]! * cs; x < (sel.ix[p]! + 1) * cs; x++) out[z * side + x] = sel.level[p]!;
  }
  return out;
}

/** The stitch mask of the patch over finest cell (x, z). */
function stitchAt(sel: PatchSelection, x: number, z: number): number {
  const side = 1 << sel.tree.depth;
  for (let p = 0; p < sel.count; p++) {
    const cs = side >> sel.level[p]!;
    if (x >= sel.ix[p]! * cs && x < (sel.ix[p]! + 1) * cs && z >= sel.iz[p]! * cs && z < (sel.iz[p]! + 1) * cs) return sel.stitch[p]!;
  }
  throw new Error("no patch");
}

/** Tile A (bumpy, key [0, 0]) and B (flat, key [1, 0]) with the eye low over A's +X edge: alone, they don't meet. */
function pair() {
  const ta = new TerrainTree(bumpy()), tb = new TerrainTree(flatHeightmap(N));
  const a = new PatchSelection(ta), b = new PatchSelection(tb);
  const sa: TerrainShape = { tree: ta, sizeX: SIZE, sizeZ: SIZE, height: 100 }, sb: TerrainShape = { tree: tb, sizeX: SIZE, sizeZ: SIZE, height: 100 };
  const eye = [SIZE - 4, 20, 128];
  const va = view(eye), vb = view([eye[0]! - SIZE, eye[1]!, eye[2]!]);
  return { a, b, sa, sb, va, vb };
}

describe("terrain tile keys (ADR 0786 §1.9)", () => {
  it("reads a key of two whole numbers, and nothing else", () => {
    expect(readTileKey([2, -3])).toEqual([2, -3]);
    expect(readTileKey([])).toBeNull();
    expect(readTileKey([1.5, 0])).toBeNull();
    expect(readTileKey("1,2")).toBeNull();
    expect(packTileKey(-1, 0)).not.toBe(packTileKey(0, -1));
  });

  it("lists what keeps tiles from meeting", () => {
    const ok = { name: "a", key: [0, 0] as const, size: [256, 256] as const, resolution: 257, position: [0, 0, 0] as const };
    expect(tileProblems([ok, { ...ok, name: "b", key: [1, 0], position: [256, 0, 0] }], 128)).toEqual([]);
    const problems = tileProblems(
      [ok, { ...ok, name: "b", position: [10, 0, 0] }, { ...ok, name: "c", key: [2, 0], position: [512, 0, 0], size: [300, 300], resolution: 513 }],
      128,
    );
    expect(problems.some((p) => p.includes("both have tile [0, 0]"))).toBe(true);
    expect(problems.some((p) => p.includes('"b"') && p.includes("not at its corner"))).toBe(true);
    expect(problems.some((p) => p.includes('"c"') && p.includes("same size"))).toBe(true);
    expect(problems.some((p) => p.includes('"c"') && p.includes("513 samples"))).toBe(true);
    expect(problems.some((p) => p.includes('"c"') && p.includes("whole number of 128 m"))).toBe(true);
    // Without a partition, sizes aren't held to a cell.
    expect(tileProblems([{ ...ok, size: [300, 300], position: [0, 0, 0] }], null)).toEqual([]);
  });
});

describe("terrain tile edges (ADR 0786 §1.9)", () => {
  it("alone, two tiles' patches across their edge are more than a level apart (the crack the table closes)", () => {
    const { a, b, sa, sb, va, vb } = pair();
    a.select(sa, va);
    b.select(sb, vb);
    const side = 1 << sa.tree.depth, la = levels(a), lb = levels(b);
    let worst = 0;
    for (let k = 0; k < side; k++) worst = Math.max(worst, Math.abs(la[k * side + side - 1]! - lb[k * side]!));
    expect(worst).toBeGreaterThan(1);
  });

  it("resolved through a TileSet, they are at most one level apart along the edge and the finer side stitches", () => {
    const { a, b, sa, sb, va, vb } = pair();
    const tiles = new TileSet();
    tiles.begin();
    a.select(sa, va);
    tiles.place(0, 0, a, sa, va);
    b.select(sb, vb);
    tiles.place(1, 0, b, sb, vb);
    tiles.resolve();
    expect(tiles.stats.tiles).toBe(2);
    const side = 1 << sa.tree.depth, la = levels(a), lb = levels(b);
    for (let k = 0; k < side; k++) {
      const l = la[k * side + side - 1]!, r = lb[k * side]!;
      expect(Math.abs(l - r)).toBeLessThanOrEqual(1);
    }
    // Each border patch finer than its neighbour at its middle stitches that side; none stitches toward an equal one.
    for (let p = 0; p < a.count; p++) {
      const cs = side >> a.level[p]!;
      if ((a.ix[p]! + 1) * cs !== side) continue;
      const mid = a.iz[p]! * cs + (cs >> 1);
      expect((a.stitch[p]! & STITCH_POS_X) !== 0).toBe(lb[mid * side]! < a.level[p]!);
    }
    for (let p = 0; p < b.count; p++) {
      const cs = side >> b.level[p]!;
      if (b.ix[p]! !== 0) continue;
      const mid = b.iz[p]! * cs + (cs >> 1);
      expect((b.stitch[p]! & STITCH_NEG_X) !== 0).toBe(la[mid * side + side - 1]! < b.level[p]!);
    }
    // The flat tile split only along the shared edge: its far side stays coarse.
    expect(lb[side - 1]).toBeLessThan(lb[0]!);
    expect(stitchAt(a, 0, 0) & STITCH_POS_X).toBe(0);
  });

  it("leaves a tile alone when its neighbour isn't drawn this frame", () => {
    const { a, b, sa, sb, va, vb } = pair();
    const tiles = new TileSet();
    tiles.begin();
    a.select(sa, va);
    tiles.place(0, 0, a, sa, va);
    b.select(sb, vb);
    tiles.place(1, 0, b, sb, vb);
    tiles.resolve();
    // Next frame B is gone (its cell unloaded): B's levels no longer bind A, and A's own choice stands.
    tiles.begin();
    a.select(sa, va);
    const alone = levels(a).slice();
    tiles.place(0, 0, a, sa, va);
    tiles.resolve();
    expect(Array.from(levels(a))).toEqual(Array.from(alone));
  });

  it("allocates nothing in a steady frame (best of five sampled runs)", async () => {
    const { a, b, sa, sb, va, vb } = pair();
    const tiles = new TileSet();
    const frame = () => {
      tiles.begin();
      a.select(sa, va);
      tiles.place(0, 0, a, sa, va);
      b.select(sb, vb);
      tiles.place(1, 0, b, sb, vb);
      tiles.resolve();
    };
    for (let i = 0; i < 50; i++) frame();
    const runs: number[] = [];
    for (let r = 0; r < 5; r++) {
      const sampled = await allocationsIn(/(tiles|quadtree)\.ts/, () => {
        for (let i = 0; i < 300; i++) frame();
      });
      runs.push(sampled.reduce((n, [, bytes]) => n + bytes, 0));
    }
    expect(Math.min(...runs)).toBe(0);
  });
});

describe("terrain tile seams (ADR 0786 §1.9)", () => {
  it("welds the samples two tiles share, so heightfields and drawn edges agree", () => {
    const a = bumpy(), b = flatHeightmap(N, 1000);
    const changed = weldTileSeams(a, b, TileSide.PosX);
    expect(changed).toBeGreaterThan(0);
    for (let k = 0; k < N; k++) expect(a.data[k * N + N - 1]).toBe(b.data[k * N]);
    expect(weldTileSeams(a, b, TileSide.PosX)).toBe(0);
    const c = flatHeightmap(N, 0), d = flatHeightmap(N, 2000);
    weldTileSeams(c, d, TileSide.NegZ);
    for (let k = 0; k < N; k++) expect(c.data[k]).toBe(d.data[(N - 1) * N + k]);
    expect(c.data[N]).toBe(0); // only the shared row
    expect(() => weldTileSeams(a, flatHeightmap(33), TileSide.PosX)).toThrow(/can't be welded/);
  });

  it("keeps the first tile's samples when it alone was edited", () => {
    const a = flatHeightmap(N, 3000), b = flatHeightmap(N, 1000);
    expect(weldTileSeams(a, b, TileSide.PosZ, "a")).toBe(N);
    for (let k = 0; k < N; k++) expect([a.data[(N - 1) * N + k], b.data[k]]).toEqual([3000, 3000]);
    expect(b.data[N]).toBe(1000);
  });
});
