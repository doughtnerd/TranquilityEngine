/**
 * A camera's viewport rectangle (ADR 0056), the one rule the Camera's maths and the render backend share: the
 * position and size fields as fractions of the canvas, origin bottom-left, clamped into the canvas, each side at
 * least 0.001 (ADR 0556).
 */
import type { Vec2Like } from "../core/math";

/** A viewport rectangle in canvas fractions, origin bottom-left. */
export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `n` clamped to 0–1; NaN (a script's 0 / 0) reads as 0, so the rectangle stays finite. */
const unit = (n: number) => (n > 0 ? Math.min(1, n) : 0);

/** The rectangle a camera with these `viewportPosition` and `viewportSize` fields covers, clamped into the canvas. */
export function viewportRect(position: Vec2Like, size: Vec2Like): ViewportRect {
  return viewportRectInto({ x: 0, y: 0, width: 0, height: 0 }, position, size);
}

/** `viewportRect` filled into `out` (a caller's kept record: nothing allocated), which it returns. */
export function viewportRectInto(out: ViewportRect, position: Vec2Like, size: Vec2Like): ViewportRect {
  const x = unit(position.x), y = unit(position.y);
  out.x = x;
  out.y = y;
  out.width = Math.max(0.001, Math.min(unit(size.x), 1 - x));
  out.height = Math.max(0.001, Math.min(unit(size.y), 1 - y));
  return out;
}
