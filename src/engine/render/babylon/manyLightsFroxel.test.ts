import { describe, expect, it } from "vitest";
import { sliceDepth } from "../volumetricGrid";
import { MANY_LIGHTS_FROXEL, MANY_LIGHTS_FROXELS } from "./manyLightsFroxel";

// A 2 × 1 froxel volume of 4 slices in a 2 × 2 atlas (4 × 2 texels), over a fog grid of 8 slices from 1 m to 41 m; each
// slice's alpha is its index / 4, so the ratio says which slices a point read and how it blended them.
const Z = 8, START = 1, END = 41;
const shape = [2, 1, 4, 2], atlas = [4, 2, 0, 0];
const slice = (uv: number[]): number => Math.floor(uv[1]! * 2) * 2 + Math.floor(uv[0]! * 2);
const view = { r0: [1, 0, 0, 0], r1: [0, 1, 0, 0], r2: [0, 0, 1, 0] };
const proj = [1, 1, 0, 0], proj2 = [0, 0, 1, 0]; // w = z, x / z
const info = [Z, START, END, 0];
const run = MANY_LIGHTS_FROXEL.js({ textures: { [MANY_LIGHTS_FROXELS]: (uv) => [0, 0, 0, slice(uv) / 4] } });
const ratio = (p: number[]): number => run.fn("mycoManyFroxelRatio")(p, view.r0, view.r1, view.r2, proj, proj2, info, shape, atlas) as number;

describe("the many-lights froxel ratio for blended draws (ADR 0783 §7, T29)", () => {
  it("finds a world point's froxel by the fog's projection and slice distribution", () => {
    const z = sliceDepth(3, Z, START, END);
    const f = run.fn("mycoManyFroxelPoint")([0.5 * z, -0.25 * z, z], view.r0, view.r1, view.r2, proj, proj2, info) as number[];
    expect(f[0]).toBeCloseTo(0.75);
    expect(f[1]).toBeCloseTo(0.375);
    expect(f[2]).toBeCloseTo(3);
  });

  it("reads the volume's alpha at the slice's centre, and blends between the two nearest slices", () => {
    // Fog slice 3 is the volume's slice 1's centre (4 volume slices over 8 fog slices: k = w / 2 - 0.5).
    expect(ratio([0, 0, sliceDepth(3, Z, START, END)])).toBeCloseTo(0.25);
    // Halfway between the volume's slices 1 and 2.
    expect(ratio([0, 0, sliceDepth(4, Z, START, END)])).toBeCloseTo(0.375);
    // Before the first slice's centre and past the last: clamped to them.
    expect(ratio([0, 0, START])).toBeCloseTo(0);
    expect(ratio([0, 0, END * 4])).toBeCloseTo(0.75);
  });
});
