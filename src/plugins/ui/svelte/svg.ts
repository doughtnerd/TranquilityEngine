/**
 * Inline SVG (ADR 0430): an `<svg>`'s descendants aren't UI elements but its SVG document, written as XML to its
 * `UISvg.markup` whenever anything in it changes; shapes' inherited paint (computed style for `draw`), and the shape
 * under a point (pointer events retarget to it).
 */
import { UISvg } from "../../../engine/ui/components";
import { applyAffine, invert, multiply } from "../../../engine/ui/transform2d";
import { distanceToOutline, flattenPath, insideFill, parseSvgTransform, shapePath, SVG_GEOMETRY_TAGS, viewBoxMap } from "../../../engine/ui/svg/svgGeometry";
import { inlineDeclarations } from "../../../engine/ui/document/inlineStyle";
import { cssText } from "./hostAttributes";
import { escapeAttr, escapeText, NAMESPACE_SVG } from "./htmlRules";
import { svgRootOf, UIRenderElement, UIRenderFragment, UIRenderText, type UINode, type UIParent } from "./nodes";

/** An SVG subtree as XML: attributes as written (event handlers and the root's cascade attributes left out), `draw`'s CSS in `style`. */
function svgXml(n: UINode, root: boolean): string {
  if (n instanceof UIRenderText) return escapeText(n.data);
  if (!(n instanceof UIRenderElement)) return "";
  let attrs = "";
  let style = "";
  let xlink = false;
  for (const [k, v] of n._attrs) {
    if (v === null || v === undefined || v === false || typeof v === "function") continue;
    if (k.startsWith("on") || (root && (k === "class" || k === "id"))) continue;
    const text = cssText(v);
    if (text === null) continue;
    if (k === "style") {
      if (!root) style = text;
      continue;
    }
    if (k.startsWith("xlink:")) xlink = true;
    attrs += ` ${k}="${escapeAttr(text)}"`;
  }
  if (n._svgAnim) {
    const more = Object.entries(n._svgAnim).map(([k, v]) => `${k}: ${v}`).join("; ");
    style = style ? `${style.replace(/;\s*$/, "")}; ${more}` : more;
  }
  if (style) attrs += ` style="${escapeAttr(style)}"`;
  if (root) {
    if (!n._attrs.has("xmlns")) attrs += ` xmlns="${NAMESPACE_SVG}"`;
    if (xlink && !n._attrs.has("xmlns:xlink")) attrs += ` xmlns:xlink="http://www.w3.org/1999/xlink"`;
  }
  const inner = n._children.map((c) => svgXml(c, false)).join("");
  return `<${n.localName}${attrs}>${inner}</${n.localName}>`;
}

/** Writes an `<svg>`'s SVG document to its hosted element, when it changed. */
export function refreshSvg(svg: UIRenderElement | null): void {
  const comp = svg?._hosted?.isValid ? svg._hosted.component : null;
  if (!(comp instanceof UISvg)) return;
  const text = svgXml(svg!, true);
  if (comp.markup !== text) comp.markup = text;
}

/** A node changed: its `<svg>`'s document again, if it's in one (or is one). */
export function svgChanged(node: UINode | UIParent | null): void {
  if (!node || node instanceof UIRenderFragment) return;
  refreshSvg(node instanceof UIRenderElement && node._uiTag === "Svg" && !svgRootOf(node) ? node : svgRootOf(node));
}

/** What a shape inherits (SVG's inherited paint properties), as attributes or inline style give them. */
interface SvgPaint {
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillRule: "nonzero" | "evenodd";
  pointerEvents: string;
  visible: boolean;
  strokeLinecap: string;
}

function svgProp(n: UIRenderElement, name: string): string | null {
  const style = n.getAttribute("style");
  if (style) {
    for (const decl of inlineDeclarations(style)) if (decl.name === name) return decl.value;
  }
  return n._svgAnim?.[name] ?? n.getAttribute(name);
}

function svgPaintOf(n: UIRenderElement, inherited: SvgPaint): SvgPaint {
  const width = parseFloat(svgProp(n, "stroke-width") ?? "");
  const rule = svgProp(n, "fill-rule");
  const visibility = svgProp(n, "visibility");
  return {
    fill: svgProp(n, "fill") ?? inherited.fill,
    stroke: svgProp(n, "stroke") ?? inherited.stroke,
    strokeWidth: Number.isFinite(width) ? width : inherited.strokeWidth,
    fillRule: rule === "evenodd" || rule === "nonzero" ? rule : inherited.fillRule,
    pointerEvents: svgProp(n, "pointer-events") ?? inherited.pointerEvents,
    visible: visibility === "hidden" || visibility === "collapse" ? false : visibility === "visible" ? true : inherited.visible,
    strokeLinecap: svgProp(n, "stroke-linecap") ?? inherited.strokeLinecap,
  };
}

