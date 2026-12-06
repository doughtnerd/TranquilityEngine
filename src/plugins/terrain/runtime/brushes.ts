/**
 * The terrain editor's brush kernels (ADR 0689 §2), renderer-neutral and pure over the CPU copies: Raise/Lower, Smooth,
 * Flatten and Set height on the heightmap, Paint layer on the splat maps. A brush is a disc `radius` samples across
 * (in the grid it edits), its weight 1 inside `1 − falloff` of the radius and easing to 0 at the edge (a cosine), and
 * `strength` (0–1) scales each dab. Each kernel edits in place and returns the rectangle of samples it changed (for
 * the quadtree's update, the GPU upload and the undo step), or null when it changed nothing.
 */
import { HEIGHT_MAX, type Heightmap } from "./heightmap";
import { normalizeSplatTexel, type SplatMaps } from "./splat";

export type SculptTool = "raise" | "lower" | "smooth" | "flatten" | "setHeight";

export interface Brush {
  /** Samples from the centre to the edge. */
  readonly radius: number;
  /** 0–1: how much one dab does. */
  readonly strength: number;
  /** 0–1: the part of the radius, from the edge in, that fades (0 a hard disc, 1 fading from the centre). */
  readonly falloff: number;
}

/** Inclusive sample rectangle. */
export interface DirtyRect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** The fraction of the height range one full-strength Raise or Lower dab moves the centre. */
export const RAISE_PER_DAB = 0.01;

/** A brush's weight at `t` (distance over radius, 0–1+). */
export function brushWeight(t: number, falloff: number): number {
  if (t >= 1) return 0;
  const inner = 1 - Math.min(Math.max(falloff, 0), 1);
  if (t <= inner) return 1;
  return 0.5 + 0.5 * Math.cos((Math.PI * (t - inner)) / (1 - inner));
}

/** The union of two rectangles (either may be null). */
export function unionRect(a: DirtyRect | null, b: DirtyRect | null): DirtyRect | null {
  if (!a) return b && { ...b };
  if (!b) return { ...a };
  return { x0: Math.min(a.x0, b.x0), z0: Math.min(a.z0, b.z0), x1: Math.max(a.x1, b.x1), z1: Math.max(a.z1, b.z1) };
}

/** The samples a brush at (cx, cz) covers, clamped to an n × n grid, or null when it covers none. */
function footprint(n: number, cx: number, cz: number, radius: number): DirtyRect | null {
  const r = Math.max(radius, 0.5);
  const x0 = Math.max(0, Math.ceil(cx - r)), x1 = Math.min(n - 1, Math.floor(cx + r));
  const z0 = Math.max(0, Math.ceil(cz - r)), z1 = Math.min(n - 1, Math.floor(cz + r));
  return x0 <= x1 && z0 <= z1 ? { x0, z0, x1, z1 } : null;
}

/**
 * One dab of a sculpt tool at grid point (cx, cz). `target` (0–1 of the height range) is what Flatten and Set height
 * pull towards (Flatten takes the height under the stroke's start; Set height a value the user typed).
 */
export function sculpt(map: Heightmap, tool: SculptTool, cx: number, cz: number, brush: Brush, target = 0): DirtyRect | null {
  const n = map.resolution, d = map.data;
  const rect = footprint(n, cx, cz, brush.radius);
  if (!rect) return null;
  const r = Math.max(brush.radius, 0.5), strength = Math.min(Math.max(brush.strength, 0), 1);
  // Smooth reads the heights before the dab, so its result doesn't depend on the order samples are visited in.
  let before: Uint16Array | null = null, bw = 0;
  if (tool === "smooth") {
    const ax = Math.max(0, rect.x0 - 1), bx = Math.min(n - 1, rect.x1 + 1), az = Math.max(0, rect.z0 - 1), bz = Math.min(n - 1, rect.z1 + 1);
    bw = bx - ax + 1;
    before = new Uint16Array(bw * (bz - az + 1));
    for (let z = az; z <= bz; z++) before.set(d.subarray(z * n + ax, z * n + bx + 1), (z - az) * bw);
    const read = before;
    const at = (x: number, z: number) => read[(Math.min(Math.max(z, az), bz) - az) * bw + Math.min(Math.max(x, ax), bx) - ax]!;
    let changed = false;
    for (let z = rect.z0; z <= rect.z1; z++) {
      for (let x = rect.x0; x <= rect.x1; x++) {
        const w = brushWeight(Math.hypot(x - cx, z - cz) / r, brush.falloff) * strength;
        if (w <= 0) continue;
        let sum = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) sum += at(x + dx, z + dz);
        const h = at(x, z), v = Math.round(h + (sum / 9 - h) * w);
        if (v !== h) (d[z * n + x] = v), (changed = true);
      }
    }
    return changed ? rect : null;
  }
  const goal = Math.min(Math.max(target, 0), 1) * HEIGHT_MAX;
  let changed = false;
  for (let z = rect.z0; z <= rect.z1; z++) {
    for (let x = rect.x0; x <= rect.x1; x++) {
      const w = brushWeight(Math.hypot(x - cx, z - cz) / r, brush.falloff) * strength;
      if (w <= 0) continue;
      const k = z * n + x, h = d[k]!;
      let v: number;
      if (tool === "raise") v = h + RAISE_PER_DAB * HEIGHT_MAX * w;
      else if (tool === "lower") v = h - RAISE_PER_DAB * HEIGHT_MAX * w;
      else v = h + (goal - h) * w;
      v = Math.min(Math.max(Math.round(v), 0), HEIGHT_MAX);
      if (v !== h) (d[k] = v), (changed = true);
    }
  }
  return changed ? rect : null;
}

/** One dab of Paint layer: `layer`'s weight rises by strength × weight under the brush, the others make room. */
export function paintLayer(splat: SplatMaps, layer: number, cx: number, cz: number, brush: Brush): DirtyRect | null {
  const n = splat.resolution;
  const rect = footprint(n, cx, cz, brush.radius);
  const map = splat.maps[layer >> 2];
  if (!rect || !map) return null;
  const r = Math.max(brush.radius, 0.5), strength = Math.min(Math.max(brush.strength, 0), 1), channel = layer & 3;
  let changed = false;
  for (let z = rect.z0; z <= rect.z1; z++) {
    for (let x = rect.x0; x <= rect.x1; x++) {
      const w = brushWeight(Math.hypot(x - cx, z - cz) / r, brush.falloff) * strength;
      if (w <= 0) continue;
      const t = z * n + x, at = t * 4 + channel, old = map[at]!;
      const next = Math.min(255, Math.round(old + (255 - old) * w));
      if (next === old) continue;
      map[at] = next;
      normalizeSplatTexel(splat, t, layer);
      changed = true;
    }
  }
  return changed ? rect : null;
}
