// ADR 0784 §3: the trace library's WGSL forms. The march itself is tested in JavaScript (`traceMath.test.ts`) and the
// WGSL validated with naga (see the wave's log); here: each form declares what its layout entries bind, defines every
// function the march needs exactly once, and the visibility source has 0783's shape.
import { describe, expect, it } from "vitest";
import { distanceFieldWgsl, FIELD_CLIPMAPS } from "./layout";
import {
  FIELD_SAMPLER_DESCRIPTOR,
  FIELD_TRACE_BINDING_COUNT,
  FIELD_TRACE_LOAD_BINDINGS,
  fieldTraceLayoutEntries,
  fieldTraceLoadLayoutEntries,
  fieldTraceLoadWgsl,
  fieldTraceWgsl,
  fieldVisibilitySource,
  SHADER_STAGE,
} from "./traceShader";

/** `@binding(n) var name: type` declarations of `group`. */
function declarations(wgsl: string, group: number): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of wgsl.matchAll(/@group\((\d+)\) @binding\((\d+)\) var(?:<[^>]+>)? \w+: ([^;]+);/g)) if (Number(m[1]) === group) out.set(Number(m[2]), m[3]!);
  return out;
}

const functionNames = (wgsl: string) => [...wgsl.matchAll(/^fn (\w+)\(/gm)].map((m) => m[1]!);

/** The resource kind a layout entry binds, in the declaration's terms. */
function entryKind(entry: unknown): string {
  const e = entry as { texture?: { viewDimension: string }; sampler?: unknown; buffer?: { type: string } };
  if (e.texture) return `texture_${e.texture.viewDimension}<f32>`;
  if (e.sampler) return "sampler";
  return e.buffer?.type === "storage" ? "FieldCountersAtomic" : "FieldUniforms";
}

describe("the trace library's WGSL (ADR 0784 §3)", () => {
  const PRIMITIVES = ["fieldCount", "fieldStepCap", "fieldCoarseFrom", "fieldVoxelOf", "fieldHolds", "fieldSampleOf"];
  const MARCH = ["fieldClipmapFor", "fieldStepDistance", "fieldMarchHit", "fieldMarchShadow", "fieldDistanceAt", "fieldVoxelAt", "fieldNormalAt"];

  for (const [name, wgsl, entries, count] of [
    ["filtered", fieldTraceWgsl(2, 5), fieldTraceLayoutEntries(5, SHADER_STAGE.COMPUTE), FIELD_TRACE_BINDING_COUNT],
    ["loaded", fieldTraceLoadWgsl(2, 5), fieldTraceLoadLayoutEntries(5, SHADER_STAGE.COMPUTE), FIELD_TRACE_LOAD_BINDINGS.COUNT],
  ] as const) {
    it(`declares, in the ${name} form, exactly what its layout entries bind`, () => {
      const declared = declarations(wgsl, 2);
      expect(entries).toHaveLength(count);
      expect([...declared.keys()].sort((a, b) => a - b)).toEqual([...Array(count).keys()].map((i) => i + 5));
      for (const entry of entries) expect(declared.get((entry as { binding: number }).binding)).toBe(entryKind(entry));
      expect(entries.every((e) => (e as { visibility: number }).visibility === SHADER_STAGE.COMPUTE)).toBe(true);
    });

    it(`defines, in the ${name} form, each primitive and each march function once, and the ADR's names`, () => {
      const names = functionNames(wgsl);
      expect(new Set(names).size).toBe(names.length);
      for (const fn of [...PRIMITIVES, ...MARCH, "fieldDistance", "fieldVoxelSize", "fieldNormal"]) expect(names, fn).toContain(fn);
      // Nothing the prelude declares is declared again.
      const prelude = new Set([...distanceFieldWgsl().matchAll(/^(?:const|struct|fn) (\w+)/gm)].map((m) => m[1]));
      for (const m of wgsl.matchAll(/^(?:const|struct|fn) (\w+)/gm)) expect(prelude.has(m[1]), m[1]).toBe(false);
    });
  }

  it("answers in the filtered form with the ADR's structs", () => {
    const wgsl = fieldTraceWgsl(0, 0);
    expect(wgsl).toMatch(/fn traceDistanceField\(origin: vec3f, toPoint: vec3f, coneTan: f32\) -> FieldVisibility/);
    expect(wgsl).toMatch(/fn traceFieldHit\(origin: vec3f, dir: vec3f, maxT: f32, expand: f32\) -> FieldHit/);
    // The loaded form leaves the answers to its caller.
    expect(fieldTraceLoadWgsl(0, 0)).not.toContain("FieldVisibility");
  });

  it("counts each ray into the field's counters, behind the countRays switch", () => {
    const body = (wgsl: string, fn: string) => wgsl.slice(wgsl.indexOf(`fn ${fn}(`), wgsl.indexOf("\n}\n", wgsl.indexOf(`fn ${fn}(`)));
    const filtered = fieldTraceWgsl(0, 0);
    expect(body(filtered, "traceDistanceField")).toContain("fieldCountShadow(r);");
    expect(body(filtered, "traceFieldHit")).toContain("fieldCountHit(r);");
    expect(body(fieldVisibilitySource().wgsl(1, 0), "traceDistanceField")).toContain("fieldCountShadow(r);");
    for (const fn of ["fieldCountShadow", "fieldCountHit"]) expect(body(filtered, fn)).toMatch(/^fn \w+\(r: vec4f\) \{\n  if \(fieldUniforms\.globals\.countRays == 0u\) \{\n    return;/);
    expect(body(filtered, "fieldCountShadow")).toMatch(/raysShadow[\s\S]*raySteps[\s\S]*raysUnknown/);
    expect(body(filtered, "fieldCountHit")).toMatch(/raysRadiance[\s\S]*raySteps[\s\S]*raysUnknown[\s\S]*raysMissed/);
  });

  it("wraps toroidally through the sampler, and reads mips explicitly", () => {
    expect(FIELD_SAMPLER_DESCRIPTOR).toMatchObject({ addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat", magFilter: "linear", minFilter: "linear" });
    expect(fieldTraceWgsl(0, 0)).toContain("textureSampleLevel(fieldClipmap3, fieldSampler");
    expect(fieldTraceLoadWgsl(0, 0)).not.toContain("fieldSampler");
  });

  it("is 0783's distance-field visibility source: its two functions, its bindings, the prelude included", () => {
    const source = fieldVisibilitySource();
    expect(source.name).toBe("distanceField");
    expect(source.bindings).toEqual([...Array(FIELD_CLIPMAPS).keys()].map((k) => ({ offset: k, kind: "texture3d" })).concat([{ offset: FIELD_CLIPMAPS, kind: "uniform" }, { offset: FIELD_CLIPMAPS + 1, kind: "storage" }]));
    const wgsl = source.wgsl(1, 7);
    expect(wgsl.startsWith(distanceFieldWgsl())).toBe(true);
    expect(wgsl).toMatch(/fn traceDistanceField\(origin: vec3f, goal: vec3f, coneTan: f32\) -> MlTrace/);
    expect(wgsl).toMatch(/fn distanceFieldVoxel\(position: vec3f\) -> f32/);
    expect([...declarations(wgsl, 1).keys()]).toEqual([7, 8, 9, 10, 11, 12]);
    expect(wgsl).not.toMatch(/struct MlTrace/);
  });
});
