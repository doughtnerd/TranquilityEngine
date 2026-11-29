/**
 * Shorthand properties (ADR 0422 waves 1-3, 0430, 0432; gathered from the cascade by ADR 0520): what each one sets and
 * how a value expands to its longhand fields, where it is declared, so the cascade orders it with the longhands as CSS
 * does. `declaredFields` is the one way a declaration (a rule's, an attribute's, a keyframe's) becomes field values.
 */
import type { FieldInfo } from "../../core/registry";
import { UI_TYPES } from "../components";
import { parseColor } from "./cssColor";
import { parseNumber } from "./cssNumbers";
import { convertValue, fieldsOf, parseFieldNumber } from "./fieldValues";
import { FILTER_FIELDS, parseFilter } from "./filterValues";
import { parseCornerRadii, parseShadow } from "./paintValues";
import { parseScale, parseTransform, parseTransformOrigin, parseTranslate } from "./transformValues";

/** The fields a typed shorthand sets, with their values; or why the value can't be read. */
type PaintExpansion = { readonly ok: true; readonly fields: readonly (readonly [string, unknown])[] } | { readonly ok: false; readonly problem: string };

/** A shorthand that sets typed values (paint, ADR 0422 wave 2; transforms, wave 3; filters, 0430; white space, 0432). */
interface TypedShorthand {
  /** Every field it can set. */
  readonly longhands: readonly string[];
  expand(value: string): PaintExpansion;
}

const CORNERS = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"] as const;

function shadow(prefix: "boxShadow" | "textShadow"): TypedShorthand {
  return {
    longhands: [`${prefix}Color`, `${prefix}OffsetX`, `${prefix}OffsetY`, `${prefix}Blur`],
    expand(value) {
      const s = parseShadow(value);
      if (!s.ok) return s;
      const { offsetX, offsetY, blur, color } = s.value;
      return { ok: true, fields: [[`${prefix}Color`, color], [`${prefix}OffsetX`, offsetX], [`${prefix}OffsetY`, offsetY], [`${prefix}Blur`, blur]] };
    },
  };
}

/**
 * Paint shorthands (camelCase property to its expansion): `box-shadow` and `text-shadow` set their colour, offset and
 * blur fields; `border-radius` with one value sets `borderRadius` and puts every corner back on it (-1), and with two
 * to four sets the corners, in CSS order.
 */
const PAINT_SHORTHANDS: ReadonlyMap<string, TypedShorthand> = new Map([
  ["boxShadow", shadow("boxShadow")],
  ["textShadow", shadow("textShadow")],
  [
    "borderRadius",
    {
      longhands: ["borderRadius", ...CORNERS],
      expand(value: string): PaintExpansion {
        const r = parseCornerRadii(value);
        if (!r.ok) return r;
        if (value.trim().split(/\s+/).length === 1) return { ok: true, fields: [["borderRadius", r.value[0]], ...CORNERS.map((c) => [c, -1] as const)] };
        return { ok: true, fields: CORNERS.map((c, i) => [c, r.value[i]] as const) };
      },
    },
  ],
]);

/** True for a property (camelCase) that's a paint shorthand rather than one field. */
export function isPaintShorthand(property: string): boolean {
  return PAINT_SHORTHANDS.has(property);
}

/** A paint shorthand's longhand fields and values (`box-shadow: 0 2px 4px #0008` sets `boxShadowOffsetY` to 2, and so on). */
export function expandPaintShorthand(property: string, value: string): PaintExpansion {
  const paint = PAINT_SHORTHANDS.get(property);
  return paint ? paint.expand(value) : { ok: false, problem: `${property} isn't a paint shorthand.` };
}

// --- Transform values (ADR 0422 wave 3) ---------------------------------------------------------
//
// `transform`, `translate`, `scale` and `transform-origin` are shorthands of the transform fields, expanded where they're
// declared, as the paint shorthands are (typed values, parsed by `transformValues.ts`). `rotate` is a field itself and
// takes an angle. A `transform` list folds into the fields, applied as translate, rotate, scale (`transform2d.ts`); a list
// that can't fold (a skew, `matrix()`) is held in `transformMatrix` (ADR 0430). The `translate` attribute stays HTML's localisation marker
// (ADR 0356 §4), so markup writes `transform="translate(…)"` or `translate-x`/`translate-y`.

