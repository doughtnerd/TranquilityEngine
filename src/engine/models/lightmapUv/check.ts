/**
 * Whether a UV layout can hold a lightmap (ADR 0690 §2): every used coordinate in [0, 1], no two triangles overlapping,
 * and enough space between charts that bilinear filtering doesn't bleed one into another. Pure and generic: the import
 * pipeline asks it whether a model's own second UV set can be kept, and tests check generated and hand-written layouts
 * with it. Internal: not public API.
 *
 * Distances are in texels at a reference resolution (`resolution` texels across the unit square). Triangles are binned
 * into a uniform grid, each by its box grown by half the padding sought, so a pair is only tested when it could overlap
 * or lie closer than that padding; each pair is tested once, in the first cell both boxes share. A chart is a set of
 * triangles joined by shared corners: the same vertex, or the same coordinates (and, given the mesh's positions, the
 * same position, so two charts that merely touch in UV space, far apart on the mesh, stay two).
 */

/** What to check against. */
export interface UvLayoutOptions {
  /** Texels across the unit square that distances are measured in. */
  readonly resolution: number;
  /** The space sought between charts, in texels: pairs further apart aren't measured. */
  readonly padding: number;
  /** Stop counting once this many overlapping pairs are found (a yes/no answer needs 1). Default: count all. */
  readonly maxOverlaps?: number;
  /** The mesh's positions (x, y, z per vertex): corners join charts only where these match too. */
  readonly positions?: Float32Array;
}

/** What the check found. */
export interface UvLayoutReport {
  /** Used vertices with a coordinate outside [0, 1]. */
  readonly outOfRange: number;
  /** Pairs of triangles whose insides overlap (at most `maxOverlaps`). */
  readonly overlaps: number;
  /** The least space between two charts, in texels; Infinity when no two lie closer than `padding`. */
  readonly minPadding: number;
  /** Charts found. */
  readonly charts: number;
}

/** How far insides must cross, in texels, to count as overlapping (shared edges only touch). */
const OVERLAP_TOLERANCE = 1e-3;
/** Triangles smaller than this, in square texels, cover nothing and are skipped. */
const MIN_AREA = 1e-8;
/** Coordinates within this of [0, 1] still count as in range. */
const RANGE_EPSILON = 1e-6;

/** The root of `i` in a union-find forest (path-halving). */
function find(parent: Int32Array, i: number): number {
  while (parent[i] !== i) {
    parent[i] = parent[parent[i]];
    i = parent[i];
  }
  return i;
}

function union(parent: Int32Array, a: number, b: number): void {
  const ra = find(parent, a), rb = find(parent, b);
  if (ra < rb) parent[rb] = ra;
  else if (rb < ra) parent[ra] = rb;
}

/** Distance from (px, py) to the segment (ax, ay)–(bx, by). */
function pointSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  let t = len > 0 ? ((px - ax) * dx + (py - ay) * dy) / len : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * True when triangles at offsets `a` and `b` of `t` (6 numbers each, in texels) cross by more than the tolerance along
 * every candidate separating axis: their edges' normals.
 */
function overlap(t: Float64Array, a: number, b: number): boolean {
  for (let side = 0; side < 2; side++) {
    const s = side === 0 ? a : b;
    const o = side === 0 ? b : a;
    for (let e = 0; e < 3; e++) {
      const n = (e + 1) % 3;
      let nx = t[s + e * 2 + 1] - t[s + n * 2 + 1];
      let ny = t[s + n * 2] - t[s + e * 2];
      const len = Math.hypot(nx, ny);
      if (len === 0) continue;
      nx /= len;
      ny /= len;
      let minS = Infinity, maxS = -Infinity, minO = Infinity, maxO = -Infinity;
      for (let k = 0; k < 3; k++) {
        const ps = t[s + k * 2] * nx + t[s + k * 2 + 1] * ny;
        const po = t[o + k * 2] * nx + t[o + k * 2 + 1] * ny;
        if (ps < minS) minS = ps;
        if (ps > maxS) maxS = ps;
        if (po < minO) minO = po;
        if (po > maxO) maxO = po;
      }
      if (Math.min(maxS, maxO) - Math.max(minS, minO) <= OVERLAP_TOLERANCE) return false;
    }
  }
  return true;
}

/** The distance between two triangles that don't overlap: the least from a corner of one to an edge of the other. */
function distance(t: Float64Array, a: number, b: number): number {
  let best = Infinity;
  for (let side = 0; side < 2; side++) {
    const s = side === 0 ? a : b;
    const o = side === 0 ? b : a;
    for (let k = 0; k < 3; k++) {
      const px = t[s + k * 2], py = t[s + k * 2 + 1];
      for (let e = 0; e < 3; e++) {
        const n = (e + 1) % 3;
        const d = pointSegment(px, py, t[o + e * 2], t[o + e * 2 + 1], t[o + n * 2], t[o + n * 2 + 1]);
        if (d < best) best = d;
      }
    }
  }
  return best;
}

