// ADR 0784 §2: the clipmap geometry (snapping, toroidal addresses, entering bricks, the valid box, the uniform record).
import { describe, expect, it } from "vitest";
import { BRICK_VOXELS, CLIPMAP, CLIPMAP_FLAGS, FIELD_CLIPMAPS, FIELD_SIZES } from "./layout";
import {
  clipmapExtent,
  clipmapMathWgsl,
  clipmapUvw,
  clipmapVoxel,
  completeClipmap,
  enteringBricks,
  insideBox,
  newClipmapState,
  packBrickCoord,
  scrollClipmap,
  snapOrigin,
  toroidal,
  unpackBrickCoord,
  validEmpty,
  writeClipmapRecord,
} from "./clipmapMath";

describe("clipmap extents", () => {
  it("are Lumen's 51.2 m doubled per clipmap, with 0.2 m voxels at 256", () => {
    expect([0, 1, 2, 3].map(clipmapExtent)).toEqual([51.2, 102.4, 204.8, 409.6]);
    expect([0, 1, 2, 3].map((k) => clipmapVoxel(k, 256))).toEqual([0.2, 0.4, 0.8, 1.6]);
    expect(clipmapVoxel(0, 128)).toBeCloseTo(0.4);
  });
});

describe("snapOrigin", () => {
  it.each(FIELD_SIZES)("snaps to whole bricks with the eye in the centre brick (size %i)", (size) => {
    const voxel = clipmapVoxel(0, size);
    for (const eye of [[0, 0, 0], [12.34, -5.6, 1000.01], [-77.7, 3.3, -0.01]] as const) {
      const o = snapOrigin(eye, voxel, size, [0, 0, 0]);
      for (let a = 0; a < 3; a++) {
        expect(o[a]! % BRICK_VOXELS === 0).toBe(true);
        const fromMin = eye[a]! / voxel - o[a]!;
        expect(fromMin).toBeGreaterThanOrEqual(size / 2);
        expect(fromMin).toBeLessThan(size / 2 + BRICK_VOXELS);
      }
    }
  });

  it("doesn't move while the eye stays within a brick", () => {
    const voxel = clipmapVoxel(0, 256);
    const a = snapOrigin([0.05, 0.05, 0.05], voxel, 256, [0, 0, 0]);
    const b = snapOrigin([1.55, 1.55, 1.55], voxel, 256, [0, 0, 0]); // a brick is 1.6 m
    expect(b).toEqual(a);
    expect(snapOrigin([1.65, 0.05, 0.05], voxel, 256, [0, 0, 0])[0]).toBe(a[0]! + BRICK_VOXELS);
  });
});

describe("toroidal addresses", () => {
  it("keep a world voxel at one texel, negative voxels included", () => {
    expect(toroidal(-1, 256)).toBe(255);
    expect(toroidal(256, 256)).toBe(0);
    expect(toroidal(-513, 256)).toBe(255);
    for (let v = -600; v < 600; v += 37) expect(toroidal(v, 192)).toBe(((v % 192) + 192) % 192);
  });

  it("match the repeat-addressed texture coordinate", () => {
    const voxel = 0.2, size = 256;
    for (const p of [[-3.33, 7.01, 100.5], [0.01, -0.01, 51.3]] as const) {
      const uvw = clipmapUvw(p, 1 / voxel, size, [0, 0, 0]);
      for (let a = 0; a < 3; a++) {
        const texel = Math.floor((uvw[a]! - Math.floor(uvw[a]!)) * size + 1e-9);
        expect(texel).toBe(toroidal(Math.floor(p[a]! / voxel + 1e-9), size));
      }
    }
  });
});

describe("brick coordinates", () => {
  it("pack and unpack a texel brick, the clipmap and flags", () => {
    const c = packBrickCoord(31, 0, 17, 3, 1 << 27);
    expect(unpackBrickCoord(c, [0, 0, 0, 0])).toEqual([31, 0, 17, 3]);
    expect(c & (1 << 27)).not.toBe(0);
    expect(c).toBeGreaterThanOrEqual(0);
  });
});

