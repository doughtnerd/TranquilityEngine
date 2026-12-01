/**
 * Rays cast straight down over a grid, against triangle meshes (ADR 0657 §2): what the editor's shoreline bake asks the
 * renderer for (`EditorViewport.castRaysDown`), and the maths that answers it. Renderer-neutral and pure: a backend
 * hands its meshes over as world-space triangles (`WorldTriangles`) and `castDownRays` does the rest.
 *
 * The rays are vertical, so a triangle is rasterised onto the grid instead of every ray testing every triangle: each
 * triangle's XZ shadow is mapped into grid coordinates (the grid may be turned and scaled, like a yawed water surface)
 * and the grid points inside it get the triangle's height there. That is O(triangles + covered points) per call.
 *
 * **Starting inside something.** Each ray reports the nearest surface below its start (`height`), and whether its start
 * is inside a mesh (`inside`). Rays start at a fixed height (the bake's: rest level plus the highest wave), and a rock
 * wall can rise above it. A ray starting inside the wall would otherwise go on to report the wall's base, or the
 * sea floor under it, as open water. The facing of the surfaces around the start tells: the nearest surface below
 * facing down (we see its back: the bottom of a closed mesh from inside) or the nearest surface above facing up (the
 * underside of a mesh's top, as from inside a rock that is open at the bottom) means the start is inside. A bridge
 * deck above open water faces down from below, so the water under an arch stays water.
 *
 * Facing comes from the vertex normals where a mesh has them (interpolated at the hit), else from the triangle's
 * winding as Babylon builds normals (`cross(p1 − p2, p3 − p2)`). Vertical faces cast no shadow and are never hit.
 */

/**
 * @internal A grid of rays cast straight down (−Y) in world space. Ray (i, j) starts at world
 * `(originX + i·iStep[0] + j·jStep[0], top, originZ + i·iStep[1] + j·jStep[1])` and ends at `bottom`. One call casts
 * the rows `rowStart` (inclusive) to `rowEnd` (exclusive), so a big grid can be cast a few rows at a time.
 */
export interface DownRayGrid {
  readonly originX: number;
  readonly originZ: number;
  /** The world XZ step from column i to i + 1. */
  readonly iStep: readonly [number, number];
  /** The world XZ step from row j to j + 1. */
  readonly jStep: readonly [number, number];
  /** Rays per row (columns, i = 0 … columns − 1). */
  readonly columns: number;
  readonly rowStart: number;
  readonly rowEnd: number;
  /** World Y the rays start at. */
  readonly top: number;
  /** World Y the rays end at (below `top`). */
  readonly bottom: number;
}

/** @internal What `castDownRays` finds, per ray, row by row from `rowStart` (index `(j − rowStart)·columns + i`). */
export interface DownRayHits {
  /** World Y of the nearest surface at or below the ray's start and above `bottom`; NaN where there is none. */
  readonly height: Float32Array;
  /** 1 where the ray starts inside a mesh (see the module comment), else 0. */
  readonly inside: Uint8Array;
}

/** @internal One mesh as world-space triangles: positions xyz per vertex, triangles by `indices` (or each 3 vertices). */
export interface WorldTriangles {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number> | null;
  /** World-space vertex normals (xyz per vertex), or null to use the winding. */
  readonly normals: ArrayLike<number> | null;
}

/** Grid points this little outside a triangle (in barycentric weight) still count as in it, so shared edges leave no gaps. */
const EDGE_EPSILON = 1e-6;

