// ADR 0783 §4, §8: the visibility contract. The combining rule runs as its JavaScript twin (the same KSL the kernels
// compile); the stubs answer unknown, bind nothing, and `traceVisibility` asks the three sources in order.
import { describe, expect, it } from "vitest";
import { SAMPLE_SOURCE } from "./layout";
import { DISTANCE_FIELD_STUB, ML_VISIBILITY_FUNCTIONS, STUB_SOURCES, visibilityWgsl, type VisibilitySource } from "./visibility";

const combine = ML_VISIBILITY_FUNCTIONS.js().fn("mlVisibility") as (...a: number[]) => number[];

describe("visibility contract (ADR 0783 §4)", () => {
  it("lets the first source that knows decide, in the order screen, map, field", () => {
    expect(combine(1, 1, 1, 0, 1, 0)).toEqual([0, SAMPLE_SOURCE.SCREEN]);
    expect(combine(1, 0, 1, 1, 1, 1)).toEqual([1, SAMPLE_SOURCE.SCREEN]);
    expect(combine(0, 1, 1, 1, 1, 0)).toEqual([0, SAMPLE_SOURCE.VIRTUAL_MAP]);
    expect(combine(0, 0, 0, 1, 1, 0.25)).toEqual([0.75, SAMPLE_SOURCE.DISTANCE_FIELD]);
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
    expect(code.indexOf("traceScreen(origin, goal)")).toBeLessThan(code.indexOf("traceVirtualShadow(light, origin, goal)"));
    expect(code).toMatch(/if \(!screen\.known && hasMap\)/);
    expect(code.indexOf("traceVirtualShadow(light, origin, goal)")).toBeLessThan(code.indexOf("traceDistanceField(origin, goal, coneTan)"));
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