const fieldsFrom = (r: { ok: true; value: object } | { ok: false; problem: string }): PaintExpansion => (r.ok ? { ok: true, fields: Object.entries(r.value) } : r);

const typed = (longhands: readonly string[], parse: (value: string) => { ok: true; value: object } | { ok: false; problem: string }): TypedShorthand => ({
  longhands,
  expand: (value) => fieldsFrom(parse(value)),
});

/** ADR 0432: a filter field's `backdrop-filter` counterpart (`filterBlur` → `backdropBlur`). */
export const backdropField = (filterField: string): string => `backdrop${filterField.slice("filter".length)}`;
/** ADR 0432: every field `backdrop-filter` sets. */
export const BACKDROP_FIELDS: readonly string[] = FILTER_FIELDS.map(backdropField);

/**
 * Transform shorthands (into the transform fields), ADR 0430's `filter` (every filter field, `filterValues.ts`) and ADR
 * 0432's `backdrop-filter` (`filter`'s functions into the backdrop fields).
 */
const TRANSFORM_AND_FILTER_SHORTHANDS: ReadonlyMap<string, TypedShorthand> = new Map([
  ["transform", typed(["translateX", "translateY", "scaleX", "scaleY", "rotate", "transformMatrix"], parseTransform)],
  ["translate", typed(["translateX", "translateY"], parseTranslate)],
  ["scale", typed(["scaleX", "scaleY"], parseScale)],
  ["transformOrigin", typed(["transformOriginX", "transformOriginY"], parseTransformOrigin)],
  ["filter", typed(FILTER_FIELDS, parseFilter)],
  [
    "backdropFilter",
    {
      longhands: BACKDROP_FIELDS,
      expand(value: string): PaintExpansion {
        const r = parseFilter(value);
        return r.ok ? { ok: true, fields: Object.entries(r.value).map(([k, v]) => [backdropField(k), v] as const) } : r;
      },
    },
  ],
]);

// --- White space (ADR 0432) ----------------------------------------------------------------------
//
// `white-space` is a shorthand of `white-space-collapse` and `text-wrap-mode` (CSS Text 4), both inherited text fields
// (`INHERITED_FIELDS`). It takes the CSS 2 keywords (`normal`, `nowrap`, `pre`, `pre-wrap`, `pre-line`, `break-spaces`)
// or the longhands' values in either order (`preserve nowrap`); `text-wrap` takes `wrap` or `nowrap` (its style values,
// `balance`, `pretty` and `stable`, wrap as `wrap` does).

const COLLAPSE_VALUES: ReadonlySet<string> = new Set(["collapse", "preserve", "preserve-breaks", "break-spaces"]);
const WRAP_MODE_VALUES: ReadonlySet<string> = new Set(["wrap", "nowrap"]);
/** `white-space`'s CSS 2 keywords as their longhands' values. */
const WHITE_SPACE_KEYWORDS: Readonly<Record<string, readonly [collapse: string, wrap: string]>> = {
  normal: ["collapse", "wrap"],
  nowrap: ["collapse", "nowrap"],
  pre: ["preserve", "nowrap"],
  "pre-wrap": ["preserve", "wrap"],
  "pre-line": ["preserve-breaks", "wrap"],
  "break-spaces": ["break-spaces", "wrap"],
};

