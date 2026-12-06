// Where a ray meets a terrain's surface (ADR 0689 §2), in the terrain's local metres, from its CPU heights: what the
// sculpt and paint brushes aim with. Renderer-neutral; the ray comes from the scene view (`EditorViewport.rayAt`).
import { localHeightAt, type Heightmap } from "../runtime/heightmap";

/** The first point (local metres) where the ray `origin + t·dir` (t ≥ 0) meets the surface, or null if it misses. */
export function rayHitTerrain(map: Heightmap, sizeX: number, sizeZ: number, height: number, origin: readonly number[], dir: readonly number[]): [number, number, number] | null {
  const [ox, oy, oz] = origin as [number, number, number];
  const [dx, dy, dz] = dir as [number, number, number];
  // Clip the ray to the terrain's box (heights 0 to `height`).
  let t0 = 0, t1 = Infinity;
  const slab = (o: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
    let a = (lo - o) / d, b = (hi - o) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    return t0 <= t1;
  };
  if (!slab(ox, dx, 0, sizeX) || !slab(oy, dy, Math.min(0, height), Math.max(0, height)) || !slab(oz, dz, 0, sizeZ)) return null;
  const len = Math.hypot(dx, dy, dz) || 1;
  // March half a cell at a time, then bisect the step that crossed the surface.
  const cell = Math.min(sizeX, sizeZ) / Math.max(map.resolution - 1, 1);
  const step = (cell * 0.5) / len;
  const above = (t: number) => oy + dy * t - localHeightAt(map, sizeX, sizeZ, height, ox + dx * t, oz + dz * t);
  let prev = t0;
  let prevAbove = above(prev);
  if (prevAbove <= 0) return [ox + dx * prev, oy + dy * prev, oz + dz * prev];
  for (let t = Math.min(t0 + step, t1); ; t = Math.min(t + step, t1)) {
    const a = above(t);
    if (a <= 0) {
      let lo = prev, hi = t;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        if (above(mid) > 0) lo = mid;
        else hi = mid;
      }
      return [ox + dx * hi, oy + dy * hi, oz + dz * hi];
    }
    if (t >= t1) return null;
    prev = t;
    prevAbove = a;
  }
}
