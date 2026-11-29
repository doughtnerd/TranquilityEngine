/**
 * A UI component's values as CSS text (ADR 0423, 0519), as the DOM's `getComputedStyle` gives them: what Svelte's
 * transitions and `animate:` read through the renderer's `measure` hook.
 */
import { Color } from "../../core/math";
import type { UIComponentType } from "../components";
import { backdropFilterFields, filterStepsOf, filterText, type UIFilterFields } from "../filters";

/**
 * `comp`'s values as CSS text by camel-case property: sizes, edges, transforms and origins in px (the size from `box`,
 * its last laid-out box, else its own fields), the transform as `translate() rotate() scale()` (`none` when it has
 * none), colours as `rgba()`. Properties UI elements don't have read as their CSS initial value.
 */
export function computedStyleOf(comp: UIComponentType, box: { readonly width: number; readonly height: number } | null): Record<string, string> {
  const c = comp as unknown as Record<string, unknown>;
  const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  /** A length field in px, its % of `of`; null for `auto`/`none`. */
  const lenPx = (v: unknown, of: number): number | null => {
    if (typeof v === "number") return v;
    if (typeof v !== "string" || v === "auto" || v === "none") return null;
    const n = parseFloat(v);
    if (!Number.isFinite(n)) return null;
    return v.trim().endsWith("%") ? (n / 100) * of : n;
  };
  const px = (n: number) => `${Math.round(n * 1e4) / 1e4}px`;
  const width = box?.width ?? lenPx(c.width, 0) ?? 0;
  const height = box?.height ?? lenPx(c.height, 0) ?? 0;
  const len = (v: unknown, of: number) => {
    const n = lenPx(v, of);
    return n === null ? String(v ?? "auto") : px(n);
  };
  const side = (field: string, all: string) => px(c[field] === null || c[field] === undefined ? num(c[all]) : num(c[field]));
  const rgba = (v: unknown, none = "rgba(0, 0, 0, 0)") =>
    v instanceof Color ? `rgba(${Math.round(v.r * 255)}, ${Math.round(v.g * 255)}, ${Math.round(v.b * 255)}, ${Math.round(v.a * 1000) / 1000})` : none;
  const tx = lenPx(c.translateX, width) ?? 0, ty = lenPx(c.translateY, height) ?? 0;
  const rotate = num(c.rotate), sx = num(c.scaleX, 1), sy = num(c.scaleY, 1);
  const parts: string[] = [];
  if (tx !== 0 || ty !== 0) parts.push(`translate(${px(tx)}, ${px(ty)})`);
  if (rotate !== 0) parts.push(`rotate(${rotate}deg)`);
  if (sx !== 1 || sy !== 1) parts.push(`scale(${sx}, ${sy})`);
  // ADR 0430: the full matrix, applied after the three.
  if (typeof c.transformMatrix === "string" && c.transformMatrix.trim() !== "") parts.push(c.transformMatrix.trim());
  const hasBorder = "borderWidth" in c;
  const border = (s: string) => (hasBorder ? side(`border${s}Width`, "borderWidth") : "0px");
  return {
    display: String(c.display ?? "flex"),
    position: String(c.positionType ?? "relative"),
    boxSizing: "border-box",
    width: px(width),
    height: px(height),
    minWidth: len(c.minWidth, width),
    minHeight: len(c.minHeight, height),
    maxWidth: len(c.maxWidth, width),
    maxHeight: len(c.maxHeight, height),
    top: len(c.top, 0),
    right: len(c.right, 0),
    bottom: len(c.bottom, 0),
    left: len(c.left, 0),
    paddingTop: side("paddingTop", "padding"),
    paddingRight: side("paddingRight", "padding"),
    paddingBottom: side("paddingBottom", "padding"),
    paddingLeft: side("paddingLeft", "padding"),
    marginTop: side("marginTop", "margin"),
    marginRight: side("marginRight", "margin"),
    marginBottom: side("marginBottom", "margin"),
    marginLeft: side("marginLeft", "margin"),
    borderTopWidth: border("Top"),
    borderRightWidth: border("Right"),
    borderBottomWidth: border("Bottom"),
    borderLeftWidth: border("Left"),
    opacity: String(num(c.opacity, 1)),
    visibility: c.visible === false ? "hidden" : "visible",
    overflow: String(c.overflow ?? "visible"),
    zIndex: num(c.zIndex) === 0 ? "auto" : String(c.zIndex),
    transform: parts.length ? parts.join(" ") : "none",
    transformOrigin: `${px(lenPx(c.transformOriginX, width) ?? width / 2)} ${px(lenPx(c.transformOriginY, height) ?? height / 2)}`,
    backgroundColor: rgba(c.backgroundColor),
    color: rgba(c.color, "rgba(0, 0, 0, 1)"),
    fontSize: px(num(c.fontSize, 16)),
    // ADR 0430: the filter fields as CSS (their fixed order); SVG stroke properties belong to SVG shapes, not elements.
    filter: filterText(filterStepsOf(c as Partial<UIFilterFields>)),
    // ADR 0432: the backdrop fields as CSS, the same way.
    backdropFilter: filterText(filterStepsOf(backdropFilterFields(c))),
    zoom: "1",
    strokeLinecap: "butt",
    strokeWidth: "1px",
  };
}
