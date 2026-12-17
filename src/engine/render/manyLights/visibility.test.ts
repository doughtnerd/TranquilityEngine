// ADR 0783 §4, §8: the visibility contract. The combining rule runs as its JavaScript twin (the same KSL the kernels
// compile); the stubs answer unknown, bind nothing, and `traceVisibility` asks the three sources in order.
import { describe, expect, it } from "vitest";
import { SAMPLE_SOURCE } from "./layout";
import { DISTANCE_FIELD_STUB, ML_VISIBILITY_FUNCTIONS, SCREEN_REACH, SCREEN_REACH_VOXELS, STUB_SOURCES, visibilityWgsl, type VisibilitySource } from "./visibility";

const combine = ML_VISIBILITY_FUNCTIONS.js().fn("mlVisibility") as (...a: number[]) => number[];
const reach = ML_VISIBILITY_FUNCTIONS.js().fn("mlScreenReach") as (len: number, voxel: number) => number;

describe("visibility contract (ADR 0783 §4)", () => {
  it("lets the first source that knows decide, in the order screen, map, field", () => {
    expect(combine(1, 1, 1, 0, 1, 0)).toEqual([0, SAMPLE_SOURCE.SCREEN]);
    expect(combine(1, 0, 1, 1, 1, 1)).toEqual([1, SAMPLE_SOURCE.SCREEN]);
    expect(combine(0, 1, 1, 1, 1, 0)).toEqual([0, SAMPLE_SOURCE.VIRTUAL_MAP]);
    expect(combine(0, 0, 0, 1, 1, 0.25)).toEqual([0.75, SAMPLE_SOURCE.DISTANCE_FIELD]);
  });

  it("traces the screen the whole ray without the field, and 0.2 m or two voxels with it (§4a, T31)", () => {
    expect(reach(12, 0)).toBe(12);
    expect(reach(12, 0.05)).toBeCloseTo(SCREEN_REACH);
    expect(reach(12, 0.3)).toBeCloseTo(SCREEN_REACH_VOXELS * 0.3);
    expect(reach(0.1, 0.3)).toBeCloseTo(0.1); // a ray shorter than that: the screen traces all of it
    // Clear from the short trace is only clear so far: the map and the field answer the rest, the field from its end.
    const { code } = visibilityWgsl(STUB_SOURCES, 1, 0);
    expect(code).toContain("let reach = mlScreenReach(len, distanceFieldVoxel(origin));");
    expect(code).toMatch(/if \(shortened && screen\.known && screen\.blocked < 0\.5\) \{\n\s*screen\.known = false;/);
    expect(code).toMatch(/if \(shortened\) \{\n\s*screenGoal = origin \+ \(goal - origin\) \* \(reach \/ max\(len, 1e-6\)\);\n\s*fieldFrom = screenGoal;/);
  });

  it("lights a ray no source knows (no pixel is darker than without the pass)", () => {
    expect(combine(0, 1, 0, 1, 0, 1)).toEqual([1, SAMPLE_SOURCE.UNKNOWN]);
  });

  it("clamps a soft answer to 0–1", () => {
    expect(combine(1, 2, 0, 0, 0, 0)).toEqual([0, SAMPLE_SOURCE.SCREEN]);
    expect(combine(1, -1, 0, 0, 0, 0)).toEqual([1, SAMPLE_SOURCE.SCREEN]);
  });

  it("composes the stubs into one function that binds nothing", () => {
    const { code, bindings } = visibilityWgsl(STUB_SOURCES, 1, 0);
    expect(bindings).toEqual([]);
    for (const name of ["fn traceScreen(", "fn traceVirtualShadow(", "fn traceDistanceField(", "fn distanceFieldVoxel(", "fn mlVisibility(", "fn traceVisibility("]) expect(code).toContain(name);
    // The screen trace is asked first, the map only for a light that has one, the field last.
    expect(code.indexOf("traceScreen(origin, screenGoal)")).toBeLessThan(code.indexOf("traceVirtualShadow(light, origin, goal)"));
    expect(code).toMatch(/if \(!screen\.known && hasMap\)/);
    expect(code.indexOf("traceVirtualShadow(light, origin, goal)")).toBeLessThan(code.indexOf("traceDistanceField(fieldFrom, goal, coneTan)"));
    // The stubs know nothing.
    expect(code.match(/return MlTrace\(0\.0, false\);/g)).toHaveLength(3);
  });

  it("places each source's bindings after the previous source's, from the kernel's first binding", () => {
    const withBindings = (name: VisibilitySource["name"], n: number, fn: string): VisibilitySource => ({
      name,
      bindings: Array.from({ length: n }, (_, offset) => ({ offset, kind: "read" as const })),
      wgsl: (group, first) => `@group(${group}) @binding(${first}) var<storage, read> ${name}Data: array<u32>;\n${fn}`,
    });
    const { code, bindings } = visibilityWgsl(
      { screen: withBindings("screen", 2, "fn traceScreen(origin: vec3f, goal: vec3f) -> MlTrace { return MlTrace(0.0, true); }"), virtualMap: withBindings("virtualMap", 1, "fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace { return MlTrace(0.0, false); }"), distanceField: DISTANCE_FIELD_STUB },
      2,
      5,
    );
    expect(bindings.map((b) => b.binding)).toEqual([5, 6, 7]);
    expect(code).toContain("@group(2) @binding(5) var<storage, read> screenData");
    expect(code).toContain("@group(2) @binding(7) var<storage, read> virtualMapData");
  });
});
