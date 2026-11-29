/**
 * 2D affine maps (ADR 0422 wave 3, ADR 0505): composing, inverting, applying and decomposing the `UIAffine` maps the UI
 * core places elements with and a drawing backend draws them with. Pure; `transform2d.ts` builds the maps from fields.
 */
import type { UIAffine } from "./contract";

/** `m · n`: apply `n`, then `m`. */
export function multiply(m: UIAffine, n: UIAffine): UIAffine {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = n;
  return [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
}

/** The inverse map, or null when it has none (a scale of 0 flattens the element). */
export function invert(m: UIAffine): UIAffine | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [d * k, -b * k, -c * k, a * k, (c * f - d * e) * k, (b * e - a * f) * k];
}

/** Where `m` takes the point (x, y). */
export function applyAffine(m: UIAffine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/**
 * The rotation (radians, clockwise) and scales of `m`'s linear part as `R(rotation) · S(scaleX, scaleY)`, and the
 * skew left over (0 for any map built from translate, rotate and scale alone; a rotation inside an unequal scale
 * leaves some, which `R · S` can't express).
 */
export function decompose(m: UIAffine): { rotation: number; scaleX: number; scaleY: number; skew: number } {
  const [a, b, c, d] = m;
  const scaleX = Math.hypot(a, b);
  if (scaleX < 1e-12) return { rotation: 0, scaleX: 0, scaleY: Math.hypot(c, d), skew: 0 };
  const rotation = Math.atan2(b, a);
  const scaleY = (a * d - b * c) / scaleX;
  // The second column against the first's perpendicular: 0 when they're at right angles.
  const skew = (a * c + b * d) / (scaleX * scaleX);
  return { rotation, scaleX, scaleY, skew };
}
