// The width curve as the line and trail Inspector card reads it (ADR 0396, 0604): the stored keys whole, their
// segment shapes and Bézier handles kept (the renderer draws them, and the curve dialog edits them), so an edit in
// the card's small graph writes back every key's shape, not just its [x, y]. A missing or empty curve is a flat 1.
import { parseCurve, type Curve } from "../../../engine/core/curve";

const FLAT: Curve = [[0, 1], [1, 1]];

/** The keys the card edits for the stored `widthCurve` value, read as the engine reads a curve (`parseCurve`). */
export function widthCurveKeys(stored: unknown): Curve {
  const keys = parseCurve(stored, "widthCurve", []);
  return keys && keys.length > 0 ? keys : FLAT;
}
