/**
 * ADR 0515: how a UI element's fields become its layout node's properties (ADR 0434: Taffy). Each value goes to the
 * layout engine only when it differs from what the node was last given (`Entry.applied`, by slot). Not public API.
 */
import type { LayoutContent, LayoutEdge, LayoutFlexDirection, LayoutItems, LayoutWrap } from "./taffy/layoutTree";
import type { UICanvas, UIComponentType } from "./components";
import { clipsChildren, flexShrinkOf, isUserScroller, overflowAxes, userScrollsAxis } from "./elementKinds";
import { canvasScale, uiBorderEdges, uiEdges, uiLength, uiLimit, type UICalcLength } from "./layout";
import type { UIScrollable } from "./scrolling";
import { ALIGN_CONTENT, ALIGN_ITEMS, ALIGN_SELF, FLEX_DIRECTIONS, FLEX_WRAPS, JUSTIFY_CONTENT, oneOf } from "./layoutKeywords";
import { directionOf, type CanvasEntry, type Entry } from "./coreEntries";

/** ADR 0427: scrollbar thickness in UI pixels by `scrollbarWidth`. */
export const SCROLLBAR_WIDTH = { auto: 10, thin: 6, none: 0 } as const;

const EDGES: readonly LayoutEdge[] = ["top", "right", "bottom", "left"];
type LengthValue = number | `${number}%` | UICalcLength | "auto" | undefined;

/** A finite number, else 0. */
export function finite(n: number): number {
  return Number.isFinite(n) ? n : 0;
}

/** A length as a value `applyProperties` can compare with what it last set (a `calc()` by its two numbers). */
function lengthKey(v: LengthValue): string | number | undefined {
  return typeof v === "object" ? `calc(${v.percent}% + ${v.px}px)` : v;
}

/** ADR 0427: true when the player scrolls `parent` along its flex direction (its children then keep their size along it). */
function scrollsMainAxis(parent: Entry | null): boolean {
  if (!parent || parent.kind === "canvas") return false;
  const c = parent.comp as UIScrollable;
  const axes = overflowAxes(c);
  const row = c.flexDirection === "row" || c.flexDirection === "row-reverse";
  return userScrollsAxis(row ? axes.x : axes.y);
}

/** ADR 0432: the scrollbar gutter `scrollbar-gutter: stable` reserves on each side (UI pixels): the bar's side (left in `rtl`), or both. */
export function gutterOf(c: UIScrollable, rtl: boolean): { left: number; right: number } {
  const g = c.scrollbarGutter;
  if ((g !== "stable" && g !== "stable both-edges") || !clipsChildren(c)) return { left: 0, right: 0 };
  const t = SCROLLBAR_WIDTH[c.scrollbarWidth] ?? SCROLLBAR_WIDTH.auto;
  if (g === "stable both-edges") return { left: t, right: t };
  return rtl ? { left: t, right: 0 } : { left: 0, right: t };
}

/** A canvas's scale and size in UI pixels for a drawing canvas of `width × height` CSS pixels, given to its layout root. */
export function applyCanvas(canvas: CanvasEntry, width: number, height: number): void {
  const c: UICanvas = canvas.comp;
  if (c.mode === "world") {
    canvas.scale = 1;
    canvas.width = c.referenceResolution.x;
    canvas.height = c.referenceResolution.y;
  } else {
    const s = canvasScale(width, height, c.referenceResolution.x, c.referenceResolution.y, c.matchHeight);
    canvas.scale = s;
    canvas.width = width / s;
    canvas.height = height / s;
  }
  // Only what changed goes to the layout engine, as for elements (its direction is the initial row).
  const n = canvas.node;
  const last = canvas.applied;
  if (last[0] !== canvas.width) n.setWidth((last[0] = canvas.width));
  if (last[1] !== canvas.height) n.setHeight((last[1] = canvas.height));
  const display = c.isActiveAndEnabled ? "flex" : "none";
  if (last[2] !== display) n.setDisplay((last[2] = display));
}

