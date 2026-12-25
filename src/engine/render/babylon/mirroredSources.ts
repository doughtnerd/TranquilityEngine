/**
 * Sources that draw mirrored thin instances (ruling R54 of the render core's design): a matrix whose upper 3 × 3 has a
 * negative determinant turns every triangle's winding, so the faces it draws need the other front face.
 *
 * Babylon turns the front face for a whole mesh, never for a thin instance: each of its passes takes the material's
 * orientation for the mesh and turns it when the mesh's own world matrix mirrors (Babylon 9.32: `Mesh.render`,
 * `Meshes/mesh.pure.js` 2224 to 2229; `GeometryBufferRenderer`, `Rendering/geometryBufferRenderer.pure.js` 1203 to 1207;
 * `DepthRenderer`, `Rendering/depthRenderer.pure.js` 190 to 198; `ShadowGenerator`, `Lights/Shadows/shadowGenerator.js`
 * 920 to 926). A mesh of its own, or an `InstancedMesh` (which then draws as a mesh of its own,
 * `Meshes/instancedMesh.pure.js` 356 to 359), is therefore drawn right; a batch source's world matrix is the identity,
 * so its mirrored thin instances were drawn back-faced. As Unreal separates instances by the sign of the determinant and
 * draws the mirrored ones with the culling reversed, `MeshBatches` draws a batch's mirrored instances through sources of
 * their own, which Babylon is told mirror: each of the passes above, and the engine's replayed draws
 * (`replayedDraws.ts`), then turn their front face as for a mirrored mesh, whatever the material says.
 *
 * Relies on Babylon internals (`Node._getWorldMatrixDeterminant`): re-check on each Babylon upgrade. Not public API
 * (ADR 0010).
 */
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";

/**
 * Whether the column-major matrix at `at` of `m` mirrors: the determinant of its upper 3 × 3 is negative (the render
 * core's `mirrors`, `native/render/crates/render-core/src/passes/cascades.rs`).
 */
export function mirrors(m: ArrayLike<number>, at = 0): boolean {
  const m0 = m[at]!, m1 = m[at + 1]!, m2 = m[at + 2]!;
  const m4 = m[at + 4]!, m5 = m[at + 5]!, m6 = m[at + 6]!;
  const m8 = m[at + 8]!, m9 = m[at + 9]!, m10 = m[at + 10]!;
  return m0 * (m5 * m10 - m6 * m9) - m4 * (m1 * m10 - m2 * m9) + m8 * (m1 * m6 - m2 * m5) < 0;
}

const mirroredDeterminant = (): number => -1;

/**
 * Has Babylon draw `mesh` (a batch source, its world matrix frozen at the identity) as it draws a mesh whose world matrix
 * mirrors: every pass draws it with the other front face. For the mesh's life.
 */
export function drawMirrored(mesh: Mesh): void {
  mesh._getWorldMatrixDeterminant = mirroredDeterminant;
}
