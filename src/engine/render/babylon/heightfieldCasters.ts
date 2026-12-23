/**
 * Heightfield casters (ADR 0823): a mesh whose vertex shader lifts a flat grid to a heights texture says so here, so
 * a shadow path that draws casters with its own vertex stage (the virtual shadow maps' raster, through
 * `virtualShadowCasters.ts`) lifts the same vertices itself. Without it such a mesh's shadow is only its material's
 * shadow shader's to draw, which that path can't cache (ADR 0782 §4's page draws: every frame, under a cap).
 *
 * What a marked mesh promises, which is what the terrain's patches are (`terrain/terrainDrawing.ts`, ADR 0689):
 * - **Positions:** a unit grid in x and z at y = 0, and skirt vertices at y = −1.
 * - **Thin instances:** each a patch. Its matrix scales the grid to the patch's span (x and z) and puts it at the
 *   patch's corner in the field's local space (translation x and z); its y scale is the skirt's depth in metres. The
 *   mesh's own world matrix is the field's.
 * - **Lift:** a vertex at field-local (x, z) is sample `round(x / cellX), round(z / cellZ)` of `heights`, clamped to
 *   the field, read unfiltered; a skirt vertex hangs the instance's y scale below it. No blend between levels of
 *   detail, so what is lifted outside the material's shader is the surface it draws, exactly.
 *
 * Internal: Babylon types, not public API (ADR 0010).
 */
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";

/** How a marked mesh's vertices are lifted. Read live: the owner changes it in place. */
export interface HeightfieldCaster {
  /**
   * The heights, `size[3]` texels a side: a 16-bit sample a texel, its high byte in r and its low byte in g (8 bits
   * each), so a height is `(r × 65280 + g × 255) / 65535 × size[2]` metres. Null until uploaded. Another texture when
   * the resolution changes.
   */
  readonly heights: BaseTexture | null;
  /** The field's extent along x and z (m), the height of a full sample (m), and samples a side. */
  readonly size: ArrayLike<number>;
  /** Counts up when the samples or the shape change: the surface a vertex is lifted to is another. */
  readonly version: number;
  /** The lowest and highest height (m, field-local y) under thin instance `instance`, into `out[0]` and `out[1]`. */
  range(instance: number, out: Float32Array): void;
}

const marks = new WeakMap<AbstractMesh, HeightfieldCaster>();

/** Mark `mesh` as lifted by `field` (see the head of this file for what that promises), or unmark it. */
export function markHeightfieldCaster(mesh: AbstractMesh, field: HeightfieldCaster | null): void {
  if (field) marks.set(mesh, field);
  else marks.delete(mesh);
}

/** How `mesh`'s vertices are lifted, when it is a heightfield's. */
export function heightfieldCasterOf(mesh: AbstractMesh): HeightfieldCaster | null {
  return marks.get(mesh) ?? null;
}
