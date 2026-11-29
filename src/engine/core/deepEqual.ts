/**
 * The engine's one structural equality of JSON-like values (plain objects, arrays, numbers, strings, booleans, null),
 * ADR 0483. Writers use it to leave a value out when it equals its default, and edit paths to tell a no-op from a real
 * change. The rules:
 *
 * - Object key order is ignored; a key holding `undefined` counts as absent (`{ a: 1, b: undefined }` equals `{ a: 1 }`).
 * - Arrays compare by length and position; an array never equals an object.
 * - Numbers compare with `===`, except that NaN equals NaN (and only NaN). `0` equals `-0`. NaN never equals `null`
 *   (`JSON.stringify` would write both as `null`).
 * - `undefined` equals only `undefined`, so `[undefined]` does not equal `[null]`.
 * - Anything else that isn't a plain array is compared as an object by its own enumerable keys.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Structural equality by the rules above. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}
