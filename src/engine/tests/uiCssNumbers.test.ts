// ADR 0473: every UI value reader takes CSS numbers, lengths, angles and ratios one way (CSS Values and Units 4): a
// number has a sign, decimals and an exponent; units match in any case; a length or an angle needs a unit except 0,
// unless the reader is one of the engine's documented bare-number conveniences (fields in px, transform angles in deg).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, Input } from "../index";
import { UIPanel } from "../ui/components";
import { parseBackgroundImage, parseCornerRadii, parseShadow } from "../ui/document/paintValues";
import { parseRotate, parseTransform } from "../ui/document/transformValues";
import { parseFilter } from "../ui/document/filterValues";
import { matchMediaQueries, parseMediaQueryList } from "../ui/document/mediaQuery";
import { buildUI, byId, loadUITestSupport } from "./uiMarkup";

beforeEach(async () => {
  Input.reset();
  await Engine.create({ headless: true });
  await loadUITestSupport();
});

describe("the cascade reads CSS numbers (ADR 0473)", () => {
  it("takes units in any case, a sign and an exponent, as paint and calc() already did", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const doc = buildUI(`<Canvas><div id="a" class="a"/></Canvas>`, {
      css: `.a { width: 10PX; min-width: 1e2px; max-width: +5px; height: 40; flex-grow: 2.5E0; aspect-ratio: 1e1 / 5 }`,
    });
    const a = byId(doc, "a", UIPanel);
    expect([a.width, a.minWidth, a.maxWidth]).toEqual(["10", "100", "5"]);
    expect(a.height).toBe("40"); // a bare number is px in a field: the engine's documented convenience
    expect(a.flexGrow).toBe(2.5);
    expect(a.aspectRatio).toBe(2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("refuses a negative ratio and one that divides by 0", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const doc = buildUI(`<Canvas><div id="a" aspect-ratio="1 / 0"/><div id="b" aspect-ratio="-2"/></Canvas>`);
    expect(byId(doc, "a", UIPanel).aspectRatio).toBe(0);
    expect(byId(doc, "b", UIPanel).aspectRatio).toBe(0);
    warn.mockRestore();
  });
});

describe("paint, transform and filter values read CSS numbers (ADR 0473)", () => {
  it("reads shadow and corner lengths with any-case units and exponents, bare numbers as px", () => {
    expect(parseShadow("1e1px 2PX 3")).toMatchObject({ ok: true, value: { offsetX: 10, offsetY: 2, blur: 3 } });
    expect(parseCornerRadii("+4px 1E1px")).toEqual({ ok: true, value: [4, 10, 4, 10] });
  });

  it("takes a gradient angle with a unit (any case) or a bare 0, and says a bare number needs a unit", () => {
    expect(parseBackgroundImage("linear-gradient(+0.25TURN, red, blue)")).toMatchObject({ ok: true, value: { angle: 90 } });
    expect(parseBackgroundImage("linear-gradient(0, red, blue)")).toMatchObject({ ok: true, value: { angle: 0 } });
    const bare = parseBackgroundImage("linear-gradient(45, red, blue)");
    expect(bare).toMatchObject({ ok: false });
    expect(!bare.ok && bare.problem).toMatch(/needs a unit/);
  });

  it("keeps bare transform angles as degrees, the engine's rotate=\"45\" convenience", () => {
    expect(parseRotate("45")).toEqual({ ok: true, value: 45 });
    expect(parseRotate("0.5TURN")).toEqual({ ok: true, value: 180 });
    expect(parseTransform("rotate(45)")).toMatchObject({ ok: true, value: { rotate: 45 } });
  });

  it("needs units on blur() and hue-rotate(), except 0, as CSS does", () => {
    expect(parseFilter("hue-rotate(90)").ok).toBe(false);
    expect(parseFilter("hue-rotate(90DEG)")).toMatchObject({ ok: true, value: { filterHueRotate: 90 } });
    expect(parseFilter("blur(4)").ok).toBe(false);
    expect(parseFilter("blur(4PX)")).toMatchObject({ ok: true, value: { filterBlur: 4 } });
    expect(parseFilter("blur(0) hue-rotate(0)").ok).toBe(true);
    expect(parseFilter("brightness(1e2%)")).toMatchObject({ ok: true, value: { filterBrightness: 1 } });
  });
});

describe("media queries read CSS numbers (ADR 0473)", () => {
  const matches = (q: string, width: number, height = 100) => matchMediaQueries(parseMediaQueryList(q), { width, height });

  it("takes exponents, signs and any-case units in lengths and ratios", () => {
    expect(matches("(min-width: 1E2PX)", 100)).toBe(true);
    expect(matches("(min-width: 1E2PX)", 99)).toBe(false);
    expect(matches("(min-width: 6.25em)", 100)).toBe(true); // em is 16px in a media query
    expect(matches("(min-aspect-ratio: 1e1 / 5)", 200)).toBe(true);
    expect(matches("(min-aspect-ratio: 1e1 / 5)", 199)).toBe(false);
  });

  it("refuses a bare non-zero length, as CSS does", () => {
    expect(() => parseMediaQueryList("(min-width: 100)", true)).toThrow(/isn't a length/);
    expect(matches("(min-width: 0)", 1)).toBe(true);
  });
});
