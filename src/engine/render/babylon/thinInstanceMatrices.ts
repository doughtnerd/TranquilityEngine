/**
 * Setting a mesh's thin-instance matrix buffer, for the batches that grow it (mesh batches, decals, quads, terrain), and for the warm-up's.
 *
 * With velocity on (`scene.needsPreviousWorldMatrices`: TAA, motion blur), Babylon 9.32 makes each thin-instanced
 * mesh's previous-world buffer once, at its first draw, sized to the matrix buffer then, and copies the matrices into
 * it after every draw. `thinInstanceSetBuffer("matrix", …)` doesn't touch it, so after the matrix buffer grows, every
 * frame writes past its end (WebGPU: "Write range … does not fit") and the instances beyond its old size have no
 * previous matrices (wrong motion vectors). Clearing it here makes Babylon build it again at the new size.
 *
 * The first matrices make Babylon work out the mesh's own bounds, and keep each vertex's position as a `Vector3` for
 * picking meanwhile: some 50 bytes a vertex for each mesh, 240 MB in the tech demo (ADR 0747). Picking makes them itself
 * when it needs them, so the bounds are worked out here first, without them.
 */
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstanceSetBuffer

/** Give `mesh` the thin-instance matrices `buffer` (16 floats an instance; `fixed` when they never change), its previous-world copy rebuilt to match. */
export function setThinInstanceMatrices(mesh: Mesh, buffer: Float32Array, fixed = false): void {
  if (!mesh.rawBoundingInfo && !mesh.doNotSyncBoundingInfo) {
    mesh.refreshBoundingInfo({ updatePositionsArray: false });
    const { minimum, maximum } = mesh.getBoundingInfo();
    mesh.rawBoundingInfo = new BoundingInfo(minimum, maximum);
  }
  mesh.thinInstanceSetBuffer("matrix", buffer, 16, fixed);
  mesh.thinInstanceSetBuffer("previousMatrix", null);
}