const WHITE_SPACE_SHORTHANDS: ReadonlyMap<string, TypedShorthand> = new Map([
  [
    "whiteSpace",
    {
      longhands: ["whiteSpaceCollapse", "textWrapMode"],
      expand(value: string): PaintExpansion {
        const parts = value.trim().toLowerCase().split(/\s+/);
        const keyword = parts.length === 1 && Object.prototype.hasOwnProperty.call(WHITE_SPACE_KEYWORDS, parts[0]) ? WHITE_SPACE_KEYWORDS[parts[0]] : null;
        if (keyword) return { ok: true, fields: [["whiteSpaceCollapse", keyword[0]], ["textWrapMode", keyword[1]]] };
        let collapse = "collapse", wrap = "wrap", seen = 0;
        for (const p of parts) {
          if (COLLAPSE_VALUES.has(p) && !(seen & 1)) (collapse = p), (seen |= 1);
          else if (WRAP_MODE_VALUES.has(p) && !(seen & 2)) (wrap = p), (seen |= 2);
          else return { ok: false, problem: "isn't a white-space value (normal, nowrap, pre, pre-wrap, pre-line, break-spaces, or a white-space-collapse and a text-wrap-mode value)." };
        }
        return { ok: true, fields: [["whiteSpaceCollapse", collapse], ["textWrapMode", wrap]] };
      },
    },
  ],
  [
    "textWrap",
    {
      longhands: ["textWrapMode"],
      expand(value: string): PaintExpansion {
        const parts = value.trim().toLowerCase().split(/\s+/);
        const mode = parts.find((p) => WRAP_MODE_VALUES.has(p)) ?? "wrap";
        if (!parts.every((p) => WRAP_MODE_VALUES.has(p) || p === "balance" || p === "pretty" || p === "stable" || p === "auto")) return { ok: false, problem: "isn't a text-wrap value (wrap, nowrap, balance, pretty, stable)." };
        return { ok: true, fields: [["textWrapMode", mode]] };
      },
    },
  ],
]);

/** Every typed shorthand by the field name it's written as. */
const TYPED_SHORTHANDS: ReadonlyMap<string, TypedShorthand> = new Map([...PAINT_SHORTHANDS, ...TRANSFORM_AND_FILTER_SHORTHANDS, ...WHITE_SPACE_SHORTHANDS]);

// --- Shorthands (ADR 0422 wave 1) ---------------------------------------------------------------
//
// A shorthand (`padding: 4px 8px`, `border: 2px solid #fff`, `flex: 1 1 0`) expands to its longhand fields where it
// is declared, in an attribute or a rule, so the cascade orders it with the longhands as CSS does: whichever comes
// later (by specificity, then order; attributes after rules) wins for each longhand. `padding`, `margin` and
// `borderWidth` are fields too, the all-sides values: one value sets that field and clears the sides (null: take it),
// two to four set the sides.

/** One longhand of an expansion: its field and the value to convert, or null to write null (a side that takes the all-sides value). */
type Longhand = readonly [field: string, raw: string | null];

interface Shorthand {
  /** Every field it can set. */
  readonly longhands: readonly string[];
  /** The longhands a value sets; null when the value isn't valid for it. */
  expand(value: string): Longhand[] | null;
}

/** A value's space-separated parts, keeping parenthesised groups (`rgb(1, 2, 3)`) whole. */
function valueParts(value: string): string[] {
  const out: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of value.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) out.push(current);
      current = "";
    } else current += ch;
  }
  if (current) out.push(current);
  return out;
}

const SIDES = ["Top", "Right", "Bottom", "Left"] as const;

/** CSS's one to four values as top, right, bottom, left. */
function fourSides(parts: readonly string[]): [string, string, string, string] | null {
  const [a, b = a, c = a, d = b] = parts;
  return parts.length >= 1 && parts.length <= 4 ? [a, b, c, d] : null;
}

/** `padding`, `margin`, `border-width`: one value is the all-sides field (sides cleared), two to four the sides. */
function edgeShorthand(all: string, side: (s: (typeof SIDES)[number]) => string): Shorthand {
  const sides = SIDES.map(side);
  return {
    longhands: [all, ...sides],
    expand(value) {
      const parts = valueParts(value);
      if (parts.length === 1) return [[all, parts[0]], ...sides.map((s): Longhand => [s, null])];
      const four = fourSides(parts);
      return four ? sides.map((s, i): Longhand => [s, four[i]]) : null;
    },
  };
}

