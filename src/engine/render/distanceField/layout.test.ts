// ADR 0784 §2: the distance field's records and constants, as TypeScript and as the WGSL prelude every field shader
// starts with, agree. (The generator itself refuses a field WGSL would put elsewhere: `gpuKernels/wgslRecords.test.ts`.)
import { describe, expect, it } from "vitest";
import {
  BRICK,
  BRICK_COORD,
  BRICK_VOXELS,
  CLIPMAP,
  CLIPMAP_FLAGS,
  FIELD_CLIPMAPS,
  FIELD_COUNTERS,
  FIELD_ENTRY,
  FIELD_ENTRY_FLAGS,
  FIELD_GLOBALS,
  FIELD_UNIFORMS,
  INSTANCE,
  INSTANCE_FLAGS,
  INSTANCE_SOURCE,
  RECORDS,
  STASH,
  UNIFORM_RECORDS,
  distanceFieldWgsl,
} from "./layout";

/** WGSL `const NAME: u32 = …u;` values. */
function u32Constants(wgsl: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of wgsl.matchAll(/^const (\w+): u32 = (0x[0-9a-f]+|\d+)u;$/gm)) out.set(m[1]!, Number(m[2]));
  return out;
}

/** `{ KEY: value }` as `PREFIX_KEY` constants. */
const prefixed = (prefix: string, values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}_${k}`, v]));

describe("distance field GPU records (ADR 0784 §2)", () => {
  const wgsl = distanceFieldWgsl();
  const constants = u32Constants(wgsl);

  it("puts every record's words and every shared constant into the WGSL, with the TypeScript values", () => {
    const expected = {
      ...prefixed("FIELD_INSTANCE", INSTANCE),
      ...prefixed("FIELD_ENTRY", FIELD_ENTRY),
      ...prefixed("FIELD_BRICK", BRICK),
      ...prefixed("FIELD_STASH", STASH),
      ...prefixed("FIELD_COUNTERS", FIELD_COUNTERS),
      ...prefixed("FIELD_SOURCE", INSTANCE_SOURCE),
      ...prefixed("FIELD_INSTANCE_FLAG", INSTANCE_FLAGS),
      ...prefixed("FIELD_ENTRY_FLAG", FIELD_ENTRY_FLAGS),
      ...prefixed("FIELD_CLIPMAP", CLIPMAP_FLAGS),
      ...prefixed("FIELD_BRICK", BRICK_COORD),
      FIELD_CLIPMAPS,
      FIELD_BRICK_VOXELS: BRICK_VOXELS,
      FIELD_NONE: 0xffffffff,
    };
    const camelToSnake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
    const fromWgsl = Object.fromEntries(Object.keys(expected).map((k) => [k, constants.get(k)]));
    // The record word constants are named after the WGSL field names; the TypeScript keys are those names in snake case.
    for (const r of RECORDS) for (const f of r.fields) expect(constants.get(`${camelToSnake(r.name)}_${camelToSnake(f.name)}`), `${r.name}.${f.name}`).toBe(f.word);
    expect(fromWgsl).toEqual(expected);
  });

  it("lays the uniform block out as FIELD_UNIFORMS: the clipmaps, then the globals", () => {
    const words = (name: string) => UNIFORM_RECORDS.find((r) => r.name === name)!.words;
    expect(words("FieldClipmap")).toBe(CLIPMAP.WORDS);
    expect(words("FieldGlobals")).toBe(FIELD_GLOBALS.WORDS);
    expect(FIELD_UNIFORMS.GLOBALS).toBe(FIELD_CLIPMAPS * CLIPMAP.WORDS);
    expect(wgsl).toContain(`struct FieldUniforms {\n  clipmaps: array<FieldClipmap, ${FIELD_CLIPMAPS}>,\n  globals: FieldGlobals,\n}`);
  });

  it("counts with atomics only, one word a counter, and declares no WGSL name twice", () => {
    const counters = RECORDS.find((r) => r.name === "FieldCounters")!;
    expect(counters.fields.every((f) => f.atomic && f.type === "u32")).toBe(true);
    expect(counters.fields.map((f) => f.word).sort((a, b) => a - b)).toEqual([...Array(FIELD_COUNTERS.WORDS).keys()]);
    expect(wgsl).toContain("struct FieldCountersAtomic {");
    const names = [...wgsl.matchAll(/^(?:const|struct) (\w+)/gm)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("packs a brick's coordinates and its flags into disjoint bits", () => {
    const axes = (1 << (3 * BRICK_COORD.AXIS_BITS)) - 1;
    const clipmap = BRICK_COORD.CLIPMAP_MASK << BRICK_COORD.CLIPMAP_SHIFT;
    const flags = [BRICK_COORD.STASH_STILL, BRICK_COORD.FROM_STASH, BRICK_COORD.RESTORE];
    expect(axes & clipmap).toBe(0);
    for (const f of flags) expect(f & (axes | clipmap)).toBe(0);
    expect(flags[0]! & flags[1]! & flags[2]!).toBe(0);
    expect(FIELD_CLIPMAPS - 1).toBeLessThanOrEqual(BRICK_COORD.CLIPMAP_MASK);
  });
});
