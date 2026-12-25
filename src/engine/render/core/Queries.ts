/**
 * The live queries (ADR 0827; `api-and-models.md` section 5.1's `query_ray`, `query_bounds`, `query_rect` and
 * `query_probe_ray_down`, ruling R10; task table 11.4, B10), over `render-plan/src/query.rs` (whose documentation
 * states the rules) through `render-wasm/src/exports/queries.rs`.
 *
 * **Live.** A query sees every write made before it, inside the write window too: the core reads the rows as they are
 * and recomputes the world box of a row written since the last `plan`, so editor picking never lags a moved selection
 * (B10's acceptance: a moved selection picks at its new place the same frame).
 *
 * **Which drawables.** Every query takes the live rows that are `VISIBLE` (`DRAWABLE_FLAGS`) on a layer of `mask`,
 * what the TypeScript picker filters on (the page writes no `PICKABLE` bit; whether a drawing may be picked stays the
 * caller's to decide). A ray is tested against the triangles of the drawable's mesh where the core keeps a CPU copy
 * of it (the mesh row's `MESH_FLAGS.HAS_CPU_COPY`, kept when its bytes are committed), one hit a submesh, and against
 * the mesh's local box where it keeps none: such a hit is marked in {@link RayHits.boxes}, so the caller can resolve
 * it some other way.
 *
 * **Units.** Positions and boxes are relative to the frame's render origin, in metres, as every column the host
 * writes (ADR 0786): the caller subtracts the origin from a world-space ray or grid, and adds it back to what it
 * reads. Handles are the drawable table's (index in the low 22 bits, generation above); `mask` meets a drawable's
 * `layer_mask`.
 *
 * **The records** are `render-plan`'s (`QueryRay` 32 bytes, `RayHit` 16, `QueryRect` 32, `DownGrid` 48; no layout
 * field declares them before revision 8), written at the start of the host's argument block (`args_ptr`) with the
 * answer after them. The block is the view requests' too (`ViewRequests.ts`): **no query between
 * `ViewRequests.add` and `ViewRequests.plan`** (the renderer's own frame code; scripts and editor input run outside
 * it). A ray keeps at most {@link MAX_RAY_HITS} hits a call; a box select and `castRaysDown` call the core as often as
 * their answer needs.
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

/** The size of the host's argument block (`render-wasm`'s `ARGS_BYTES`). */
const ARGS_BYTES = 4096;
/** `render-plan`'s record strides (`QUERY_RAY_STRIDE`, `RAY_HIT_STRIDE`, `QUERY_RECT_STRIDE`, `DOWN_GRID_STRIDE`). */
const RAY = 32, HIT = 16, RECT = 32, GRID = 48;
/** `DOWN_BYTES_PER_RAY`: the room `query_probe_ray_down` works in, a ray. */
const DOWN_BYTES = 18;
/** `RAY_HIT_BOX`: a hit on the mesh's local box (the core keeps no copy of its geometry). */
const RAY_HIT_BOX = 1;

/** The most hits one ray query returns: what the argument block holds after the ray. */
export const MAX_RAY_HITS = Math.floor((ARGS_BYTES - RAY) / HIT);
/** The most rays one `query_probe_ray_down` call casts. */
const MAX_DOWN_RAYS = Math.floor((ARGS_BYTES - GRID) / DOWN_BYTES);
/** The most handles one `query_rect` call writes. */
const MAX_RECT = Math.floor((ARGS_BYTES - RECT) / 4);
/** A handle's index bits. */
const INDEX_MASK = (1 << 22) - 1;

/** A ray, relative to the render origin: `origin` and `direction` (x, y, z; the direction need not be unit length). */
export interface QueryRay {
  readonly origin: ArrayLike<number>;
  readonly direction: ArrayLike<number>;
  /** How far along the ray to look, metres; `Infinity` for no limit. */
  readonly length: number;
}

/**
 * What {@link Queries.ray} found, nearest first: hit `i` is drawable `drawables[i]`, its submesh `submeshes[i]`, at
 * `distances[i]` metres along the ray. The arrays are the caller's; their common length is the most hits written
 * (and at most {@link MAX_RAY_HITS} are).
 */
export interface RayHits {
  count: number;
  readonly drawables: Uint32Array;
  readonly submeshes: Uint32Array;
  readonly distances: Float32Array;
  /** Where given: 1 where hit `i` is on its mesh's local box, because the core keeps no copy of its geometry; else 0. */
  readonly boxes?: Uint8Array;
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

  /** The argument block's address and the memory's record view, as they are now. */
  private block(): { at: number; data: DataView } {
    this.memory.sync();
    return { at: this.memory.call.args_ptr() >>> 0, data: this.memory.data };
  }

  /**
   * The drawables `ray` hits whose layers meet `mask`, against their geometry (the core's CPU copies, section 5.4),
   * nearest first, into `out` (`query_ray`). Returns how many it wrote, which is also `out.count`.
   */
  ray(ray: QueryRay, mask: number, out: RayHits): number {
    const { at, data } = this.block();
    const o = ray.origin, d = ray.direction;
    data.setFloat32(at, o[0]!, true);
    data.setFloat32(at + 4, o[1]!, true);
    data.setFloat32(at + 8, o[2]!, true);
    data.setFloat32(at + 12, ray.length, true);
    data.setFloat32(at + 16, d[0]!, true);
    data.setFloat32(at + 20, d[1]!, true);
    data.setFloat32(at + 24, d[2]!, true);
    data.setUint32(at + 28, 0, true);
    const cap = Math.min(out.drawables.length, out.submeshes.length, out.distances.length, out.boxes?.length ?? MAX_RAY_HITS, MAX_RAY_HITS);
    const n = this.memory.call.query_ray(at, mask >>> 0, at + RAY, cap) >>> 0;
    const boxes = out.boxes;
    for (let i = 0; i < n; i++) {
      const h = at + RAY + i * HIT;
      out.drawables[i] = data.getUint32(h, true);
      out.submeshes[i] = data.getUint32(h + 4, true);
      out.distances[i] = data.getFloat32(h + 8, true);
      if (boxes) boxes[i] = data.getUint32(h + 12, true) & RAY_HIT_BOX;
    }
    out.count = n;
    return n;
  }