describe("enteringBricks", () => {
  const size = 128;
  const bricks = size / BRICK_VOXELS;

  it("enters every brick on a cut", () => {
    const out = new Uint32Array(bricks ** 3);
    expect(enteringBricks(null, [0, 0, 0], size, 1, 0, out, 0)).toBe(bricks ** 3);
    expect(new Set(out).size).toBe(bricks ** 3); // every texel brick once
  });

  it("enters one slab per brick step, into the texels the leaving slab frees", () => {
    const out = new Uint32Array(bricks ** 3);
    const before = [-64, 0, 64], after = [-56, 0, 64];
    const n = enteringBricks(before, after, size, 2, 0, out, 0);
    expect(n).toBe(bricks * bricks);
    const leaving = toroidal(before[0]! / BRICK_VOXELS, bricks);
    for (let i = 0; i < n; i++) {
      const [x, , , clip] = unpackBrickCoord(out[i]!, [0, 0, 0, 0]);
      expect(x).toBe(leaving);
      expect(clip).toBe(2);
    }
  });

  it("enters the union of slabs on a diagonal step, and nothing when still", () => {
    const out = new Uint32Array(bricks ** 3);
    expect(enteringBricks([0, 0, 0], [0, 0, 0], size, 0, 0, out, 0)).toBe(0);
    expect(enteringBricks([0, 0, 0], [8, -8, 16], size, 0, 0, out, 0)).toBe(bricks ** 3 - (bricks - 1) * (bricks - 1) * (bricks - 2));
  });

  it("counts every entering brick but writes only what fits, from start", () => {
    const out = new Uint32Array(10).fill(7);
    expect(enteringBricks(null, [0, 0, 0], size, 0, 0, out, 4)).toBe(bricks ** 3);
    expect(Array.from(out.subarray(0, 4))).toEqual([7, 7, 7, 7]);
  });
});

describe("the valid box", () => {
  const size = 128;

  it("is empty after the first placement and a cut, whole once complete, and shrinks on a scroll", () => {
    const s = newClipmapState();
    expect(scrollClipmap(s, [0, 0, 0], size, false)).toBe(true);
    expect(validEmpty(s)).toBe(true);
    completeClipmap(s, size);
    expect(Array.from(s.validMin)).toEqual([0, 0, 0]);
    expect(Array.from(s.validMax)).toEqual([128, 128, 128]);
    expect(scrollClipmap(s, [0, 0, 0], size, false)).toBe(false);
    expect(scrollClipmap(s, [8, 0, -16], size, false)).toBe(true);
    expect(Array.from(s.validMin)).toEqual([8, 0, 0]);
    expect(Array.from(s.validMax)).toEqual([128, 128, 112]);
    expect(scrollClipmap(s, [8, 0, -16], size, true)).toBe(true);
    expect(validEmpty(s)).toBe(true);
  });

  it("is written into the uniform record, in metres", () => {
    const words = new ArrayBuffer(FIELD_CLIPMAPS * CLIPMAP.WORDS * 4);
    const f32 = new Float32Array(words), i32 = new Int32Array(words), u32 = new Uint32Array(words);
    const s = newClipmapState();
    scrollClipmap(s, [-64, 8, 0], 128, false);
    completeClipmap(s, 128);
    const at = CLIPMAP.WORDS;
    writeClipmapRecord(f32, i32, at, s, 0.5, 128);
    expect(Array.from(f32.subarray(at + CLIPMAP.ORIGIN, at + CLIPMAP.ORIGIN + 3))).toEqual([-32, 4, 0]);
    expect(Array.from(i32.subarray(at + CLIPMAP.ORIGIN_VOXEL, at + CLIPMAP.ORIGIN_VOXEL + 3))).toEqual([-64, 8, 0]);
    expect(f32[at + CLIPMAP.VOXEL]).toBe(0.5);
    expect(f32[at + CLIPMAP.INV_VOXEL]).toBe(2);
    expect(u32[at + CLIPMAP.SIZE]).toBe(128);
    expect(Array.from(f32.subarray(at + CLIPMAP.VALID_MAX, at + CLIPMAP.VALID_MAX + 3))).toEqual([32, 68, 64]);
    expect(u32[at + CLIPMAP.FLAGS]).toBe(CLIPMAP_FLAGS.VALID);
    expect(f32[0]).toBe(0); // the record before is untouched
    scrollClipmap(s, [0, 0, 0], 128, true);
    writeClipmapRecord(f32, i32, at, s, 0.5, 128);
    expect(u32[at + CLIPMAP.FLAGS]).toBe(0);
  });

  it("tells whether a point is inside with a margin", () => {
    expect(insideBox([1, 1, 1], [0, 0, 0], [2, 2, 2], 0.5)).toBe(true);
    expect(insideBox([1.6, 1, 1], [0, 0, 0], [2, 2, 2], 0.5)).toBe(false);
  });
});

describe("the WGSL mirror", () => {
  it("has each function", () => {
    const wgsl = clipmapMathWgsl();
    for (const name of ["fieldToroidal", "fieldUnpackBrick", "fieldBrickTexelOrigin", "fieldClipmapUvw", "fieldInsideBox", "fieldClipmapAt"]) expect(wgsl).toContain(`fn ${name}(`);
  });
});
