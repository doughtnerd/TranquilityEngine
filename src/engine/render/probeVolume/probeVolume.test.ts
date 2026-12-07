// ADR 0687 §1: the renderer-neutral rules of light probe volumes — the grid, L1 SH projection and evaluation,
// validity and its fill, the GPU packing, the `.lpv` file and which volumes a view samples.
import { describe, expect, it } from "vitest";
import { probeGrid, probeIndex, probePosition, PROBE_VOLUME_MAX_PER_AXIS, PROBE_VOLUME_MAX_PROBES, sameGrid } from "./grid";
import { fromHalf } from "./halfFloat";
import { decodeProbeVolume, encodeProbeVolume } from "./lpvFile";
import { packProbeTexture, probeTextureSize } from "./pack";
import { chooseProbeVolumes, PROBE_VOLUMES_PER_VIEW, writeVolumeUniforms, type VolumeBox } from "./selection";
import { CUBE_FACES, evaluateL1, projectCubeToL1, SH_FLOATS } from "./sh";
import { fillInvalidProbes, probeValidity, VALIDITY_RAYS, VALIDITY_RAY_COUNT } from "./validity";

/** Six faces of `size²` RGBA pixels whose radiance is `radiance(dx, dy, dz)` for the pixel's direction. */
function cube(size: number, radiance: (x: number, y: number, z: number) => [number, number, number]): Float32Array[] {
  return CUBE_FACES.map(({ normal: c, x: ax, y: ay }) => {
    const face = new Float32Array(size * size * 4);
    for (let py = 0; py < size; py++)
      for (let px = 0; px < size; px++) {
        const u = -1 + (px + 0.5) * (2 / size), v = -1 + (py + 0.5) * (2 / size);
        const d = [0, 1, 2].map((k) => c[k]! + ax[k]! * u + ay[k]! * v);
        const l = Math.hypot(d[0]!, d[1]!, d[2]!);
        const [r, g, b] = radiance(d[0]! / l, d[1]! / l, d[2]! / l);
        face.set([r, g, b, 1], (py * size + px) * 4);
      }
    return face;
  });
}

describe("probe grid", () => {
  it("spaces probes at most `spacing` apart, corners included, 2 to 64 per axis", () => {
    const g = probeGrid([10, 5, 3], 2);
    expect(g.counts).toEqual([6, 4, 3]);
    expect(g.step[0]).toBeCloseTo(2);
    expect(g.step[1]).toBeCloseTo(5 / 3);
    expect(g.count).toBe(72);
    expect(probeGrid([0, 1, 1000], 2).counts).toEqual([2, 2, PROBE_VOLUME_MAX_PER_AXIS]);
    expect(probeGrid([10, 10, 10], 0).counts).toEqual([6, 6, 6]); // a bad spacing reads as 2
  });

  it("caps a volume at 32,768 probes", () => {
    const g = probeGrid([1000, 1000, 1000], 1);
    expect(g.count).toBeLessThanOrEqual(PROBE_VOLUME_MAX_PROBES);
    expect(g.counts).toEqual([32, 32, 32]);
  });

  it("indexes x fastest and places probe 0 at the box's minimum corner", () => {
    const g = probeGrid([4, 2, 2], 2);
    expect(probeIndex(g, 1, 0, 0)).toBe(1);
    expect(probeIndex(g, 0, 1, 0)).toBe(3);
    expect(probeIndex(g, 0, 0, 1)).toBe(6);
    expect(probePosition(g, [10, 0, 0], 0, [0, 0, 0])).toEqual([8, -1, -1]);
    expect(probePosition(g, [10, 0, 0], probeIndex(g, 2, 1, 1), [0, 0, 0])).toEqual([12, 1, 1]);
    expect(sameGrid(g, probeGrid([4, 2, 2], 2))).toBe(true);
    expect(sameGrid(g, probeGrid([4, 2, 3], 2))).toBe(false);
  });
});