  /**
   * Drawable `drawable`'s world box, relative to the render origin, as min x, y, z, max x, y, z into `out` from `at`,
   * its bounds recomputed now if the row was written since the last `plan` (`query_bounds`). False, and nothing
   * written, for a handle that is not live.
   */
  bounds(drawable: number, out: Float32Array, at = 0): boolean {
    const block = this.block();
    if (this.memory.call.query_bounds(drawable >>> 0, block.at) >>> 0 !== 1) return false;
    for (let i = 0; i < 6; i++) out[at + i] = block.data.getFloat32(block.at + i * 4, true);
    return true;
  }

  /**
   * The drawables whose layers meet `mask` inside `rect` (box select), in row order, into `out` (`query_rect`).
   * Returns how many it wrote; `out.length` is the most.
   */
  rect(rect: QueryRect, mask: number, out: Uint32Array): number {
    const { at, data } = this.block();
    let n = 0, first = 1;
    while (n < out.length) {
      data.setUint32(at, rect.view >>> 0, true);
      data.setFloat32(at + 4, rect.x, true);
      data.setFloat32(at + 8, rect.y, true);
      data.setFloat32(at + 12, rect.width, true);
      data.setFloat32(at + 16, rect.height, true);
      data.setUint32(at + 20, first, true);
      const cap = Math.min(out.length - n, MAX_RECT);
      const got = this.memory.call.query_rect(at, mask >>> 0, at + RECT, cap) >>> 0;
      for (let i = 0; i < got; i++) out[n + i] = data.getUint32(at + RECT + i * 4, true);
      n += got;
      if (got < cap) break;
      first = (out[n - 1]! & INDEX_MASK) + 1;
    }
    return n;
  }

  /**
   * The editor's `castRaysDown` (ADR 0663 §2, the shoreline bake) over the drawables of the core
   * (`query_probe_ray_down`): `grid`'s rows straight down against the visible drawables whose layers meet `mask` and
   * whose geometry the core keeps, its `originX`, `originZ`, `top` and `bottom` relative to the render origin, into
   * `out` (the caller's arrays, `columns × (rowEnd − rowStart)` long; heights relative to the origin, NaN where
   * nothing is hit). Returns how many rays hit. The editor's own call names Components; a caller of this one puts
   * them on a layer of their own and passes that layer. Facing comes from each triangle's winding (the core keeps no
   * normals). A grid is cast in pieces of whole rows, or of a row's columns when a row is longer than one call holds.
   */
  castRaysDown(grid: DownRayGrid, mask: number, out: DownRayHits): number {
    const columns = Math.max(0, Math.floor(grid.columns));
    const rowStart = Math.floor(grid.rowStart), rowEnd = Math.max(rowStart, Math.floor(grid.rowEnd));
    if (columns === 0 || rowEnd === rowStart) return 0;
    const { at, data } = this.block();
    const out0 = at + GRID;
    let hits = 0;
    const cast = (originX: number, originZ: number, cols: number, j0: number, j1: number, first: number): void => {
      data.setFloat32(at, originX, true);
      data.setFloat32(at + 4, originZ, true);
      data.setFloat32(at + 8, grid.iStep[0], true);
      data.setFloat32(at + 12, grid.iStep[1], true);
      data.setFloat32(at + 16, grid.jStep[0], true);
      data.setFloat32(at + 20, grid.jStep[1], true);
      data.setUint32(at + 24, cols, true);
      data.setInt32(at + 28, j0, true);
      data.setInt32(at + 32, j1, true);
      data.setFloat32(at + 36, grid.top, true);
      data.setFloat32(at + 40, grid.bottom, true);
      data.setUint32(at + 44, mask >>> 0, true);
      hits += this.memory.call.query_probe_ray_down(at, out0) >>> 0;
      const n = cols * (j1 - j0);
      for (let k = 0; k < n; k++) {
        const r = Math.floor(k / cols), c = k - r * cols;
        const into = first + r * columns + c;
        out.height[into] = data.getFloat32(out0 + k * 4, true);
        out.inside[into] = data.getUint8(out0 + 16 * n + k);
      }
    };
    if (columns <= MAX_DOWN_RAYS) {
      const rows = Math.floor(MAX_DOWN_RAYS / columns);
      for (let j = rowStart; j < rowEnd; j += rows) cast(grid.originX, grid.originZ, columns, j, Math.min(rowEnd, j + rows), (j - rowStart) * columns);
    } else {
      for (let j = rowStart; j < rowEnd; j++) {
        for (let c = 0; c < columns; c += MAX_DOWN_RAYS) {
          const cols = Math.min(MAX_DOWN_RAYS, columns - c);
          cast(grid.originX + c * grid.iStep[0], grid.originZ + c * grid.iStep[1], cols, j, j + 1, (j - rowStart) * columns + c);
        }
      }
    }
    return hits;
  }
}