/** An element's layout properties, given to its node (a canvas's are `applyCanvas`'s). */
export function applyProperties(entry: Entry): void {
  if (entry.kind === "canvas") return;
  const c = entry.comp as Exclude<UIComponentType, UICanvas>;
  const n = entry.node;
  // Each value goes to the layout engine only when it differs from what the node was last given: a setter is
  // a call into WebAssembly, and about twenty per element every frame added up (ADR 0075 notes).
  const last = entry.applied;
  const put = (slot: number, value: unknown): boolean => {
    if (last[slot] === value) return false;
    last[slot] = value;
    return true;
  };
  let v: unknown;
  if (put(0, (v = c.isActiveAndEnabled && c.display !== "none" ? "flex" : "none"))) n.setDisplay(v as "flex" | "none");
  if (put(1, (v = oneOf(c.flexDirection, FLEX_DIRECTIONS, "row")))) n.setFlexDirection(v as LayoutFlexDirection);
  if (put(2, (v = oneOf(c.justifyContent, JUSTIFY_CONTENT, "flex-start")))) n.setJustifyContent(v as LayoutContent);
  if (put(3, (v = oneOf(c.alignItems, ALIGN_ITEMS, "stretch")))) n.setAlignItems(v as LayoutItems);
  if (put(4, (v = finite(c.gap)))) n.setGap(v as number);
  // ADR 0422 wave 1: each side its own value, else the all-sides one (slots 5, 6 and 16 are the top edges).
  const pad = uiEdges(c.padding, c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft);
  const mar = uiEdges(c.margin, c.marginTop, c.marginRight, c.marginBottom, c.marginLeft);
  let bor = uiBorderEdges(c);
  // ADR 0432: `scrollbar-gutter: stable` reserves the vertical scrollbar's space between the border and the padding:
  // to layout, a wider border on that side (the padding box, `clientWidth`, shrinks; the drawn border doesn't change).
  const gutter = gutterOf(c, directionOf(entry) === "rtl");
  if (gutter.right || gutter.left) bor = [bor[0], bor[1] + gutter.right, bor[2], bor[3] + gutter.left];
  for (let i = 0; i < 4; i++) {
    const edge = EDGES[i];
    if (put(i === 0 ? 5 : 16 + i, pad[i])) n.setPadding(edge, pad[i]);
    if (put(i === 0 ? 6 : 19 + i, mar[i])) n.setMargin(edge, mar[i]);
    if (put(i === 0 ? 16 : 22 + i, bor[i])) n.setBorder(edge, bor[i]);
  }
  // ADR 0422 wave 5: a length mixing % and px is a `{ px, percent }` the layout engine resolves (0434); its slot holds a
  // key, so an unchanged one isn't set again.
  const L = (slot: number, value: LengthValue, set: (v: LengthValue) => void) => {
    if (put(slot, lengthKey(value))) set(value);
  };
  L(7, uiLength(c.width), (x) => n.setWidth(x));
  L(8, uiLength(c.height), (x) => n.setHeight(x));
  if (put(9, (v = c.positionType === "absolute" ? "absolute" : "relative"))) n.setPosition(v as "absolute" | "relative");
  L(10, uiLength(c.top), (x) => n.setInset("top", x));
  L(11, uiLength(c.right), (x) => n.setInset("right", x));
  L(12, uiLength(c.bottom), (x) => n.setInset("bottom", x));
  L(13, uiLength(c.left), (x) => n.setInset("left", x));
  if (put(14, (v = finite(c.flexGrow)))) n.setFlexGrow(v as number);
  // Null: the kind's (text wraps to what's left; other boxes keep their size).
  // ADR 0427: in a parent the player scrolls along its main axis, content lays out unconstrained: a kind's default shrink is 0 there.
  if (put(15, (v = c.flexShrink === null || c.flexShrink === undefined ? (scrollsMainAxis(entry.parent) ? 0 : flexShrinkOf(entry.kind)) : finite(c.flexShrink)))) n.setFlexShrink(v as number);
  // ADR 0434: an unset min size is CSS's `auto` (the content-based minimum), an unset max size `none`.
  L(26, uiLimit(c.minWidth), (x) => n.setMinWidth(x));
  L(27, uiLimit(c.maxWidth), (x) => n.setMaxWidth(x));
  L(28, uiLimit(c.minHeight), (x) => n.setMinHeight(x));
  L(29, uiLimit(c.maxHeight), (x) => n.setMaxHeight(x));
  if (put(30, (v = oneOf(c.flexWrap, FLEX_WRAPS, "nowrap")))) n.setFlexWrap(v as LayoutWrap);
  if (put(31, (v = oneOf(c.alignSelf, ALIGN_SELF, "auto")))) n.setAlignSelf(v as LayoutItems | "auto");
  if (put(32, (v = oneOf(c.alignContent, ALIGN_CONTENT, "stretch")))) n.setAlignContent(v as LayoutContent);
  L(33, uiLength(c.flexBasis) ?? "auto", (x) => n.setFlexBasis(x));
  if (put(34, (v = Number.isFinite(c.aspectRatio) && c.aspectRatio > 0 ? c.aspectRatio : undefined))) n.setAspectRatio(v as number | undefined);
  if (put(35, (v = isUserScroller(c) ? "scroll" : clipsChildren(c) ? "hidden" : "visible"))) n.setOverflow(v as "scroll" | "hidden" | "visible");
  // ADR 0432: `direction` (null inherits from the nearest element that sets it, else LTR); Taffy doesn't inherit it (0434).
  if (put(36, (v = directionOf(entry)))) n.setDirection(v as "ltr" | "rtl");
}
