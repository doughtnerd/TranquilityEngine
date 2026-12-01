/**
 * ADR 0515: a clipping element's scroll state from its layout (ADR 0427): its content's extent, its clamped offsets,
 * its scrollbars' tracks and thumbs, and (ADR 0432) its snapport and snap areas. Not public API.
 */
import { clipsChildren, overflowAxes, userScrollsAxis } from "./elementKinds";
import type { UIRect } from "./layout";
import type { UIScrollable } from "./scrolling";
import type { UIScrollbar, UIScrollInfo, UIScrollSnap, UIScrollSnapArea } from "./uiCoreTypes";
import { directionOf, type Entry } from "./coreEntries";
import { SCROLLBAR_WIDTH, finite, gutterOf } from "./coreProperties";
import type { UITextMeasure } from "./coreText";

/** ADR 0427: a scrollbar thumb's shortest length (UI pixels). */
const MIN_THUMB = 18;

/**
 * Where a scroller's offsets settle once its extent is known (the routing core: snapping again after a layout change,
 * ADR 0432); they're written back to the component. Null leaves the component alone (a passive core).
 */
export type ScrollSettle = (e: Entry, base: UIScrollInfo, x: number, y: number) => { x: number; y: number };

/**
 * ADR 0432: the axes of a scroller whose content starts at the far end, so it scrolls from there (CSS's scroll origin):
 * horizontally in `rtl` (unless `row-reverse` turns it back) or `row-reverse`, vertically in `column-reverse`.
 */
function endOrigin(e: Entry): { x: boolean; y: boolean } {
  const c = e.comp as UIScrollable;
  return { x: (directionOf(e) === "rtl") !== (c.flexDirection === "row-reverse"), y: c.flexDirection === "column-reverse" };
}

/**
 * ADR 0427: a clipping element's scroll state. Its content's extent is the union of its children's margin boxes (from
 * its padding box's corner) plus its end padding, at least the padding box; its offsets are clamped to that, and
 * `settle` (the routing core) writes the clamped values back. Scrollbars show on an axis the player scrolls: always for
 * `scroll`, for `auto` when the content overflows, never with `scrollbar-width: none`.
 *
 * ADR 0432: an axis whose content starts at its far end (`row-reverse`, `column-reverse`, `direction: rtl`) reaches
 * past its start edge instead, with offsets from a negative `min` to 0 (CSSOM's); the vertical bar is on the left in
 * `rtl`, and in a reserved gutter (`scrollbar-gutter: stable`) outside the padding box. A snapping scroller's snap
 * areas are measured here, and `settle` snaps it again to what the layout moved.
 */
export function scrollOf(e: Entry, client: UIRect, bl: number, bt: number, text: UITextMeasure, settle: ScrollSettle | null): UIScrollInfo {
  const c = e.comp as UIScrollable;
  const { left: pl, top: pt, right: pr, bottom: pb } = e.node.layout().padding;
  const origin = e.kind === "textarea" ? { x: false, y: false } : endOrigin(e);
  // The content's edges from the padding box's corner (the start ones from the content box, so none reach nothing).
  let left = pl, top = pt, right = 0, bottom = 0;
  if (e.kind === "textarea" && e.run) {
    // ADR 0428: a text area's content is its text, wrapped at its content width (inside its padding).
    const inner = Math.max(0, client.width - pl - pr);
    const size = text.measureText({ ...e.run, maxWidth: e.run.wrap === "none" ? Infinity : inner });
    right = pl + size.width;
    bottom = pt + size.height;
  }
  for (const ch of e.popup ? [] : e.children) {
    const cc = ch.comp as UIScrollable;
    if (!cc.isActiveAndEnabled || cc.display === "none") continue;
    const cb = ch.node.layout();
    left = Math.min(left, cb.x - bl - cb.margin.left);
    top = Math.min(top, cb.y - bt - cb.margin.top);
    right = Math.max(right, cb.x - bl + cb.width + cb.margin.right);
    bottom = Math.max(bottom, cb.y - bt + cb.height + cb.margin.bottom);
  }
  const minX = origin.x ? Math.min(0, left - pl) : 0, minY = origin.y ? Math.min(0, top - pt) : 0;
  const maxX = origin.x ? 0 : Math.max(0, right + pr - client.width), maxY = origin.y ? 0 : Math.max(0, bottom + pb - client.height);
  const scrollWidth = client.width + maxX - minX, scrollHeight = client.height + maxY - minY;
  const at = (v: number, min: number, max: number) => (Number.isFinite(v) ? Math.min(Math.max(min, v), max) : 0);
  let x = at(c.scrollX, minX, maxX), y = at(c.scrollY, minY, maxY);
  const axes = overflowAxes(c);
  const userX = userScrollsAxis(axes.x), userY = userScrollsAxis(axes.y);
  const base: UIScrollInfo = { x, y, minX, minY, maxX, maxY, clientWidth: client.width, clientHeight: client.height, scrollWidth, scrollHeight, userX, userY, client, barX: null, barY: null, snap: snapOf(e, client, bl, bt) };
  if (settle) {
    ({ x, y } = settle(e, base, x, y));
    if (c.scrollX !== x) c.scrollX = x;
    if (c.scrollY !== y) c.scrollY = y;
  }
  const rtl = directionOf(e) === "rtl";
  const gutter = gutterOf(c, rtl);
  const t = SCROLLBAR_WIDTH[c.scrollbarWidth] ?? SCROLLBAR_WIDTH.auto;
  const showX = t > 0 && userX && (axes.x === "scroll" || maxX - minX > 0.5);
  const showY = t > 0 && userY && (axes.y === "scroll" || maxY - minY > 0.5);
  // The vertical bar in its gutter (outside the padding box), else over the content's edge.
  const inGutter = rtl ? gutter.left > 0 : gutter.right > 0;
  const overlayY = showY && !inGutter;
  const bar = (along: "x" | "y"): UIScrollbar => {
    if (along === "y") {
      const tx = inGutter ? (rtl ? client.x - t : client.x + client.width) : rtl ? client.x : client.x + client.width - t;
      const track = { x: tx, y: client.y, width: t, height: Math.max(0, client.height - (showX && !inGutter ? t : 0)) };
      const len = thumbLength(track.height, client.height, scrollHeight);
      return { track, thumb: { x: track.x, y: track.y + (maxY > minY ? ((track.height - len) * (y - minY)) / (maxY - minY) : 0), width: t, height: len } };
    }
    const track = { x: client.x + (rtl && overlayY ? t : 0), y: client.y + client.height - t, width: Math.max(0, client.width - (overlayY ? t : 0)), height: t };
    const len = thumbLength(track.width, client.width, scrollWidth);
    return { track, thumb: { x: track.x + (maxX > minX ? ((track.width - len) * (x - minX)) / (maxX - minX) : 0), y: track.y, width: len, height: t } };
  };
  return { ...base, x, y, barX: showX ? bar("x") : null, barY: showY ? bar("y") : null };
}

