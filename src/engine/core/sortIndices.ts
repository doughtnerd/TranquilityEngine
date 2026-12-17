/**
 * Sort the first `n` indices of `order` by their keys, largest first, stably (equal keys keep their order, as
 * `Array.prototype.sort`), without allocating: a bottom-up merge sort over `order` and `scratch` (at least `n` long).
 * `Array.prototype.sort` copies the array into a work array each call and boxes a comparator's results until it is
 * optimised, which a per-frame sort (the occlusion pass's occluders, biggest on screen first) can't afford (W2-A).
 * Typed arrays throughout, so V8 keeps one shape of each.
 */
export function sortIndicesDescending(order: Int32Array, n: number, keys: Float64Array, scratch: Int32Array): void {
  if (n < 2) return;
  let src = order, dst = scratch;
  for (let width = 1; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = Math.min(lo + width, n), hi = Math.min(lo + 2 * width, n);
      let i = lo, j = mid, k = lo;
      while (i < mid && j < hi) dst[k++] = keys[src[j]!]! > keys[src[i]!]! ? src[j++]! : src[i++]!;
      while (i < mid) dst[k++] = src[i++]!;
      while (j < hi) dst[k++] = src[j++]!;
    }
    const t = src;
    src = dst;
    dst = t;
  }
  if (src !== order) for (let i = 0; i < n; i++) order[i] = src[i]!;
}
