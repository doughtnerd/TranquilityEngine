// The bay's shape (docs/design/techdemo/plan.md §2.1): one seeded height function the terrain tool bakes into the
// heightmap and the scene layout tool reads to set things on the ground. Pure; no files.
//
// World axes (ADR 0164): +X east, +Z north. The bay opens west, so the low sun sets over the open sea.
import { lerp, smoothstep, valueNoise } from "./lib.mjs";

export const TERRAIN = { size: 1024, height: 160, resolution: 513, origin: [-512, -45, -512] };
export const SEA = { center: [-450, 0, 0], size: 2048, resolution: 1024, shoreResolution: 512 };

const { fbm } = valueNoise(1871);
const bump = (t) => (Math.abs(t) >= 1 ? 0 : Math.pow(1 - t * t, 0.6));

/** The coast without the headlands: the bay's beach at x = 0 curving out to a straight coast north and south. */
function baseShoreX(z) {
  const bay = -0.0035 * z * z;
  const coast = -70 + 10 * fbm(z / 90 + 3, 1.7, 3);
  return lerp(bay, coast, smoothstep(85, 140, Math.abs(z))) + 7 * fbm(z / 45, 9.1, 4);
}

/** The coast: x of the shore line at z (land lies east of it), headlands included. */
export function shoreX(z) {
  const north = -235 * bump((z - 195) / 85); // north headland: lighthouse and clifftop meadow
  const south = -175 * bump((z + 190) / 70); // south headland: cliffs and sea stacks
  return Math.min(baseShoreX(z), north + 7 * fbm(z / 45, 9.1, 4), south + 7 * fbm(z / 45, 9.1, 4));
}

/** 0 on the beach and village side, 1 on the headlands (cliffs), smooth between. */
function headland(z) {
  return Math.max(smoothstep(95, 135, z) * (1 - smoothstep(280, 330, z)), smoothstep(-115, -140, z) * (1 - smoothstep(-270, -320, z)));
}

/** Height above sea level (metres) at world (x, z). */
export function heightAt(x, z) {
  const d = x - shoreX(z); // > 0 on land
  const dBase = x - baseShoreX(z); // inland distance from the coast without headlands (the village slope's)
  // The cliffs belong to the headlands' seaward parts; inland they meet the village slope.
  const hf = headland(z) * (1 - smoothstep(-90, 40, x));
  const n = fbm(x / 70, z / 70, 5);
  if (d >= 0) {
    // Beach, then the village slope, then hills inland.
    const beach = 2.4 * smoothstep(0, 32, d) + Math.max(0, dBase - 32) * 0.12 + 28 * smoothstep(240, 460, x) + 2.5 * n * smoothstep(20, 80, d);
    // Cliffs: a steep rise to the plateau (higher in the north), then a gentle meadow.
    const top = z > 0 ? 38 : 27;
    const cliff = top * smoothstep(0, 13, d) + 8 * smoothstep(13, 160, d) + 4 * n * smoothstep(6, 30, d) + 1.5 * fbm(x / 9, z / 9, 3) * smoothstep(0, 14, d);
    return lerp(beach, cliff, hf);
  }
  // The sea floor: a gentle sandy shelf in the bay, a fast drop under the cliffs, deeper to the west.
  const off = -d;
  const bay = 0.06 * off + 1.2 * smoothstep(0, 60, off) * fbm(x / 25, z / 25, 3);
  const cliff = 3 + 0.25 * off;
  const depth = Math.min(42, lerp(bay, cliff, hf) * smoothstep(-2, 3, off) + Math.max(0, -x - 250) * 0.05);
  return -depth;
}
