/**
 * The crowd's uniform hash grid (ADR 0786 §4.3): agents bucketed by their XZ cell, rebuilt every step by a counting
 * sort into flat arrays, so neighbour queries (avoidance, gameplay's `overlap`) read a few buckets. Buckets are a hash of
 * the cell (a power-of-two table), so the world's size doesn't matter; collisions only add candidates, which callers
 * filter by distance. Allocation-free after construction. Internal to the crowds plugin.
 */

/** A hash grid over at most `capacity` agents. */
export class CrowdHashGrid {
  /** `bucketStart[b] … bucketStart[b + 1]` index `sorted` for bucket `b`. */
  readonly bucketStart: Uint32Array;
  /** Agent slots, bucket by bucket. */
  readonly sorted: Uint32Array;
  /** Each agent's bucket, from the last rebuild. */
  private readonly agentBucket: Uint32Array;
  private readonly mask: number;
  private count = 0;

  /** `cellSize` metres a cell (twice the largest agent radius or more suits avoidance). */
  constructor(readonly capacity: number, readonly cellSize: number, buckets = nextPow2(Math.max(64, capacity * 2))) {
    if ((buckets & (buckets - 1)) !== 0) throw new Error(`crowd grid: ${buckets} buckets isn't a power of two`);
    this.mask = buckets - 1;
    this.bucketStart = new Uint32Array(buckets + 1);
    this.sorted = new Uint32Array(Math.max(1, capacity));
    this.agentBucket = new Uint32Array(Math.max(1, capacity));
  }

  /** The bucket of integer cell `(cx, cz)`. */
  bucketOfCell(cx: number, cz: number): number {
    return (Math.imul(cx | 0, 0x8da6b343) ^ Math.imul(cz | 0, 0xd8163841)) & this.mask;
  }

  /** The integer cell of a coordinate. */
  cellOf(v: number): number {
    return Math.floor(v / this.cellSize);
  }

  /**
   * Buckets slots `0 … n − 1` by position; a slot with `live[i] === 0` is left out. Counting sort: count per bucket,
   * prefix sum, scatter.
   */
  rebuild(n: number, x: Float64Array, z: Float64Array, live: Uint8Array): void {
    const start = this.bucketStart;
    start.fill(0);
    const size = this.cellSize;
    for (let i = 0; i < n; i++) {
      if (live[i] === 0) continue;
      // Inline, not `cellOf`: a double passed to a call that isn't inlined is boxed.
      const b = this.bucketOfCell(Math.floor(x[i]! / size), Math.floor(z[i]! / size));
      this.agentBucket[i] = b;
      start[b + 1]!++;
    }
    for (let b = 0; b < this.mask + 1; b++) start[b + 1]! += start[b]!;
    // Scatter, using each bucket's start as its cursor, then shift the starts back.
    for (let i = 0; i < n; i++) {
      if (live[i] === 0) continue;
      this.sorted[start[this.agentBucket[i]!]!++] = i;
    }
    for (let b = this.mask + 1; b > 0; b--) start[b] = start[b - 1]!;
    start[0] = 0;
    this.count = n;
  }

  /**
   * Agents within `radius` of `(px, pz)` (horizontally) into `out`, at most `out.length`; returns how many. Each agent
   * once, even when hashed buckets collide.
   */
  query(px: number, pz: number, radius: number, x: Float64Array, z: Float64Array, out: Uint32Array | number[]): number {
    let found = 0;
    const r2 = radius * radius;
    const c0 = this.cellOf(px - radius), c1 = this.cellOf(px + radius), d0 = this.cellOf(pz - radius), d1 = this.cellOf(pz + radius);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = d0; cz <= d1; cz++) {
        const b = this.bucketOfCell(cx, cz);
        for (let k = this.bucketStart[b]!; k < this.bucketStart[b + 1]!; k++) {
          const i = this.sorted[k]!;
          // A collision brings agents of other cells: keep each only from its own cell, so it's counted once.
          if (this.cellOf(x[i]!) !== cx || this.cellOf(z[i]!) !== cz) continue;
          const dx = x[i]! - px, dz = z[i]! - pz;
          if (dx * dx + dz * dz > r2) continue;
          if (found < out.length) out[found] = i;
          found++;
        }
      }
    }
    return Math.min(found, out.length);
  }

  /** Slots bucketed at the last rebuild (the high-water mark passed). */
  get size(): number {
    return this.count;
  }
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}
