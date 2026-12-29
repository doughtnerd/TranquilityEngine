// The texels of a terrain's maps as the core's terrain kind reads them (task D17a): the height map's heights and
// normals, and a layer's texels in the two layer arrays.
import { describe, expect, it } from "vitest";
import { albedoLayer, encodeHeightMap, normalLayer } from "./terrainMaps";

/** What the kind's `terrain_normal` makes of a texel's blue and alpha (`terrain_records.wgsl`). */
function decodeNormal(texels: Uint8Array, at: number): [number, number, number] {
  const x = (texels[at * 4 + 2]! - 128) / 127, z = (texels[at * 4 + 3]! - 128) / 127;
  return [x, Math.sqrt(Math.max(0, 1 - x * x - z * z)), z];
}

/** What the kind's vertex code makes of a texel's red and green, in metres. */
const decodeHeight = (texels: Uint8Array, at: number, range: number): number => ((texels[at * 4]! * 256 + texels[at * 4 + 1]!) / 65535) * range;

describe("a terrain's height map (task D17a)", () => {
  it("holds each sample's 16 bits in red and green, row z after row z - 1", () => {
    const n = 5, heights = new Uint16Array(n * n);
    for (let i = 0; i < n * n; i++) heights[i] = (i * 2621 + 257) & 0xffff;
    const out = new Uint8Array(n * n * 4);
    expect(encodeHeightMap(n, heights, 8, 8, 10, out)).toEqual([0, 4]);
    for (let i = 0; i < n * n; i++) {
      expect(out[i * 4]! * 256 + out[i * 4 + 1]!).toBe(heights[i]);
      expect(decodeHeight(out, i, 10)).toBeCloseTo((heights[i]! / 65535) * 10, 9);
    }
  });

  it("holds a flat terrain's normal as exactly up", () => {
    const n = 3, out = new Uint8Array(n * n * 4);
    encodeHeightMap(n, new Uint16Array(n * n).fill(1234), 4, 4, 100, out);
    for (let i = 0; i < n * n; i++) expect(decodeNormal(out, i)).toEqual([0, 1, 0]);
  });

  it("holds the normal of a slope in metres: the heights' range and the samples' spacing count, each axis its own", () => {
    // A plane rising 1 m a metre along x (45°) and falling 0.5 m a metre along z, on samples 2 m apart in x, 4 m in z.
    const n = 5, sizeX = 8, sizeZ = 16, range = 40, out = new Uint8Array(n * n * 4);
    const heights = new Uint16Array(n * n);
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) heights[z * n + x] = Math.round(((10 + x * 2 - z * 2) / range) * 65535);
    encodeHeightMap(n, heights, sizeX, sizeZ, range, out);
    const l = Math.hypot(1, 1, 0.5), want = [-1 / l, 1 / l, 0.5 / l];
    // inside and on every edge (one-sided differences there): a plane's normal is one
    for (let i = 0; i < n * n; i++) {
      const got = decodeNormal(out, i);
      for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k]!, 2);
    }
    // the same heights over half the range are half as steep
    const half = new Uint8Array(n * n * 4);
    encodeHeightMap(n, heights, sizeX, sizeZ, range / 2, half);
    const l2 = Math.hypot(0.5, 1, 0.25);
    expect(decodeNormal(half, 12)[0]).toBeCloseTo(-0.5 / l2, 2);
    expect(decodeNormal(half, 12)[2]).toBeCloseTo(0.25 / l2, 2);
  });

  it("writes the changed rows and the rows beside them, whose normals changed with them, and no other", () => {
    const n = 9, heights = new Uint16Array(n * n).fill(1000), out = new Uint8Array(n * n * 4);
    encodeHeightMap(n, heights, 8, 8, 10, out);
    const before = out.slice();
    for (let x = 0; x < n; x++) heights[4 * n + x] = 30000; // a ridge along row 4
    expect(encodeHeightMap(n, heights, 8, 8, 10, out, 4, 4)).toEqual([3, 5]);
    const row = (texels: Uint8Array, z: number): number[] => Array.from(texels.subarray(z * n * 4, (z + 1) * n * 4));
    for (const z of [0, 1, 2, 6, 7, 8]) expect(row(out, z), `row ${z}`).toEqual(row(before, z));
    // the ridge's own row is level along z (central difference); the rows beside it lean away from it
    expect(decodeNormal(out, 4 * n + 4)[2]).toBe(0);
    expect(decodeNormal(out, 3 * n + 4)[2]).toBeLessThan(-0.5);
    expect(decodeNormal(out, 5 * n + 4)[2]).toBeGreaterThan(0.5);
    // and the whole map encoded anew is the same bytes
    const whole = new Uint8Array(n * n * 4);
    encodeHeightMap(n, heights, 8, 8, 10, whole);
    expect(Array.from(out)).toEqual(Array.from(whole));
    // the terrain's first and last rows have no row beyond them
    expect(encodeHeightMap(n, heights, 8, 8, 10, out, 0, 0)).toEqual([0, 1]);
    expect(encodeHeightMap(n, heights, 8, 8, 10, out, 8, 8)).toEqual([7, 8]);
  });
});

describe("a terrain layer's texels in the layer arrays (task D17a)", () => {
  const colour = Uint8Array.of(10, 20, 30, 40, 50, 60, 70, 80), mask = Uint8Array.of(200, 1, 2, 3, 100, 4, 5, 6);

  it("puts the colour image's rgb with the mask's red in alpha", () => {
    const out = new Uint8Array(8);
    albedoLayer(2, colour, mask, out);
    expect(Array.from(out)).toEqual([10, 20, 30, 200, 50, 60, 70, 100]);
  });

  it("is white where the layer has no colour image and half height where it has no mask", () => {
    const out = new Uint8Array(8);
    albedoLayer(2, null, mask, out);
    expect(Array.from(out)).toEqual([255, 255, 255, 200, 255, 255, 255, 100]);
    albedoLayer(2, colour, null, out);
    expect(Array.from(out)).toEqual([10, 20, 30, 128, 50, 60, 70, 128]);
  });

  it("is the normal map's texels, or flat where the layer has none", () => {
    const out = new Uint8Array(8);
    normalLayer(2, colour, out);
    expect(Array.from(out)).toEqual([10, 20, 30, 255, 50, 60, 70, 255]);
    normalLayer(2, null, out);
    expect(Array.from(out)).toEqual([128, 128, 255, 255, 128, 128, 255, 255]);
  });
});
