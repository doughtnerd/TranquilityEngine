/**
 * The global distance field's clipmap geometry (ADR 0784 §2), pure and mirrored in WGSL (`clipmapMathWgsl`): each
 * clipmap's extent and voxel, its origin snapped to whole bricks around the camera, toroidal addresses (a world voxel
 * always lives at the same texel), the bricks that enter when it scrolls, and the valid box rays may trust. The
 * functions below and the WGSL are kept line for line alike; the tests check the mirror. No allocation: results go into
 * the caller's arrays. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * Clipmap `k` spans `CLIPMAP0_EXTENT × 2^k` m with `size` voxels a side (51.2 m and 0.2 m voxels for clipmap 0 at
 * 256³). Its origin, the minimum corner in whole voxels of its own, is a whole number of bricks, with the camera in its
 * centre brick. World voxel `v` lives at texel `v mod size` (non-negative), so the texture is sampled with `repeat`
 * addressing at `world × invVoxel / size` and a scroll re-merges only the bricks that entered (Godot's cascades,
 * `gi.cpp:1194-1249`).
 *
 * The valid box (voxels) is what rays may read: a scroll shrinks it to its overlap with the new box, a camera cut
 * empties it, and it is the whole box again once every entered brick is merged. Rays outside it answer unknown (§3).
 */
import { BRICK_COORD, BRICK_VOXELS, CLIPMAP, CLIPMAP0_EXTENT, CLIPMAP_FLAGS } from "./layout";

/** Clipmap `k`'s side in metres. */
export const clipmapExtent = (k: number): number => CLIPMAP0_EXTENT * 2 ** k;

/** Clipmap `k`'s voxel in metres at `size` voxels a side. */
export const clipmapVoxel = (k: number, size: number): number => clipmapExtent(k) / size;

/** `v mod size`, non-negative: the texel (or brick) a world voxel (or brick) lives at. */
export const toroidal = (v: number, size: number): number => ((v % size) + size) % size;

/**
 * The origin (minimum corner, in whole voxels) of a clipmap of `size` voxels of `voxel` m centred on `eye`: a whole
 * number of bricks, with `eye` in the brick at the centre (`size / 2 / BRICK_VOXELS` bricks from the minimum).
 */
export function snapOrigin(eye: readonly [number, number, number], voxel: number, size: number, out: Int32Array | [number, number, number]): typeof out {
  const brick = voxel * BRICK_VOXELS;
  const half = size / 2 / BRICK_VOXELS;
  for (let a = 0; a < 3; a++) out[a] = (Math.floor(eye[a]! / brick) - half) * BRICK_VOXELS;
  return out;
}

/** A brick work coordinate (`BRICK_COORD`): its texel brick (x, y, z) in the clipmap, the clipmap, and flags. */
export const packBrickCoord = (bx: number, by: number, bz: number, clipmap: number, flags = 0): number =>
  ((bx & BRICK_COORD.AXIS_MASK) | ((by & BRICK_COORD.AXIS_MASK) << BRICK_COORD.AXIS_BITS) | ((bz & BRICK_COORD.AXIS_MASK) << (2 * BRICK_COORD.AXIS_BITS)) | ((clipmap & BRICK_COORD.CLIPMAP_MASK) << BRICK_COORD.CLIPMAP_SHIFT) | flags) >>> 0;

/** `packBrickCoord` undone into `out`: [x, y, z, clipmap]. */
export function unpackBrickCoord(coord: number, out: Int32Array | [number, number, number, number]): typeof out {
  out[0] = coord & BRICK_COORD.AXIS_MASK;
  out[1] = (coord >>> BRICK_COORD.AXIS_BITS) & BRICK_COORD.AXIS_MASK;
  out[2] = (coord >>> (2 * BRICK_COORD.AXIS_BITS)) & BRICK_COORD.AXIS_MASK;
  out[3] = (coord >>> BRICK_COORD.CLIPMAP_SHIFT) & BRICK_COORD.CLIPMAP_MASK;
  return out;
}

