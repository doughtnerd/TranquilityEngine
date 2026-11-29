/**
 * Gradient geometry (ADR 0422 wave 2, ADR 0505): where a parsed `backgroundImage` gradient's line or circle falls in the
 * box it fills, as CSS Images 3 places it. Pure; the backend draws its gradients with them.
 */
import type { PaintBox } from "./contract";

/**
 * The line a CSS linear gradient at `angle` runs along in `box`: through the centre, long enough that the corners
 * get the first and last stop's colours (CSS Images 3 §3.1.1).
 */
export function linearGradientLine(angleDeg: number, box: PaintBox): { x0: number; y0: number; x1: number; y1: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const half = (Math.abs(box.width * dx) + Math.abs(box.height * dy)) / 2;
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  return { x0: cx - dx * half, y0: cy - dy * half, x1: cx + dx * half, y1: cy + dy * half };
}

/** The circle a radial gradient fills `box` with: at its centre, reaching its farthest corner (`circle farthest-corner`). */
export function radialGradientCircle(box: PaintBox): { cx: number; cy: number; r: number } {
  return { cx: box.left + box.width / 2, cy: box.top + box.height / 2, r: Math.hypot(box.width, box.height) / 2 };
}
