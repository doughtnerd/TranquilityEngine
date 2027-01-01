// ADR 0783 §2–§5, §10: the many-lights records' word constants and the WGSL generated from them agree. The WGSL is laid
// out here with WGSL's own rules (storage address space), independently of the generator, and each field's byte offset
// is compared with its word constant. The uniform record is checked against the uniform address space's rules too.
import { describe, expect, it } from "vitest";
import { CELL, COUNTERS, LIGHT, LIGHT_FLAGS, LIST, LIST_CAPACITY, LIST_ENTRY, MAX_LIGHTS, NONE, PARAMS, RECORDS, SAMPLE, SAMPLE_PACKED, SAMPLE_SOURCE, manyLightsWgsl } from "./layout";
import { AREA_SHAPE_IDS } from "../lights/areaShapes";

/** WGSL size and alignment (bytes) of the types the structs use, storage address space. */
const LAYOUT: Record<string, readonly [size: number, align: number]> = {
  f32: [4, 4],
  u32: [4, 4],
  "atomic<u32>": [4, 4],
  vec2f: [8, 8],
  vec2i: [8, 8],
  vec3f: [12, 16],
  vec4f: [16, 16],
  mat4x4f: [64, 16],
};

function sizeAlign(type: string, uniform: boolean): readonly [number, number] {
  const array = /^array<(\w+), (\d+)>$/.exec(type);
  if (array) {
    const [size, align] = sizeAlign(array[1]!, uniform);
    // The uniform address space rounds an array's element stride and alignment up to 16.
    const a = uniform ? Math.max(16, align) : align;
    return [Math.ceil(size / a) * a * Number(array[2]), a];
  }
  const known = LAYOUT[type];
  if (!known) throw new Error(`unknown type ${type}`);
  return known;
}

/** Every struct in `wgsl`: its fields' byte offsets by name, and its size. */
function structs(wgsl: string, uniform = false): Map<string, { offsets: Map<string, number>; size: number }> {
  const out = new Map<string, { offsets: Map<string, number>; size: number }>();
  for (const m of wgsl.matchAll(/struct (\w+) \{\n([\s\S]*?)\n\}/g)) {
    const offsets = new Map<string, number>();
    let end = 0;
    let structAlign = 4;
    for (const line of m[2]!.split("\n")) {
      const f = /^\s*(\w+): (.+),$/.exec(line);
      if (!f) throw new Error(`unparsed field line: ${line}`);
      const [size, align] = sizeAlign(f[2]!, uniform);
      const at = Math.ceil(end / align) * align;
      offsets.set(f[1]!, at);
      end = at + size;
      structAlign = Math.max(structAlign, align);
    }
    out.set(m[1]!, { offsets, size: Math.ceil(end / (uniform ? Math.max(16, structAlign) : structAlign)) * (uniform ? Math.max(16, structAlign) : structAlign) });
  }
  return out;
}

/** Each record's word constants, by struct name. */
const CONSTANTS: Record<string, { words: number; fields: Record<string, number> }> = {
  MlLight: {
    words: LIGHT.WORDS,
    fields: {
      position: LIGHT.POSITION,
      range: LIGHT.RANGE,
      color: LIGHT.COLOR,
      kind: LIGHT.TYPE,
      direction: LIGHT.DIRECTION,
      sourceRadius: LIGHT.SOURCE_RADIUS,
      axisX: LIGHT.AXIS_X,
      coneScale: LIGHT.CONE_SCALE,
      axisY: LIGHT.AXIS_Y,
      coneOffset: LIGHT.CONE_OFFSET,
      ies: LIGHT.IES,
      cookie: LIGHT.COOKIE,
      flags: LIGHT.FLAGS,
      virtualMap: LIGHT.VIRTUAL_MAP,
    },
  },
  MlCell: { words: CELL.WORDS, fields: { offset: CELL.OFFSET, count: CELL.COUNT } },
  MlSample: { words: SAMPLE.WORDS, fields: { light: SAMPLE.LIGHT, weight: SAMPLE.WEIGHT } },
  MlList: { words: LIST.WORDS, fields: { count: LIST.COUNT, entries: LIST.ENTRIES } },
  MlParams: {
    words: PARAMS.WORDS,
    fields: Object.fromEntries(
      Object.entries(PARAMS)
        .filter(([k]) => k !== "WORDS")
        .map(([k, v]) => [k.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()), v]),
    ),
  },
  MlCounters: {
    words: COUNTERS.WORDS,
    fields: Object.fromEntries(
      Object.entries(COUNTERS)
        .filter(([k]) => k !== "WORDS")
        .map(([k, v]) => [k.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()), v]),
    ),
  },
};

