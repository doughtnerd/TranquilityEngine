// The WGSL record generator (ADR 0784, contracts): a record's fields land where WGSL's own layout rules put them, or it
// refuses to generate the struct. The expected offsets below are worked out by hand from the WGSL spec's tables.
import { describe, expect, it } from "vitest";
import { upperSnake, wgslConstant, wgslSizeAndAlign, wgslStruct, wgslWordConstants, type GpuRecord } from "./wgslRecords";

describe("WGSL records", () => {
  it("sizes and aligns each type as WGSL does, arrays in a uniform block on 16-byte strides", () => {
    expect(wgslSizeAndAlign("vec3f")).toEqual({ size: 12, align: 16 });
    expect(wgslSizeAndAlign("vec2u")).toEqual({ size: 8, align: 8 });
    expect(wgslSizeAndAlign("mat4x4f")).toEqual({ size: 64, align: 16 });
    expect(wgslSizeAndAlign("array<u32, 4>")).toEqual({ size: 16, align: 4 });
    expect(wgslSizeAndAlign("array<u32, 4>", "uniform")).toEqual({ size: 64, align: 16 });
    expect(wgslSizeAndAlign("array<vec4f, 3>")).toEqual({ size: 48, align: 16 });
  });

  const record: GpuRecord = {
    name: "ThingRecord",
    words: 8,
    fields: [
      { name: "position", word: 0, type: "vec3f" },
      { name: "count", word: 3, type: "u32", atomic: true }, // packs into the vec3's last word
      { name: "pair", word: 4, type: "vec2u" },
      { name: "weight", word: 6, type: "f32" },
    ],
  };

  it("writes a struct whose fields WGSL places at their words, and its atomic form", () => {
    expect(wgslStruct(record)).toBe("struct ThingRecord {\n  position: vec3f,\n  count: u32,\n  pair: vec2u,\n  weight: f32,\n}");
    expect(wgslStruct(record, { atomics: true })).toContain("struct ThingRecordAtomic {\n  position: vec3f,\n  count: atomic<u32>,");
    // A vec3 after a scalar starts on the next 16 bytes.
    expect(wgslStruct({ name: "Padded", words: 8, fields: [{ name: "a", word: 0, type: "f32" }, { name: "b", word: 4, type: "vec3f" }] })).toContain("b: vec3f");
    expect(wgslWordConstants(record)).toBe("const THING_RECORD_WORDS: u32 = 8u;\nconst THING_RECORD_POSITION: u32 = 0u;\nconst THING_RECORD_COUNT: u32 = 3u;\nconst THING_RECORD_PAIR: u32 = 4u;\nconst THING_RECORD_WEIGHT: u32 = 6u;");
  });

  it("refuses a field off its word, a struct of another size, and an atomic that isn't u32", () => {
    const moved = { ...record, fields: record.fields.map((f) => (f.name === "pair" ? { ...f, word: 5 } : f)) };
    expect(() => wgslStruct(moved)).toThrow(/ThingRecord\.pair is at word 5, where WGSL puts byte 16/);
    expect(() => wgslStruct({ ...record, words: 7 })).toThrow(/32 bytes in WGSL \(storage\), not 7 words/);
    expect(() => wgslStruct({ ...record, fields: [{ name: "x", word: 0, type: "f32", atomic: true }], words: 1 })).toThrow(/atomic but not u32/);
    // A uniform block rounds a struct to 16 bytes.
    expect(() => wgslStruct({ name: "Small", words: 2, fields: [{ name: "a", word: 0, type: "vec2u" }] }, { space: "uniform" })).toThrow(/16 bytes in WGSL \(uniform\)/);
  });

  it("names constants and writes literals WGSL reads as their type", () => {
    expect(upperSnake("fieldInstance2D")).toBe("FIELD_INSTANCE2_D");
    expect(wgslConstant(["A", 0xffffffff, "u32"])).toBe("const A: u32 = 0xffffffffu;");
    expect(wgslConstant(["B", -3.7, "i32"])).toBe("const B: i32 = -3i;");
    expect(wgslConstant(["C", 4, "f32"])).toBe("const C: f32 = 4e+0;");
  });
});
