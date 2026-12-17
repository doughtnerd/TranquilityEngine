/**
 * Ray casts against a triangle soup (ADR 0786 §2.2, T20): a bounding volume hierarchy over the triangles (split at the
 * median of the longest axis of the centroids' box, four triangles a leaf) and the nearest hit along a ray
 * (Möller–Trumbore, both faces). The `approximate` builder's face culling and the HLOD bake cast through it. A plain
 * TypeScript BVH: the lightmap baker's Rust core (0690's `lb-core`) has no ray-query entry point in its wasm build yet,
 * so the bake takes the caster as a port (`HlodRayCaster`) this module fills. Pure. Internal: not public API.
 */

/** The nearest hit of a ray: distance along it, the triangle and the hit's barycentrics (weights of vertices 1 and 2). */
export interface RayHit {
  t: number;
  triangle: number;
  u: number;
  v: number;
}

/** What casts rays for the HLOD builder and bake. */
export interface HlodRayCaster {
  /** The nearest hit with `tMin < t < tMax` along `origin + t × direction` into `hit`; false with none. */
  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number, hit: RayHit): boolean;
}

const LEAF = 4;

/** A BVH over the triangles `indices` of `positions` (see the module comment). */
export class TriangleRays implements HlodRayCaster {
  /** Per node: min xyz, max xyz. */
  private readonly boxes: Float32Array;
  /** Per node: first child (inner) or first triangle in `order` (leaf), and count (0 for an inner node). */
  private readonly first: Uint32Array;
  private readonly count: Uint32Array;
  private readonly order: Uint32Array;
  private nodes = 0;
  private readonly stack = new Uint32Array(128);

  constructor(private readonly positions: Float32Array, private readonly indices: Uint32Array) {
    const tris = Math.floor(indices.length / 3);
    const centroids = new Float32Array(tris * 3);
    for (let t = 0; t < tris; t++) {
      for (let k = 0; k < 3; k++) {
        centroids[t * 3 + k] = (positions[indices[t * 3]! * 3 + k]! + positions[indices[t * 3 + 1]! * 3 + k]! + positions[indices[t * 3 + 2]! * 3 + k]!) / 3;
      }
    }
    const capacity = Math.max(1, 2 * Math.ceil(tris / LEAF) + 1) * 2;
    this.boxes = new Float32Array(capacity * 6);
    this.first = new Uint32Array(capacity);
    this.count = new Uint32Array(capacity);
    this.order = Uint32Array.from({ length: tris }, (_, i) => i);
    this.nodes = 1;
    this.build(0, 0, tris, centroids);
  }

  private build(node: number, start: number, end: number, centroids: Float32Array): void {
    const b = this.boxes, o = node * 6, p = this.positions, idx = this.indices;
    b[o] = b[o + 1] = b[o + 2] = Infinity;
    b[o + 3] = b[o + 4] = b[o + 5] = -Infinity;
    let cmin0 = Infinity, cmin1 = Infinity, cmin2 = Infinity, cmax0 = -Infinity, cmax1 = -Infinity, cmax2 = -Infinity;
    for (let i = start; i < end; i++) {
      const t = this.order[i]!;
      for (let c = 0; c < 3; c++) {
        const v = idx[t * 3 + c]! * 3;
        for (let k = 0; k < 3; k++) {
          const x = p[v + k]!;
          if (x < b[o + k]!) b[o + k] = x;
          if (x > b[o + 3 + k]!) b[o + 3 + k] = x;
        }
      }
      const cx = centroids[t * 3]!, cy = centroids[t * 3 + 1]!, cz = centroids[t * 3 + 2]!;
      if (cx < cmin0) cmin0 = cx; if (cx > cmax0) cmax0 = cx;
      if (cy < cmin1) cmin1 = cy; if (cy > cmax1) cmax1 = cy;
      if (cz < cmin2) cmin2 = cz; if (cz > cmax2) cmax2 = cz;
    }
    const n = end - start;
    if (n <= LEAF) {
      this.first[node] = start;
      this.count[node] = n;
      return;
    }
    const ex = cmax0 - cmin0, ey = cmax1 - cmin1, ez = cmax2 - cmin2;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const mid = start + (n >> 1);
    // Median split: sort this range by the axis (ranges are small near the leaves; fine for a build per proxy).
    const slice = Array.from(this.order.subarray(start, end)).sort((a, c) => centroids[a * 3 + axis]! - centroids[c * 3 + axis]!);
    this.order.set(slice, start);
    const left = this.nodes;
    this.nodes += 2;
    this.first[node] = left;
    this.count[node] = 0;
    this.build(left, start, mid, centroids);
    this.build(left + 1, mid, end, centroids);
  }

  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number, hit: RayHit): boolean {
    if (this.order.length === 0) return false;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    const b = this.boxes, p = this.positions, idx = this.indices, stack = this.stack;
    let best = tMax, found = false, sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const node = stack[--sp]!, o = node * 6;
      // Slab test.
      let t0 = (b[o]! - ox) * ix, t1 = (b[o + 3]! - ox) * ix;
      let lo = Math.min(t0, t1), hi = Math.max(t0, t1);
      t0 = (b[o + 1]! - oy) * iy; t1 = (b[o + 4]! - oy) * iy;
      lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
      t0 = (b[o + 2]! - oz) * iz; t1 = (b[o + 5]! - oz) * iz;
      lo = Math.max(lo, Math.min(t0, t1)); hi = Math.min(hi, Math.max(t0, t1));
      // NaN (a zero direction component on a slab's plane) fails these tests; treat it as a hit of the box.
      if (hi < lo || hi < tMin || lo > best) continue;
      const count = this.count[node]!;
      if (count === 0) {
        if (sp + 2 > stack.length) continue;
        stack[sp++] = this.first[node]!;
        stack[sp++] = this.first[node]! + 1;
        continue;
      }
      for (let i = this.first[node]!; i < this.first[node]! + count; i++) {
        const t = this.order[i]!;
        const a = idx[t * 3]! * 3, c1 = idx[t * 3 + 1]! * 3, c2 = idx[t * 3 + 2]! * 3;
        const e1x = p[c1]! - p[a]!, e1y = p[c1 + 1]! - p[a + 1]!, e1z = p[c1 + 2]! - p[a + 2]!;
        const e2x = p[c2]! - p[a]!, e2y = p[c2 + 1]! - p[a + 1]!, e2z = p[c2 + 2]! - p[a + 2]!;
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - p[a]!, sy = oy - p[a + 1]!, sz = oz - p[a + 2]!;
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (tt <= tMin || tt >= best) continue;
        best = tt;
        found = true;
        hit.t = tt;
        hit.triangle = t;
        hit.u = u;
        hit.v = v;
      }
    }
    return found;
  }
}
