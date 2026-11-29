/**
 * Converting a declared value to a UI component field's type (ADR 0077, 0422, 0466; split out of the cascade by ADR
 * 0520): numbers in UI pixels, colours, vectors, asset references resolved against the document, lengths, choices, and
 * the paint and transform fields checked and normalised as they're set. Also a component's fields by name and the copy
 * each element gets of a mutable value.
 */
import { Color, Vector2 } from "../../core/math";
import { AssetRef, getFields, type FieldInfo } from "../../core/registry";
import { resolveRelative } from "../../core/projectPath";
import { isGenericFontFamily } from "../fonts";
import { matrixText, type UIAffine } from "../transform2d";
import { parseColor } from "./cssColor";
import { parsePercent, parsePx, parseRatio } from "./cssNumbers";
import { linearLength } from "./cssMath";
import { parseBackgroundImage } from "./paintValues";
import { parseRotate, parseTranslate } from "./transformValues";

/** String fields that hold a `UILength`. */
const LENGTH_FIELDS: ReadonlySet<string> = new Set(["width", "height", "top", "right", "bottom", "left", "minWidth", "minHeight", "maxWidth", "maxHeight", "flexBasis"]);
/** Length fields that take `none` (no maximum, ADR 0422). */
const NONE_LENGTH_FIELDS: ReadonlySet<string> = new Set(["maxWidth", "maxHeight"]);
/**
 * Number fields where null means "not set here" (ADR 0422): a side takes the all-sides value, `flexShrink` its
 * element kind's. `auto` and `none` write null.
 */
const NULLABLE_NUMBER_FIELDS: ReadonlySet<string> = new Set([
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "marginTop", "marginRight", "marginBottom", "marginLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
  "flexShrink",
]);

/** A number field's value: a number, or a length in px (ADR 0473: fields hold UI pixels, so a bare number is px too). */
export function parseFieldNumber(raw: string): number | undefined {
  return parsePx(raw, { bareOk: true });
}

/** `aspect-ratio` (ADR 0422): `16 / 9`, `1.5`, or `auto` or `0` (none). Undefined for anything else. */
function parseAspectRatio(raw: string): number | undefined {
  return raw === "auto" ? 0 : parseRatio(raw);
}

