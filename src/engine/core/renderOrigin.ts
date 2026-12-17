/**
 * The render origin's maths (ADR 0786 §3.2–3.3): the renderer's "world space" is render space, `world − O`, where `O`
 * is a point snapped to a 1,024 m grid chosen from the main camera. Positions are computed in doubles on the game
 * thread and leave as f32 relative to `O`; the camera stays within `REBASE_DISTANCE` of `O`, so its f32 step is at most
 * 0.06 mm. World-anchored GPU grids (0782's sun-level pages, 0784's clipmaps and probe grid) take their window's origin
 * as an integer cell index computed here in doubles, so toroidal addresses stay exact at any distance and a rebase
 * shifts each grid by whole cells. Pure, allocation-free (callers pass the outputs); a core leaf. Internal: not
 * public API.
 *
 * References: Godot's large world coordinates (`large_world_coordinates.rst:75-92`, the precision table); Unreal's
 * "Large World Coordinates Rendering" (translated world space). Neither's source is copied.
 *
 * Contract (signatures) written by the M8 lead before wave 1; the maths is T7's.
 */

/** The grid the origin snaps to, metres. Every world-anchored GPU grid's cell divides it. */
export const RENDER_ORIGIN_GRID = 1024;

/** The camera may go this far from the origin on any axis before a rebase. */
export const REBASE_DISTANCE = 768;

/** `x` snapped to the nearest multiple of `RENDER_ORIGIN_GRID` (halves away from zero). */
export function snapToOriginGrid(x: number): number {
  const n = Math.round(Math.abs(x) / RENDER_ORIGIN_GRID);
  return n === 0 ? 0 : Math.sign(x) * n * RENDER_ORIGIN_GRID;
}

/** Whether a camera at `(cx, cy, cz)` is more than `REBASE_DISTANCE` from the origin `(ox, oy, oz)` on any axis. */
export function needsRebase(ox: number, oy: number, oz: number, cx: number, cy: number, cz: number): boolean {
  return Math.abs(cx - ox) > REBASE_DISTANCE || Math.abs(cy - oy) > REBASE_DISTANCE || Math.abs(cz - oz) > REBASE_DISTANCE;
}

/**
 * The origin for a camera at `(cx, cy, cz)` given the current origin: the current one while the camera is within
 * `REBASE_DISTANCE`, else the grid point nearest the camera. Written to `out[0..2]` (`out` may be `origin`); returns
 * whether it moved. The gap between 512 m (where the nearest grid point changes) and 768 m is the hysteresis: a camera
 * pacing about a boundary doesn't rebase back and forth.
 */
export function chooseRenderOrigin(origin: ArrayLike<number>, cx: number, cy: number, cz: number, out: Float64Array): boolean {
  const ox = origin[0]!, oy = origin[1]!, oz = origin[2]!;
  if (!needsRebase(ox, oy, oz, cx, cy, cz)) {
    out[0] = ox;
    out[1] = oy;
    out[2] = oz;
    return false;
  }
  out[0] = snapToOriginGrid(cx);
  out[1] = snapToOriginGrid(cy);
  out[2] = snapToOriginGrid(cz);
  return out[0] !== ox || out[1] !== oy || out[2] !== oz;
}

/** The point `(x, y, z) − origin` in f32, at `out[o..o+2]`. */
export function toRenderPoint(x: number, y: number, z: number, origin: ArrayLike<number>, out: Float32Array, o: number): void {
  out[o] = x - origin[0]!;
  out[o + 1] = y - origin[1]!;
  out[o + 2] = z - origin[2]!;
}

/**
 * A column-major 4 × 4 world matrix (`m` at `mo`, doubles, as `World.worldMatrix` stores them) in render space as f32 at
 * `out[oo..oo+15]`: the translation less the origin, subtracted in doubles before rounding.
 */
export function toRenderMatrix(m: ArrayLike<number>, mo: number, origin: ArrayLike<number>, out: Float32Array, oo: number): void {
  for (let i = 0; i < 12; i++) out[oo + i] = m[mo + i]!;
  out[oo + 12] = m[mo + 12]! - origin[0]!;
  out[oo + 13] = m[mo + 13]! - origin[1]!;
  out[oo + 14] = m[mo + 14]! - origin[2]!;
  out[oo + 15] = m[mo + 15]!;
}

/** The integer index of the grid cell of size `cellSize` holding world coordinate `x` (floor). */
export function gridCell(x: number, cellSize: number): number {
  return Math.floor(x / cellSize) + 0;
}

/** `x`'s offset inside its grid cell, in [0, cellSize): small, so exact enough in f32. */
export function gridCellOffset(x: number, cellSize: number): number {
  const o = x - gridCell(x, cellSize) * cellSize;
  // Rounding in the division can put `x` a hair outside the cell floor chose.
  return o < 0 ? 0 : o >= cellSize ? cellSize - Number.EPSILON * cellSize : o;
}

/**
 * How many whole cells of `cellSize` a rebase by `delta` metres shifts a grid. Throws when `cellSize` doesn't divide
 * `delta` (a grid whose cell doesn't divide `RENDER_ORIGIN_GRID` is a bug).
 */
export function rebaseCells(delta: number, cellSize: number): number {
  const n = Math.round(delta / cellSize);
  if (Math.abs(n * cellSize - delta) > 1e-9 * Math.max(1, Math.abs(delta))) throw new Error(`render origin: a grid cell of ${cellSize} m doesn't divide a rebase of ${delta} m`);
  return n + 0;
}

/**
 * A column-major 4 × 4 transform `m` at `o` that took render-space points of the old origin, made to take the new
 * origin's: `m × translate(dx, dy, dz)`, `(dx, dy, dz)` the rebase's move (new − old). A point keeps its old image: a kept
 * previous-frame view-projection (a history's reprojection) needs no reset on a rebase frame (ADR 0786 §3.2).
 */
export function rebaseTransform(m: { [i: number]: number }, o: number, dx: number, dy: number, dz: number): void {
  for (let r = 0; r < 4; r++) m[o + 12 + r] = m[o + 12 + r]! + m[o + r]! * dx + m[o + 4 + r]! * dy + m[o + 8 + r]! * dz;
}
