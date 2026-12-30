// ADR 0461: the one colour codec — hex text and the sRGB transfer function.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatCssPercent, formatHex, linearToSrgb, opaqueHex, parseHex, srgbToLinear } from "./colorSpace";

describe("the colour codec (ADR 0461)", () => {
  it("reads every hex form the same, any case, # optional, and nothing else", () => {
    expect(parseHex("#abc")).toEqual(parseHex("#aabbcc"));
    expect(parseHex("#ABCD")).toEqual(parseHex("#aabbccdd"));
    expect(parseHex(" ff000080 ")).toEqual([1, 0, 0, 128 / 255]);
    expect(parseHex("#00ff00")).toEqual([0, 1, 0, 1]);
    for (const bad of ["red", "", "#", "#ab", "#abcde", "#1234567", "#gggggg", "#ff0000zz"]) expect(parseHex(bad)).toBeNull();
  });

  it("writes #rrggbb, adds aa only below opaque, and clamps so the text is always 7 or 9 characters", () => {
    expect(formatHex([1, 0.5, 0])).toBe("#ff8000");
    expect(formatHex([1, 0, 0], 0.5)).toBe("#ff000080");
    expect(formatHex([1, 0, 0], 0.999)).toBe("#ff0000"); // rounds to ff: dropped
    expect(formatHex([2, -1, 0.5], 1.2)).toBe("#ff0080");
    expect(formatHex([0, 0, 0], -0.5)).toBe("#00000000");
    expect(formatHex(parseHex("#12345678")!, parseHex("#12345678")![3])).toBe("#12345678");
  });

  it("reads an opaque colour as #rrggbb in any hex form, and a translucent or non-hex one as null (ADR 0496)", () => {
    expect(opaqueHex("ABC")).toBe("#aabbcc");
    expect(opaqueHex(" #6AA8FF ")).toBe("#6aa8ff");
    expect(opaqueHex("#abcf")).toBe("#aabbcc"); // the picker's copy refused the alpha forms
    expect(opaqueHex("#6aa8ffff")).toBe("#6aa8ff");
    expect(opaqueHex("#abcd")).toBeNull();
    expect(opaqueHex("#6aa8ff80")).toBeNull();
    expect(opaqueHex("blue")).toBeNull();
  });

  it("round-trips the sRGB curve and never gives NaN or leaves 0–1 going back to sRGB", () => {
    for (const c of [0, 0.02, 0.04045, 0.2, 0.5, 1]) expect(linearToSrgb(srgbToLinear(c))).toBeCloseTo(c, 6); // the two knees differ by 3e-8
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214041, 6);
    expect(linearToSrgb(-0.5)).toBe(0); // the model importer's copy gave NaN
    expect(linearToSrgb(4)).toBeCloseTo(1, 12); // the glTF light copy gave 1.85
    expect(linearToSrgb(Number.NaN)).toBe(0);
  });

  it("decodes sRGB by the table the render core's own decode is held to (ruling R131)", () => {
    const table = readFileSync(new URL("../../../native/render/testdata/colour_space/srgb_to_linear.txt", import.meta.url), "utf8");
    const pairs = table.split(/\r?\n/).filter((line) => line !== "" && !line.startsWith("#")).map((line) => line.split(" ").map(Number) as [number, number]);
    expect(pairs).toHaveLength(15);
    for (const [encoded, linear] of pairs) expect(Math.abs(srgbToLinear(encoded) - linear), `${encoded}`).toBeLessThanOrEqual(1e-14 * Math.abs(linear));
    expect(srgbToLinear(Number.NaN)).toBeNaN();
  });

  it("writes CSS rgba() with percentage channels, exact rather than rounded to bytes (ADR 0534)", () => {
    expect(formatCssPercent([1, 0.5, 0], 0.25)).toBe("rgba(100%, 50%, 0%, 0.25)");
    expect(formatCssPercent([0.25, 0.75, 1])).toBe("rgba(25%, 75%, 100%, 1)");
  });
});