const BORDER_STYLES: ReadonlySet<string> = new Set(["solid", "none", "hidden"]);

/**
 * `border: <width> <style> <colour>`, any order, each optional: the width on every side (`medium`, 3, when only a
 * style is given), `solid`, or `none`/`hidden` for no border, and the colour.
 */
const BORDER: Shorthand = {
  longhands: ["borderWidth", ...SIDES.map((s) => `border${s}Width`), "borderColor"],
  expand(value) {
    let width: string | null = null, style: string | null = null, color: string | null = null;
    for (const part of valueParts(value)) {
      const p = part.toLowerCase();
      if (BORDER_STYLES.has(p) && style === null) style = p;
      else if (parseFieldNumber(p) !== undefined && width === null) width = p;
      else if (p === "medium" || p === "thin" || p === "thick") width = p === "thin" ? "1" : p === "thick" ? "5" : "3";
      else if (parseColor(p) && color === null) color = part;
      else return null;
    }
    if (width === null && style === null && color === null) return null;
    const w = style === "none" || style === "hidden" ? "0" : (width ?? "3");
    const out: Longhand[] = [["borderWidth", w], ...SIDES.map((s): Longhand => [`border${s}Width`, null])];
    if (color !== null) out.push(["borderColor", color]);
    return out;
  },
};

/** A flex grow or shrink factor: a number, not negative. */
const isFlexNumber = (p: string) => (parseNumber(p) ?? -1) >= 0;

/**
 * `flex: <grow> <shrink> <basis>`, as CSS reads it: `none` (0 0 auto), `auto` (1 1 auto), `initial` (0 1 auto),
 * one number (that grow, 1, 0), one length (1 1 that basis), two numbers (grow shrink 0), a number and a length
 * (grow 1 basis), or all three.
 */
const FLEX: Shorthand = {
  longhands: ["flexGrow", "flexShrink", "flexBasis"],
  expand(value) {
    const parts = valueParts(value);
    const of = (grow: string, shrink: string, basis: string): Longhand[] => [["flexGrow", grow], ["flexShrink", shrink], ["flexBasis", basis]];
    if (parts.length === 1) {
      const p = parts[0];
      if (p === "none") return of("0", "0", "auto");
      if (p === "auto") return of("1", "1", "auto");
      if (p === "initial") return of("0", "1", "auto");
      return isFlexNumber(p) ? of(p, "1", "0") : of("1", "1", p);
    }
    if (parts.length === 2) {
      const [a, b] = parts;
      if (!isFlexNumber(a)) return null;
      return isFlexNumber(b) ? of(a, b, "0") : of(a, "1", b);
    }
    if (parts.length === 3 && isFlexNumber(parts[0]) && isFlexNumber(parts[1])) return of(parts[0], parts[1], parts[2]);
    return null;
  },
};

/**
 * ADR 0427: `overflow: <x> [<y>]`: one value is the field itself (both axes, the axes' own fields cleared), two set
 * `overflowX` and `overflowY`. CSS's `clip` is `hidden` here.
 */
const OVERFLOW: Shorthand = {
  longhands: ["overflow", "overflowX", "overflowY"],
  expand(value) {
    const parts = valueParts(value).map((p) => (p.toLowerCase() === "clip" ? "hidden" : p.toLowerCase()));
    if (parts.length === 1) return [["overflow", parts[0]], ["overflowX", null], ["overflowY", null]];
    if (parts.length === 2) return [["overflowX", parts[0]], ["overflowY", parts[1]]];
    return null;
  },
};

/** ADR 0427: `scrollbar-color: <thumb> <track>`, or `auto` (the defaults). */
const SCROLLBAR_COLOR: Shorthand = {
  longhands: ["scrollbarThumbColor", "scrollbarTrackColor"],
  expand(value) {
    const parts = valueParts(value);
    if (parts.length === 1 && parts[0].toLowerCase() === "auto") return [["scrollbarThumbColor", null], ["scrollbarTrackColor", null]];
    return parts.length === 2 ? [["scrollbarThumbColor", parts[0]], ["scrollbarTrackColor", parts[1]]] : null;
  },
};

