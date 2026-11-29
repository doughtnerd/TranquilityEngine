/**
 * What pseudo-elements style on a hosted element itself (ADR 0432, 0519): `::placeholder` and `::selection` as entries
 * of its resolved style, form controls' part pseudo-elements as its parts, and which element kinds generate
 * `::before`/`::after` (the tree's styler makes those).
 */
import { Color } from "../../core/math";
import { UIInputField, UIPanel, UIText } from "../components";
import { setUIPartStyles, type UIPartStyle } from "../formParts";
import { parsePx } from "../document/cssNumbers";
import type { ResolvedValue, UIPseudoElement, UITag } from "../document/types";
import type { Cascade } from "./hostCascade";
import { pseudoTarget, type UIHostElement } from "./hostElement";
import type { HostSheets } from "./hostStyles";
import { defaultOf, type ComponentClass } from "./hostValues";
import { warn } from "./hostWarnings";

/** ADR 0432: the element kinds that generate `::before`/`::after` (as in CSS, not replaced elements, controls or media). */
const GENERATES: ReadonlySet<UITag> = new Set<UITag>(["Panel", "Text", "Button", "Label", "Form"]);

/** Whether an element kind generates `::before`/`::after`. */
export function generatesContent(uiTag: UITag): boolean {
  return GENERATES.has(uiTag);
}

/** ADR 0432: form controls' part pseudo-elements, by the kind they style. */
const PART_ELEMENTS: Readonly<Partial<Record<UITag, readonly UIPseudoElement[]>>> = {
  Slider: ["-webkit-slider-thumb", "-webkit-slider-runnable-track"],
  Progress: ["-webkit-progress-bar", "-webkit-progress-value"],
  Meter: ["-webkit-meter-optimum-value", "-webkit-meter-suboptimum-value", "-webkit-meter-even-less-good-value"],
  Toggle: ["checkmark"],
  Radio: ["checkmark"],
  Select: ["picker-icon"],
};

/** A value a pseudo-element rule declares itself (not one it inherits or defaults to). */
type OwnValue = (map: ReadonlyMap<string, ResolvedValue>, field: string) => ResolvedValue | undefined;

/**
 * ADR 0432: what `::placeholder`, `::selection` and form part pseudo-elements style on `el` itself. The first two become
 * entries of its `resolved` style (`placeholderColor`, `placeholderFontStyle`, `selectionColor`,
 * `selectionBackgroundColor`), applied, transitioned and reset as its own fields are; only what a pseudo-element rule
 * declares counts (not what it inherits), so the fields' own values stay the defaults. Parts go to the control's parts
 * (`setUIPartStyles`).
 */
export function applyPseudoElementStyles(el: UIHostElement, resolved: Map<string, ResolvedValue>, P: Cascade, sheets: HostSheets): void {
  const c = el._comp;
  const used = sheets.pseudoElements;
  const style = (which: UIPseudoElement, type: ComponentClass) => P.resolveStyle(pseudoTarget(el, which), { tag: el.uiTag, attributes: [], file: el._markup.file }, type, sheets.sheets, resolved, warn);
  const own: OwnValue = (map, field) => {
    const v = map.get(field);
    return v && v.source.kind !== "inherited" && v.source.kind !== "default" ? v : undefined;
  };
  const set = (field: string, value: unknown, source: ResolvedValue["source"]) => resolved.set(field, { field, value, source });
  if ((c instanceof UIInputField || c instanceof UIText) && used.has("selection")) {
    const r = style("selection", UIText);
    const color = own(r, "color"), background = own(r, "backgroundColor");
    if (color) set("selectionColor", color.value, color.source);
    if (background) set("selectionBackgroundColor", background.value, background.source);
  }
  if (c instanceof UIInputField && used.has("placeholder")) {
    const r = style("placeholder", UIText);
    const color = own(r, "color"), opacity = own(r, "opacity"), fontStyle = own(r, "fontStyle");
    if (color || opacity) {
      // `opacity` fades the placeholder's colour (as Firefox's user-agent sheet does), over its own or the default.
      const base = (color?.value ?? resolved.get("placeholderColor")?.value ?? defaultOf(el._comp.constructor as ComponentClass, "placeholderColor")) as Color;
      const a = typeof opacity?.value === "number" ? Math.min(1, Math.max(0, opacity.value)) : 1;
      set("placeholderColor", new Color(base.r, base.g, base.b, base.a * a), (color ?? opacity)!.source);
    }
    if (fontStyle) set("placeholderFontStyle", fontStyle.value, fontStyle.source);
  }
  const parts = PART_ELEMENTS[el.uiTag];
  if (parts) {
    let styles: Partial<Record<UIPseudoElement, UIPartStyle>> | null = null;
    for (const name of parts) {
      if (!used.has(name)) continue;
      const part = partStyleOf(style(name, UIPanel), own, P);
      if (part) (styles ??= {})[name] = part;
    }
    if (styles || el._parts) {
      el._parts = styles;
      setUIPartStyles(c, styles);
    }
  }
}

/** ADR 0432: a form part's style from its pseudo-element's resolved style (as a panel), or null when it declares nothing. */
function partStyleOf(r: ReadonlyMap<string, ResolvedValue>, own: OwnValue, P: Cascade): UIPartStyle | null {
  const out: { -readonly [K in keyof UIPartStyle]: UIPartStyle[K] } = {};
  const num = (field: string) => {
    const v = own(r, field)?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  const px = (field: string) => {
    const v = own(r, field)?.value;
    return typeof v === "string" ? parsePx(v, { bareOk: true }) : undefined;
  };
  const color = (field: string) => {
    const v = own(r, field);
    if (!v) return undefined;
    if (v.value instanceof Color || v.value === null) return v.value;
    return typeof v.value === "string" ? (P.parseColor(v.value) ?? undefined) : undefined;
  };
  const background = color("backgroundColor");
  if (background !== undefined) out.background = background;
  const fg = color("color");
  if (fg) out.color = fg;
  const radius = num("borderRadius") ?? num("borderTopLeftRadius");
  if (radius !== undefined && radius >= 0) out.radius = radius;
  const bw = num("borderWidth") ?? num("borderTopWidth");
  if (bw !== undefined) out.borderWidth = bw;
  const bc = color("borderColor");
  if (bc) out.borderColor = bc;
  const w = px("width"), h = px("height");
  if (w !== undefined) out.width = w;
  if (h !== undefined) out.height = h;
  const sc = color("boxShadowColor");
  if (sc !== undefined) out.shadow = sc ? { color: sc, x: num("boxShadowOffsetX") ?? 0, y: num("boxShadowOffsetY") ?? 0, blur: num("boxShadowBlur") ?? 0 } : null;
  const opacity = num("opacity");
  if (opacity !== undefined) out.opacity = opacity;
  return Object.keys(out).length ? out : null;
}
