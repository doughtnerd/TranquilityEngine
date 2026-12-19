/**
 * Packing renderers' charts into lightmap atlases (ADR 0690 §8). A chart is one model mesh of one renderer: its UV2
 * (generated or kept at import, ADR 0690 §2) in its own [0, 1]² space. Each chart gets texels for its surface:
 * `surfaceArea · (texelsPerUnit · lightmapScale)²` over the UV2 area its triangles cover, so a chart's UV2 bounds become
 * a rectangle of `ceil(width · k) × ceil(height · k)` texels (`k`: texels per UV2 unit), `padding` texels of gutter on
 * every side so bilinear filtering and dilation don't reach a neighbour.
 *
 * Shelf packing, tallest first: charts are sorted by padded height (then width, then id, so the result depends only on
 * the input), laid left to right on shelves, a new shelf above when a row is full and a new atlas when the atlas is.
 * Every atlas is a power of two on each side, at most `maxAtlasSize`, sized from the area still to place and shrunk
 * to what it holds. A chart too big for an atlas is scaled down to fit (a problem says so). Pure.
 */

/** One chart to place. */
export interface LightmapChart {
  /** The caller's id for it (the renderer's node key and mesh index, say); also the tie-break of the sort. */
  readonly id: string;
  /** Its UV2 bounds: `[minU, minV, maxU, maxV]`. */
  readonly uvBounds: readonly [number, number, number, number];
  /** The world-space area of its triangles, m² (after the renderer's scale). */
  readonly surfaceArea: number;
  /** The UV2-space area of its triangles; absent: the bounds' area (a chart filling its bounds). */
  readonly uvArea?: number;
  /** The renderer's `lightmapScale` (1). */
  readonly lightmapScale?: number;
  /** Texels per UV2 unit, when the chart asks for a size of its own (a terrain's lightmap) rather than its area's. */
  readonly texelsPerUv?: number;
}

export interface PackingOptions {
  readonly texelsPerUnit: number;
  readonly maxAtlasSize: number;
  /** Gutter texels on each side of a chart (2). */
  readonly padding?: number;
  /** The smallest atlas side (16). */
  readonly minAtlasSize?: number;
}

/** Where a chart went. */
export interface ChartPlacement {
  readonly id: string;
  readonly atlas: number;
  /** Its texel rectangle inside the gutter: `x`, `y` (row v = 0 first), `width`, `height`. */
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** `[sx, sy, ox, oy]`: the chart's UV2 to atlas UV (`uv · s + o`), mapping its bounds onto `rect`. */
  readonly scaleOffset: [number, number, number, number];
}

export interface PackingResult {
  readonly atlases: readonly { readonly width: number; readonly height: number }[];
  /** In the order the charts were given. */
  readonly placements: readonly ChartPlacement[];
  readonly problems: readonly string[];
}

interface Sized {
  readonly index: number;
  readonly chart: LightmapChart;
  /** Texels inside the gutter. */
  readonly w: number;
  readonly h: number;
  /** Texels per UV2 unit actually used (after any shrinking). */
  readonly k: number;
}

const pow2Ceil = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/** A chart's texel size and texels per UV unit, before any fitting. */
function sizeOf(chart: LightmapChart, texelsPerUnit: number): { w: number; h: number; k: number } {
  const [u0, v0, u1, v1] = chart.uvBounds;
  const bw = Math.max(1e-6, u1 - u0), bh = Math.max(1e-6, v1 - v0);
  const uvArea = chart.uvArea !== undefined && chart.uvArea > 0 ? chart.uvArea : bw * bh;
  const scale = chart.lightmapScale !== undefined && Number.isFinite(chart.lightmapScale) ? Math.max(0, chart.lightmapScale) : 1;
  const area = Number.isFinite(chart.surfaceArea) ? Math.max(0, chart.surfaceArea) : 0;
  const k = chart.texelsPerUv !== undefined && chart.texelsPerUv > 0 ? chart.texelsPerUv : texelsPerUnit * scale * Math.sqrt(area / uvArea);
  return { w: Math.max(1, Math.ceil(bw * k)), h: Math.max(1, Math.ceil(bh * k)), k };
}

