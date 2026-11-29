/**
 * The identity of UI field values (ADR 0527): the copy each element gets of a mutable value (colours and vectors are
 * objects a script may change in place) and equality by parts. The cascade, the UI host and the UI animator compare
 * and copy field values through these. Depends only on `core/math`, so the host can use it without loading the cascade.
 */
import { Color, Vector2 } from "../../core/math";

/** A copy of a field value: colours and vectors are copied, the rest is shared (immutable). */
export function cloneValue(value: unknown): unknown {
  if (value instanceof Color) return new Color(value.r, value.g, value.b, value.a);
  if (value instanceof Vector2) return new Vector2(value.x, value.y);
  return value;
}

/** Equal field values: colours and vectors by their parts, the rest by identity. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Color && b instanceof Color) return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
  if (a instanceof Vector2 && b instanceof Vector2) return a.x === b.x && a.y === b.y;
  return a === b;
}
