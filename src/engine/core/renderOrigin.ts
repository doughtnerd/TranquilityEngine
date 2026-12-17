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

const NOT_BUILT = "render origin: not built yet (ADR 0786 T7)";

/** `x` snapped to the nearest multiple of `RENDER_ORIGIN_GRID` (halves away from zero). */
export function snapToOriginGrid(x: number): number {
  void x;
  throw new Error(NOT_BUILT);
}

/** Whether a camera at `(cx, cy, cz)` is more than `REBASE_DISTANCE` from the origin `(ox, oy, oz)` on any axis. */
export function needsRebase(ox: number, oy: number, oz: number, cx: number, cy: number, cz: number): boolean {
  void [ox, oy, oz, cx, cy, cz];
  throw new Error(NOT_BUILT);
}

/**
 * The origin for a camera at `(cx, cy, cz)` given the current origin: the current one while the camera is within
 * `REBASE_DISTANCE`, else the grid point nearest the camera. Written to `out[0..2]`; returns whether it moved.
 */
export function chooseRenderOrigin(origin: ArrayLike<number>, cx: number, cy: number, cz: number, out: Float64Array): boolean {
  void [origin, cx, cy, cz, out];
  throw new Error(NOT_BUILT);
}

/** The point `(x, y, z) − origin` in f32, at `out[o..o+2]`. */
export function toRenderPoint(x: number, y: number, z: number, origin: ArrayLike<number>, out: Float32Array, o: number): void {
  void [x, y, z, origin, out, o];
  throw new Error(NOT_BUILT);
}

/**
 * A column-major 4 × 4 world matrix (`m` at `mo`, doubles, as `World.worldMatrix` stores them) in render space as f32 at
 * `out[oo..oo+15]`: the translation less the origin, subtracted in doubles before rounding.
 */
export function toRenderMatrix(m: ArrayLike<number>, mo: number, origin: ArrayLike<number>, out: Float32Array, oo: number): void {
  void [m, mo, origin, out, oo];
  throw new Error(NOT_BUILT);
}

/** The integer index of the grid cell of size `cellSize` holding world coordinate `x` (floor). */
export function gridCell(x: number, cellSize: number): number {
  void [x, cellSize];
  throw new Error(NOT_BUILT);
}

/** `x`'s offset inside its grid cell, in [0, cellSize): small, so exact enough in f32. */
export function gridCellOffset(x: number, cellSize: number): number {
  void [x, cellSize];
  throw new Error(NOT_BUILT);
}

/**
 * How many whole cells of `cellSize` a rebase by `delta` metres shifts a grid. Throws when `cellSize` doesn't divide
 * `delta` (a grid whose cell doesn't divide `RENDER_ORIGIN_GRID` is a bug).
 */
export function rebaseCells(delta: number, cellSize: number): number {
  void [delta, cellSize];
  throw new Error(NOT_BUILT);
}
