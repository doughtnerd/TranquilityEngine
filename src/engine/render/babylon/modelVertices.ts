/**
 * Model meshes' geometry on the GPU (ADR 0542 §1, 0694): a Babylon mesh of a model mesh's renderer-neutral data,
 * drawing vertex buffers shared by every mesh of the same model mesh (and its levels), and its submeshes, one per
 * surface. Materials are `modelMaterials.ts`'s.
 */
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { Buffer, VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { IndicesArray } from "@babylonjs/core/types.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ModelMesh } from "../../scene/models";

/**
 * One model mesh's vertex streams on the GPU (ADR 0542 §1): one interleaved Babylon `Buffer` (position, normal, UV,
 * UV2, colour, in the order Babylon's materials list their attributes) and a `VertexBuffer` view per stream, shared by
 * every Babylon mesh drawing the model mesh or one of its levels (the levels share LOD0's vertex arrays), each mesh
 * with its own `Geometry` and index buffer. Never one `Geometry` across meshes: thin instances attach their matrices
 * to the `Geometry`, so every source would draw the last one's (`spikes/lod-apply/` §2.4).
 *
 * Interleaved because WebGPU allows 8 vertex buffers a pipeline, and Babylon's WebGPU engine binds attributes that sit
 * one after another in a shader's list and in one GPU buffer as one: a thin-instanced, lightmapped, crossfading mesh
 * with velocity on (TAA, motion blur) took 10 with a buffer per stream (the streams, the matrices, the previous
 * matrices, the lightmap placement, the fade), and its pipeline failed to compile.
 *
 * The views don't own the buffer: this set keeps it and its own count of meshes, and frees it with its last mesh.
 */
interface SharedVertices {
  readonly buffer: Buffer;
  readonly views: readonly VertexBuffer[];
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
    const vertices = d.positions.length / 3;
    const present = streams.filter(([, data, size]) => !!data && data.length >= vertices * size);
    const stride = present.reduce((n, [, , size]) => n + size, 0);
    const interleaved = new Float32Array(vertices * stride);
    let offset = 0;
    for (const [, data, size] of present) {
      for (let v = 0; v < vertices; v++) for (let c = 0; c < size; c++) interleaved[v * stride + offset + c] = data![v * size + c]!;
      offset += size;
    }
    const buffer = new Buffer(engine, interleaved, false, stride);
    offset = 0;
    const views: VertexBuffer[] = [];
    for (const [kind, , size] of present) {
      views.push(buffer.createVertexBuffer(kind, offset, size));
      offset += size;
    }
    shared = { buffer, views, vertices, users: 0 };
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
  shared.buffer.dispose();
}

/** A Babylon mesh of a model mesh's renderer-neutral geometry (no material yet). */
export function meshOf(scene: Scene, name: string, src: ModelMesh): Mesh {
  const mesh = new Mesh(name, scene);
  // The model mesh's shared vertex buffers (ADR 0542 §1) and an index buffer of its own, in a `Geometry` of its own.
  const shared = acquireVertices(scene, src);
  for (const b of shared.views) mesh.setVerticesBuffer(b, false, shared.vertices);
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
