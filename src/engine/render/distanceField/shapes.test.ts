// ADR 0784 §1: the analytic shapes and the heightmap distance (the JavaScript mirror of the WGSL library), checked
// against the built-in meshes' own vertices and against brute-force distances.
import { describe, expect, it } from "vitest";
import { builtinMeshData } from "../../scene/builtinMeshes";
import { INSTANCE_SOURCE } from "./layout";
import { fieldShapesWgsl, heightfieldDistance, sampleHeightmap, sdBox, sdCapsule, sdCylinder, sdPlaneSheet, sdQuadSheet, sdShape, sdSphere, type LocalPoint } from "./shapes";

const vertices = (name: Parameters<typeof builtinMeshData>[0]): LocalPoint[] => {
  const p = builtinMeshData(name).positions;
  return Array.from({ length: p.length / 3 }, (_, i) => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!] as const);
};

describe("the analytic shapes match the built-in meshes", () => {
  it.each([
    ["cube", sdBox],
    ["sphere", sdSphere],
    ["capsule", sdCapsule],
    ["cylinder", sdCylinder],
  ] as const)("every %s vertex lies on its surface", (name, sd) => {
    for (const v of vertices(name)) expect(Math.abs(sd(v))).toBeLessThan(1e-5);
  });

  it("every plane and quad vertex lies on the sheet's mid-surface", () => {
    for (const v of vertices("plane")) expect(sdPlaneSheet(v, 0)).toBeLessThan(1e-5);
    for (const v of vertices("quad")) expect(sdQuadSheet(v, 0)).toBeLessThan(1e-5);
  });
});

describe("the analytic distances", () => {
  it("are signed and exact for the solids", () => {
    expect(sdBox([0, 0, 0])).toBeCloseTo(-0.5);
    expect(sdBox([1, 0, 0])).toBeCloseTo(0.5);
    expect(sdBox([1, 1, 0])).toBeCloseTo(Math.SQRT1_2);
    expect(sdSphere([0, 2, 0])).toBeCloseTo(1.5);
    expect(sdCapsule([0, 0, 0])).toBeCloseTo(-0.5);
    expect(sdCapsule([0, 2, 0])).toBeCloseTo(1); // above the top cap: 2 − 0.5 − 0.5
    expect(sdCapsule([2, 0.3, 0])).toBeCloseTo(1.5);
    expect(sdCylinder([0, 0, 0])).toBeCloseTo(-0.5);
    expect(sdCylinder([0, 3, 0])).toBeCloseTo(2);
    expect(sdCylinder([1.5, 2, 0])).toBeCloseTo(Math.SQRT2); // past the rim: (1, 1) away
    expect(sdCylinder([0, 0.9, 0])).toBeCloseTo(-0.1); // nearer the cap than the side
  });

  it("make the plane and quad sheets with no inside", () => {
    expect(sdPlaneSheet([0, -1, 0], 0.05)).toBeCloseTo(0.95);
    expect(sdPlaneSheet([0, 1, 0], 0.05)).toBeCloseTo(0.95);
    expect(sdPlaneSheet([6, 0, 0], 0)).toBeCloseTo(1);
    expect(sdQuadSheet([0, 0, -0.25], 0)).toBeCloseTo(0.25);
    expect(sdQuadSheet([0, 1.5, 0], 0.1)).toBeCloseTo(0.9);
  });

  it("are never longer than the true distance, so tracing them is safe (sampled against the boundary)", () => {
    // The nearest distance to a dense sample of the surface bounds the field's magnitude from above, to the sample's spacing.
    for (const [name, sd] of [["sphere", sdSphere], ["capsule", sdCapsule], ["cylinder", sdCylinder]] as const) {
      const surface = vertices(name);
      for (const p of [[1.3, 0.2, -0.4], [0.1, 1.7, 0.2], [-0.8, -1.4, 0.9]] as const) {
        const nearest = Math.min(...surface.map((v) => Math.hypot(p[0] - v[0], p[1] - v[1], p[2] - v[2])));
        expect(sd(p)).toBeLessThanOrEqual(nearest + 1e-6);
      }
    }
  });

  it("dispatches by source kind", () => {
    const p = [0.2, 0.7, -0.1] as const;
    expect(sdShape(INSTANCE_SOURCE.BOX, p, 0)).toBe(sdBox(p));
    expect(sdShape(INSTANCE_SOURCE.SPHERE, p, 0)).toBe(sdSphere(p));
    expect(sdShape(INSTANCE_SOURCE.CAPSULE, p, 0)).toBe(sdCapsule(p));
    expect(sdShape(INSTANCE_SOURCE.CYLINDER, p, 0)).toBe(sdCylinder(p));
    expect(sdShape(INSTANCE_SOURCE.PLANE, p, 0.1)).toBe(sdPlaneSheet(p, 0.1));
    expect(sdShape(INSTANCE_SOURCE.QUAD, p, 0.1)).toBe(sdQuadSheet(p, 0.1));
    expect(sdShape(INSTANCE_SOURCE.MESH, p, 0)).toBe(Infinity);
    expect(sdShape(INSTANCE_SOURCE.HEIGHTMAP, p, 0)).toBe(Infinity);
  });
});

describe("the heightmap distance", () => {
  it("is exact on a sloped plane", () => {
    // h = 0.5 x + 0.25 z over a 5 × 4 grid of 2 m cells.
    const heights = Array.from({ length: 20 }, (_, i) => 0.5 * (i % 5) * 2 + 0.25 * Math.floor(i / 5) * 2);
    const s = sampleHeightmap(heights, 5, 4, 2, 3.2, 2.6, [0, 0, 0]);
    expect(s[0]).toBeCloseTo(0.5 * 3.2 + 0.25 * 2.6);
    expect(s[1]).toBeCloseTo(0.5);
    expect(s[2]).toBeCloseTo(0.25);
    // The point straight up 3 m from the surface: its distance to the plane 0.5x − y + 0.25z + c = 0.
    const y = s[0] + 3;
    expect(heightfieldDistance(y, s[0], s[1], s[2])).toBeCloseTo(3 / Math.hypot(0.5, 1, 0.25));
    expect(heightfieldDistance(s[0] - 1, s[0], s[1], s[2])).toBeLessThan(0);
  });

  it("clamps to the map's edges", () => {
    const heights = [0, 1, 2, 3];
    expect(sampleHeightmap(heights, 2, 2, 1, -5, -5, [0, 0, 0])[0]).toBe(0);
    expect(sampleHeightmap(heights, 2, 2, 1, 5, 5, [0, 0, 0])[0]).toBe(3);
  });
});

describe("the WGSL library", () => {
  it("has a function for each mirror", () => {
    const wgsl = fieldShapesWgsl();
    for (const name of ["fieldSdBox", "fieldSdSphere", "fieldSdCapsule", "fieldSdCylinder", "fieldSdPlaneSheet", "fieldSdQuadSheet", "fieldSdShape", "fieldHeightfieldDistance"]) expect(wgsl).toContain(`fn ${name}(`);
  });
});
