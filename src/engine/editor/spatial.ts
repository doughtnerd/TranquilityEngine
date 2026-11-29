/**
 * Where a node is and what it covers, for editor tools (ADR 0541): local poses under a new parent, local positions
 * for world points, and the boxes and triangles of what's drawn for a node.
 */
import { Mat4 } from "../core/math";
import type { GameObject } from "../core/GameObject";
import { localPoseFromMatrix, matrixFrom, type LocalPose } from "../render/gizmoMath";
import { MeshRenderer } from "../render/components";
import { meshesIfLoaded, type ModelMesh } from "../scene/models";
import { viewport } from "./viewport";

export type { LocalPose } from "../render/gizmoMath";

type Box = { min: [number, number, number]; max: [number, number, number] };

/** The box around `points` (each `[x, y, z]`). */
function boxAround(points: Iterable<readonly number[]>): Box {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  }
  return { min, max };
}

/**
 * The local Transform values that keep `node` where it is in the world once it's moved under
 * `parent` (null: the top of the scene). Null if the node has no Transform.
 */
export function localPoseUnder(node: GameObject, parent: GameObject | null): LocalPose | null {
  if (!node.transform) return null;
  const world = node.world;
  const parentWorld = parent ? matrixFrom(world.worldMatrix(parent.entity), parent.entity * 16) : null;
  return localPoseFromMatrix(parentWorld, matrixFrom(world.worldMatrix(node.entity), node.entity * 16));
}

/** A world point in `node`'s parent's space: the local position that puts `node`'s origin there. */
export function localPositionFor(node: GameObject, point: readonly number[]): [number, number, number] {
  const parent = node.parent;
  const x = point[0], y = point[1], z = point[2] ?? 0;
  if (!parent) return [x, y, z];
  const inverse = matrixFrom(node.world.worldMatrix(parent.entity), parent.entity * 16);
  Mat4.invert(inverse, 0, inverse, 0);
  return Mat4.transformPoint(inverse, 0, x, y, z);
}

const triangleCache = new Map<string, { meshes: readonly ModelMesh[]; data: { vertices: number[]; indices: number[] } }>();

/**
 * A mesh reference's triangles in mesh space (ADR 0044) as vertex positions and index triples,
 * for drawing a MeshCollider; null while its model loads (the load starts here), empty arrays
 * when it has none. An empty reference uses `node`'s MeshRenderer's mesh. The same object while
 * the meshes stay the same, so callers can cache what they derive from it.
 */
export function meshTriangleData(ref: string, node?: GameObject): { readonly vertices: readonly number[]; readonly indices: readonly number[] } | null {
  const mesh = ref || node?.getBehavior(MeshRenderer)?.mesh || "";
  const meshes = meshesIfLoaded(mesh);
  if (!meshes) return null;
  const cached = triangleCache.get(mesh);
  if (cached && cached.meshes.length === meshes.length && cached.meshes.every((m, i) => m === meshes[i])) return cached.data;
  const vertices: number[] = [], indices: number[] = [];
  for (const m of meshes) {
    const base = vertices.length / 3;
    for (const v of m.data.positions) vertices.push(v);
    for (const i of m.data.indices) indices.push(base + i);
  }
  const data = { vertices, indices };
  triangleCache.set(mesh, { meshes: [...meshes], data });
  return data;
}

/** The vertex positions of `meshes`, each as `[x, y, z]` (a view into the mesh data, no copy). */
function* vertexPositions(meshes: readonly ModelMesh[]): Generator<readonly number[]> {
  const point = [0, 0, 0];
  for (const m of meshes) {
    const p = m.data.positions;
    for (let v = 0; v < p.length; v += 3) {
      point[0] = p[v];
      point[1] = p[v + 1];
      point[2] = p[v + 2];
      yield point;
    }
  }
}

/**
 * The box around the meshes `node`'s MeshRenderer draws, in the node's own space (before its
 * scale); null without a MeshRenderer, or while its model loads.
 */
export function meshLocalBounds(node: GameObject): Box | null {
  const ref = node.getBehavior(MeshRenderer)?.mesh;
  const meshes = ref ? meshesIfLoaded(ref) : null;
  if (!meshes?.length) return null;
  return boxAround(vertexPositions(meshes));
}

/**
 * The world-space box around what's drawn for `node` (its meshes, sprite quad, tile layers, water or world
 * canvas, ADR 0043, 0276), else around its sprite's size about its origin (the texture is still loading, or
 * headless), else around its origin.
 */
export function worldBounds(node: GameObject): Box {
  const world = node.world;
  const drawn = viewport(world).drawnBounds(node);
  if (drawn) return drawn;
  const m = world.worldMatrix(node.entity), mo = node.entity * 16;
  const size = viewport(world).spriteSize(node);
  const corners = size
    ? [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => Mat4.transformPoint(m, mo, x * size[0], y * size[1], 0))
    : [Mat4.transformPoint(m, mo, 0, 0, 0)];
  return boxAround(corners);
}

/** The world-space box around `worldBounds` of `roots` and every node under them that has a Transform; null if none has. */
export function treeBounds(roots: Iterable<GameObject>): Box | null {
  const corners: (readonly number[])[] = [];
  const visit = (node: GameObject): void => {
    if (node.transform) {
      const b = worldBounds(node);
      corners.push(b.min, b.max);
    }
    for (const child of node.children) visit(child);
  };
  for (const root of roots) visit(root);
  return corners.length ? boxAround(corners) : null;
}
