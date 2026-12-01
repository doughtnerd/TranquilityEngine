// The baked depth map (ADR 0663 §2): depth, shore distance and wall impact points from a ground query; the
// .waterdepth file; the solid mask in world space.
import { describe, expect, it } from "vitest";
import {
  DEEP_WATER_DEPTH,
  FAR_FROM_SHORE,
  buildWaterDepthMap,
  decodeWaterDepthMap,
  depthMapSolidMask,
  encodeWaterDepthMap,
  sampleDepthMap,
  setSurfaceDepthMap,
  surfaceDepthMap,
  type WaterDepthMap,
} from "./depthMap";

const SIZE = 64, RES = 128, H = SIZE / RES;
const centre = (i: number) => -SIZE / 2 + (i + 0.5) * H;

/** A beach rising toward +x at 1 in 2: dry beyond x = 10. */
const beach = () => buildWaterDepthMap({ size: SIZE, resolution: RES, groundAt: (x) => (x - 10) * 0.5, hash: "beach" });
/** A vertical rock wall at x = 5, 3 m above the water, in 4 m of water. */
const wall = () => buildWaterDepthMap({ size: SIZE, resolution: RES, groundAt: (x) => (x > 5 ? 3 : -4), hash: "wall" });

describe("buildWaterDepthMap", () => {
  it("stores the depth from rest level to the ground at texel centres (negative in land), and deep water where there's no ground", () => {
    const map = beach();
    expect(map.depth).toHaveLength(RES * RES);
    for (const [i, j] of [[0, 0], [40, 7], [100, 90], [127, 127]]) {
      expect(map.depth[j * RES + i]).toBeCloseTo(-(centre(i) - 10) * 0.5, 2);
    }
    const open = buildWaterDepthMap({ size: 10, resolution: 4, groundAt: () => null, hash: "" });
    expect([...open.depth].every((d) => d === DEEP_WATER_DEPTH)).toBe(true);
    expect([...open.shore].every((s) => s === FAR_FROM_SHORE)).toBe(true);
    expect(open.impactPoints).toEqual([]);
  });

  it("gives the signed distance to a straight shore line, positive in water, accurately across the map", () => {
    const map = beach();
    let worst = 0;
    for (let j = 0; j < RES; j += 3) {
      for (let i = 0; i < RES; i++) {
        const want = 10 - centre(i);
        worst = Math.max(worst, Math.abs(map.shore[j * RES + i] - want) - Math.abs(want) / 1024); // half-float rounding
      }
    }
    expect(worst).toBeLessThan(0.01);
  });

  it("gives the distance to a round island's shore within a fraction of a texel", () => {
    // A cone: ground 4 m up at the centre, sloping 1 in 2 down, so the shore is the circle r = 8.
    const map = buildWaterDepthMap({ size: SIZE, resolution: RES, groundAt: (x, z) => 4 - 0.5 * Math.hypot(x, z), hash: "isle" });
    let worst = 0;
    for (let j = 0; j < RES; j += 2) {
      for (let i = 0; i < RES; i += 2) {
        const want = Math.hypot(centre(i), centre(j)) - 8;
        worst = Math.max(worst, Math.abs(map.shore[j * RES + i] - want) - Math.abs(want) / 1024);
      }
    }
    expect(worst).toBeLessThan(0.2 * H);
    expect(map.impactPoints).toEqual([]); // a beach all round
  });

  it("puts impact points about every metre along a wall, on the water line, facing out into the water — and none on a beach", () => {
    expect(beach().impactPoints).toEqual([]);
    const pts = wall().impactPoints;
    expect(pts.length).toBeGreaterThanOrEqual(SIZE / 1.5);
    expect(pts.length).toBeLessThanOrEqual(SIZE / 0.9);
    for (const p of pts) {
      expect(Math.abs(p.x - 5)).toBeLessThan(H);
      expect(p.nx).toBeCloseTo(-1, 6);
      expect(p.nz).toBeCloseTo(0, 6);
    }
    const zs = pts.map((p) => p.z).sort((a, b) => a - b);
    for (let i = 1; i < zs.length; i++) {
      expect(zs[i] - zs[i - 1]).toBeGreaterThanOrEqual(1);
      expect(zs[i] - zs[i - 1]).toBeLessThan(1.6);
    }
  });

  it("rings a cliff-sided island with impact points whose normals point away from it", () => {
    const map = buildWaterDepthMap({ size: SIZE, resolution: RES, groundAt: (x, z) => (Math.hypot(x, z) < 8 ? 2 : -6), hash: "rock" });
    const pts = map.impactPoints;
    expect(pts.length).toBeGreaterThan((2 * Math.PI * 8) / 1.6);
    for (const p of pts) {
      const r = Math.hypot(p.x, p.z);
      expect(Math.abs(r - 8)).toBeLessThan(H);
      expect((p.nx * p.x + p.nz * p.z) / r).toBeGreaterThan(0.9);
      expect(Math.hypot(p.nx, p.nz)).toBeCloseTo(1, 5);
    }
    // Inside the rock the shore distance is negative.
    expect(sampleDepthMap(map, 0, 0).shore).toBeLessThan(-7);
  });

  it("rejects a resolution or size it can't use", () => {
    expect(() => buildWaterDepthMap({ size: 10, resolution: 0, groundAt: () => 0, hash: "" })).toThrow(/resolution/);
    expect(() => buildWaterDepthMap({ size: -1, resolution: 8, groundAt: () => 0, hash: "" })).toThrow(/size/);
  });
});

