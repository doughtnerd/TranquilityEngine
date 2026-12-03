/**
 * Ordering siblings in one system group (ADR 0397, 0679): constraint edges, loop finding and a stable topological
 * sort. Pure: the catalog breaks loops with these, the scheduler orders each group's children with them.
 */

/** A system or group and its ordering constraints, by id. `definedAt` orders defined systems' constraints (latest is broken first); -1: an engine built-in's, never broken. */
export interface Constrained {
  readonly name: string;
  readonly after: readonly string[];
  readonly before: readonly string[];
  readonly definedAt: number;
}

/** The key of the edge "`first` runs before `then`". */
export const edgeKey = (first: string, then: string): string => `${first}\u0000${then}`;

/** An edge "`first` runs before `then`", and who declared it. */
export interface Edge {
  readonly first: string;
  readonly then: string;
  /** Declared by an engine built-in: never broken. */
  builtin: boolean;
  /** The latest definition of a defined system that declared it. */
  latest: number;
  /** That system's name. */
  by: string;
}

/** The edges among `items` (siblings), keyed by `edgeKey`; names outside `items` are ignored. */
export function constraintEdges(items: readonly Constrained[]): Map<string, Edge> {
  const names = new Set(items.map((it) => it.name));
  const edges = new Map<string, Edge>();
  const add = (first: string, then: string, it: Constrained) => {
    if (!names.has(first) || !names.has(then)) return;
    const key = edgeKey(first, then);
    const edge = edges.get(key) ?? { first, then, builtin: false, latest: -1, by: it.name };
    if (it.definedAt < 0) edge.builtin = true;
    else if (it.definedAt > edge.latest) {
      edge.latest = it.definedAt;
      edge.by = it.name;
    }
    edges.set(key, edge);
  };
  for (const it of items) {
    for (const a of it.after) add(a, it.name, it);
    for (const b of it.before) add(it.name, b, it);
  }
  return edges;
}

/** A loop in `edges`: the names in run order with the first repeated at the end, and its edges; null if there's none. */
export function findLoop(edges: ReadonlyMap<string, Edge>): { names: string[]; edges: Edge[] } | null {
  const next = new Map<string, Edge[]>();
  for (const e of edges.values()) {
    const out = next.get(e.first);
    if (out) out.push(e);
    else next.set(e.first, [e]);
  }
  const state = new Map<string, 1 | 2>(); // 1 = on the path, 2 = done
  const path: Edge[] = [];
  const visit = (name: string): { names: string[]; edges: Edge[] } | null => {
    state.set(name, 1);
    for (const e of next.get(name) ?? []) {
      const s = state.get(e.then);
      if (s === 2) continue;
      path.push(e);
      if (s === 1) {
        const loop = path.slice(path.findIndex((p) => p.first === e.then));
        return { names: [...loop.map((p) => p.first), e.then], edges: loop };
      }
      const found = visit(e.then);
      if (found) return found;
      path.pop();
    }
    state.set(name, 2);
    return null;
  };
  for (const name of next.keys()) {
    if (state.has(name)) continue;
    const found = visit(name);
    if (found) return found;
  }
  return null;
}

/**
 * Stable topological sort honoring `after`/`before` constraints except the `broken` ones (`edgeKey`); names not
 * among `items` are ignored. Never throws: a loop left over is cut where the walk meets it.
 */
export function topoSort<T extends { name: string; after: readonly string[]; before: readonly string[] }>(items: readonly T[], broken: ReadonlySet<string>): T[] {
  const index = new Map(items.map((it, i) => [it.name, i]));
  const deps: Set<number>[] = items.map(() => new Set());
  items.forEach((it, i) => {
    for (const a of it.after) if (index.has(a) && !broken.has(edgeKey(a, it.name))) deps[i].add(index.get(a)!);
    for (const b of it.before) if (index.has(b) && !broken.has(edgeKey(it.name, b))) deps[index.get(b)!].add(i);
  });
  // Implicit default: keep original order unless a constraint says otherwise.
  const result: T[] = [];
  const state = new Uint8Array(items.length); // 0 = new, 1 = visiting, 2 = done
  const visit = (i: number) => {
    if (state[i] !== 0) return;
    state[i] = 1;
    for (const d of [...deps[i]].sort((a, b) => a - b)) visit(d);
    state[i] = 2;
    result.push(items[i]);
  };
  items.forEach((_, i) => visit(i));
  return result;
}