function unquote(raw: string): string {
  const v = raw.trim();
  return (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")) ? v.slice(1, -1) : v;
}

/**
 * The `asset:` reference a path written in the document `file` names (ADR 0466): `./x` and `../x` from the document's
 * folder, `/x` and a bare `x` from the project root, an `asset:` reference as written. Undefined for a path that
 * climbs above the project, which names nothing (the value is left out, with a warning).
 */
function documentAssetRef(file: string, path: string): string | undefined {
  if (path.startsWith("asset:")) return path;
  const relative = path.startsWith("./") || path.startsWith("../") || path.startsWith("/");
  const resolved = relative ? resolveRelative(file, path, { leadingSlash: "projectRoot" }) : path;
  return resolved === null ? undefined : `asset:${resolved}`;
}

/**
 * Convert a value as written (attribute or declaration, variables already substituted) to a field's
 * type. Undefined when it can't. `file` resolves relative asset paths (`./logo.png`).
 */
export function convertValue(raw: string, info: FieldInfo, file: string): unknown {
  const type = info.type;
  const v = raw.trim();
  const paint = PAINT_VALUES[info.name] ?? TRANSFORM_VALUES[info.name];
  if (paint) return paint(v, file);
  if (type === Number) {
    if (NULLABLE_NUMBER_FIELDS.has(info.name) && (v === "auto" || v === "none")) return null;
    if (info.name === "aspectRatio") return parseAspectRatio(v);
    return parseFieldNumber(v);
  }
  // A bare attribute (`<Canvas auto-focus>`) is true, as in HTML.
  if (type === Boolean) return v === "true" || v === "" ? true : v === "false" ? false : undefined;
  if (type === Color) return parseColor(v);
  if (type === Vector2) {
    const parts = v.split(/[\s,]+/).filter(Boolean).map(parseFieldNumber);
    if (parts.length === 1 && parts[0] !== undefined) return new Vector2(parts[0], parts[0]);
    return parts.length === 2 && parts[0] !== undefined && parts[1] !== undefined ? new Vector2(parts[0], parts[1]) : undefined;
  }
  if (type === AssetRef) {
    // ADR 0429: `font-family` names a font file or a CSS generic family (`monospace`); of a list, the first.
    if (info.name === "font") {
      const first = unquote((v.split(",")[0] ?? "").trim());
      if (isGenericFontFamily(first)) return first;
      if (!/^url\(/.test(v) && v.includes(",")) return convertValue(first, info, file);
    }
    const url = /^url\((.*)\)$/.exec(v);
    const path = unquote(url ? url[1] : v);
    return path === "" ? path : documentAssetRef(file, path);
  }
  if (type === String) {
    const s = unquote(v);
    if (LENGTH_FIELDS.has(info.name)) {
      if (s === "auto") return s;
      const pct = parsePercent(s);
      if (pct !== undefined) return `${pct}%`;
      if (s === "none" && NONE_LENGTH_FIELDS.has(info.name)) return s;
      // `calc()` mixing % and px (ADR 0422 wave 5), in the form `resolveMath` writes: the UI core resolves it at layout.
      if (linearLength(s)) return s;
      const n = parseFieldNumber(s);
      return n === undefined ? undefined : String(n);
    }
    const choices = info.options?.choices;
    if (Array.isArray(choices) && info.name !== "fontWeight") {
      const values = choices.map((c) => (typeof c === "string" ? c : (c as { value: unknown }).value));
      if (!values.includes(s)) return undefined;
    }
    return s;
  }
  return undefined;
}

// --- Paint values (ADR 0422 wave 2) --------------------------------------------------------------

/**
 * String fields whose value is CSS paint, checked and normalised as they're set: `backgroundImage` takes `none`,
 * `url()` (a relative path resolved against the file, as asset fields are) or a gradient. Undefined when invalid.
 */
const PAINT_VALUES: Readonly<Record<string, (value: string, file: string) => unknown>> = {
  backgroundImage: (value, file) => {
    const parsed = parseBackgroundImage(value);
    if (!parsed.ok) return undefined;
    if (parsed.value.kind === "none") return "";
    if (parsed.value.kind !== "url") return value;
    const path = parsed.value.path;
    const asset = documentAssetRef(file, path);
    return asset === undefined ? undefined : `url("${asset}")`;
  },
};

// --- Transform values (ADR 0422 wave 3) ---------------------------------------------------------
//
// `transform`, `translate`, `scale` and `transform-origin` are shorthands of the transform fields, expanded where they're
// declared, as the paint shorthands are (typed values, parsed by `transformValues.ts`). `rotate` is a field itself and
// takes an angle. A `transform` list folds into the fields, applied as translate, rotate, scale (`transform2d.ts`); a list
// that can't fold (a skew, `matrix()`) is held in `transformMatrix` (ADR 0430). The `translate` attribute stays HTML's localisation marker
// (ADR 0356 §4), so markup writes `transform="translate(…)"` or `translate-x`/`translate-y`.

/** A px or % length, as a transform length field stores it (`"12"`, `"50%"`). Undefined when it isn't one. */
function transformLength(value: string): string | undefined {
  if (/\s/.test(value.trim())) return undefined;
  const r = parseTranslate(value);
  return r.ok && value.trim().toLowerCase() !== "none" ? r.value.translateX : undefined;
}

/** A position along one axis: px, %, or that axis's keywords. */
function originAlong(axis: "x" | "y") {
  const keywords: Record<string, string> = axis === "x" ? { left: "0%", center: "50%", right: "100%" } : { top: "0%", center: "50%", bottom: "100%" };
  return (value: string): string | undefined => keywords[value.trim().toLowerCase()] ?? transformLength(value);
}

/** Transform fields whose values are checked and normalised as they're set (lengths, angles). Undefined when invalid. */
const TRANSFORM_VALUES: Readonly<Record<string, (value: string, file: string) => unknown>> = {
  translateX: transformLength,
  translateY: transformLength,
  transformOriginX: originAlong("x"),
  transformOriginY: originAlong("y"),
  rotate: (value) => {
    const r = parseRotate(value);
    return r.ok ? r.value : undefined;
  },
  // ADR 0430: `matrix(a, b, c, d, e, f)` (or six numbers), stored as `matrix()` text; "" or `none` for none.
  transformMatrix: (value) => {
    const v = value.trim();
    if (v === "" || v.toLowerCase() === "none") return "";
    const n = (/^matrix\(([^()]*)\)$/i.exec(v)?.[1] ?? v).split(/[\s,]+/).filter((p) => p !== "").map(Number);
    return n.length === 6 && n.every(Number.isFinite) ? matrixText(n as unknown as UIAffine) : undefined;
  },
};

const fieldMaps = new Map<abstract new (...args: never[]) => object, Map<string, FieldInfo>>();

/** A component class's fields by name. */
export function fieldsOf(component: abstract new (...args: never[]) => object): Map<string, FieldInfo> {
  let map = fieldMaps.get(component);
  if (!map) {
    map = new Map(getFields(component as never).map((f) => [f.name, f]));
    fieldMaps.set(component, map);
  }
  return map;
}

/** Colors and vectors are mutable: each element gets its own copy. */
export function cloneValue(value: unknown): unknown {
  if (value instanceof Color) return new Color(value.r, value.g, value.b, value.a);
  if (value instanceof Vector2) return new Vector2(value.x, value.y);
  return value;
}
