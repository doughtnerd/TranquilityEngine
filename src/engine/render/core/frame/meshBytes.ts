/**
 * @internal A model mesh's vertex bytes as the core frame's geometry pass reads them (ADR 0834; task F3,
 * `docs/design/0827-render-core/core-frame.md` §5.4: "normals as `modelVertices.ts`'s rule"): position, normal and,
 * when the mesh has a UV set, its UVs, interleaved, 32-bit floats. The geometry template's vertex input is position at
 * location 0, normal at 1 and UV at 2 (`native/render/shaders/geometry.wgsl`), the layouts
 * `MESH_VERTEX_LAYOUT_POSITION_NORMAL` and `MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV`, the same the cascades' geometry is
 * handed over in (`render/babylon/casterGeometry.ts`'s `casterLayout`), so one mesh row serves both.
 *
 * **The normals rule.** A mesh that carries normals draws with them. One that has none draws with the normals Babylon
 * computes for it (`render/babylon/modelVertices.ts` line 56 calls `VertexData.ComputeNormals` into a plain array, so the sums are doubles): each triangle's face normal,
 * the cross product of its edges `p1 − p2` and `p3 − p2`, normalised, added to its three vertices, and each vertex's sum
 * normalised; a zero length counts as 1, so a degenerate triangle adds nothing and a vertex no triangle uses keeps
 * 0, 0, 0. In doubles, stored as `f32`, as Babylon's `Float32Array` stores them
 * (`@babylonjs/core/Meshes/mesh.vertexData.js` lines 1426 to 1533, `faceNormalSign` 1, no facet data). The computed
 * normals are kept per positions array, so the meshes that share one (a model's levels share LOD0's) compute once.
 *
 * Pure functions over the engine's `MeshData`: nothing of the renderer, no core call. `worldRows.ts` hands the bytes to
 * the core (`CoreHost.meshAlloc`, `meshCommit`).
 */
import type { MeshData } from "../../../scene/models";
import { MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../abi";

/** The normals computed for a positions array with no normals of its own (see the file's header). */
const computed = new WeakMap<ArrayLike<number>, { readonly indices: ArrayLike<number>; readonly normals: Float32Array }>();

/**
 * The vertex normals of a triangle list by the normals rule (the file's header): three numbers a vertex, in vertex
 * order. `positions` holds three numbers a vertex; `indices` three vertices a triangle.
 */
export function vertexNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const normals = new Float32Array(positions.length);
  const sum = new Float64Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
    const p1p2x = positions[a]! - positions[b]!, p1p2y = positions[a + 1]! - positions[b + 1]!, p1p2z = positions[a + 2]! - positions[b + 2]!;
    const p3p2x = positions[c]! - positions[b]!, p3p2y = positions[c + 1]! - positions[b + 1]!, p3p2z = positions[c + 2]! - positions[b + 2]!;
    let x = p1p2y * p3p2z - p1p2z * p3p2y;
    let y = p1p2z * p3p2x - p1p2x * p3p2z;
    let z = p1p2x * p3p2y - p1p2y * p3p2x;
    let length = Math.sqrt(x * x + y * y + z * z);
    if (length === 0) length = 1;
    x /= length;
    y /= length;
    z /= length;
    sum[a] += x;
    sum[a + 1] += y;
    sum[a + 2] += z;
    sum[b] += x;
    sum[b + 1] += y;
    sum[b + 2] += z;
    sum[c] += x;
    sum[c + 1] += y;
    sum[c + 2] += z;
  }
  for (let v = 0; v < sum.length; v += 3) {
    const x = sum[v]!, y = sum[v + 1]!, z = sum[v + 2]!;
    let length = Math.sqrt(x * x + y * y + z * z);
    if (length === 0) length = 1;
    normals[v] = x / length;
    normals[v + 1] = y / length;
    normals[v + 2] = z / length;
  }
  return normals;
}

/** The normals `data` draws with: its own, else the computed ones (made once a positions array and index list). */
export function normalsOf(data: MeshData): ArrayLike<number> {
  if (data.normals) return data.normals;
  const kept = computed.get(data.positions);
  if (kept && kept.indices === data.indices) return kept.normals;
  const normals = vertexNormals(data.positions, data.indices);
  computed.set(data.positions, { indices: data.indices, normals });
  return normals;
}

/** The vertex layout `data`'s bytes are in: position and normal, with the UV set when it has one. */
export function vertexLayout(data: MeshData): number {
  return data.uvs ? MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV : MESH_VERTEX_LAYOUT_POSITION_NORMAL;
}

/** The 32-bit floats a vertex of `data` takes in {@link vertexLayout}'s layout: 8 with UVs, else 6. */
export function vertexFloats(data: MeshData): number {
  return data.uvs ? 8 : 6;
}

/** `data`'s vertices interleaved into `out` (at least `vertexFloats(data)` floats a vertex): position, normal, UV. */
export function fillVertices(data: MeshData, out: Float32Array): void {
  const positions = data.positions, normals = normalsOf(data), uvs = data.uvs;
  const stride = uvs ? 8 : 6;
  const n = positions.length / 3;
  for (let v = 0, o = 0; v < n; v++, o += stride) {
    const p = v * 3;
    out[o] = positions[p]!;
    out[o + 1] = positions[p + 1]!;
    out[o + 2] = positions[p + 2]!;
    out[o + 3] = normals[p]!;
    out[o + 4] = normals[p + 1]!;
    out[o + 5] = normals[p + 2]!;
    if (uvs) {
      out[o + 6] = uvs[v * 2]!;
      out[o + 7] = uvs[v * 2 + 1]!;
    }
  }
}
