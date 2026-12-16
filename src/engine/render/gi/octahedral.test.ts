// ADR 0784 §5: the octahedral probe map (round trips, texel centres, the border rule, solid angles) and its L1 SH
// projection, checked against probeVolume/sh.ts's cube projection and evaluation.
import { describe, expect, it } from "vitest";
import { CUBE_FACES, evaluateL1, projectCubeToL1, SH_FLOATS } from "../probeVolume/sh";
import { PROBE_OCT_SIZE } from "./layout";
import { octahedralWgsl, octBorderSource, octDecode, octDirectionTexel, octEncode, octTexelDirection, octTexelSolidAngle, projectOctToL1 } from "./octahedral";

/** Unit directions spread over the sphere, poles and axes included. */
function directions(): [number, number, number][] {
  const out: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (let k = 0; k < 200; k++) {
    const y = 1 - (2 * (k + 0.5)) / 200, r = Math.sqrt(1 - y * y), phi = k * 2.399963;
    out.push([r * Math.cos(phi), y, r * Math.sin(phi)]);
  }
  return out;
}

describe("the octahedral map", () => {
  it("round-trips every direction", () => {
    const e: [number, number] = [0, 0], d: [number, number, number] = [0, 0, 0];
    for (const [x, y, z] of directions()) {
      octEncode(x, y, z, e);
      expect(Math.abs(e[0])).toBeLessThanOrEqual(1);
      expect(Math.abs(e[1])).toBeLessThanOrEqual(1);
      octDecode(e[0], e[1], d);
      expect(d[0]).toBeCloseTo(x, 6);
      expect(d[1]).toBeCloseTo(y, 6);
      expect(d[2]).toBeCloseTo(z, 6);
    }
  });

  it("finds each texel from the direction at its centre", () => {
    const d: [number, number, number] = [0, 0, 0], t: [number, number] = [0, 0];
    for (let j = 0; j < PROBE_OCT_SIZE; j++) {
      for (let i = 0; i < PROBE_OCT_SIZE; i++) {
        octTexelDirection(i, j, PROBE_OCT_SIZE, d);
        expect(octDirectionTexel(d[0], d[1], d[2], PROBE_OCT_SIZE, t)).toEqual([i, j]);
      }
    }
  });

  it("borders each edge with its mirror across the fold, and corners with the opposite corner", () => {
    const n = PROBE_OCT_SIZE, s: [number, number] = [0, 0];
    const fold = (u: number, v: number): [number, number] => {
      if (u > 1) [u, v] = [2 - u, -v];
      else if (u < -1) [u, v] = [-2 - u, -v];
      if (v > 1) [u, v] = [-u, 2 - v];
      else if (v < -1) [u, v] = [-u, -2 - v];
      return [u, v];
    };
    for (let j = 0; j < n + 2; j++) {
      for (let i = 0; i < n + 2; i++) {
        octBorderSource(i, j, n, s);
        expect(s[0]).toBeGreaterThanOrEqual(1);
        expect(s[0]).toBeLessThanOrEqual(n);
        expect(s[1]).toBeGreaterThanOrEqual(1);
        expect(s[1]).toBeLessThanOrEqual(n);
        // The border texel's centre, folded back into the map, is its source texel's centre.
        const [u, v] = fold(((i - 1 + 0.5) / n) * 2 - 1, ((j - 1 + 0.5) / n) * 2 - 1);
        expect(u).toBeCloseTo(((s[0] - 1 + 0.5) / n) * 2 - 1, 9);
        expect(v).toBeCloseTo(((s[1] - 1 + 0.5) / n) * 2 - 1, 9);
      }
    }
  });

  it("has solid angles summing to 4π, equal under the map's symmetries", () => {
    const n = PROBE_OCT_SIZE;
    let total = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) total += octTexelSolidAngle(i, j, n);
    expect(total).toBeCloseTo(4 * Math.PI, 5);
    expect(octTexelSolidAngle(0, 0, n)).toBeCloseTo(octTexelSolidAngle(n - 1, n - 1, n), 6);
    expect(octTexelSolidAngle(2, 5, n)).toBeCloseTo(octTexelSolidAngle(5, 2, n), 6);
  });
});