/**
 * The bricks of the clipmap at `origin` (voxels) that weren't in it at `previous` (null: a camera cut, so all of them),
 * as `BRICK_COORD`s of their texel bricks with `clipmap` and `flags`, written into `out` from `start`. Returns how many
 * entered; only those that fit in `out` are written (the caller sizes it for a cut: `(size / BRICK_VOXELS)³`).
 * Nearest the centre first along each axis is not promised: the merge orders its work itself.
 */
export function enteringBricks(previous: ArrayLike<number> | null, origin: ArrayLike<number>, size: number, clipmap: number, flags: number, out: Uint32Array, start: number): number {
  const bricks = size / BRICK_VOXELS;
  const b0 = origin[0]! / BRICK_VOXELS, b1 = origin[1]! / BRICK_VOXELS, b2 = origin[2]! / BRICK_VOXELS;
  const p0 = previous ? previous[0]! / BRICK_VOXELS : 0, p1 = previous ? previous[1]! / BRICK_VOXELS : 0, p2 = previous ? previous[2]! / BRICK_VOXELS : 0;
  let count = 0;
  for (let z = b2; z < b2 + bricks; z++) {
    const inZ = previous !== null && z >= p2 && z < p2 + bricks;
    for (let y = b1; y < b1 + bricks; y++) {
      const inYZ = inZ && y >= p1 && y < p1 + bricks;
      for (let x = b0; x < b0 + bricks; x++) {
        if (inYZ && x >= p0 && x < p0 + bricks) continue;
        if (start + count < out.length) out[start + count] = packBrickCoord(toroidal(x, bricks), toroidal(y, bricks), toroidal(z, bricks), clipmap, flags);
        count++;
      }
    }
  }
  return count;
}

/** A clipmap's state on the CPU: its origin and its valid box, in voxels (min inclusive, max exclusive). */
export interface ClipmapState {
  readonly origin: Int32Array;
  readonly validMin: Int32Array;
  readonly validMax: Int32Array;
  /** False until the clipmap is placed (its first frame is a cut). */
  placed: boolean;
}

/** A clipmap state not yet placed. */
export const newClipmapState = (): ClipmapState => ({ origin: new Int32Array(3), validMin: new Int32Array(3), validMax: new Int32Array(3), placed: false });

/** True when the valid box holds no voxel. */
export const validEmpty = (s: ClipmapState): boolean => s.validMin[0]! >= s.validMax[0]! || s.validMin[1]! >= s.validMax[1]! || s.validMin[2]! >= s.validMax[2]!;

/**
 * `state` moved to `origin` (voxels, `size` a side): the valid box shrinks to its overlap with the new box, or empties
 * on a `cut` or the first placement. Returns true when the origin changed (bricks entered).
 */
export function scrollClipmap(state: ClipmapState, origin: ArrayLike<number>, size: number, cut: boolean): boolean {
  const moved = !state.placed || origin[0] !== state.origin[0] || origin[1] !== state.origin[1] || origin[2] !== state.origin[2];
  for (let a = 0; a < 3; a++) {
    state.origin[a] = origin[a]!;
    if (cut || !state.placed) {
      state.validMin[a] = origin[a]!;
      state.validMax[a] = origin[a]!;
    } else {
      state.validMin[a] = Math.max(state.validMin[a]!, origin[a]!);
      state.validMax[a] = Math.min(state.validMax[a]!, origin[a]! + size);
    }
  }
  state.placed = true;
  return moved || cut;
}

/** Every brick of `state` merged: its valid box is the whole clipmap. */
export function completeClipmap(state: ClipmapState, size: number): void {
  for (let a = 0; a < 3; a++) {
    state.validMin[a] = state.origin[a]!;
    state.validMax[a] = state.origin[a]! + size;
  }
}

/**
 * The `CLIPMAP` uniform record of `state` (voxels of `voxel` m, `size` a side), written at word `at` of `f32` and `i32`
 * (two views of one buffer; u32 words are written through `i32`, their bits the same).
 */
