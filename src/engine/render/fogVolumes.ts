/**
 * Fog volumes (ADR 0672), renderer-neutral: which of the World's FogVolumes the renderer applies this
 * frame, and each one's unit-sphere matrix. Pure maths; the Babylon fog feature (`babylon/fog.ts`)
 * gathers the volumes, calls these and hands the result to the shaders (`babylon/heightFog.ts`).
 *
 * The shaders evaluate at most `FOG_VOLUME_MAX` volumes; the low particle quality applies
 * `FOG_VOLUME_MAX_LOW`. Of the volumes whose bounding spheres are in view, the nearest to the eye win,
 * measured to the bounding sphere's surface (zero for every volume the eye is inside), then to its centre.
 */
import { Mat4 } from "../core/math";
import type { ParticleQuality } from "../core/graphics";

/** The most volumes the shaders evaluate (their uniform arrays' size). */
export const FOG_VOLUME_MAX = 8;
/** The most volumes applied on the low particle quality. */
export const FOG_VOLUME_MAX_LOW = 4;

/** How many volumes a particle quality applies. */
export function fogVolumeLimit(quality: ParticleQuality): number {
  return quality === "low" ? FOG_VOLUME_MAX_LOW : FOG_VOLUME_MAX;
}

/** A volume to choose from: its bounding sphere's centre and radius (world space). */
export interface FogVolumeBounds {
  readonly center: ArrayLike<number>;
  readonly radius: number;
}

/**
 * The volumes to apply: those whose bounding spheres are in view (inside every plane of `planes`, each
 * `[a, b, c, d]` normalised with its normal pointing into the view, so a point is inside where
 * `a·x + b·y + c·z + d ≥ 0`; null: no view test), the `max` nearest `eye`, nearest first. Writes into
 * `out` (cleared) and returns it.
 */
export function selectFogVolumes<T extends FogVolumeBounds>(volumes: readonly T[], eye: ArrayLike<number>, planes: readonly ArrayLike<number>[] | null, max: number, out: T[] = []): T[] {
  out.length = 0;
  if (max <= 0) return out;
  const keyed: { v: T; surface: number; centre: number }[] = [];
  for (const v of volumes) {
    const r = Math.max(0, v.radius);
    if (!(r > 0)) continue;
    const c = v.center;
    if (planes && !planes.every((p) => p[0]! * c[0]! + p[1]! * c[1]! + p[2]! * c[2]! + p[3]! >= -r)) continue;
    const centre = Math.hypot(c[0]! - eye[0]!, c[1]! - eye[1]!, c[2]! - eye[2]!);
    keyed.push({ v, surface: Math.max(0, centre - r), centre });
  }
  keyed.sort((a, b) => a.surface - b.surface || a.centre - b.centre);
  for (let i = 0; i < keyed.length && i < max; i++) out.push(keyed[i]!.v);
  return out;
}

const scratch = new Float32Array(32);

/**
 * A volume's shape from its node's world matrix (column-major at `offset`, as `World.worldMatrix` stores
 * it) and its `radius`: the bounding sphere (`center`, `radius`: the longest scaled axis), and the
 * world-to-unit-sphere matrix's three rows, written at `out[outOffset…+12]` (row i is
 * `[m_i0, m_i1, m_i2, m_i3]`, so unit-space `x_i = row_i · (p, 1)`). Returns null for a degenerate shape
 * (a zero radius or scale).
 */
export function fogVolumeShape(world: ArrayLike<number>, offset: number, radius: number, out: Float32Array | number[], outOffset: number): FogVolumeBounds | null {
  const r = Math.max(0, radius);
  if (!(r > 0)) return null;
  const s = scratch;
  for (let i = 0; i < 12; i++) s[i] = world[offset + i]! * r; // the three axis columns, scaled by the radius
  s[3] = 0;
  s[7] = 0;
  s[11] = 0;
  s[12] = world[offset + 12]!;
  s[13] = world[offset + 13]!;
  s[14] = world[offset + 14]!;
  s[15] = 1;
  if (!Mat4.invert(s, 16, s, 0)) return null;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) out[outOffset + row * 4 + col] = s[16 + col * 4 + row]!;
  }
  const axis = (o: number) => Math.hypot(s[o]!, s[o + 1]!, s[o + 2]!);
  const bound = Math.max(axis(0), axis(4), axis(8));
  if (!(bound > 0) || !Number.isFinite(bound)) return null;
  return { center: [s[12]!, s[13]!, s[14]!], radius: bound };
}
