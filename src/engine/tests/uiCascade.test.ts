import { describe, expect, it } from "vitest";
import { parseStylesheet, resolveStyle } from "../ui/document/stylesheet";
import type { MarkupAttribute, MarkupElement, ResolvedValue, StyleTarget } from "../ui/document/types";
import { UIPanel, UIText } from "../ui/components";
import { Color } from "../core/math";

// ADR 0520: cascade edge cases, through the cascade's interface (`resolveStyle` over parsed rule data).

const state = { hover: false, pressed: false, focus: false, disabled: false };
const span = { start: 0, end: 0 };
const attr = (name: string, value: string): MarkupAttribute => ({ name, value, span, valueSpan: span });

/** A root `section` with one child `div.c.x` (or `tag`), resolved in order: the root, then the child. */
function cascade(css: string, child: { tag?: string; component?: typeof UIPanel | typeof UIText; attributes?: MarkupAttribute[] } = {}) {
  const sheet = parseStylesheet(css, "t.css");
  expect(sheet.problems).toEqual([]);
  const top: StyleTarget = { tag: "section", id: null, classes: ["p"], state, parent: null };
  const kid: StyleTarget = { tag: child.tag ?? "div", id: null, classes: ["c", "x"], state, parent: top };
  (top as { children?: StyleTarget[] }).children = [kid];
  (kid as { children?: StyleTarget[] }).children = [];
  const warnings: string[] = [];
  const parent = resolveStyle(top, { tag: "Panel", attributes: [], file: "t.css" }, UIPanel, [sheet], null, (w) => warnings.push(w));
  const el: MarkupElement = { tag: child.component === UIText ? "Text" : "Panel", attributes: child.attributes ?? [], file: "t.css" };
  const values: Map<string, ResolvedValue> = resolveStyle(kid, el, child.component ?? UIPanel, [sheet], parent, (w) => warnings.push(w));
  return { parent, values, warnings };
}

describe("CSS-wide keywords: inherit, initial, unset", () => {
  it("inherit takes the parent's value over an earlier declaration", () => {
    const { values, warnings } = cascade(`.p { color: #0000ff; } .c { color: #ff0000; } .c.x { color: inherit; }`, { component: UIText });
    expect(values.get("color")?.value).toEqual(Color.from("#0000ff"));
    expect(warnings).toEqual([]);
  });

  it("inherit works for a field that doesn't inherit, and for each longhand of a shorthand", () => {
    const { values } = cascade(`.p { width: 40px; padding: 6px; } .c { width: 10px; padding: 1px 2px; } .c.x { width: inherit; padding: inherit; }`);
    expect(values.get("width")?.value).toBe("40");
    expect(values.get("padding")?.value).toBe(6);
    expect(values.get("paddingTop")?.value).toBe(null);
  });

  it("initial puts the field back on its default: no inheritance, no tag default, no earlier rule", () => {
    const { values, warnings } = cascade(`.p { color: #0000ff; } .c { width: 10px; } .c.x { width: initial; color: initial; font-weight: initial; }`, { tag: "b", component: UIText });
    expect(values.has("width")).toBe(false);
    expect(values.has("color")).toBe(false);
    expect(values.has("fontWeight")).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("unset inherits an inherited field and resets one that isn't", () => {
    const { values } = cascade(`.p { color: #0000ff; width: 40px; } .c { color: #ff0000; width: 10px; } .c.x { color: unset; width: unset; }`, { component: UIText });
    expect(values.get("color")?.value).toEqual(Color.from("#0000ff"));
    expect(values.has("width")).toBe(false);
  });

  it("a later declaration overrides a keyword, and attributes take keywords too", () => {
    expect(cascade(`.c.x { width: initial; } .c.x { width: 12px; }`).values.get("width")?.value).toBe("12");
    const { values } = cascade(`.p { color: #0000ff; } .c { color: #ff0000; }`, { component: UIText, attributes: [attr("color", "inherit")] });
    expect(values.get("color")?.value).toEqual(Color.from("#0000ff"));
  });

  it("font-size: inherit is the parent's size for em", () => {
    const { values } = cascade(`.p { font-size: 20px; } .c { font-size: 40px; } .c.x { font-size: inherit; padding: 2em; }`, { tag: "small", component: UIText });
    expect(values.get("fontSize")?.value).toBe(20);
    expect(values.get("padding")?.value).toBe(40);
  });
});

describe("var() edge cases", () => {
  it("uses the fallback when the variable's own value is invalid (it names a missing variable, or itself)", () => {
    const { values, warnings } = cascade(`:root { --a: var(--missing); --self: var(--self); } .c { width: var(--a, 20px); height: var(--self, 30px); }`);
    expect(values.get("width")?.value).toBe("20");
    expect(values.get("height")?.value).toBe("30");
    expect(warnings).toEqual([]);
  });

  it("a variable's var() references resolve where it's declared, so a child's own value doesn't change an inherited one", () => {
    const { values } = cascade(`.p { --b: 10px; --a: var(--b); } .c { --b: 30px; width: var(--a); height: var(--b); }`);
    expect(values.get("width")?.value).toBe("10");
    expect(values.get("height")?.value).toBe("30");
  });
});

describe("font size for em", () => {
  it("an invalid later font-size is dropped, so em is the font size the element ends up with", () => {
    const { values } = cascade(`.c { font-size: 20px; } .c.x { font-size: bogus; padding: 2em; }`, { component: UIText });
    expect(values.get("fontSize")?.value).toBe(20);
    expect(values.get("padding")?.value).toBe(40);
  });
});

describe("CSS lexical rules: comments, property case, escapes (ADR 0585)", () => {
  it("drops comments inside values and @media preludes, as CSS's tokenizer does", () => {
    const { values, warnings } = cascade(`.c { color: #ff0000 /* brand */; } .c.x { padding: 1px /* top */ 2px; margin: 0/**/4px; } @media /* all */ all { .c { width: 3px; } }`, { component: UIText });
    expect(values.get("color")?.value).toEqual(Color.from("#ff0000"));
    expect(values.get("paddingTop")?.value).toBe(1);
    expect(values.get("paddingRight")?.value).toBe(2);
    expect(values.get("width")?.value).toBe("3");
    expect(warnings).toEqual([]);
  });

  it("reads property names case-insensitively, keeping custom properties' case", () => {
    const { values, warnings } = cascade(`.c { --Accent: #00ff00; --accent: #ff0000; } .c.x { COLOR: var(--Accent); Width: 10px; }`, { component: UIText });
    expect(values.get("color")?.value).toEqual(Color.from("#00ff00"));
    expect(values.get("width")?.value).toBe("10");
    expect(warnings).toEqual([]);
  });

  it("undoes escapes in class and id selectors", () => {
    const sheet = parseStylesheet(`.hover\\:bg { color: red; } #\\31 23 { color: red; } .w-1\\/2 { color: red; }`, "t.css");
    expect(sheet.problems).toEqual([]);
    expect(sheet.rules.map((r) => r.selectors[0].parts[0].selector)).toMatchObject([{ classes: ["hover:bg"] }, { id: "123" }, { classes: ["w-1/2"] }]);
    expect(cascade(`.\\63 { height: 6px; }`).values.get("height")?.value).toBe("6");
  });
});