describe("sampleDepthMap", () => {
  it("reads depth and shore distance bilinearly, with the shore distance's gradient pointing out to sea", () => {
    const map = beach();
    const s = sampleDepthMap(map, 3.3, -7.1);
    expect(s.depth).toBeCloseTo((10 - 3.3) * 0.5, 2);
    expect(s.shore).toBeCloseTo(10 - 3.3, 2);
    expect(s.gx).toBeCloseTo(-1, 2);
    expect(s.gz).toBeCloseTo(0, 3);
  });

  it("is deep water, far from shore, outside the map", () => {
    const s = sampleDepthMap(beach(), SIZE, 0);
    expect(s).toEqual({ depth: DEEP_WATER_DEPTH, shore: FAR_FROM_SHORE, gx: 0, gz: 0 });
  });
});

describe("the .waterdepth file", () => {
  it("round-trips a map exactly", () => {
    for (const map of [wall(), beach(), buildWaterDepthMap({ size: 3, resolution: 1, groundAt: () => 1, hash: "één ✓" })]) {
      const bytes = encodeWaterDepthMap(map);
      expect(bytes.length).toBeLessThan(28 + 64 + map.impactPoints.length * 16 + map.resolution ** 2 * 4 + 1);
      const back = decodeWaterDepthMap(bytes);
      expect(back).toEqual(map);
    }
  });

  it("reads from a view into a larger buffer", () => {
    const bytes = encodeWaterDepthMap(wall());
    const big = new Uint8Array(bytes.length + 10);
    big.set(bytes, 5);
    expect(decodeWaterDepthMap(big.subarray(5, 5 + bytes.length))).toEqual(wall());
  });

  it("refuses truncated, padded, garbage or foreign bytes with a clear error", () => {
    const good = encodeWaterDepthMap(wall());
    const bad = (bytes: Uint8Array) => expect(() => decodeWaterDepthMap(bytes)).toThrow(/water depth map/);
    bad(new Uint8Array(0));
    bad(good.slice(0, good.length - 1));
    bad(good.slice(0, 20));
    const longer = new Uint8Array(good.length + 4);
    longer.set(good);
    bad(longer);
    const wrongMagic = good.slice();
    wrongMagic[0] = 0x50;
    bad(wrongMagic);
    const wrongVersion = good.slice();
    wrongVersion[4] = 9;
    bad(wrongVersion);
    const hugeCount = good.slice();
    new DataView(hugeCount.buffer).setUint32(12, 0xffffffff, true);
    bad(hugeCount);
    let s = 1;
    const noise = new Uint8Array(4096).map(() => ((s = (s * 1103515245 + 12345) >>> 0) >>> 24));
    bad(noise);
    noise.set([0x4d, 0x57, 0x44, 0x4d, 1, 0], 0);
    bad(noise);
  });
});

describe("depthMapSolidMask", () => {
  it("answers in world XZ through the surface's (turned, moved) transform", () => {
    const map = wall(); // solid where local x > 5
    // A surface at (100, 0, 50), turned 90° about Y: local +x is world −z (column-major, as World stores it).
    const c = Math.cos(Math.PI / 2), s = Math.sin(Math.PI / 2);
    const m = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 100, 0, 50, 1];
    const mask = depthMapSolidMask(map, [0, 0, 0, ...m], 3);
    expect(mask.solidAt(100, 50 - 10)).toBe(true); // local x = 10
    expect(mask.solidAt(100, 50 + 10)).toBe(false); // local x = −10
    expect(mask.solidAt(100 + 10, 50 - 10)).toBe(true); // local (10, 10)
    expect(mask.solidAt(100, 50 - 100)).toBe(false); // outside the map: open water
  });
});

describe("a surface's loaded depth map", () => {
  it("is set, read and cleared per surface", () => {
    const a = {}, b = {};
    const map: WaterDepthMap = beach();
    expect(surfaceDepthMap(a)).toBeNull();
    setSurfaceDepthMap(a, map);
    expect(surfaceDepthMap(a)).toBe(map);
    expect(surfaceDepthMap(b)).toBeNull();
    setSurfaceDepthMap(a, null);
    expect(surfaceDepthMap(a)).toBeNull();
  });
});
