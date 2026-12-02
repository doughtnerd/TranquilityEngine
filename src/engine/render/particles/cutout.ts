// Internal (ADR 0670 §1): cutout quads, Niagara's bounding geometry. A pure, renderer-neutral fit of a convex
// polygon around a particle texture's opaque area, so a textured quad output draws each particle as that polygon
// instead of the full quad and shades none of the texels that blend nothing.
//
// alpha mask (texels over `threshold`) → convex hull of the opaque texels' squares (each grown by half a texel, the
// reach of bilinear filtering) → reduced to `vertices` by repeatedly removing the hull edge whose removal (its two
// neighbours extended to meet) adds the least area. Removing an edge only ever adds area, so the polygon always
// contains every opaque texel. The polygon stays inside the quad (a flipbook tile never samples its neighbours); when
// it can't, the hull's bounding rectangle stands in; when it would not save at least `MIN_SAVING` of the quad, the answer is the full quad (null).
//
// Flipbooks (`tiles` columns × rows): one polygon for the union of every frame's opaque area, in per-tile UV space.
//
// UV space: u along the texture's rows (texel x), v across them (texel row y, row 0 first), 0–1 over one tile, as
// the draws' quad UVs (`[0, 0]` is the corner at position `[-0.5, -0.5]`).

/** How a cutout is fitted (ADR 0670: an output's `cutoutThreshold` and `cutoutVertices`, and its flipbook tiles). */
export interface CutoutOptions {
  /** Alpha (0–1) a texel must exceed to count as opaque. Default 0.02. */
  threshold?: number;
  /** Most vertices of the polygon. Default 8. */
  vertices?: 4 | 8;
  /** Flipbook columns and rows. Default one tile. */
  tiles?: readonly [number, number];
}

export const DEFAULT_CUTOUT_THRESHOLD = 0.02;
export const DEFAULT_CUTOUT_VERTICES = 8;
/** The least share of the quad a polygon must save to be used instead of it. */
export const MIN_SAVING = 0.1;

type Pt = [number, number];

/**
 * The cutout polygon of an RGBA image (`rgba`: 4 values a texel, 0–255, `width` × `height`, row 0 first) as
 * `[u0, v0, u1, v1, …]` counter-clockwise (u right, v up) in per-tile UV space, or null to draw the full quad (it
 * saves less than `MIN_SAVING`, or nothing is opaque).
 */
export function cutoutPolygon(rgba: ArrayLike<number>, width: number, height: number, opts: CutoutOptions = {}): number[] | null {
  const threshold = (opts.threshold ?? DEFAULT_CUTOUT_THRESHOLD) * 255;
  const k = opts.vertices ?? DEFAULT_CUTOUT_VERTICES;
  const cols = Math.max(1, Math.floor(opts.tiles?.[0] ?? 1));
  const rows = Math.max(1, Math.floor(opts.tiles?.[1] ?? 1));
  if (!(width > 0 && height > 0) || rgba.length < width * height * 4) return null;
  const tw = width / cols;
  const th = height / rows;
  const points: Pt[] = [];
  // Each tile row of each texel row: its leftmost and rightmost opaque texel (the hull needs nothing between).
  for (let y = 0; y < height; y++) {
    const row = Math.min(rows - 1, Math.floor((y + 0.5) / th));
    const v0 = clamp01((y - 0.5) / th - row);
    const v1 = clamp01((y + 1.5) / th - row);
    let tile = -1;
    let lo = 0;
    let hi = 0;
    const flush = () => {
      if (tile < 0) return;
      const u0 = clamp01((lo - 0.5) / tw - tile);
      const u1 = clamp01((hi + 1.5) / tw - tile);
      points.push([u0, v0], [u1, v0], [u0, v1], [u1, v1]);
      tile = -1;
    };
    for (let x = 0; x < width; x++) {
      const col = Math.min(cols - 1, Math.floor((x + 0.5) / tw));
      if (col !== tile && tile >= 0) flush();
      if (!(rgba[(y * width + x) * 4 + 3] > threshold)) continue;
      if (tile < 0) {
        tile = col;
        lo = x;
      }
      hi = x;
    }
    flush();
  }
  if (!points.length) return null;
  let poly = convexHull(points);
  if (poly.length < 3) return null;
  while (poly.length > k) {
    // Stuck (every edge's neighbours meet outside the quad): the hull's bounding rectangle, four vertices inside it.
    poly = removeCheapestEdge(poly) ?? boundingRect(poly);
  }
  if (area(poly) > 1 - MIN_SAVING) return null;
  return poly.flatMap(([u, v]) => [clamp01(u), clamp01(v)]);
}

/** The full quad as a cutout polygon (what an output draws when it has none). */
export const FULL_QUAD: readonly number[] = [0, 0, 1, 0, 1, 1, 0, 1];

function boundingRect(p: readonly Pt[]): Pt[] {
  let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [u, v] of p) {
    u0 = Math.min(u0, u);
    v0 = Math.min(v0, v);
    u1 = Math.max(u1, u);
    v1 = Math.max(v1, v);
  }
  return [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ];
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function area(p: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x0, y0] = p[i];
    const [x1, y1] = p[(i + 1) % p.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) / 2;
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Andrew's monotone chain: the hull counter-clockwise, without collinear points. */
function convexHull(input: readonly Pt[]): Pt[] {
  const pts = [...input].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Pt[]): Pt[] => {
    const out: Pt[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 1e-12) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half(pts.reverse())];
}

const EPS = 1e-9;

/**
 * The polygon with the edge removed whose removal adds the least area: edge b→c goes, a→b and d→c extended meet at
 * a new vertex. Null when no edge can go (the neighbours don't meet ahead of the edge, or meet outside the quad).
 */
function removeCheapestEdge(poly: readonly Pt[]): Pt[] | null {
  const n = poly.length;
  let best = -1;
  let bestArea = Infinity;
  let bestP: Pt = [0, 0];
  for (let i = 0; i < n; i++) {
    const a = poly[(i + n - 1) % n];
    const b = poly[i];
    const c = poly[(i + 1) % n];
    const d = poly[(i + 2) % n];
    // b + t(b − a) = c + s(c − d), t, s > 0.
    const r: Pt = [b[0] - a[0], b[1] - a[1]];
    const q: Pt = [c[0] - d[0], c[1] - d[1]];
    const den = r[0] * q[1] - r[1] * q[0];
    if (Math.abs(den) < 1e-15) continue;
    const w: Pt = [c[0] - b[0], c[1] - b[1]];
    const t = (w[0] * q[1] - w[1] * q[0]) / den;
    const s = (w[0] * r[1] - w[1] * r[0]) / den;
    if (!(t > 0 && s > 0)) continue;
    const p: Pt = [b[0] + t * r[0], b[1] + t * r[1]];
    if (p[0] < -EPS || p[0] > 1 + EPS || p[1] < -EPS || p[1] > 1 + EPS) continue;
    const added = Math.abs(cross(b, p, c)) / 2;
    if (added < bestArea) {
      bestArea = added;
      best = i;
      bestP = p;
    }
  }
  if (best < 0) return null;
  const out: Pt[] = [];
  for (let j = 0; j < n; j++) {
    if (j === best) out.push(bestP);
    else if (j === (best + 1) % n) continue;
    else out.push(poly[j]);
  }
  return out;
}
