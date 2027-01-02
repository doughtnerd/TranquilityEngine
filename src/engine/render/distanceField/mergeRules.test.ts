// ADR 0784 §2 (T16): the merge kernel's rules, run as JavaScript: toroidal bricks, the encoding round trip, the
// lower-bound distances and the culls that decide which instances a brick merges.
import { describe, expect, it } from "vitest";
import { FIELD_BAND_VOXELS, FIELD_ENTRY_FLAGS } from "./layout";
import { MERGE_MARGIN_VOXELS, MERGE_RULES } from "./mergeRules";

const rules = MERGE_RULES.js();
const f = <T extends (...a: never[]) => unknown>(name: string) => rules.fn(name) as unknown as T;
const worldBrick = f<(t: number, o: number, n: number) => number>("fieldWorldBrick");
const encode = f<(m: number, v: number) => number>("fieldEncode");
const decode = f<(s: number, v: number) => number>("fieldDecode");
const byteOf = f<(s: number) => number>("fieldByte");
const boxDistance = f<(p: number[], lo: number[], hi: number[]) => number>("fieldBoxDistance");
const boxGap = f<(a: number[], b: number[], c: number[], d: number[]) => number>("fieldBoxGap");
const bound = f<(l: number, s: number, b: number) => number>("fieldInstanceBound");
const sheetBox = f<(b: number, voxel: number) => number>("fieldSheetBoxDistance");
const sheetThickness = f<(voxel: number, s: number) => number>("fieldSheetThickness");
const meshLocal = f<(v: number, voxel: number, out: number) => number>("fieldMeshLocal");
const ownBox = f<(over: number[], x: number[], y: number[], z: number[]) => number>("fieldOwnBoxDistance");
const useMip = f<(k: number, flags: number) => boolean>("fieldUseMeshMip");
const skipSmall = f<(k: number, extent: number, voxel: number) => boolean>("fieldSkipSmall");
const keepFine = f<(gap: number, centre: number, half: number, voxel: number) => boolean>("fieldKeepFine");
const keepAny = f<(gap: number, centre: number, half: number, voxel: number) => boolean>("fieldKeepAny");

