// A curve-valued component field as an Inspector card's curve field reads it (ADR 0396, 0604, 0611): the stored keys
// read as the engine reads a curve (`parseCurve`), so every key's segment shape and Bézier handles are kept and an
// edit in the card's graph writes them back; a missing, malformed or empty value is the card's default curve.
import { parseCurve, type Curve } from "../../../engine/core/curve";

/** The keys an inline curve field edits for a stored field value; `fallback` when it holds no keys. */
export function storedCurve(stored: unknown, fallback: Curve): Curve {
  const keys = parseCurve(stored, "curve", []);
  return keys && keys.length > 0 ? keys : fallback;
}