describe("the L1 projection", () => {
  /** An octahedral map of `n` sampling `f`. */
  const octMap = (n: number, f: (d: readonly number[]) => [number, number, number]) => {
    const out = new Float32Array(n * n * 3), d: [number, number, number] = [0, 0, 0];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out.set(f(octTexelDirection(i, j, n, d)), (j * n + i) * 3);
    return out;
  };
  /** A cube capture of `size` sampling `f`, in sh.ts's face order and orientation. */
  const cube = (size: number, f: (d: readonly number[]) => [number, number, number]) =>
    CUBE_FACES.map(({ normal: c, x, y }) => {
      const face = new Float32Array(size * size * 4);
      for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
          const u = -1 + (px + 0.5) * (2 / size), v = -1 + (py + 0.5) * (2 / size);
          const d = [0, 1, 2].map((k) => c[k]! + x[k]! * u + y[k]! * v);
          const len = Math.hypot(d[0]!, d[1]!, d[2]!);
          face.set(f(d.map((q) => q / len)), (py * size + px) * 4);
        }
      }
      return face;
    });

  it("gives c0 = L and no band 1 for a constant sky, as sh.ts", () => {
    const out = new Float32Array(SH_FLOATS);
    projectOctToL1(octMap(PROBE_OCT_SIZE, () => [2, 0.5, 1]), PROBE_OCT_SIZE, out);
    expect(Array.from(out).map((v) => Math.round(v * 1e5) / 1e5)).toEqual([2, 0, 0, 0, 0.5, 0, 0, 0, 1, 0, 0, 0]);
  });

  it("agrees with the cube projection on a directional light", () => {
    const light = (d: readonly number[]): [number, number, number] => {
      const c = Math.max(0, d[0]! * 0.3 + d[1]! * 0.8 + d[2]! * -0.52);
      return [c, 0.5 * c, 0.1 + c];
    };
    const fromOct = new Float32Array(SH_FLOATS), fromCube = new Float32Array(SH_FLOATS);
    projectOctToL1(octMap(32, light), 32, fromOct);
    projectCubeToL1(cube(32, light), 32, fromCube);
    for (let k = 0; k < SH_FLOATS; k++) expect(fromOct[k]).toBeCloseTo(fromCube[k]!, 2);
    // And at 8 × 8, what the probes use, evaluated over the sphere, within a few percent.
    const coarse = new Float32Array(SH_FLOATS);
    projectOctToL1(octMap(PROBE_OCT_SIZE, light), PROBE_OCT_SIZE, coarse);
    const a: [number, number, number] = [0, 0, 0], b: [number, number, number] = [0, 0, 0];
    for (const [x, y, z] of directions()) {
      evaluateL1(coarse, 0, x, y, z, a);
      evaluateL1(fromCube, 0, x, y, z, b);
      for (let c = 0; c < 3; c++) expect(Math.abs(a[c]! - b[c]!)).toBeLessThan(0.03);
    }
  });

  it("writes at an offset with any stride, ignoring negative and NaN radiance", () => {
    const n = 4, map = new Float32Array(n * n * 4).fill(1);
    map[0] = -5;
    map[4] = Number.NaN;
    const out = new Float32Array(SH_FLOATS + 3);
    projectOctToL1(map, n, out, 3, 4);
    expect(out[0]).toBe(0);
    expect(out[3]).toBeLessThan(1);
    expect(out[3 + 4]).toBeCloseTo(1, 5);
  });
});

describe("the WGSL mirror", () => {
  it("has each function", () => {
    const wgsl = octahedralWgsl();
    for (const name of ["giOctEncode", "giOctDecode", "giOctTexelDirection", "giOctDirectionTexel", "giOctBorderSource", "giShL1Evaluate"]) expect(wgsl).toContain(`fn ${name}(`);
  });
});