/** ADR 0432: `scroll-padding`/`scroll-margin`'s `auto` is no inset here. */
const scrollInset = (p: string) => (p.toLowerCase() === "auto" ? "0" : p);

/** ADR 0432: `scroll-padding` and `scroll-margin`: one to four values to the sides (`auto` is 0). */
function scrollEdges(prefix: "scrollPadding" | "scrollMargin"): Shorthand {
  const sides = SIDES.map((s) => `${prefix}${s}`);
  return {
    longhands: sides,
    expand(value) {
      const four = fourSides(valueParts(value).map(scrollInset));
      return four ? sides.map((s, i): Longhand => [s, four[i]]) : null;
    },
  };
}

/** ADR 0432: `scroll-padding-block`/`-inline` (and the margins'): `<start> [<end>]` on the vertical or horizontal sides. */
function scrollAxisEdges(prefix: "scrollPadding" | "scrollMargin", axis: "block" | "inline"): Shorthand {
  const [a, b] = axis === "block" ? [`${prefix}Top`, `${prefix}Bottom`] : [`${prefix}Left`, `${prefix}Right`];
  return {
    longhands: [a, b],
    expand(value) {
      const parts = valueParts(value).map(scrollInset);
      return parts.length === 1 || parts.length === 2 ? [[a, parts[0]], [b, parts[1] ?? parts[0]]] : null;
    },
  };
}

const SNAP_AXES: ReadonlySet<string> = new Set(["x", "y", "block", "inline", "both"]);

/** ADR 0432: `scroll-snap-type: none | <axis> [mandatory | proximity]` (`scrollSnapAxis`, `scrollSnapStrictness`). */
const SCROLL_SNAP_TYPE: Shorthand = {
  longhands: ["scrollSnapAxis", "scrollSnapStrictness"],
  expand(value) {
    const parts = valueParts(value).map((p) => p.toLowerCase());
    if (parts.length === 1 && parts[0] === "none") return [["scrollSnapAxis", "none"], ["scrollSnapStrictness", "proximity"]];
    if (parts.length < 1 || parts.length > 2 || !SNAP_AXES.has(parts[0])) return null;
    const strictness = parts[1] ?? "proximity";
    return strictness === "mandatory" || strictness === "proximity" ? [["scrollSnapAxis", parts[0]], ["scrollSnapStrictness", strictness]] : null;
  },
};

/** ADR 0432: `scroll-snap-align: <block> [<inline>]` (one value both). */
const SCROLL_SNAP_ALIGN: Shorthand = {
  longhands: ["scrollSnapAlignBlock", "scrollSnapAlignInline"],
  expand(value) {
    const parts = valueParts(value).map((p) => p.toLowerCase());
    return parts.length === 1 || parts.length === 2 ? [["scrollSnapAlignBlock", parts[0]], ["scrollSnapAlignInline", parts[1] ?? parts[0]]] : null;
  },
};

/** ADR 0432: `scrollbar-gutter: auto | stable | stable both-edges` (either order). */
const SCROLLBAR_GUTTER: Shorthand = {
  longhands: ["scrollbarGutter"],
  expand(value) {
    const parts = valueParts(value).map((p) => p.toLowerCase()).sort();
    const key = parts.join(" ");
    if (key === "auto" || key === "stable") return [["scrollbarGutter", key]];
    return key === "both-edges stable" ? [["scrollbarGutter", "stable both-edges"]] : null;
  },
};