describe("many-lights GPU records (ADR 0783)", () => {
  const wgsl = manyLightsWgsl();
  const parsed = structs(wgsl);

  it("generates a struct for every record, and every record has its word constants here", () => {
    expect([...parsed.keys()].filter((n) => !n.endsWith("Atomic")).sort()).toEqual(Object.keys(CONSTANTS).sort());
  });

  for (const [name, { words, fields }] of Object.entries(CONSTANTS)) {
    it(`${name}: WGSL puts every field at its word constant and the struct is WORDS long`, () => {
      const struct = parsed.get(name)!;
      expect(struct.size).toBe(words * 4);
      expect(Object.fromEntries([...struct.offsets].map(([field, bytes]) => [field, bytes / 4]))).toEqual(fields);
      const atomic = parsed.get(`${name}Atomic`);
      if (atomic) expect(atomic).toEqual(struct);
    });
  }

  it("lays the parameters out the same in the uniform address space (they are bound as a uniform)", () => {
    expect(structs(wgsl, true).get("MlParams")).toEqual(parsed.get("MlParams"));
  });

  it("keeps the light row at 96 bytes, as ADR 0783 §2 budgets", () => {
    expect(LIGHT.WORDS * 4).toBe(96);
  });

  it("packs a sample's and a list entry's fields without overlap, and the index fits every light", () => {
    const sampleFields = [SAMPLE_PACKED.INDEX_MASK, SAMPLE_PACKED.CELL_MASK << SAMPLE_PACKED.CELL_SHIFT, SAMPLE_PACKED.LISTED, SAMPLE_PACKED.SOURCE_MASK << SAMPLE_PACKED.SOURCE_SHIFT, SAMPLE_PACKED.BLOCKED];
    for (let i = 0; i < sampleFields.length; i++) for (let j = i + 1; j < sampleFields.length; j++) expect(sampleFields[i]! & sampleFields[j]!).toBe(0);
    expect(SAMPLE_SOURCE.UNKNOWN).toBeLessThanOrEqual(SAMPLE_PACKED.SOURCE_MASK);
    expect(LIST_ENTRY.INDEX_MASK & (LIST_ENTRY.AREA_MASK << LIST_ENTRY.AREA_SHIFT)).toBe(0);
    expect(MAX_LIGHTS).toBe(LIST_ENTRY.INDEX_MASK);
    // The no-light sample can't be mistaken for a light.
    expect(NONE & SAMPLE_PACKED.INDEX_MASK).toBeGreaterThan(MAX_LIGHTS - 1);
    expect(LIST.WORDS).toBe(1 + LIST_CAPACITY);
  });

  it("has room for every area shape in the light flags", () => {
    for (const id of Object.values(AREA_SHAPE_IDS)) expect(id).toBeLessThanOrEqual(LIGHT_FLAGS.SHAPE_MASK);
    expect(LIGHT_FLAGS.SHAPE_MASK << LIGHT_FLAGS.SHAPE_SHIFT & (LIGHT_FLAGS.CASTS_SHADOWS | LIGHT_FLAGS.VIRTUAL_MAP)).toBe(0);
  });

  it("emits each record's word constants and the shared constants, declaring no name twice", () => {
    expect(wgsl).toContain(`const ML_LIGHT_WORDS: u32 = ${LIGHT.WORDS}u;`);
    expect(wgsl).toContain(`const ML_PARAMS_CELL_LIGHTS: u32 = ${PARAMS.CELL_LIGHTS}u;`);
    expect(wgsl).toContain("const ML_NONE: u32 = 0xffffffffu;");
    const names = [...wgsl.matchAll(/^(?:const|struct) (\w+)/gm)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("makes atomic forms only of records with atomic fields", () => {
    const atomicNames = RECORDS.filter((r) => r.fields.some((f) => f.atomic)).map((r) => `${r.name}Atomic`);
    expect([...parsed.keys()].filter((n) => n.endsWith("Atomic")).sort()).toEqual(atomicNames.sort());
    expect(atomicNames).toEqual(["MlCountersAtomic"]);
  });
});