/** A thumb's length on a `track`-long track: the share of the content shown (all of it for empty content), at least `MIN_THUMB`, at most the track. */
function thumbLength(track: number, client: number, scroll: number): number {
  return Math.min(track, Math.max(MIN_THUMB, scroll > 0 ? (track * client) / scroll : track));
}

/**
 * ADR 0432: a scroller's snapping (`scroll-snap-type`): its snapport (the padding box inset by `scroll-padding`) and
 * the snap areas of the descendants it's the nearest clipping ancestor of (border box plus `scroll-margin`, transforms
 * aside), each with its snap positions per `scroll-snap-align`. Null when it doesn't snap.
 */
function snapOf(e: Entry, client: UIRect, bl: number, bt: number): UIScrollSnap | null {
  const c = e.comp as UIScrollable;
  const axis = c.scrollSnapAxis;
  if (!axis || axis === "none") return null;
  const sx = axis === "x" || axis === "inline" || axis === "both";
  const sy = axis === "y" || axis === "block" || axis === "both";
  const f = finite;
  const port = { x: f(c.scrollPaddingLeft), y: f(c.scrollPaddingTop), width: Math.max(0, client.width - f(c.scrollPaddingLeft) - f(c.scrollPaddingRight)), height: Math.max(0, client.height - f(c.scrollPaddingTop) - f(c.scrollPaddingBottom)) };
  const position = (align: string, start: number, size: number, portStart: number, portSize: number): number | null =>
    align === "start" ? start - portStart : align === "end" ? start + size - (portStart + portSize) : align === "center" ? start + size / 2 - (portStart + portSize / 2) : null;
  const areas: UIScrollSnapArea[] = [];
  const visit = (parent: Entry, ox: number, oy: number) => {
    for (const ch of parent.popup ? [] : parent.children) {
      const cc = ch.comp as UIScrollable;
      if (ch.inlineIn || !cc.isActiveAndEnabled || cc.display === "none") continue;
      const cb = ch.node.layout();
      const x = ox + cb.x, y = oy + cb.y;
      const ab = cc.scrollSnapAlignBlock ?? "none", ai = cc.scrollSnapAlignInline ?? "none";
      if (ab !== "none" || ai !== "none") {
        const ml = f(cc.scrollMarginLeft), mt = f(cc.scrollMarginTop);
        const area = { x: x - ml, y: y - mt, width: cb.width + ml + f(cc.scrollMarginRight), height: cb.height + mt + f(cc.scrollMarginBottom) };
        const px = sx ? position(ai, area.x, area.width, port.x, port.width) : null;
        const py = sy ? position(ab, area.y, area.height, port.y, port.height) : null;
        if (px !== null || py !== null) areas.push({ comp: cc, x: px, y: py, stop: cc.scrollSnapStop === "always", area });
      }
      // A clipping descendant is its own scroll container: its descendants snap in it.
      if (!clipsChildren(cc)) visit(ch, x, y);
    }
  };
  visit(e, -bl, -bt);
  return { x: sx, y: sy, mandatory: c.scrollSnapStrictness === "mandatory", port, areas };
}