/** Checks the layout `uvs` (u, v per vertex) of the triangles `indices`. */
export function checkUvLayout(uvs: Float32Array, indices: Uint32Array, options: UvLayoutOptions): UvLayoutReport {
  const res = options.resolution;
  const maxOverlaps = options.maxOverlaps ?? Infinity;
  const triangleCount = Math.floor(indices.length / 3);

  // Used vertices out of range.
  const seen = new Uint8Array(uvs.length / 2);
  let outOfRange = 0;
  for (let k = 0; k < triangleCount * 3; k++) {
    const v = indices[k];
    if (seen[v]) continue;
    seen[v] = 1;
    const u = uvs[v * 2], w = uvs[v * 2 + 1];
    if (!(u >= -RANGE_EPSILON && u <= 1 + RANGE_EPSILON && w >= -RANGE_EPSILON && w <= 1 + RANGE_EPSILON)) outOfRange++;
  }

  // Triangles in texels, skipping those that cover nothing.
  const coords = new Float64Array(triangleCount * 6);
  const live: number[] = [];
  for (let t = 0; t < triangleCount; t++) {
    const o = t * 6;
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      coords[o + k * 2] = uvs[v * 2] * res;
      coords[o + k * 2 + 1] = uvs[v * 2 + 1] * res;
    }
    const area = Math.abs((coords[o + 2] - coords[o]) * (coords[o + 5] - coords[o + 1]) - (coords[o + 4] - coords[o]) * (coords[o + 3] - coords[o + 1])) / 2;
    if (area > MIN_AREA) live.push(t);
  }

  // Charts: triangles joined by a shared vertex, or by shared coordinates (to 1/1024 texel) at the same position.
  const positions = options.positions;
  const parent = new Int32Array(triangleCount);
  for (let t = 0; t < triangleCount; t++) parent[t] = t;
  const byVertex = new Map<number, number>();
  const byCoord = new Map<string, number>();
  for (const t of live) {
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      const first = byVertex.get(v);
      if (first === undefined) byVertex.set(v, t);
      else union(parent, first, t);
      const at3 = positions ? `,${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}` : "";
      const key = `${Math.round(coords[t * 6 + k * 2] * 1024)},${Math.round(coords[t * 6 + k * 2 + 1] * 1024)}${at3}`;
      const at = byCoord.get(key);
      if (at === undefined) byCoord.set(key, t);
      else union(parent, at, t);
    }
  }
  const roots = new Set<number>();
  for (const t of live) roots.add(find(parent, t));

  // The grid over the unit square (coordinates outside it fall in its edge cells).
  const cells = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(live.length))));
  const cellSize = res / cells;
  const grow = options.padding / 2;
  const cellOf = (x: number) => Math.max(0, Math.min(cells - 1, Math.floor(x / cellSize)));
  const ranges = new Int32Array(live.length * 4); // per live triangle: first and last cell in x and y
  const starts = new Int32Array(cells * cells + 1);
  live.forEach((t, i) => {
    const o = t * 6;
    const r = i * 4;
    ranges[r] = cellOf(Math.min(coords[o], coords[o + 2], coords[o + 4]) - grow);
    ranges[r + 1] = cellOf(Math.min(coords[o + 1], coords[o + 3], coords[o + 5]) - grow);
    ranges[r + 2] = cellOf(Math.max(coords[o], coords[o + 2], coords[o + 4]) + grow);
    ranges[r + 3] = cellOf(Math.max(coords[o + 1], coords[o + 3], coords[o + 5]) + grow);
    for (let y = ranges[r + 1]; y <= ranges[r + 3]; y++) for (let x = ranges[r]; x <= ranges[r + 2]; x++) starts[y * cells + x + 1]++;
  });
  for (let c = 1; c < starts.length; c++) starts[c] += starts[c - 1];
  const fill = starts.slice(0, cells * cells);
  const entries = new Int32Array(starts[cells * cells]);
  for (let i = 0; i < live.length; i++) {
    const r = i * 4;
    for (let y = ranges[r + 1]; y <= ranges[r + 3]; y++) for (let x = ranges[r]; x <= ranges[r + 2]; x++) entries[fill[y * cells + x]++] = i;
  }

  let overlaps = 0;
  let minPadding = Infinity;
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const c = cy * cells + cx;
      for (let p = starts[c]; p < starts[c + 1]; p++) {
        const i = entries[p], ri = i * 4;
        for (let q = p + 1; q < starts[c + 1]; q++) {
          const j = entries[q], rj = j * 4;
          // Each pair once: in the first cell both boxes cover.
          if (Math.max(ranges[ri], ranges[rj]) !== cx || Math.max(ranges[ri + 1], ranges[rj + 1]) !== cy) continue;
          const a = live[i] * 6, b = live[j] * 6;
          if (overlap(coords, a, b)) {
            if (++overlaps >= maxOverlaps) return { outOfRange, overlaps, minPadding, charts: roots.size };
            continue;
          }
          if (find(parent, live[i]) === find(parent, live[j])) continue;
          const d = distance(coords, a, b);
          if (d < options.padding && d < minPadding) minPadding = d;
        }
      }
    }
  }
  return { outOfRange, overlaps, minPadding, charts: roots.size };
}
