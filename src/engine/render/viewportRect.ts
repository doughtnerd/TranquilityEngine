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

const unit = (n: number) => Math.min(1, Math.max(0, n));

/** The rectangle a camera with these `viewportPosition` and `viewportSize` fields covers, clamped into the canvas. */
export function viewportRect(position: Vec2Like, size: Vec2Like): ViewportRect {
  const x = unit(position.x), y = unit(position.y);
  return { x, y, width: Math.max(0.001, Math.min(unit(size.x), 1 - x)), height: Math.max(0.001, Math.min(unit(size.y), 1 - y)) };
}
