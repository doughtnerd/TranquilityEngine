/**
 * A stable topological order of a graph given as each vertex's children: children first, otherwise the lowest index
 * first, so a list already written children-first keeps its order. The graph compiler orders nodes with it (ADR 0372).
 */

/** @internal The order, or one cycle (vertex indices, the first repeated at the end) found from `from`, the lowest vertex left unordered, when the graph has one. */
export function stableTopoOrder(children: readonly (readonly number[])[]): { readonly order: number[] } | { readonly cycle: number[]; readonly from: number } {
  const n = children.length;
  const parents: number[][] = Array.from({ length: n }, () => []);
  const pending = children.map((c) => new Set(c).size);
  children.forEach((c, i) => new Set(c).forEach((x) => parents[x].push(i)));
  const ready: number[] = [];
  for (let i = 0; i < n; i++) if (pending[i] === 0) ready.push(i);
  const order: number[] = [];
  while (ready.length) {
    // The lowest index first (a sorted ready list).
    const v = ready.shift()!;
    order.push(v);
    for (const p of parents[v]) {
      if (--pending[p] === 0) {
        let lo = 0, hi = ready.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (ready[mid] < p) lo = mid + 1;
          else hi = mid;
        }
        ready.splice(lo, 0, p);
      }
    }
  }
  if (order.length === n) return { order };
  // One cycle among what's left, from its lowest vertex.
  const left = new Set<number>();
  for (let i = 0; i < n; i++) if (pending[i] > 0) left.add(i);
  const path: number[] = [];
  const seen = new Map<number, number>();
  const from = Math.min(...left);
  let v = from;
  while (!seen.has(v)) {
    seen.set(v, path.length);
    path.push(v);
    v = children[v].find((c) => left.has(c))!;
  }
  return { cycle: [...path.slice(seen.get(v)!), v], from };
}