describe("L1 spherical harmonics", () => {
  it("projects a constant-colour cube to L0 = the colour and no L1", () => {
    const out = new Float32Array(SH_FLOATS);
    projectCubeToL1(cube(16, () => [0.25, 0.5, 1]), 16, out);
    expect(out[0]).toBeCloseTo(0.25, 4);
    expect(out[4]).toBeCloseTo(0.5, 4);
    expect(out[8]).toBeCloseTo(1, 4);
    for (const i of [1, 2, 3, 5, 6, 7, 9, 10, 11]) expect(Math.abs(out[i]!)).toBeLessThan(1e-4);
    // Every normal sees the same light.
    const rgb: [number, number, number] = [0, 0, 0];
    expect(evaluateL1(out, 0, 0, 0, -1, rgb)[2]).toBeCloseTo(1, 4);
  });

  it("points L1 at a light from one side, and a white surface facing it gets the cosine-weighted irradiance", () => {
    for (const axis of [0, 1, 2]) {
      for (const sign of [1, -1]) {
        const out = new Float32Array(SH_FLOATS);
        // Radiance 1 from the hemisphere around +axis·sign, nothing from the rest.
        projectCubeToL1(cube(16, (x, y, z) => ([x, y, z][axis]! * sign > 0 ? [1, 1, 1] : [0, 0, 0])), 16, out);
        const l1 = [out[1]!, out[2]!, out[3]!];
        expect(l1[axis]! * sign).toBeGreaterThan(0);
        for (const other of [0, 1, 2].filter((a) => a !== axis)) expect(Math.abs(l1[other]!)).toBeLessThan(1e-3);
        // Exact for a hemisphere of radiance 1: L0 = 1/2, and the L1 part facing it = (2/3)·(3/4)·(1/2)·... = 1/2.
        expect(out[0]).toBeCloseTo(0.5, 2);
        expect(Math.abs(l1[axis]!)).toBeCloseTo(0.5, 2);
        const n = [0, 0, 0];
        n[axis] = sign;
        const facing = evaluateL1(out, 0, n[0]!, n[1]!, n[2]!, [0, 0, 0])[0];
        const away = evaluateL1(out, 0, -n[0]!, -n[1]!, -n[2]!, [0, 0, 0])[0];
        expect(facing).toBeCloseTo(1, 2); // a surface facing a uniform hemisphere: E/π = 1
        expect(away).toBeCloseTo(0, 2);
      }
    }
  });

  it("ignores NaN and negative pixels", () => {
    const faces = cube(4, () => [1, 1, 1]);
    faces[0]![0] = NaN;
    faces[1]![1] = -5;
    const out = new Float32Array(SH_FLOATS);
    projectCubeToL1(faces, 4, out);
    expect(Number.isFinite(out[0])).toBe(true);
    expect(out[4]).toBeLessThanOrEqual(1);
  });
});

describe("probe validity", () => {
  it("is the share of rays that didn't hit a back face", () => {
    expect(probeValidity(() => "none")).toBe(1);
    expect(probeValidity(() => "front")).toBe(1);
    expect(probeValidity(() => "back")).toBe(0);
    // Back faces everywhere below: a probe half inside a floor.
    expect(probeValidity((_x, y) => (y < 0 ? "back" : "none"))).toBe(0.5);
    for (let i = 0; i < VALIDITY_RAY_COUNT; i++) expect(Math.hypot(VALIDITY_RAYS[i * 3]!, VALIDITY_RAYS[i * 3 + 1]!, VALIDITY_RAYS[i * 3 + 2]!)).toBeCloseTo(1, 5);
  });

  it("fills invalid probes with their valid neighbours' average, a thick wall from its faces inwards", () => {
    const g = probeGrid([8, 2, 2], 2); // 5 × 2 × 2
    const coeffs = new Float32Array(g.count * SH_FLOATS);
    const validity = new Float32Array(g.count).fill(1);
    for (let p = 0; p < g.count; p++) coeffs[p * SH_FLOATS] = p % 5 === 0 ? 1 : p % 5 === 4 ? 3 : 0;
    // Columns 1–3 are inside a wall.
    for (let p = 0; p < g.count; p++) if (p % 5 >= 1 && p % 5 <= 3) validity[p] = 0.25;
    expect(fillInvalidProbes(g, coeffs, validity)).toBe(12);
    const at = (i: number) => coeffs[probeIndex(g, i, 0, 0) * SH_FLOATS]!;
    expect(at(1)).toBeCloseTo(1); // from column 0
    expect(at(3)).toBeCloseTo(3); // from column 4
    expect(at(2)).toBeCloseTo(2); // the next round: columns 1 and 3
    expect(validity[1]).toBe(0.25); // untouched
  });

  it("leaves probes nothing valid reaches", () => {
    const g = probeGrid([2, 2, 2], 2);
    const coeffs = new Float32Array(g.count * SH_FLOATS).fill(7);
    expect(fillInvalidProbes(g, coeffs, new Float32Array(g.count))).toBe(0);
    expect(coeffs[0]).toBe(7);
  });
});

