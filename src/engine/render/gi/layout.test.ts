// ADR 0784 §4–§6: GI's records and constants, as TypeScript and as the WGSL prelude every GI shader starts with,
// agree. (The generator itself refuses a field WGSL would put elsewhere: `gpuKernels/wgslRecords.test.ts`.)
import { describe, expect, it } from "vitest";
import {
  GI_CLIPMAP_FLAGS,
  GI_COUNTERS,
  GI_MATERIAL,
  GI_MATERIAL_FLAGS,
  GI_NONE,
  PROBE_OCT_BORDERED,
  PROBE_OCT_SIZE,
  RECORDS,
  SCREEN_PROBE,
  SCREEN_PROBE_FLAGS,
  UNIFORM_RECORDS,
  VOXEL_SURFACE,
  WORLD_PROBE,
  WORLD_PROBE_FLAGS,
  giWgsl,
} from "./layout";
import { distanceFieldWgsl } from "../distanceField/layout";

function u32Constants(wgsl: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of wgsl.matchAll(/^const (\w+): u32 = (0x[0-9a-f]+|\d+)u;$/gm)) out.set(m[1]!, Number(m[2]));
  return out;
}

const prefixed = (prefix: string, values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}_${k}`, v]));
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

describe("GI GPU records (ADR 0784 §4–§6)", () => {
  const wgsl = giWgsl();
  const constants = u32Constants(wgsl);

  it("puts every record's words and every shared constant into the WGSL, with the TypeScript values", () => {
    const expected = {
      ...prefixed("GI_MATERIAL", GI_MATERIAL),
      ...prefixed("GI_WORLD_PROBE", WORLD_PROBE),
      ...prefixed("GI_SCREEN_PROBE", SCREEN_PROBE),
      ...prefixed("GI_COUNTERS", GI_COUNTERS),
      ...prefixed("GI_MATERIAL_FLAG", GI_MATERIAL_FLAGS),
      ...prefixed("GI_SURFACE", VOXEL_SURFACE),
      ...prefixed("GI_CLIPMAP", GI_CLIPMAP_FLAGS),
      ...prefixed("GI_PROBE", WORLD_PROBE_FLAGS),
      ...prefixed("GI_SCREEN_PROBE_FLAG", SCREEN_PROBE_FLAGS),
      GI_PROBE_OCT_SIZE: PROBE_OCT_SIZE,
      GI_PROBE_OCT_BORDERED: PROBE_OCT_BORDERED,
      GI_NONE,
    };
    for (const r of RECORDS) for (const f of r.fields) expect(constants.get(`${snake(r.name)}_${snake(f.name)}`), `${r.name}.${f.name}`).toBe(f.word);
    expect(Object.fromEntries(Object.keys(expected).map((k) => [k, constants.get(k)]))).toEqual(expected);
    expect(PROBE_OCT_BORDERED).toBe(PROBE_OCT_SIZE + 2); // a texel of border each side (DDGI)
  });

  it("counts with atomics only, one word a counter", () => {
    const counters = RECORDS.find((r) => r.name === "GiCounters")!;
    expect(counters.fields.every((f) => f.atomic && f.type === "u32")).toBe(true);
    expect(counters.fields.map((f) => f.word).sort((a, b) => a - b)).toEqual([...Array(GI_COUNTERS.WORDS).keys()]);
  });

  it("lays out its uniform records under the uniform rules, and shares no WGSL name with the field's prelude", () => {
    expect(UNIFORM_RECORDS.map((r) => r.words * 4 % 16)).toEqual(UNIFORM_RECORDS.map(() => 0));
    // GI shaders include both preludes.
    const names = [...`${distanceFieldWgsl()}\n${wgsl}`.matchAll(/^(?:const|struct) (\w+)/gm)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("keeps a voxel face's instance, depth and share in disjoint bits that fill the word", () => {
    const parts = [VOXEL_SURFACE.INSTANCE_MASK, VOXEL_SURFACE.DEPTH_MASK * 2 ** VOXEL_SURFACE.DEPTH_SHIFT, VOXEL_SURFACE.SHARE_MASK * 2 ** VOXEL_SURFACE.SHARE_SHIFT];
    expect(parts.reduce((sum, part) => sum + part, 0)).toBe(0xffffffff);
    expect(parts.reduce((all, part) => (all | part) >>> 0, 0)).toBe(0xffffffff);
  });
});
