import { describe, expect, it } from "vitest";
import { InternTable } from "../text";
import {
  bool,
  f32,
  f64,
  i8,
  i16,
  i32,
  Layout,
  layoutOf,
  list,
  readSlots,
  readString,
  str16,
  str32,
  str512,
  stringEquals,
  u8,
  u16,
  u32,
  writeSlots,
  writeString,
  type Schema,
} from "./index";

const Ship = {
  captain: str32,
  sinking: bool,
  hull: { hp: f32, max: f32 },
  crew: list({ name: str16, role: u8 }, 4),
} satisfies Schema;

const utf8 = (s: string) => new TextEncoder().encode(s);

describe("compiling a schema into leaves (ADR 0680)", () => {
  it("flattens nested objects and lists into leaves with paths, widths, counts and strides", () => {
    const layout = new Layout(Ship);
    const leaves = layout.leaves.map((l) => [l.path, l.kind, l.width, l.count, l.stride, l.lengthOf?.path ?? null]);
    expect(leaves).toEqual([
      ["captain", "str", 32, 1, 32, null],
      ["sinking", "bool", 1, 1, 1, null],
      ["hull.hp", "f32", 1, 1, 1, null],
      ["hull.max", "f32", 1, 1, 1, null],
      ["crew.$length", "length", 1, 1, 1, null],
      ["crew.name", "str", 16, 4, 64, "crew.$length"],
      ["crew.role", "u8", 1, 4, 4, "crew.$length"],
    ]);
    expect(layout.leaves.map((l) => l.field)).toEqual(["captain", "sinking", "hull", "hull", "crew", "crew", "crew"]);
  });

  it("knows each row's bytes and each field's", () => {
    const layout = new Layout(Ship);
    expect(layout.fieldBytes).toEqual({ captain: 32, sinking: 1, hull: 8, crew: 2 + 64 + 4 });
    expect(layout.rowBytes).toBe(32 + 1 + 8 + 70);
    expect(new Layout({ a: f64, b: i8, c: i16, d: i32, e: u16, f: u32 }).rowBytes).toBe(8 + 1 + 2 + 4 + 2 + 4);
  });

  it("names a list of numbers' elements by the list's path, and nests lists in lists", () => {
    const layout = new Layout({ grid: list(list(u8, 3), 2) });
    expect(layout.leaves.map((l) => [l.path, l.count, l.stride])).toEqual([
      ["grid.$length", 1, 1],
      ["grid.$length", 2, 2], // the inner lengths: one per outer element
      ["grid", 6, 6],
    ]);
    expect(layout.leaves[1]!.lengthOf).toBe(layout.leaves[0]);
  });

  it("is flat only for numbers and booleans outside lists", () => {
    expect(new Layout({ x: f32, on: bool }).flat).toBe(true);
    expect(new Layout(Ship).flat).toBe(false);
  });

  it("gives strings over 256 bytes a two-byte length", () => {
    const layout = new Layout({ a: str32, b: str512 });
    expect(layout.leaves.map((l) => l.prefix)).toEqual([1, 2]);
  });

  it("refuses what isn't a field type, bad names and reserved names, saying why", () => {
    expect(() => new Layout({ x: "f32" } as unknown as Schema, "t")).toThrow(/"x" isn't a field type/);
    expect(() => new Layout({ "a.b": f32 }, "t")).toThrow(/no dots/);
    expect(() => new Layout({ o: { $length: f32 } }, "t")).toThrow(/\$length/);
    expect(() => new Layout({ markChanged: f32 }, "t")).toThrow(/reserved/);
    expect(() => list(f32, 0)).toThrow(/capacity/);
    expect(() => list("x" as unknown as typeof f32, 2)).toThrow(/isn't a field type/);
    expect(new Layout({ move$x: f32 }).leaves[0]!.path).toBe("move$x"); // action sets' fields
  });

  it("compiles each schema once", () => {
    expect(layoutOf(Ship)).toBe(layoutOf(Ship));
  });
});

describe("JSON over columns", () => {
  const layout = new Layout(Ship);

  it("reads every field at its default: 0, false, empty string, empty list", () => {
    const cols = layout.allocate(2);
    expect(layout.read(cols, 1)).toEqual({ captain: "", sinking: false, hull: { hp: 0, max: 0 }, crew: [] });
  });

  it("writes and reads nested objects, lists of objects and strings", () => {
    const cols = layout.allocate(3);
    const value = { captain: "Anne Bonny", sinking: true, hull: { hp: 75.5, max: 100 }, crew: [{ name: "Mary", role: 2 }, { name: "Jack", role: 1 }] };
    layout.write(cols, 2, value);
    expect(layout.read(cols, 2)).toEqual(value);
    expect(layout.read(cols, 1)).toEqual(layout.read(layout.allocate(1), 0)); // other rows untouched
    expect(layout.readField(cols, 2, "hull")).toEqual({ hp: 75.5, max: 100 });
    expect(layout.readField(cols, 2, "hull.max")).toBe(100);
    expect(() => layout.readField(cols, 2, "nope")).toThrow();
  });

  it("writes fields whole: a nested object's missing leaves and a list's unlisted elements take their defaults", () => {
    const cols = layout.allocate(1);
    layout.write(cols, 0, { hull: { hp: 5, max: 9 }, crew: [{ name: "A", role: 1 }, { name: "B", role: 2 }] });
    layout.write(cols, 0, { hull: { hp: 1 }, crew: [{ role: 7 }] });
    expect(layout.read(cols, 0)).toMatchObject({ hull: { hp: 1, max: 0 }, crew: [{ name: "", role: 7 }] });
    // The dropped element's slots are zero again: equal values are equal bytes.
    expect([...(cols[layout.byPath.get("crew.role")!.index] as Uint8Array)]).toEqual([7, 0, 0, 0]);
    expect(layout.writeField(cols, 0, "captain", "Calico")).toBe(true);
    expect(layout.writeField(cols, 0, "nope", 1)).toBe(false);
    expect(layout.readField(cols, 0, "captain")).toBe("Calico");
  });

  it("drops list elements past capacity and cuts long strings, telling the warning callback which path", () => {
    const cols = layout.allocate(1);
    const warnings: string[] = [];
    layout.write(cols, 0, { captain: "x".repeat(40), crew: [1, 2, 3, 4, 5, 6].map((n) => ({ name: `n${n}`, role: n })) }, (path) => warnings.push(path));
    const read = layout.read(cols, 0) as { captain: string; crew: unknown[] };
    expect(read.captain).toBe("x".repeat(31));
    expect(read.crew).toHaveLength(4);
    expect(warnings.sort()).toEqual(["captain", "crew"]);
  });

  it("coerces JSON as the columns store it", () => {
    const l = new Layout({ i: i8, u: u8, b: bool, f: f32, s: str16 });
    const cols = l.allocate(1);
    l.write(cols, 0, { i: 200, u: -1, b: 1, f: true, s: 42 });
    expect(l.read(cols, 0)).toEqual({ i: -56, u: 255, b: true, f: 1, s: "42" });
  });

  it("handles lists of lists and lists of strings", () => {
    const l = new Layout({ grid: list(list(u8, 3), 2), tags: list(str16, 3) });
    const cols = l.allocate(2);
    l.write(cols, 1, { grid: [[1, 2], [3, 4, 5, 6]], tags: ["a", "日本"] });
    expect(l.read(cols, 1)).toEqual({ grid: [[1, 2], [3, 4, 5]], tags: ["a", "日本"] });
  });

  it("decodes strings through an intern table when given one", () => {
    const cols = layout.allocate(2);
    layout.write(cols, 0, { captain: "Red" });
    layout.write(cols, 1, { captain: "Red" });
    const intern = new InternTable();
    const a = layout.read(cols, 0, intern).captain;
    const b = layout.read(cols, 1, intern).captain;
    expect(a).toBe("Red");
    expect(b).toBe(a);
    expect(intern.decodes).toBe(1);
  });
});

describe("rows as a whole", () => {
  const layout = new Layout(Ship);

  it("copies, compares and clears rows leaf by leaf", () => {
    const a = layout.allocate(2);
    const b = layout.allocate(3);
    layout.write(a, 1, { captain: "Anne", sinking: true, hull: { hp: 3, max: 4 }, crew: [{ name: "M", role: 1 }] });
    expect(layout.rowsEqual(a, 1, b, 2)).toBe(false);
    layout.copyRow(a, 1, b, 2);
    expect(layout.rowsEqual(a, 1, b, 2)).toBe(true);
    expect(layout.read(b, 2)).toEqual(layout.read(a, 1));
    layout.clearRow(b, 2);
    expect(layout.rowsEqual(b, 2, b, 0)).toBe(true);
  });

  it("grows columns keeping values", () => {
    const cols = layout.allocate(1);
    layout.write(cols, 0, { captain: "Anne", crew: [{ name: "M", role: 1 }] });
    const grown = layout.grow(cols, 4);
    expect(grown[0]!.length).toBe(4 * 32);
    expect(layout.read(grown, 0)).toEqual(layout.read(cols, 0));
  });
});

describe("strings in place", () => {
  const l = new Layout({ s: str16, long: str512 });

  it("encodes in place, cut at a character boundary, the rest zeroed", () => {
    const cols = l.allocate(2);
    const leaf = l.leaves[0]!;
    expect(writeString(leaf, cols, 1, 0, "€€€€€€")).toBe(false); // 18 bytes into 15: five whole €
    expect(readString(leaf, cols, 1, 0)).toBe("€€€€€");
    expect(writeString(leaf, cols, 1, 0, "ab")).toBe(true);
    expect([...(cols[0] as Uint8Array).subarray(16, 32)]).toEqual([2, 97, 98, ...new Array(13).fill(0)]);
    expect(writeString(leaf, cols, 1, 0, "x".repeat(15))).toBe(true);
    expect(writeString(leaf, cols, 1, 0, "x".repeat(16))).toBe(false);
  });

  it("stores long strings' length in two bytes", () => {
    const cols = l.allocate(1);
    const leaf = l.leaves[1]!;
    const text = "y".repeat(400);
    expect(writeString(leaf, cols, 0, 0, text)).toBe(true);
    expect(readString(leaf, cols, 0, 0)).toBe(text);
    expect(writeString(leaf, cols, 0, 0, "z".repeat(600))).toBe(false);
    expect(readString(leaf, cols, 0, 0)).toHaveLength(510);
  });

  it("compares with a literal's bytes without decoding", () => {
    const cols = l.allocate(1);
    const leaf = l.leaves[0]!;
    writeString(leaf, cols, 0, 0, "Anne");
    expect(stringEquals(leaf, cols, 0, 0, utf8("Anne"))).toBe(true);
    expect(stringEquals(leaf, cols, 0, 0, utf8("Ann"))).toBe(false);
    expect(stringEquals(leaf, cols, 0, 0, utf8("Anna"))).toBe(false);
  });
});

describe("slots: the wire's view of a row", () => {
  const layout = new Layout(Ship);

  it("lists every number, boolean, list length and string byte of the chosen fields, in leaf order", () => {
    const all = layout.slots();
    expect(all.length).toBe(32 + 1 + 2 + 1 + 64 + 4);
    const hull = layout.slots(["hull"]);
    expect(hull.paths).toEqual(["hull.hp", "hull.max"]);
    expect(hull.kinds).toEqual(["f32", "f32"]);
    expect(layout.slots(["hull.max"]).paths).toEqual(["hull.max"]);
    const crew = layout.slots(["crew"]);
    expect(crew.kinds[0]).toBe("u16");
    expect(crew.kinds.slice(1, 65).every((k) => k === "u8")).toBe(true);
  });

  it("reads and writes slots, reporting whether anything changed", () => {
    const a = layout.allocate(2);
    const b = layout.allocate(2);
    layout.write(a, 1, { captain: "Anne", sinking: true, hull: { hp: 3, max: 4 }, crew: [{ name: "M", role: 1 }] });
    const slots = layout.slots();
    const values = new Array<number>(slots.length + 2).fill(-1);
    readSlots(layout, a, 1, slots, values, 2);
    expect(values[0]).toBe(-1);
    expect(writeSlots(layout, b, 0, slots, values, 2)).toBe(true);
    expect(layout.read(b, 0)).toEqual(layout.read(a, 1));
    expect(writeSlots(layout, b, 0, slots, values, 2)).toBe(false);
    const skip = new Uint8Array(values.length).fill(1);
    values[2] = 0;
    expect(writeSlots(layout, b, 0, slots, values, 2, skip)).toBe(false);
  });
});
