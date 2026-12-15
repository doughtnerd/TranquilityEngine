// Internal (ADR 0670 §3): the world box a kernel output's draw is culled by. Renderer-neutral: the Babylon draw
// gives the box to its mesh's bounding info and lets the camera's frustum culling skip it.
//
// A system's fixed bounds (`SystemSettings.bounds`) are its box as authored, around its node whatever its space (ADR 0753,
// as Niagara's). Without them ("auto"), the
// JavaScript executor's live particles are: their positions' box, padded by how far the output draws each particle
// from its position (half a rotated quad, a stretched streak's length, a model's reach, a fog sphere's radius). Trails (whose history
// trails behind the live positions) and GPU executors (whose particles aren't read back) aren't culled in auto.
import type { KernelSystem } from "../../scene/particleKernelProgram";
import type { LiveBounds } from "./gpu/kernelEffect";

export interface Box3 {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * A Volumetric Fog output's sphere radius per unit of size (ADR 0675): a particle's size is the sphere's diameter, as a
 * billboard's size is its width (and Unity's volumetric fog particles' size), so swapping a quad output for Volumetric
 * Fog keeps a cloud's extent.
 */
export const FOG_RADIUS = 0.5;

/** Half the diagonal of the unit quad: how far a rotated quad (or a cutout inside it) reaches per unit of size. */
const QUAD_REACH = Math.SQRT1_2;

/**
 * The axis-aligned box around the box `min`–`max` placed by `m` (a column-major 4×4; null: as it is), grown by
 * `pad` on every side.
 */
export function placeBox(min: readonly number[], max: readonly number[], m: ArrayLike<number> | null, pad = 0): Box3 {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? max[0] : min[0];
    const y = c & 2 ? max[1] : min[1];
    const z = c & 4 ? max[2] : min[2];
    const p = m ? [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]] : [x, y, z];
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p[a]);
      hi[a] = Math.max(hi[a], p[a]);
    }
  }
  return { min: [lo[0] - pad, lo[1] - pad, lo[2] - pad], max: [hi[0] + pad, hi[1] + pad, hi[2] + pad] };
}

/** The largest scale of a column-major matrix's axes. */
function maxScale(m: ArrayLike<number>): number {
  return Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]));
}

/**
 * The world box output `k` of `kernel` draws inside this frame, or null when it can't be culled (auto bounds without
 * the live particles, or a trail). `matrix` is the node's world matrix the system stepped at (column-major), `live`
 * the run's live particles (absent: not known; null: none alive), `meshReach` how far a mesh output's model reaches
 * from its origin per unit of size.
 */
export function outputBox(kernel: KernelSystem, k: number, matrix: ArrayLike<number>, live: LiveBounds | null | undefined, meshReach = 1): Box3 | null {
  const b = kernel.bounds;
  if (b) {
    const half = b.size.map((s) => Math.abs(s) / 2);
    return placeBox([b.center[0] - half[0], b.center[1] - half[1], b.center[2] - half[2]], [b.center[0] + half[0], b.center[1] + half[1], b.center[2] + half[2]], matrix);
  }
  const out = kernel.outputs[k];
  if (!live || !out || out.type === "trail") return null;
  const local = kernel.space === "local";
  const size = Math.max(0, live.size);
  let pad: number;
  if (out.type === "mesh") pad = size * meshReach;
  else if (out.type === "volumetricFog") pad = size * FOG_RADIUS;
  else if (out.type === "stretched") {
    const speed = live.speed * (local ? maxScale(matrix) : 1);
    pad = Math.max(size * QUAD_REACH, size * Math.abs(out.settings.lengthScale) + speed * Math.abs(out.settings.speedScale));
  } else pad = size * QUAD_REACH;
  return placeBox(live.min, live.max, local ? matrix : null, pad);
}
