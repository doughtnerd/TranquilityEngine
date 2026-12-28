/**
 * @internal Whether a model was loaded anew, as the row writers that keep a model's meshes ask it (`worldRows.ts`,
 * `staticBlockRows.ts`, `crowdRows.ts`): by the meshes, not by the list `meshesIfLoaded` gave them in.
 */
import type { ModelMesh } from "../../../scene/models";

/** Whether `a` and `b` are the same meshes, in order (null: a model that loads). */
export function sameMeshes(a: readonly ModelMesh[] | null, b: readonly ModelMesh[] | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