/** Shorthand properties by the field name they're written as (`border-width` → `borderWidth`). */
const SHORTHANDS: ReadonlyMap<string, Shorthand> = new Map([
  ["padding", edgeShorthand("padding", (s) => `padding${s}`)],
  ["margin", edgeShorthand("margin", (s) => `margin${s}`)],
  ["borderWidth", edgeShorthand("borderWidth", (s) => `border${s}Width`)],
  ["border", BORDER],
  ["flex", FLEX],
  ["overflow", OVERFLOW],
  ["scrollbarColor", SCROLLBAR_COLOR],
  ["scrollbarGutter", SCROLLBAR_GUTTER],
  ["scrollSnapType", SCROLL_SNAP_TYPE],
  ["scrollSnapAlign", SCROLL_SNAP_ALIGN],
  ["scrollPadding", scrollEdges("scrollPadding")],
  ["scrollMargin", scrollEdges("scrollMargin")],
  ["scrollPaddingBlock", scrollAxisEdges("scrollPadding", "block")],
  ["scrollPaddingInline", scrollAxisEdges("scrollPadding", "inline")],
  ["scrollMarginBlock", scrollAxisEdges("scrollMargin", "block")],
  ["scrollMarginInline", scrollAxisEdges("scrollMargin", "inline")],
]);

// --- What callers use ------------------------------------------------------------------------------

/** True for a shorthand that sets typed values (`box-shadow`, `transform`, `filter`, `white-space`…), camelCase. */
export function isTypedShorthand(property: string): boolean {
  return TYPED_SHORTHANDS.has(property);
}

/** True when `name` is a plain shorthand that sets one of `fields` (a Text has no border, so `border` on it sets nothing). */
export function shorthandApplies(name: string, fields: ReadonlyMap<string, FieldInfo>): boolean {
  return SHORTHANDS.get(name)?.longhands.some((f) => fields.has(f)) ?? false;
}

/** The longhand fields of a shorthand property (camelCase), or null when it isn't one. */
export function longhandsOf(property: string): readonly string[] | null {
  return SHORTHANDS.get(property)?.longhands ?? TYPED_SHORTHANDS.get(property)?.longhands ?? null;
}

let knownFields: Set<string> | null = null;
/** True for a UI component's field or a shorthand (`border`, `flex`): properties outside these are unknown. */
export function isKnownProperty(name: string): boolean {
  knownFields ??= new Set(UI_TYPES.flatMap((t) => [...fieldsOf(t).keys()]));
  return knownFields.has(name) || TYPED_SHORTHANDS.has(name) || SHORTHANDS.has(name);
}

/**
 * The field values a declaration of `field` (camelCase; variables, relative lengths and math already worked out) gives
 * an element with `fields`: a shorthand's longhands this element has (a typed shorthand's also those `alsoKeep` takes,
 * fields it only passes on), or the one field converted. `problem` says why a value can't be read, or is null when it
 * simply isn't valid for the property (callers word that themselves). Nothing for a field the element lacks.
 */
export function declaredFields(
  field: string,
  value: string,
  fields: ReadonlyMap<string, FieldInfo>,
  file: string,
  alsoKeep: (field: string) => boolean = () => false,
): { readonly ok: true; readonly fields: readonly (readonly [string, unknown])[] } | { readonly ok: false; readonly problem: string | null } {
  const typed = TYPED_SHORTHANDS.get(field);
  if (typed) {
    const expanded = typed.expand(value);
    return expanded.ok ? { ok: true, fields: expanded.fields.filter(([f]) => fields.has(f) || alsoKeep(f)) } : expanded;
  }
  const shorthand = SHORTHANDS.get(field);
  if (shorthand) {
    const longhands = shorthand.expand(value);
    if (!longhands) return { ok: false, problem: null };
    const out: [string, unknown][] = [];
    for (const [f, raw] of longhands) {
      const info = fields.get(f);
      if (!info) continue;
      const v = raw === null ? null : convertValue(raw, info, file);
      if (v === undefined) return { ok: false, problem: null };
      out.push([f, v]);
    }
    return { ok: true, fields: out };
  }
  const info = fields.get(field);
  if (!info) return { ok: true, fields: [] };
  const v = convertValue(value, info, file);
  return v === undefined ? { ok: false, problem: null } : { ok: true, fields: [[field, v]] };
}
