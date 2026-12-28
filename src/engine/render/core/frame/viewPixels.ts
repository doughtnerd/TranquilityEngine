/**
 * @internal The pixels a camera's viewport rectangle covers on its target, on the core frame (ADR 0834; the
 * correctness review's P6 and P7): **the planner's rule, in the host's arithmetic.** The core rounds each edge of the
 * rectangle and takes the size between the edges (`native/render/crates/render-plan/src/rect.rs`: left
 * `round(x·W)`, right `round((x + w)·W)`, the same up from the bottom), so split screen's halves of 1281 pixels are
 * 641 and 640. A width rounded on its own (`round(w·W)`, 641 for both halves) is a pixel off that for the half that
 * starts on the odd edge.
 *
 * The host needs the size before the planner answers (a pixel-perfect camera's orthographic size is computed from
 * the view's height in pixels, and goes into the view's request), so it cannot read the planner's row: it computes
 * the same thing here. `viewPixels.test.ts` holds the two together, rectangle by rectangle, against the built core.
 *
 * As the core reads it: the rectangle's four numbers as `f32` (what the request carries), the arithmetic in doubles,
 * a half rounded up with `rect.rs`' slack of a 256th of a pixel, each edge kept on the target.
 */
import type { ViewportRect } from "../../viewportRect";

/** `rect.rs`' `SNAP`: the slack added before the floor, in pixels. */
const SNAP = 1 / 256;

/** The pixel edge nearest to `fraction × size` (a half goes up), kept on the target; -1 for a value that is not a number. */
function edge(fraction: number, size: number): number {
  const pixels = fraction * size + (0.5 + SNAP);
  if (!Number.isFinite(pixels)) return -1;
  return pixels > 0 ? Math.min(size, Math.floor(pixels)) : 0;
}

/** A size in pixels. */
export interface PixelSize {
  width: number;
  height: number;
}

/**
 * The width and height of the pixels a view of rectangle `rect` (fractions of its target, from the bottom left)
 * draws on a target of `targetWidth` × `targetHeight` pixels, filled into `out` (the caller's record: nothing is
 * allocated), which it returns: what the planner writes in `View.width` and `height` for a camera on the canvas.
 * 0 and 0 for a rectangle that covers no pixel.
 */
export function viewPixelSize(out: PixelSize, rect: ViewportRect, targetWidth: number, targetHeight: number): PixelSize {
  const x = Math.fround(rect.x), y = Math.fround(rect.y);
  const left = edge(x, targetWidth), right = edge(x + Math.fround(rect.width), targetWidth);
  const low = edge(y, targetHeight), high = edge(y + Math.fround(rect.height), targetHeight);
  const covers = left >= 0 && low >= 0 && right > left && high > low;
  out.width = covers ? right - left : 0;
  out.height = covers ? high - low : 0;
  return out;
}
