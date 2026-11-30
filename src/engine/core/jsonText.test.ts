import { describe, expect, it } from "vitest";
import { formatJson } from "./jsonText";

const value = { a: [1, -2.5, 1e-7], b: [[0, 1], [2, 3]], c: ["x", true, null, 4], d: [{ e: [5] }], f: [] as number[], g: "s" };

describe("formatJson", () => {
  it("writes two-space JSON and a final newline", () => {
    expect(formatJson(value)).toBe(`${JSON.stringify(value, null, 2)}\n`);
  });

  it('puts arrays of numbers on one line with "numbers", leaving other arrays spread out', () => {
    expect(formatJson(value, { inlineArrays: "numbers" })).toBe(`{
  "a": [1, -2.5, 1e-7],
  "b": [
    [0, 1],
    [2, 3]
  ],
  "c": [
    "x",
    true,
    null,
    4
  ],
  "d": [
    {
      "e": [5]
    }
  ],
  "f": [],
  "g": "s"
}
`);
  });

  it('puts arrays of any plain values on one line with "scalars"', () => {
    expect(formatJson(value, { inlineArrays: "scalars" })).toBe(`{
  "a": [1, -2.5, 1e-7],
  "b": [
    [0, 1],
    [2, 3]
  ],
  "c": ["x", true, null, 4],
  "d": [
    {
      "e": [5]
    }
  ],
  "f": [],
  "g": "s"
}
`);
  });

  it("reads back as the same value", () => {
    for (const inlineArrays of ["numbers", "scalars"] as const) expect(JSON.parse(formatJson(value, { inlineArrays }))).toEqual(value);
  });

  it("leaves text inside strings alone, brackets and escaped quotes included", () => {
    const tricky = { s: "a [ 1, 2 ] b", t: ["[ x ]", "q\"]", 3], u: [" [ 1 ] "] };
    for (const inlineArrays of ["numbers", "scalars"] as const) expect(JSON.parse(formatJson(tricky, { inlineArrays }))).toEqual(tricky);
    expect(formatJson(tricky, { inlineArrays: "scalars" })).toContain('"t": ["[ x ]", "q\\"]", 3]');
  });
});
