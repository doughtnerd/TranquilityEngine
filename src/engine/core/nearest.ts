/** The `n` of `items` with the least `distance`, nearest first (equal ones in their order in `items`). Pure. */
export function nearest<T>(items: readonly T[], n: number, distance: (item: T) => number): T[] {
  return items
    .map((item) => ({ item, d: distance(item) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, Math.max(0, n))
    .map((e) => e.item);
}
