/**
 * The Babylon backend's answer to `EditorViewport.castRaysDown` (ADR 0663 §2, the shoreline bake): the meshes drawn now
 * for the asked Components, as world-space triangles, cast by the renderer-neutral `castDownRays` (`../downRays.ts`).
 * Only "meshes" drawings count: sprite quads, tile layers, decal boxes, lines, icons and gizmos are never hit. A
 * MeshRenderer drawn through a thin-instance batch (ADR 0108 `thin`) has no mesh of its own and isn't hit either.
 *
 * Each mesh's world triangles are kept while its world matrix and vertex data stay the same, so a bake cast a few rows
 * at a time transforms each mesh once. Nothing Babylon leaves this file.
 */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Component } from "../../core/Component";
import { castDownRays, type DownRayGrid, type DownRayHits, type WorldTriangles } from "../downRays";
import type { EditorDrawn } from "./editorContext";

interface Cached {
  readonly matrixFlag: number;
  readonly source: ArrayLike<number>;
  readonly triangles: WorldTriangles;
}

const cache = new WeakMap<AbstractMesh, Cached>();

/** @internal Cast `grid`'s rows against what `drawn` holds for `components`. */
export function castRaysDownOnDrawn(drawn: Iterable<EditorDrawn>, grid: DownRayGrid, components: ReadonlySet<Component>): DownRayHits {
  const meshes: WorldTriangles[] = [];
  for (const d of drawn) {
    if (!components.has(d.component) || d.shape?.kind !== "meshes") continue;
    for (const mesh of d.shape.meshes) {
      if (!mesh.isEnabled() || !mesh.isVisible) continue;
      const t = worldTriangles(mesh);
      if (t) meshes.push(t);
    }
  }
  return castDownRays(grid, meshes);
}

/** A mesh's triangles in world space (its instance's world matrix over its geometry), or null without geometry. */
function worldTriangles(mesh: AbstractMesh): WorldTriangles | null {
  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  if (!positions || positions.length < 9) return null;
  const world = mesh.computeWorldMatrix(true);
  const cached = cache.get(mesh);
  if (cached && cached.matrixFlag === world.updateFlag && cached.source === positions) return cached.triangles;
  const m = world.m;
  const out = new Float32Array(positions.length);
  for (let v = 0; v < positions.length; v += 3) {
    const x = positions[v]!, y = positions[v + 1]!, z = positions[v + 2]!;
    out[v] = x * m[0]! + y * m[4]! + z * m[8]! + m[12]!;
    out[v + 1] = x * m[1]! + y * m[5]! + z * m[9]! + m[13]!;
    out[v + 2] = x * m[2]! + y * m[6]! + z * m[10]! + m[14]!;
  }
  const normals = mesh.getVerticesData(VertexBuffer.NormalKind);
  const indices = mesh.getIndices();
  const triangles: WorldTriangles = {
    positions: out,
    indices: indices && indices.length > 0 ? indices : null,
    normals: normals && normals.length === positions.length ? worldNormals(normals, world) : null,
  };
  cache.set(mesh, { matrixFlag: world.updateFlag, source: positions, triangles });
  return triangles;
}

/** Normals through the world matrix's inverse transpose (row vectors, as Babylon multiplies), so mirroring flips them. */
function worldNormals(normals: ArrayLike<number>, world: Matrix): Float32Array {
  const n = world.clone().invert().transpose().m;
  const out = new Float32Array(normals.length);
  for (let v = 0; v < normals.length; v += 3) {
    const x = normals[v]!, y = normals[v + 1]!, z = normals[v + 2]!;
    out[v] = x * n[0]! + y * n[4]! + z * n[8]!;
    out[v + 1] = x * n[1]! + y * n[5]! + z * n[9]!;
    out[v + 2] = x * n[2]! + y * n[6]! + z * n[10]!;
  }
  return out;
}
