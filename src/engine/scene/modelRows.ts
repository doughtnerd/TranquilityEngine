/**
 * How many rows of the render core's tables a model's meshes take (ADR 0827, task B15): the one rule both the loaders,
 * which reserve the rows before the objects are made (`RenderSurface.reserveObjects`), and the Babylon backend's row
 * writer (`render/babylon/coreMeshRows.ts`), which makes them, count by. Renderer-neutral: it reads model meshes only,
 * so the scene layer counts with it without importing a backend, and the backend imports it from here.
 *
 * - **Drawables:** one a model mesh a renderer draws ({@link drawableRows}).
 * - **Meshes:** one for each mesh a drawable row can name a batch of: the model mesh (its level 0), each of its generated
 *   levels after the first that a row's {@link ROW_LEVELS} levels reach, and the model's impostor card once, when a
 *   row's levels reach it ({@link countModelRows}). A renderer whose material is not drawn in thin batches names only
 *   level 0, so for it this is the most it can take.
 * - **Submeshes:** one a geometry group of each of those meshes, or one for a mesh without groups ({@link submeshRows}).
 *
 * Internal: never part of the public API.
 */
import type { ModelMesh } from "./models";

/** The group levels a drawable row names a batch for (the core's `level_batch` lanes, layout revision 6). */
export const ROW_LEVELS = 8;

/** The drawable rows a renderer of `sources` (its model meshes; null while its model loads) has: one a model mesh. */
export function drawableRows(sources: readonly ModelMesh[] | null): number {
  return sources === null ? 0 : sources.length;
}

/** The submesh rows a mesh takes: one a geometry group, or one for the whole mesh. */
export function submeshRows(mesh: ModelMesh): number {
  return Math.max(1, mesh.data.groups.length);
}

/** Mesh and submesh rows, as {@link countModelRows} adds them up. */
export interface ModelRowCounts {
  meshes: number;
  submeshes: number;
}

/**
 * Adds to `out` the mesh and submesh rows that renderers of `meshes` (one model's meshes, or some of them) take at most:
 * each mesh, the levels after its first that a row reaches, and the model's impostor card once. Allocates nothing.
 */
export function countModelRows(meshes: readonly ModelMesh[], out: ModelRowCounts): ModelRowCounts {
  let card: ModelMesh | null = null;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i]!;
    out.meshes++;
    out.submeshes += submeshRows(mesh);
    const lods = mesh.lods;
    if (!lods) continue;
    const levels = Math.min(lods.levels.length, ROW_LEVELS);
    for (let k = 1; k < levels; k++) {
      out.meshes++;
      out.submeshes += submeshRows(lods.levels[k]!.mesh);
    }
    // The impostor is the whole model's: one card, drawn from its level on, which a row reaches only below `ROW_LEVELS`.
    const impostor = lods.impostor;
    if (impostor && impostor.level < ROW_LEVELS && card === null) {
      card = impostor.card;
      out.meshes++;
      out.submeshes += submeshRows(card);
    }
  }
  return out;
}