describe("GPU packing", () => {
  it("puts each channel's four coefficients in its own slab along x", () => {
    const g = probeGrid([2, 2, 2], 2);
    const coeffs = new Float32Array(g.count * SH_FLOATS);
    const p = probeIndex(g, 1, 1, 0);
    coeffs.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], p * SH_FLOATS);
    const [w, h, d] = probeTextureSize(g);
    expect([w, h, d]).toEqual([6, 2, 2]);
    const data = packProbeTexture(g, coeffs);
    expect(data.length).toBe(w * h * d * 4);
    const texel = (x: number, y: number, z: number) => Array.from(data.subarray((x + w * (y + h * z)) * 4, (x + w * (y + h * z)) * 4 + 4), fromHalf);
    expect(texel(1, 1, 0)).toEqual([1, 2, 3, 4]); // red slab
    expect(texel(3, 1, 0)).toEqual([5, 6, 7, 8]); // green
    expect(texel(5, 1, 0)).toEqual([9, 10, 11, 12]); // blue
    expect(texel(0, 0, 0)).toEqual([0, 0, 0, 0]);
  });
});

describe("the .lpv file", () => {
  it("round-trips a bake to half-float precision", () => {
    const g = probeGrid([6, 2, 4], 2);
    const coeffs = new Float32Array(g.count * SH_FLOATS).map((_, i) => Math.sin(i) * 3);
    const validity = new Float32Array(g.count).map((_, i) => (i % 3) / 2);
    const bytes = encodeProbeVolume({ grid: g, coeffs, validity, bounces: 2 });
    expect(bytes.length).toBe(32 + g.count * 26);
    const back = decodeProbeVolume(bytes);
    expect(back.grid.counts).toEqual(g.counts);
    expect(back.grid.size).toEqual([6, 2, 4]);
    expect(back.bounces).toBe(2);
    for (let i = 0; i < coeffs.length; i++) expect(back.coeffs[i]).toBeCloseTo(coeffs[i]!, 2);
    for (let i = 0; i < validity.length; i++) expect(back.validity[i]).toBeCloseTo(validity[i]!, 3);
  });

  it("refuses what isn't a whole file of this format", () => {
    const g = probeGrid([2, 2, 2], 2);
    const bytes = encodeProbeVolume({ grid: g, coeffs: new Float32Array(g.count * SH_FLOATS), validity: new Float32Array(g.count), bounces: 1 });
    expect(() => decodeProbeVolume(bytes.subarray(0, 20))).toThrow(/too short/);
    expect(() => decodeProbeVolume(bytes.subarray(0, bytes.length - 2))).toThrow(/bytes for 8 probes/);
    const wrong = bytes.slice();
    wrong[0] = 0;
    expect(() => decodeProbeVolume(wrong)).toThrow(/magic/);
    expect(() => encodeProbeVolume({ grid: g, coeffs: new Float32Array(3), validity: new Float32Array(g.count), bounces: 1 })).toThrow(/match/);
  });
});

describe("which volumes a view samples", () => {
  const box = (x: number, s: number): VolumeBox => ({ center: [x, 0, 0], size: [s, s, s] });

  it("takes the nearest four, smallest first so the smaller wins where they overlap", () => {
    const boxes = [box(0, 20), box(0, 4), box(100, 2), box(50, 2), box(30, 2), box(10, 2)];
    const out: number[] = [];
    chooseProbeVolumes([0, 0, 0], boxes, out);
    expect(out).toHaveLength(PROBE_VOLUMES_PER_VIEW);
    expect(out.slice().sort()).toEqual([0, 1, 4, 5]);
    expect(out.slice(0, 2).sort()).toEqual([4, 5]); // the 2 m boxes first
    expect(out.slice(2)).toEqual([1, 0]);
  });

  it("keeps every volume when there are four or fewer", () => {
    expect(chooseProbeVolumes([0, 0, 0], [box(0, 10), box(0, 5)], [9, 9, 9])).toEqual([1, 0]);
  });

  it("writes a volume's corner, size, counts and settings as three vec4s", () => {
    const out = new Float32Array(24);
    writeVolumeUniforms(out, 1, { center: [1, 2, 3], size: [4, 6, 8] }, [3, 4, 5], 1, 0.6, 1);
    expect(Array.from(out.subarray(12))).toEqual([-1, -1, -1, 1, 4, 6, 8, Math.fround(0.6), 3, 4, 5, 1]);
  });
});