describe("the merge kernel's rules (ADR 0784 §2)", () => {
  it("finds the world brick a texel brick holds, for origins either side of zero", () => {
    // 16 bricks from origin -5: world bricks -5..10; texel t holds the one congruent to it mod 16.
    for (let w = -5; w < 11; w++) expect(worldBrick(((w % 16) + 16) % 16, -5, 16)).toBe(w);
    for (let w = 37; w < 53; w++) expect(worldBrick(w % 16, 37, 16)).toBe(w);
  });

  it("encodes a distance within the band and back, clamping beyond it, in bytes 0..255", () => {
    const v = 0.2;
    for (const m of [-0.7, -0.1, 0, 0.05, 0.3, 0.79]) expect(decode(encode(m, v), v)).toBeCloseTo(m, 6);
    expect(decode(encode(5, v), v)).toBeCloseTo(FIELD_BAND_VOXELS * v, 6);
    expect(decode(encode(-5, v), v)).toBeCloseTo(-FIELD_BAND_VOXELS * v, 6);
    expect([byteOf(0), byteOf(0.5), byteOf(1), byteOf(2)]).toEqual([0, 128, 255, 255]);
  });

  it("measures boxes and keeps an instance's distance a lower bound", () => {
    expect(boxDistance([0, 0, 0], [-1, -1, -1], [1, 1, 1])).toBe(0);
    expect(boxDistance([4, 5, 0], [-1, -1, -1], [1, 1, 1])).toBeCloseTo(5, 6);
    expect(boxGap([0, 0, 0], [1, 1, 1], [4, 0, 0], [5, 1, 1])).toBe(3);
    expect(boxGap([0, 0, 0], [1, 1, 1], [0.5, 0.5, 0.5], [2, 2, 2])).toBe(0);
    // A local distance scales by the smallest axis scale, but never below the box's distance.
    expect(bound(2, 0.5, 0.3)).toBe(1);
    expect(bound(2, 0.5, 1.5)).toBe(1.5);
    // Inside its box the local distance stands, inside the surface too (ADR 0803).
    expect(bound(-2, 0.5, 0)).toBe(-1);
    expect(bound(2, 0.5, 0)).toBe(1);
    // A sheet's flat box: a point a quarter voxel above a plane sheet (half a voxel thick each side) is inside it, so its
    // bound must reach below zero there, and a point far off it still reads its box's distance less the half voxel.
    const voxel = 0.2, above = 0.05;
    expect(bound(above - sheetThickness(voxel, 1), 1, sheetBox(above, voxel))).toBeCloseTo(-0.05, 6);
    expect(sheetBox(1, voxel)).toBeCloseTo(0.9, 6);
    expect(sheetBox(0.05, voxel)).toBe(0);
    // A mesh field read from outside its box: the clamped texel's distance less the way outside.
    expect(meshLocal(0.75, 0.1, 0.05)).toBeCloseTo(0.2 - 0.05, 6);
  });

  it("is as far from a turned thing as its own box is, not as its world box is (K138)", () => {
    // a 10 × 0.2 × 10 slab turned 45° about the vertical: its world box reaches 7.07 m along x and z
    const r = Math.SQRT1_2, x = [r / 10, 0, r / 10], y = [0, 1 / 0.2, 0], z = [-r / 10, 0, r / 10];
    const over = (p: number[]): number[] => [x, y, z].map((row) => Math.max(Math.abs(row.reduce((sum, v, i) => sum + v * p[i]!, 0)) - 0.5, 0));
    // at the corner of the world box: 5√2·√2 − 5 m off the slab's edge, where the local distance by the smallest scale is 0.1 m
    expect(ownBox(over([7, 0, 7]), x, y, z)).toBeCloseTo(7 * Math.SQRT2 - 5, 5);
    expect(ownBox(over([0, 0, 7]), x, y, z)).toBe(0);
    expect(ownBox(over([0, 0.5, 0]), x, y, z)).toBeCloseTo(0.4, 6);
    // sheared axes: the farthest face alone, never longer than the way there
    expect(ownBox([3, 4, 0], [1, 0, 0], [0.5, 1, 0], [0, 0, 1])).toBeCloseTo(4 / Math.hypot(0.5, 1), 5);
  });

  it("reads the mesh mip in clipmaps 2 and 3, or for a mesh not resident at full size", () => {
    const resident = FIELD_ENTRY_FLAGS.RESIDENT;
    expect([0, 1, 2, 3].map((k) => useMip(k, resident))).toEqual([false, false, true, true]);
    expect(useMip(0, 0)).toBe(true);
  });

  it("skips instances smaller than a voxel in clipmaps 2 and 3 only", () => {
    expect([0, 1, 2, 3].map((k) => skipSmall(k, 0.3, 0.8))).toEqual([false, false, true, true]);
    expect(skipSmall(3, 1, 0.8)).toBe(false);
  });

  it("keeps an instance for the fine voxels within the band, for any level within the margin", () => {
    const v = 0.1, half = 0.7;
    expect(keepFine(FIELD_BAND_VOXELS * v, 0, half, v)).toBe(true);
    expect(keepFine(FIELD_BAND_VOXELS * v + 0.01, 0, half, v)).toBe(false);
    expect(keepFine(0, half + FIELD_BAND_VOXELS * v + 0.01, half, v)).toBe(false);
    expect(keepAny(MERGE_MARGIN_VOXELS * v, 0, half, v)).toBe(true);
    expect(keepAny(MERGE_MARGIN_VOXELS * v + 0.01, 0, half, v)).toBe(false);
    expect(keepAny(0, half + MERGE_MARGIN_VOXELS * v - 0.01, half, v)).toBe(true);
  });
});
