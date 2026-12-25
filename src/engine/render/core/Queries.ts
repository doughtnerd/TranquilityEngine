/**
 * The live queries (ADR 0827; `api-and-models.md` section 5.1's `query_ray`, `query_bounds`, `query_rect` and
 * `query_probe_ray_down`, ruling R10; task table 11.4, B10): declared by the seam's refresh before wave 4 (T4r),
 * **built by task B10** (with `render-plan/src/query.rs` and `render-wasm/src/exports/queries.rs`).
 *
 * **Live.** A query sees every write made before it, inside the write window too: the core reads the staging rows and
 * the log and recomputes the bounds of dirty rows on demand, so editor picking never lags a moved selection (B10's
 * acceptance: a moved selection picks at its new place the same frame).
 *
 * **Units.** Positions and boxes are relative to the frame's render origin, in metres, as every column the host
 * writes (ADR 0786): the caller subtracts the origin from a world-space ray or grid, and adds it back to what it
 * reads. Handles are the drawable table's (index in the low 22 bits, generation above); `mask` meets a drawable's
 * `layer_mask`. The records the exports read and write are B10's to lay out (in the host's argument block, as
 * `ViewRequests` does): no layout field was added for them.
 *
 * **Out parameters.** Every query writes into objects the caller keeps and passes again, so a query allocates
 * nothing; a list's capacity is its arrays' length.
 *
 * **The memory rule.** The four exports are class A0: they grow nothing, so views taken before them stay good.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { DownRayGrid, DownRayHits } from "../downRays";
import type { CoreMemory } from "./CoreMemory";

/** A ray, relative to the render origin: `origin` and `direction` (x, y, z; the direction need not be unit length). */
export interface QueryRay {
  readonly origin: ArrayLike<number>;
  readonly direction: ArrayLike<number>;
  /** How far along the ray to look, metres; `Infinity` for no limit. */
  readonly length: number;
}

/**
 * What {@link Queries.ray} found, nearest first: hit `i` is drawable `drawables[i]`, its submesh `submeshes[i]`, at
 * `distances[i]` metres along the ray. The arrays are the caller's; their common length is the most hits written.
 */
export interface RayHits {
  count: number;
  readonly drawables: Uint32Array;
  readonly submeshes: Uint32Array;
  readonly distances: Float32Array;
}

/**
 * A screen rectangle of one planned view (box select): `view` is its row in the view table (`CoreHost.plannedViews`),
 * and `x`, `y`, `width`, `height` are fractions of that view's target from the bottom left (ADR 0056).
 */
export interface QueryRect {
  readonly view: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** See the file's header. */
export class Queries {
  constructor(private readonly memory: CoreMemory) {}

  /**
   * The drawables `ray` hits whose layers meet `mask`, against their geometry (the core's CPU copies, section 5.4),
   * nearest first, into `out` (`query_ray`). Returns how many it wrote, which is also `out.count`.
   *
   * Not built: throws until task B10 fills it.
   */
  ray(ray: QueryRay, mask: number, out: RayHits): number {
    void ray;
    void mask;
    void out;
    void this.memory;
    return notBuilt();
  }

  /**
   * Drawable `drawable`'s world box, relative to the render origin, as min x, y, z, max x, y, z into `out` from `at`,
   * its bounds recomputed now if the row was written since the last `plan` (`query_bounds`). False, and nothing
   * written, for a handle that is not live.
   *
   * Not built: throws until task B10 fills it.
   */
  bounds(drawable: number, out: Float32Array, at = 0): boolean {
    void drawable;
    void out;
    void at;
    return notBuilt();
  }

  /**
   * The drawables whose layers meet `mask` inside `rect` (box select), into `out` (`query_rect`). Returns how many it
   * wrote; `out.length` is the most.
   *
   * Not built: throws until task B10 fills it.
   */
  rect(rect: QueryRect, mask: number, out: Uint32Array): number {
    void rect;
    void mask;
    void out;
    return notBuilt();
  }

  /**
   * The editor's `castRaysDown` (ADR 0663 §2, the shoreline bake) over the drawables of the core
   * (`query_probe_ray_down`): `grid`'s rows straight down against the drawables whose layers meet `mask`, its
   * `originX`, `originZ`, `top` and `bottom` relative to the render origin, into `out` (the caller's arrays,
   * `columns × (rowEnd − rowStart)` long; heights relative to the origin, NaN where nothing is hit). Returns how many
   * rays hit. (The editor's own call names components, not layers: how its set reaches the core is B10's choice.)
   *
   * Not built: throws until task B10 fills it.
   */
  castRaysDown(grid: DownRayGrid, mask: number, out: DownRayHits): number {
    void grid;
    void mask;
    void out;
    return notBuilt();
  }
}

function notBuilt(): never {
  throw new Error("The render core's live queries (query_ray, query_bounds, query_rect, query_probe_ray_down) are not built until B10 (api-and-models.md section 5.1).");
}
