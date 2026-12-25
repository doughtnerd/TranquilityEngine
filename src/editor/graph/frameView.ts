// The view (pan and zoom) that shows a graph's nodes (ADR 0046): the nodes' bounds fitted in the pane, clear of the
// cards that float over it. Pure: the canvas measures, this places.
import { ZOOM_RANGE, type View } from "./xyflow";

/** A rectangle: a node's in graph units, or an overlay's in the pane's CSS pixels. */
export interface FrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_ZOOM = ZOOM_RANGE.min;
/** Space kept around the nodes, CSS pixels on each side. */
const MARGIN = 40;
/** The least free strip worth framing in; a narrower one leaves the nodes unreadable. */
const MIN_STRIP = 160;

/** The parts of a `width` × `height` pane clear of every overlay (beside, above or below them all) and wide enough to use. */
function clearParts(width: number, height: number, overlays: readonly FrameRect[]): FrameRect[] {
  if (!overlays.length) return [];
  const left = Math.min(...overlays.map((o) => o.x)), top = Math.min(...overlays.map((o) => o.y));
  const right = Math.max(...overlays.map((o) => o.x + o.width)), bottom = Math.max(...overlays.map((o) => o.y + o.height));
  return [
    { x: 0, y: 0, width: left, height },
    { x: right, y: 0, width: width - right, height },
    { x: 0, y: 0, width, height: top },
    { x: 0, y: bottom, width, height: height - bottom },
  ].filter((a) => a.width >= MIN_STRIP && a.height >= MIN_STRIP);
}

/**
 * Where a new node goes when nothing says where (a toolbar button, a key): the middle of the largest part of the pane
 * clear of the `overlays`, so it doesn't land under a card; the pane's own middle when no part is clear.
 */
export function clearCenter(pane: { width: number; height: number }, overlays: readonly FrameRect[] = []): { x: number; y: number } {
  const best = clearParts(pane.width, pane.height, overlays).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const area = best ?? { x: 0, y: 0, width: pane.width, height: pane.height };
  return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
}

/**
 * The view that fits `nodes` in a `width` × `height` pane, as large as it gets up to 1:1, in whichever part is clear of
 * the `overlays` (beside, above or below them all); the whole pane when nothing fits a clear part. Null with no nodes
 * or before the pane has a size.
 */
export function frameView(nodes: readonly FrameRect[], pane: { width: number; height: number }, overlays: readonly FrameRect[] = []): View | null {
  const { width, height } = pane;
  if (!nodes.length || width <= 0 || height <= 0) return null;
  const x0 = Math.min(...nodes.map((n) => n.x)), y0 = Math.min(...nodes.map((n) => n.y));
  const w = Math.max(1, Math.max(...nodes.map((n) => n.x + n.width)) - x0);
  const h = Math.max(1, Math.max(...nodes.map((n) => n.y + n.height)) - y0);
  const fit = (a: FrameRect) => Math.min(1, (a.width - 2 * MARGIN) / w, (a.height - 2 * MARGIN) / h);

  let area: FrameRect = { x: 0, y: 0, width, height };
  const best = clearParts(width, height, overlays).sort((a, b) => fit(b) - fit(a))[0];
  if (best && (fit(best) >= MIN_ZOOM || fit(area) < MIN_ZOOM)) area = best;
  const zoom = Math.max(MIN_ZOOM, fit(area));
  return { zoom, x: area.x + area.width / 2 - (x0 + w / 2) * zoom, y: area.y + area.height / 2 - (y0 + h / 2) * zoom };
}