export function writeClipmapRecord(f32: Float32Array, i32: Int32Array, at: number, state: ClipmapState, voxel: number, size: number): void {
  for (let a = 0; a < 3; a++) {
    f32[at + CLIPMAP.ORIGIN + a] = state.origin[a]! * voxel;
    i32[at + CLIPMAP.ORIGIN_VOXEL + a] = state.origin[a]!;
    f32[at + CLIPMAP.VALID_MIN + a] = state.validMin[a]! * voxel;
    f32[at + CLIPMAP.VALID_MAX + a] = state.validMax[a]! * voxel;
  }
  f32[at + CLIPMAP.VOXEL] = voxel;
  i32[at + CLIPMAP.SIZE] = size;
  f32[at + CLIPMAP.INV_VOXEL] = 1 / voxel;
  i32[at + CLIPMAP.FLAGS] = state.placed && !validEmpty(state) ? CLIPMAP_FLAGS.VALID : 0;
}

/** The texture coordinate of world point `p` in a clipmap (sampled with `repeat` addressing): `p × invVoxel / size`. */
export function clipmapUvw(p: readonly [number, number, number], invVoxel: number, size: number, out: [number, number, number]): [number, number, number] {
  const k = invVoxel / size;
  out[0] = p[0] * k;
  out[1] = p[1] * k;
  out[2] = p[2] * k;
  return out;
}

/** True when `p` is at least `margin` m inside the box [`min`, `max`]. */
export function insideBox(p: readonly [number, number, number], min: ArrayLike<number>, max: ArrayLike<number>, margin: number): boolean {
  for (let a = 0; a < 3; a++) if (p[a]! < min[a]! + margin || p[a]! > max[a]! - margin) return false;
  return true;
}

/**
 * The WGSL mirror: `fieldToroidal`, `fieldUnpackBrick`, `fieldBrickTexelOrigin`, `fieldClipmapUvw`, `fieldInsideBox` and
 * `fieldClipmapAt` (the finest clipmap whose valid box holds `p` with `margin` voxels to spare, or the count for none).
 * Needs `distanceFieldWgsl()` and a `fieldUniforms: FieldUniforms` binding (the trace library declares it).
 */
export function clipmapMathWgsl(): string {
  return /* wgsl */ `
fn fieldToroidal(v: vec3i, size: i32) -> vec3u {
  return vec3u(((v % vec3i(size)) + vec3i(size)) % vec3i(size));
}

// A BRICK_COORD as its texel brick (x, y, z) and clipmap (w).
fn fieldUnpackBrick(coord: u32) -> vec4u {
  return vec4u(
    coord & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_AXIS_BITS) & FIELD_BRICK_AXIS_MASK,
    (coord >> (2u * FIELD_BRICK_AXIS_BITS)) & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_CLIPMAP_SHIFT) & FIELD_BRICK_CLIPMAP_MASK);
}

// The first texel of a texel brick.
fn fieldBrickTexelOrigin(brick: vec3u) -> vec3u {
  return brick * FIELD_BRICK_VOXELS;
}

fn fieldClipmapUvw(p: vec3f, invVoxel: f32, size: u32) -> vec3f {
  return p * (invVoxel / f32(size));
}

fn fieldInsideBox(p: vec3f, boxMin: vec3f, boxMax: vec3f, margin: f32) -> bool {
  return all(p >= boxMin + vec3f(margin)) && all(p <= boxMax - vec3f(margin));
}

fn fieldClipmapAt(p: vec3f, margin: f32) -> u32 {
  let count = fieldUniforms.globals.clipmapCount;
  for (var k = 0u; k < count; k++) {
    let c = fieldUniforms.clipmaps[k];
    if ((c.flags & FIELD_CLIPMAP_VALID) != 0u && fieldInsideBox(p, c.validMin, c.validMax, margin * c.voxel)) {
      return k;
    }
  }
  return count;
}
`;
}
