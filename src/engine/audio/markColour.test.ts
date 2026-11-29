// ADR 0496: the audio formats' stored colours and their CSS, both ways, in one module.
import { describe, expect, it } from "vitest";
import { isMarkColour, isSeriesColour, markColourCss, markColourOf, seriesColourCss, seriesColourOf } from "./markColour";

describe("mark colours", () => {
  it("keep a token name or #rrggbb and draw a token as its variable", () => {
    expect(isMarkColour("warning")).toBe(true);
    expect(isMarkColour("#AABBCC")).toBe(true);
    expect(isMarkColour("var(--x)")).toBe(false);
    expect(markColourCss("series-6")).toBe("var(--series-6)");
    expect(markColourOf(" var(--warning) ")).toBe("warning");
    expect(markColourOf("#AABBCC")).toBe("#aabbcc");
    expect(markColourOf("red")).toBeNull();
  });
});

describe("series colours", () => {
  it("keep a series index 1–8 or #rrggbb and nothing else", () => {
    for (const ok of [1, 8, "#6aa8ff", "#6AA8FF"]) expect(isSeriesColour(ok)).toBe(true);
    for (const bad of [0, 9, 1.5, "3", "#abc", "var(--series-3)", null]) expect(isSeriesColour(bad)).toBe(false);
  });

  it("draw an index as its series variable and a hex as itself", () => {
    expect(seriesColourCss(6)).toBe("var(--series-6)");
    expect(seriesColourCss("#6AA8FF")).toBe("#6aa8ff");
  });

  it("store a picker's series preset as its index and a hex in lower case", () => {
    expect(seriesColourOf("var(--series-3)")).toBe(3);
    expect(seriesColourOf(" #6AA8FF ")).toBe("#6aa8ff");
    for (const c of [1, 8, "#123456"] as const) expect(seriesColourOf(seriesColourCss(c))).toBe(c);
  });

  it("store nothing for a CSS value the formats would drop (the sequence Inspector's copy kept 9 and var(--danger))", () => {
    expect(seriesColourOf("var(--series-9)")).toBeNull();
    expect(seriesColourOf("var(--series-0)")).toBeNull();
    expect(seriesColourOf("var(--danger)")).toBeNull();
    expect(seriesColourOf("red")).toBeNull();
  });
});