/** @internal Cast the grid's rows against `meshes`. */
export function castDownRays(grid: DownRayGrid, meshes: Iterable<WorldTriangles>): DownRayHits {
  const columns = Math.max(0, Math.floor(grid.columns));
  const rowStart = Math.floor(grid.rowStart), rowEnd = Math.max(rowStart, Math.floor(grid.rowEnd));
  const count = columns * (rowEnd - rowStart);
  const below = new Float64Array(count).fill(-Infinity); // the highest surface at or below the start
  const belowFacing = new Int8Array(count); // its facing: +1 up, −1 down
  const above = new Float64Array(count).fill(Infinity); // the lowest surface above the start
  const aboveFacing = new Int8Array(count);
  const { top, bottom } = grid;
  // World XZ (relative to the origin) to grid (u, v): the inverse of [iStep jStep].
  const [ix, iz] = grid.iStep, [jx, jz] = grid.jStep;
  const det = ix * jz - jx * iz;
  if (!(Math.abs(det) > 0) || count === 0) return finish(below, belowFacing, above, aboveFacing);
  const toU = (x: number, z: number) => (jz * x - jx * z) / det;
  const toV = (x: number, z: number) => (-iz * x + ix * z) / det;

  for (const mesh of meshes) {
    const p = mesh.positions, idx = mesh.indices, nrm = mesh.normals;
    const triangles = idx ? Math.floor(idx.length / 3) : Math.floor(p.length / 9);
    for (let t = 0; t < triangles; t++) {
      const a = idx ? idx[t * 3]! : t * 3, b = idx ? idx[t * 3 + 1]! : t * 3 + 1, c = idx ? idx[t * 3 + 2]! : t * 3 + 2;
      const ax = p[a * 3]! - grid.originX, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]! - grid.originZ;
      const bx = p[b * 3]! - grid.originX, by = p[b * 3 + 1]!, bz = p[b * 3 + 2]! - grid.originZ;
      const cx = p[c * 3]! - grid.originX, cy = p[c * 3 + 1]!, cz = p[c * 3 + 2]! - grid.originZ;
      if (Math.max(ay, by, cy) < bottom) continue; // wholly below the rays' reach
      const au = toU(ax, az), av = toV(ax, az), bu = toU(bx, bz), bv = toV(bx, bz), cu = toU(cx, cz), cv = toV(cx, cz);
      const area = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (!(Math.abs(area) > 1e-12)) continue; // edge-on from above: a vertical face
      const i0 = Math.max(0, Math.ceil(Math.min(au, bu, cu) - EDGE_EPSILON)), i1 = Math.min(columns - 1, Math.floor(Math.max(au, bu, cu) + EDGE_EPSILON));
      const j0 = Math.max(rowStart, Math.ceil(Math.min(av, bv, cv) - EDGE_EPSILON)), j1 = Math.min(rowEnd - 1, Math.floor(Math.max(av, bv, cv) + EDGE_EPSILON));
      if (i0 > i1 || j0 > j1) continue;
      // The winding's facing (Babylon's normals: cross(p1 − p2, p3 − p2)), y component, for meshes without normals.
      const windingUp = (az - bz) * (cx - bx) - (ax - bx) * (cz - bz) > 0 ? 1 : -1;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          // Barycentric weights in grid space (affine maps keep them).
          const wa = ((bu - i) * (cv - j) - (cu - i) * (bv - j)) / area;
          const wb = ((cu - i) * (av - j) - (au - i) * (cv - j)) / area;
          const wc = 1 - wa - wb;
          if (wa < -EDGE_EPSILON || wb < -EDGE_EPSILON || wc < -EDGE_EPSILON) continue;
          const y = wa * ay + wb * by + wc * cy;
          if (y < bottom) continue;
          let facing: number;
          if (nrm) {
            const ny = wa * nrm[a * 3 + 1]! + wb * nrm[b * 3 + 1]! + wc * nrm[c * 3 + 1]!;
            facing = ny > 0 ? 1 : ny < 0 ? -1 : windingUp;
          } else facing = windingUp;
          const k = (j - rowStart) * columns + i;
          if (y <= top) {
            if (y > below[k]! || (y === below[k] && facing > belowFacing[k]!)) { below[k] = y; belowFacing[k] = facing; }
          } else if (y < above[k]! || (y === above[k] && facing > aboveFacing[k]!)) { above[k] = y; aboveFacing[k] = facing; }
        }
      }
    }
  }
  return finish(below, belowFacing, above, aboveFacing);
}

function finish(below: Float64Array, belowFacing: Int8Array, above: Float64Array, aboveFacing: Int8Array): DownRayHits {
  const n = below.length;
  const height = new Float32Array(n), inside = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    height[k] = below[k] === -Infinity ? NaN : below[k]!;
    inside[k] = (below[k] !== -Infinity && belowFacing[k]! < 0) || (above[k] !== Infinity && aboveFacing[k]! > 0) ? 1 : 0;
  }
  return { height, inside };
}
