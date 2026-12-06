/**
 * A terrain patch's geometry (ADR 0689 §2), renderer-neutral: one 33 × 33 grid of unit positions shared by every
 * patch (the instance places and sizes it, and the vertex shader lifts each vertex to the heightmap), plus a skirt
 * along each side, and an index buffer per stitch mask (16 variants).
 *
 * - **Positions**: grid vertex (i, j) at (i/32, 0, j/32), index j·33 + i; then each side's 33 skirt vertices
 *   (−x, +x, −z, +z in that order) at their edge vertex's place with y = −1 (the shader drops them below the surface).
 * - **Stitching**: on a side whose neighbour is twice as coarse (`STITCH_*` bit set) every odd vertex along that edge
 *   is replaced by the even one before it. The two triangles it touched collapse into one that spans the coarse edge,
 *   so the side follows the neighbour's edge exactly: no T-junctions, no cracks. Degenerate triangles are dropped.
 * - **Skirts**: a vertical strip from each side's edge down to its skirt vertices (both windings, so it shows from
 *   either side), stitched as its edge is: it hides any crack a height mismatch would open.
 *
 * Triangles wind as Babylon's left-handed default (the water grid's): right-hand-rule normal −Y.
 */
import { PATCH_CELLS, PATCH_VERTICES, STITCH_NEG_X, STITCH_NEG_Z, STITCH_POS_X, STITCH_POS_Z } from "./quadtree";

/** Vertices of the grid alone, and with the skirts. */
export const GRID_VERTICES = PATCH_VERTICES * PATCH_VERTICES;
export const PATCH_VERTEX_COUNT = GRID_VERTICES + 4 * PATCH_VERTICES;

/** The shared positions (xyz): the unit grid, then the skirts at y = −1. */
export function patchPositions(): Float32Array {
  const p = new Float32Array(PATCH_VERTEX_COUNT * 3);
  for (let j = 0; j < PATCH_VERTICES; j++) {
    for (let i = 0; i < PATCH_VERTICES; i++) {
      const v = (j * PATCH_VERTICES + i) * 3;
      p[v] = i / PATCH_CELLS;
      p[v + 2] = j / PATCH_CELLS;
    }
  }
  for (let side = 0; side < 4; side++) {
    for (let k = 0; k < PATCH_VERTICES; k++) {
      const [i, j] = sideVertex(side, k);
      const v = (GRID_VERTICES + side * PATCH_VERTICES + k) * 3;
      p[v] = i / PATCH_CELLS;
      p[v + 1] = -1;
      p[v + 2] = j / PATCH_CELLS;
    }
  }
  return p;
}

/** Grid coordinates of vertex `k` along side `side` (0 −x, 1 +x, 2 −z, 3 +z). */
function sideVertex(side: number, k: number): [number, number] {
  switch (side) {
    case 0: return [0, k];
    case 1: return [PATCH_CELLS, k];
    case 2: return [k, 0];
    default: return [k, PATCH_CELLS];
  }
}

const SIDE_BITS = [STITCH_NEG_X, STITCH_POS_X, STITCH_NEG_Z, STITCH_POS_Z];

/** The index buffer for stitch mask `mask` (0–15). */
export function patchIndices(mask: number): Uint16Array {
  const snap = (i: number, j: number): number => {
    if (i === 0 && mask & STITCH_NEG_X && j & 1) j--;
    else if (i === PATCH_CELLS && mask & STITCH_POS_X && j & 1) j--;
    else if (j === 0 && mask & STITCH_NEG_Z && i & 1) i--;
    else if (j === PATCH_CELLS && mask & STITCH_POS_Z && i & 1) i--;
    return j * PATCH_VERTICES + i;
  };
  const out: number[] = [];
  const tri = (a: number, b: number, c: number) => {
    if (a !== b && b !== c && a !== c) out.push(a, b, c);
  };
  for (let j = 0; j < PATCH_CELLS; j++) {
    for (let i = 0; i < PATCH_CELLS; i++) {
      const a = snap(i, j), d = snap(i + 1, j), b = snap(i, j + 1), c = snap(i + 1, j + 1);
      tri(a, d, b);
      tri(b, d, c);
    }
  }
  for (let side = 0; side < 4; side++) {
    const stitched = (mask & SIDE_BITS[side]!) !== 0;
    const base = GRID_VERTICES + side * PATCH_VERTICES;
    const along = (k: number) => (stitched && k & 1 ? k - 1 : k);
    for (let k = 0; k < PATCH_CELLS; k++) {
      const k0 = along(k), k1 = along(k + 1);
      if (k0 === k1) continue;
      const [i0, j0] = sideVertex(side, k0), [i1, j1] = sideVertex(side, k1);
      const e0 = j0 * PATCH_VERTICES + i0, e1 = j1 * PATCH_VERTICES + i1, s0 = base + k0, s1 = base + k1;
      tri(e0, e1, s1);
      tri(e0, s1, s0);
      tri(e0, s1, e1);
      tri(e0, s0, s1);
    }
  }
  return Uint16Array.from(out);
}