const SVG_INITIAL: SvgPaint = { fill: "black", stroke: "none", strokeWidth: 1, fillRule: "nonzero", pointerEvents: "visiblePainted", visible: true, strokeLinecap: "butt" };

/** A shape's paint as computed style (`draw` reads `strokeLinecap` and `strokeWidth` through the `measure` hook). */
export function svgComputedStyle(node: UIRenderElement): Record<string, string> {
  const chain: UIRenderElement[] = [];
  for (let n: UIRenderElement | UIRenderFragment | null = node; n instanceof UIRenderElement && !n._tree; n = n._parent) {
    chain.unshift(n);
    if (n._uiTag === "Svg" && !svgRootOf(n)) break;
  }
  let paint = SVG_INITIAL;
  for (const n of chain) paint = svgPaintOf(n, paint);
  return { fill: paint.fill, stroke: paint.stroke, strokeWidth: `${paint.strokeWidth}px`, strokeLinecap: paint.strokeLinecap, fillRule: paint.fillRule, pointerEvents: paint.pointerEvents, opacity: node.getAttribute("opacity") ?? "1", filter: "none", transform: "none" };
}

/**
 * ADR 0430: the shape of `svg` under a point of its box (its own pixels, from its corner), topmost first, by each shape's
 * geometry and `pointer-events` (`visiblePainted` by default: its fill where it's filled, its stroke where it's stroked).
 * Null: none (the `<svg>` itself is hit).
 */
export function svgShapeAt(svg: UIRenderElement, x: number, y: number): UIRenderElement | null {
  const box = svg._hosted?.rect();
  if (!box) return null;
  const view = viewBoxMap(svg.getAttribute("viewBox"), svg.getAttribute("preserveAspectRatio"), box.width, box.height);
  let hit: UIRenderElement | null = null;
  const walk = (n: UIRenderElement, map: readonly [number, number, number, number, number, number], inherited: SvgPaint) => {
    if (svgProp(n, "display") === "none") return;
    const own = parseSvgTransform(n.getAttribute("transform"));
    const m = own ? multiply(map as never, own) : map;
    const paint = svgPaintOf(n, inherited);
    const tag = n.localName.toLowerCase();
    if (tag === "defs" || tag === "symbol" || tag === "clippath" || tag === "mask" || tag === "lineargradient" || tag === "radialgradient" || tag === "pattern" || tag === "marker") return;
    if (SVG_GEOMETRY_TAGS.has(tag) && paint.pointerEvents !== "none") {
      const inv = invert(m as never);
      if (inv) {
        const [ux, uy] = applyAffine(inv, x, y);
        const pe = paint.pointerEvents;
        const needsVisible = pe.startsWith("visible") || pe === "auto";
        if (!needsVisible || paint.visible) {
          const fillOn = pe === "fill" || pe === "visibleFill" || pe === "all" || pe === "visible" || ((pe === "visiblePainted" || pe === "painted" || pe === "auto") && paint.fill !== "none");
          const strokeOn = pe === "stroke" || pe === "visibleStroke" || pe === "all" || pe === "visible" || ((pe === "visiblePainted" || pe === "painted" || pe === "auto") && paint.stroke !== "none");
          const polys = flattenPath(shapePath(tag, (a) => n.getAttribute(a)));
          if ((fillOn && insideFill(polys, ux, uy, paint.fillRule)) || (strokeOn && paint.strokeWidth > 0 && distanceToOutline(polys, ux, uy) <= paint.strokeWidth / 2)) hit = n; // later shapes are on top
        }
      }
    }
    for (const c of n._children) if (c instanceof UIRenderElement) walk(c, m, paint);
  };
  const rootPaint = svgPaintOf(svg, SVG_INITIAL);
  for (const c of svg._children) if (c instanceof UIRenderElement) walk(c, view, rootPaint);
  return hit;
}

/** The nodes from `svg` (excluded) down to `shape` (excluded). */
export function svgPathBetween(svg: UIRenderElement, shape: UIRenderElement): UIRenderElement[] {
  const out: UIRenderElement[] = [];
  for (let p = shape._parent; p instanceof UIRenderElement && p !== svg; p = p._parent) out.unshift(p);
  return out;
}
