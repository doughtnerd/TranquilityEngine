/**
 * Setting a mesh's thin-instance matrix buffer, for the batches that grow it (mesh batches, decals, quads, terrain).
 *
 * With velocity on (`scene.needsPreviousWorldMatrices`: TAA, motion blur), Babylon 9.32 makes each thin-instanced
 * mesh's previous-world buffer once, at its first draw, sized to the matrix buffer then, and copies the matrices into
 * it after every draw. `thinInstanceSetBuffer("matrix", …)` doesn't touch it, so after the matrix buffer grows, every
 * frame writes past its end (WebGPU: "Write range … does not fit") and the instances beyond its old size have no
 * previous matrices (wrong motion vectors). Clearing it here makes Babylon build it again at the new size.
 */
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstanceSetBuffer

/** Give `mesh` the thin-instance matrices `buffer` (16 floats an instance, updatable), its previous-world copy rebuilt to match. */
export function setThinInstanceMatrices(mesh: Mesh, buffer: Float32Array): void {
  mesh.thinInstanceSetBuffer("matrix", buffer, 16, false);
  mesh.thinInstanceSetBuffer("previousMatrix", null);
}
