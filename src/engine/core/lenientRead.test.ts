// ADR 0486: one lenient reader for audio, animation and localisation. Its wording is the one rule (ADR 0469): bounds
// and clamped values shown to 6 significant digits, a whole-number field's non-number says so, and the ranged/unit
// wording; plus the string list localisation reads.
import { describe, expect, it } from "vitest";
import { LenientReader } from "./lenientRead";

const read = (f: (r: LenientReader) => unknown) => {
  const r = new LenientReader([]);
  return { value: f(r), problems: r.problems };
};

describe("LenientReader", () => {
  it("shows fractional bounds and clamped values to 6 significant digits, the raw value as written", () => {
    expect(read((r) => r.num(2, "x", 0, 0, 0.1 + 0.2))).toEqual({ value: 0.1 + 0.2, problems: ["x: 2 is outside 0..0.3; using 0.3."] });
  });

  it("says a whole-number field wants a whole number, with the range and unit when asked", () => {
    expect(read((r) => r.int("5", "n", 3, 0, 10)).problems).toEqual(["n: must be a whole number; using 3."]);
    expect(read((r) => r.num(null, "ms", 0, 0, 5, { ranged: true, unit: "milliseconds" })).problems).toEqual(["ms: must be a number of milliseconds from 0 to 5; using 0."]);
    expect(read((r) => r.int(2.5, "n", 0, 0, 10))).toEqual({ value: 3, problems: ["n: must be a whole number; using 3."] });
  });

  it("reads a list of strings, dropping non-strings and those past the limit", () => {
    expect(read((r) => r.strings(["a", 1, "b", "c"], "s", 2))).toEqual({ value: ["a", "b"], problems: ["s[1]: must be a string; dropped.", "s[3]: at most 2; dropped."] });
  });

  it("caps a curve only when asked (audio asks for the core's limit through audioCurve)", () => {
    const keys = Array.from({ length: 5 }, (_, i) => [i / 4, i]);
    expect((read((r) => r.curve(keys, "c")).value as unknown[]).length).toBe(5);
    const capped = read((r) => r.curve(keys, "c", { maxKeys: 3 }));
    expect((capped.value as unknown[]).length).toBe(3);
    expect(capped.problems).toEqual(["c: at most 3 keys; the rest are dropped."]);
  });
});
