/**
 * Change detection for per-frame syncs: work that Babylon does on every change (rebuilding shader
 * defines, recomputing bounds) is done only when something did change. Pure.
 */

/**
 * Refill `list` with `items` only when they differ, never emptying it on the way (never emptied, then filled).
 * Babylon watches a shadow map's render list (its push, splice, pop, shift and unshift, with the length before the
 * call), and when it goes from empty to filled, or to empty, it marks every mesh in the scene as needing its shader
 * defines rebuilt: clearing and refilling it each frame did that every frame. So the list changes by index where it
 * can, and through a watched call only where Babylon must see it: a push when it was empty, a splice when it shrinks.
 * Element by element, never spreading `items` into one call, which overflows the call stack above ~100k casters.
 * True when it changed.
 */
export function refillIfChanged<T>(list: T[], items: readonly T[]): boolean {
  const n = items.length;
  if (list.length === n && list.every((m, i) => m === items[i])) return false;
  let i = 0;
  if (list.length === 0) list.push(items[i++]); // empty to filled: the watched call Babylon needs (n > 0 here)
  for (; i < n; i++) list[i] = items[i];
  if (list.length > n) list.splice(n); // shrinks, and tells Babylon when it ends up empty
  return true;
}

/** Equal as a matrix entry: `===`, except that NaN equals NaN (a NaN matrix is unchanged, not changed every frame). */
function same(a: number, b: number): boolean {
  return a === b || (a !== a && b !== b);
}

/**
 * Whether a world matrix (16 floats of `source` from `offset`) differs from the one an
 * entry last kept; if so, it becomes the entry's. (A mesh re-freezes only when its node moved.)
 * NaN entries compare equal to NaN, so a broken (NaN) matrix counts as a change once, not every frame.
 */
export function matrixChanged(entry: { matrix: Float32Array | null }, source: ArrayLike<number>, offset: number): boolean {
  let m = entry.matrix;
  if (m) {
    let i = 0;
    while (i < 16 && same(m[i], source[offset + i])) i++;
    if (i === 16) return false;
  } else {
    m = entry.matrix = new Float32Array(16);
  }
  for (let i = 0; i < 16; i++) m[i] = source[offset + i];
  return true;
}
