/**
 * Model meshes' geometry on the GPU (ADR 0542 §1, 0694): a Babylon mesh of a model mesh's renderer-neutral data,
 * drawing vertex buffers shared by every mesh of the same model mesh (and its levels), and its submeshes, one per
 * surface. Materials are `modelMaterials.ts`'s.
 */
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { IndicesArray } from "@babylonjs/core/types.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ModelMesh } from "../../scene/models";

/**
 * One model mesh's vertex streams on the GPU (ADR 0542 §1): one Babylon `VertexBuffer` per stream, shared by every
 * Babylon mesh drawing the model mesh or one of its levels (the levels share LOD0's vertex arrays), each mesh with
 * its own `Geometry` and index buffer. Never one `Geometry` across meshes: thin instances attach their matrices to
 * the `Geometry`, so every source would draw the last one's (`spikes/lod-apply/` §2.4).
 *
 * Babylon counts the buffer's users (each `Geometry.setVerticesBuffer` adds one, each geometry's disposal drops
 * one); this set keeps the creation reference and its own count of meshes, and drops the creation reference with
 * its last mesh, which frees the GPU buffers.
 */
interface SharedVertices {
  readonly buffers: readonly VertexBuffer[];
  readonly vertices: number;
  users: number;
}

/** Per engine (vertex buffers belong to one), per vertex-position array (LOD0's, shared by its levels). */
const sharedVertices = new WeakMap<AbstractEngine, WeakMap<object, SharedVertices>>();

/** Normals computed for model meshes without them, per position array (so the levels share them too). */
const computedNormals = new WeakMap<object, number[]>();

/** The shared vertex buffers of a model mesh (made on first use per engine), with one more user counted. */
function acquireVertices(scene: Scene, src: ModelMesh): SharedVertices {
  const engine = scene.getEngine();
  let byData = sharedVertices.get(engine);
  if (!byData) sharedVertices.set(engine, (byData = new WeakMap()));
  const d = src.data;
  const key = d.positions as object;
  let shared = byData.get(key);
  if (!shared) {
    let normals = d.normals as ArrayLike<number> | null | undefined;
    if (!normals) {
      let made = computedNormals.get(key);
      if (!made) {
        made = [];
        VertexData.ComputeNormals(d.positions, d.indices, made);
        computedNormals.set(key, made);
      }
      normals = made;
    }
    // Kind, data and components per vertex (colours are RGBA, as the importers pack them).
    const streams: [string, ArrayLike<number> | null | undefined, number][] = [
      [VertexBuffer.PositionKind, d.positions, 3],
      [VertexBuffer.NormalKind, normals, 3],
      [VertexBuffer.UVKind, d.uvs, 2],
      [VertexBuffer.UV2Kind, d.uvs2, 2],
      [VertexBuffer.ColorKind, d.colors, 4],
    ];
    const buffers: VertexBuffer[] = [];
    for (const [kind, data, stride] of streams) {
      if (!data || !data.length) continue;
      buffers.push(new VertexBuffer(engine, data as Float32Array, kind, false, false, stride));
    }
    shared = { buffers, vertices: d.positions.length / 3, users: 0 };
    byData.set(key, shared);
  }
  shared.users++;
  return shared;
}

/** A mesh drawing `shared` was disposed: with the last one, free the buffers. */
function releaseVertices(scene: Scene, src: ModelMesh, shared: SharedVertices): void {
  if (--shared.users > 0) return;
  const byData = sharedVertices.get(scene.getEngine());
  if (byData?.get(src.data.positions as object) === shared) byData.delete(src.data.positions as object);
  for (const b of shared.buffers) b.dispose();
}

/** A Babylon mesh of a model mesh's renderer-neutral geometry (no material yet). */
export function meshOf(scene: Scene, name: string, src: ModelMesh): Mesh {
  const mesh = new Mesh(name, scene);
  // The model mesh's shared vertex buffers (ADR 0542 §1) and an index buffer of its own, in a `Geometry` of its own.
  const shared = acquireVertices(scene, src);
  for (const b of shared.buffers) mesh.setVerticesBuffer(b, false, shared.vertices);
  mesh.setIndices(src.data.indices as IndicesArray, shared.vertices, false);
  mesh.onDisposeObservable.addOnce(() => releaseVertices(scene, src, shared));
  return mesh;
}

/** A submesh per index group of a model mesh with several materials (one per surface). */
export function modelSubMeshes(src: ModelMesh, mesh: Mesh): void {
  const groups = src.data.groups;
  if (src.surfaces.length < 2 || groups.length < 2) return;
  mesh.subMeshes = [];
  const vertices = src.data.positions.length / 3;
  for (const g of groups) new SubMesh(Math.min(g.materialIndex, src.surfaces.length - 1), 0, vertices, g.start, g.count, mesh);
}