/** Pack `charts` into atlases (see the module comment). */
export function packCharts(charts: readonly LightmapChart[], options: PackingOptions): PackingResult {
  const problems: string[] = [];
  const pad = Math.max(0, Math.floor(options.padding ?? 2));
  const max = Math.max(4, 2 ** Math.floor(Math.log2(Math.max(4, options.maxAtlasSize))));
  const min = Math.min(max, pow2Ceil(options.minAtlasSize ?? 16));
  const inner = max - 2 * pad;
  if (inner < 1) throw new Error(`a ${max}-texel atlas can't hold a chart with ${pad} texels of padding on each side.`);
  const sized: Sized[] = charts.map((chart, index) => {
    let { w, h, k } = sizeOf(chart, options.texelsPerUnit);
    if (w > inner || h > inner) {
      const f = Math.min(inner / w, inner / h);
      problems.push(`chart "${chart.id}" needs ${w} × ${h} texels, more than a ${max}-texel atlas holds; it gets ${Math.max(1, Math.floor(w * f))} × ${Math.max(1, Math.floor(h * f))}.`);
      w = Math.min(inner, Math.max(1, Math.floor(w * f)));
      h = Math.min(inner, Math.max(1, Math.floor(h * f)));
      k *= f;
    }
    return { index, chart, w, h, k };
  });
  const order = [...sized].sort((a, b) => b.h - a.h || b.w - a.w || (a.chart.id < b.chart.id ? -1 : a.chart.id > b.chart.id ? 1 : a.index - b.index));

  const atlases: { width: number; height: number }[] = [];
  const placements: ChartPlacement[] = new Array(charts.length);
  let remaining = order.reduce((n, s) => n + (s.w + 2 * pad) * (s.h + 2 * pad), 0);
  let next = 0;
  while (next < order.length) {
    // A square from the area still to place (with a little slack for shelf waste), between min and max.
    const widest = order.slice(next).reduce((m, s) => Math.max(m, s.w + 2 * pad), 0);
    let side = Math.min(max, Math.max(min, pow2Ceil(Math.sqrt(remaining * 1.15)), pow2Ceil(widest)));
    // Try that size; if it holds less than everything left yet is below max, try bigger, up to max.
    let placed: { s: Sized; x: number; y: number }[];
    let used: { w: number; h: number };
    for (;;) {
      ({ placed, used } = shelves(order, next, side, pad));
      if (next + placed.length >= order.length || side >= max) break;
      side *= 2;
    }
    if (placed.length === 0) throw new Error("internal: a chart that fits an atlas wasn't placed");
    const atlas = atlases.length;
    const width = Math.min(side, Math.max(min, pow2Ceil(used.w)));
    const height = Math.min(side, Math.max(min, pow2Ceil(used.h)));
    atlases.push({ width, height });
    for (const { s, x, y } of placed) {
      const [u0, v0, u1, v1] = s.chart.uvBounds;
      const bw = Math.max(1e-6, u1 - u0), bh = Math.max(1e-6, v1 - v0);
      const sx = s.w / bw / width, sy = s.h / bh / height;
      placements[s.index] = { id: s.chart.id, atlas, rect: { x, y, width: s.w, height: s.h }, scaleOffset: [sx, sy, x / width - u0 * sx, y / height - v0 * sy] };
      remaining -= (s.w + 2 * pad) * (s.h + 2 * pad);
    }
    next += placed.length;
  }
  return { atlases, placements, problems };
}

/**
 * Shelf-pack `order[from…]` (tallest first) into a `side × side` atlas, in order, stopping at the first chart that
 * doesn't fit (so the order, and the result, stay deterministic). Positions are inside the gutter.
 */
function shelves(order: readonly Sized[], from: number, side: number, pad: number): { placed: { s: Sized; x: number; y: number }[]; used: { w: number; h: number } } {
  const placed: { s: Sized; x: number; y: number }[] = [];
  let x = 0, y = 0, shelf = 0, usedW = 0;
  for (let i = from; i < order.length; i++) {
    const s = order[i]!;
    const pw = s.w + 2 * pad, ph = s.h + 2 * pad;
    if (x + pw > side) {
      // A new shelf above this one.
      y += shelf;
      x = 0;
      shelf = 0;
    }
    if (pw > side || y + ph > side) break;
    placed.push({ s, x: x + pad, y: y + pad });
    x += pw;
    shelf = Math.max(shelf, ph);
    usedW = Math.max(usedW, x);
  }
  return { placed, used: { w: usedW, h: y + shelf } };
}

/** UV2 coordinates (2 floats per vertex) moved into the atlas by a placement's scale-offset, into `out` (or in place). */
export function applyScaleOffset(uv2: ArrayLike<number>, scaleOffset: readonly number[], out?: Float32Array): Float32Array {
  const n = uv2.length;
  const o = out ?? new Float32Array(n);
  const [sx, sy, ox, oy] = scaleOffset as [number, number, number, number];
  for (let i = 0; i < n; i += 2) {
    o[i] = uv2[i]! * sx + ox;
    o[i + 1] = uv2[i + 1]! * sy + oy;
  }
  return o;
}

/** A chart's UV2 bounds and UV2 area from its UV2 coordinates and triangle indices (what `LightmapChart` asks for). */
export function uvChartStats(uv2: ArrayLike<number>, indices: ArrayLike<number>): { uvBounds: [number, number, number, number]; uvArea: number } {
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity, area = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t]! * 2, b = indices[t + 1]! * 2, c = indices[t + 2]! * 2;
    for (const p of [a, b, c]) {
      const u = uv2[p]!, v = uv2[p + 1]!;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    area += Math.abs((uv2[b]! - uv2[a]!) * (uv2[c + 1]! - uv2[a + 1]!) - (uv2[c]! - uv2[a]!) * (uv2[b + 1]! - uv2[a + 1]!)) / 2;
  }
  if (u0 > u1) return { uvBounds: [0, 0, 1, 1], uvArea: 1 };
  return { uvBounds: [u0, v0, u1, v1], uvArea: area };
}
