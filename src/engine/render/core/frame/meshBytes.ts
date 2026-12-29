/**
 * @internal A model mesh's vertex bytes as the core frame's geometry pass reads them (ADR 0834; task F3,
 * `docs/design/0827-render-core/core-frame.md` §5.4: "normals as `modelVertices.ts`'s rule"): position, normal and,
 * when the mesh has a UV set, its UVs, interleaved, 32-bit floats. The geometry template's vertex input is position at
 * location 0, normal at 1 and UV at 2 (`native/render/shaders/geometry.wgsl`), the layouts
 * `MESH_VERTEX_LAYOUT_POSITION_NORMAL` and `MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV`, the same the cascades' geometry is
 * handed over in (`render/babylon/casterGeometry.ts`'s `casterLayout`), so one mesh row serves both.
 *
 * **The normals rule.** A mesh that carries normals draws with them. One that has none draws with the normals Babylon
 * computes for it (`render/babylon/modelVertices.ts` line 56 calls `VertexData.ComputeNormals` into a plain array, so
 * the sums are doubles): each triangle's face normal, the cross product of its edges `p1 − p2` and `p3 − p2`, normalised, added to its three vertices, and each vertex's sum
 * normalised; a zero length counts as 1, so a degenerate triangle adds nothing and a vertex no triangle uses keeps
 * 0, 0, 0. In doubles, stored as `f32`, as Babylon's `Float32Array` stores them
 * (`@babylonjs/core/Meshes/mesh.vertexData.js` lines 1426 to 1533, `faceNormalSign` 1, no facet data). The computed
 * normals are kept per positions array, as `modelVertices.ts` keeps them (lines 39 to 57): the meshes that share one (a
 * model's levels share LOD0's) take the normals of the first of them asked for, whatever its own indices.
 *
 * **The streams (task D24, layout revision 11's `MESH_STREAMS`; the contract the worker carries).** After the
 * interleaved vertices a mesh's bytes hold the streams it has beside them, each its own run of `vertexCount` entries,
 * in bit order: `TANGENT` (f32 × 4, 16 bytes a vertex: `ModelMesh.tangents`, which stand beside the `MeshData`, so
 * every function here that counts or writes the streams takes them as its last argument, the same in each call for a
 * mesh; w is the sign of the bitangent `cross(normal, tangent) * w` along the engine's v), `UV2` (f32 × 2, 8 bytes:
 * `uvs2`, v up as `uvs`) and `COLOR` (f32 × 4, 16 bytes: `colors`, linear rgba; the interleaved layouts here
 * hold no colour, so a mesh's colours are always this stream). {@link meshStreams} says which a mesh has,
 * {@link meshLayoutWord} the one `layout` word `mesh_alloc` takes (the vertex layout in its low 16 bits, the streams'
 * bits above them), {@link meshVertexBytes} the vertex bytes in all and {@link fillMesh} writes them. The indices
 * follow from the next 4-byte boundary (`worldRows.ts`: 32-bit). The core's reader is
 * `native/render/crates/render-core/src/passes/geometry.rs`, whose header states the same layout.
 *
 * **What the skin kernel reads (task D14 part 1).** A mesh with a skin or morph targets ({@link MeshDeform}: the
 * importer's `skin` and `morphTargets` beside the `ModelMesh`, the last argument of the same functions) holds two more
 * streams after those, which no draw binds as a vertex buffer: the core keeps them where its skin kernel reads them
 * (`render-core`'s `skin/sources.rs`). `JOINTS`: a vertex's joints as `u16` (4, or 8 with `JOINTS_8` set beside it),
 * then as many `f32` weights (24 or 48 bytes a vertex), as the importer left them (the kernel normalises, and a vertex
 * whose weights are all 0 keeps its place). `MORPHS`: 24 bytes a vertex a target, target after target: the position's
 * delta, then the normal's (a target with no deltas of a kind holds zeros). The targets are counted in the layout
 * word's top byte (bits 24 to 31; at most {@link MORPH_TARGETS_MOST}: a mesh with more keeps the first of them), since
 * the core cannot tell the vertices from the targets by the byte count alone. A mesh's tangents are the `TANGENT`
 * stream's: the kernel turns them with the joints and keeps w.
 *
 * Pure functions over the engine's `MeshData`: nothing of the renderer, no core call. `worldRows.ts` hands the bytes to
 * the core (`CoreHost.meshAlloc`, `meshCommit`).
 */
import type { MeshData } from "../../../scene/models";
import { MESH_STREAMS, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV } from "../abi";

/** A mesh's tangents (`ModelMesh.tangents`): x, y, z, w a vertex, or none. */
export type MeshTangents = ArrayLike<number> | null | undefined;

/**
 * What deforms a mesh (the importer's `SkinnedModelFields`, `render/skinning/skinData.ts`, read by shape so this file
 * names nothing of the old kernel): its skin and its morph targets. A `ModelMesh` is handed as it is.
 */
export interface MeshDeform {
  readonly skin?: { readonly influences: number; readonly joints: ArrayLike<number>; readonly weights: ArrayLike<number> } | null;
  readonly morphTargets?: readonly { readonly positions: ArrayLike<number> | null; readonly normals: ArrayLike<number> | null }[];
}

/** The most morph targets a mesh's bytes hold: the layout word's top byte counts them. */
export const MORPH_TARGETS_MOST = 255;

/** The 32-bit floats a vertex takes in one morph target: the position's delta, then the normal's (`MORPH_DELTA_STRIDE` bytes). */
const MORPH_FLOATS = 6;

/** The normals computed for a positions array with no normals of its own (see the file's header). */
const computed = new WeakMap<ArrayLike<number>, Float32Array>();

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

/** The normals `data` draws with: its own, else the computed ones (made once a positions array). */
export function normalsOf(data: MeshData): ArrayLike<number> {
  if (data.normals) return data.normals;
  let normals = computed.get(data.positions);
  if (normals === undefined) computed.set(data.positions, (normals = vertexNormals(data.positions, data.indices)));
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

/**
 * The `MESH_STREAMS` bits of the streams `data` has beside its interleaved vertices (the file's header): `TANGENT` when
 * its mesh's `tangents` hold four numbers a vertex, `UV2` when it has a second UV set of two, `COLOR` when it has
 * colours of four. A set of another length (a broken import) is left out rather than read past its end.
 */
export function meshStreams(data: MeshData, tangents: MeshTangents = null, deform: MeshDeform | null = null): number {
  const n = data.positions.length / 3;
  let streams = 0;
  if (tangents && tangents.length === n * 4) streams |= MESH_STREAMS.TANGENT;
  if (data.uvs2 && data.uvs2.length === n * 2) streams |= MESH_STREAMS.UV2;
  if (data.colors && data.colors.length === n * 4) streams |= MESH_STREAMS.COLOR;
  const influences = skinInfluences(data, deform);
  if (influences !== 0) streams |= influences === 8 ? MESH_STREAMS.JOINTS | MESH_STREAMS.JOINTS_8 : MESH_STREAMS.JOINTS;
  if (meshMorphTargets(data, deform) !== 0) streams |= MESH_STREAMS.MORPHS;
  return streams;
}

/**
 * The morph targets `data`'s bytes hold (the layout word's top byte): `deform`'s, at most {@link MORPH_TARGETS_MOST};
 * 0 for a mesh with no vertex.
 */
export function meshMorphTargets(data: MeshData, deform: MeshDeform | null = null): number {
  if (data.positions.length < 3) return 0;
  return Math.min(deform?.morphTargets?.length ?? 0, MORPH_TARGETS_MOST);
}

/** The influences a vertex of `data` has in its `JOINTS` stream: 4 or 8, or 0 for none (a skin of another length is left out). */
function skinInfluences(data: MeshData, deform: MeshDeform | null): number {
  const skin = deform?.skin, n = data.positions.length / 3;
  if (!skin || n === 0 || (skin.influences !== 4 && skin.influences !== 8)) return 0;
  return skin.joints.length === n * skin.influences && skin.weights.length === n * skin.influences ? skin.influences : 0;
}

/**
 * `mesh_alloc`'s `layout` word for `data`: {@link vertexLayout} in the low 16 bits, {@link meshStreams} in bits 16 to
 * 23, {@link meshMorphTargets} in the top byte.
 */
export function meshLayoutWord(data: MeshData, tangents: MeshTangents = null, deform: MeshDeform | null = null): number {
  return (vertexLayout(data) | (meshStreams(data, tangents, deform) << 16) | (meshMorphTargets(data, deform) << 24)) >>> 0;
}

/** The 32-bit floats one vertex of each stream takes, by `MESH_STREAMS` bit (the vertex-buffer streams only). */
function streamFloats(streams: number): number {
  return (streams & MESH_STREAMS.TANGENT ? 4 : 0) + (streams & MESH_STREAMS.UV2 ? 2 : 0) + (streams & MESH_STREAMS.COLOR ? 4 : 0);
}

/** The 32-bit words one vertex's joints and weights take: the joints two a word, then a float a weight. */
function jointWords(influences: number): number {
  return influences / 2 + influences;
}

/** `data`'s vertex bytes in all: the interleaved vertices, then its streams (the file's header). */
export function meshVertexBytes(data: MeshData, tangents: MeshTangents = null, deform: MeshDeform | null = null): number {
  const words = vertexFloats(data) + streamFloats(meshStreams(data, tangents)) + jointWords(skinInfluences(data, deform)) + meshMorphTargets(data, deform) * MORPH_FLOATS;
  return (data.positions.length / 3) * words * 4;
}

/**
 * `data`'s vertex bytes into `out` (at least {@link meshVertexBytes} / 4 floats): the interleaved vertices
 * ({@link fillVertices}), then each stream {@link meshStreams} names, in bit order, `vertexCount` entries each (the
 * morph deltas `vertexCount` a target).
 */
export function fillMesh(data: MeshData, out: Float32Array, tangents: MeshTangents = null, deform: MeshDeform | null = null): void {
  fillVertices(data, out);
  const n = data.positions.length / 3, streams = meshStreams(data, tangents, deform);
  let o = n * vertexFloats(data);
  if (streams & MESH_STREAMS.TANGENT) {
    out.set(tangents!, o);
    o += n * 4;
  }
  if (streams & MESH_STREAMS.UV2) {
    out.set(data.uvs2!, o);
    o += n * 2;
  }
  if (streams & MESH_STREAMS.COLOR) {
    out.set(data.colors!, o);
    o += n * 4;
  }
  if (streams & MESH_STREAMS.JOINTS) {
    const skin = deform!.skin!, influences = skin.influences, words = jointWords(influences);
    const joints = new Uint16Array(out.buffer, out.byteOffset + o * 4, n * words * 2);
    for (let v = 0; v < n; v++) {
      const from = v * influences, at = v * words;
      for (let i = 0; i < influences; i++) {
        joints[at * 2 + i] = skin.joints[from + i]!;
        out[o + at + influences / 2 + i] = skin.weights[from + i]!;
      }
    }
    o += n * words;
  }
  if (streams & MESH_STREAMS.MORPHS) {
    const targets = deform!.morphTargets!, count = meshMorphTargets(data, deform);
    for (let t = 0; t < count; t++, o += n * MORPH_FLOATS) {
      const positions = deltasOf(targets[t]!.positions, n), normals = deltasOf(targets[t]!.normals, n);
      for (let v = 0, at = o; v < n; v++, at += MORPH_FLOATS) {
        const p = v * 3;
        out[at] = positions ? positions[p]! : 0;
        out[at + 1] = positions ? positions[p + 1]! : 0;
        out[at + 2] = positions ? positions[p + 2]! : 0;
        out[at + 3] = normals ? normals[p]! : 0;
        out[at + 4] = normals ? normals[p + 1]! : 0;
        out[at + 5] = normals ? normals[p + 2]! : 0;
      }
    }
  }
}

/** A target's deltas when they hold three numbers a vertex, else none (zeros are written: a broken import moves nothing). */
function deltasOf(deltas: ArrayLike<number> | null | undefined, n: number): ArrayLike<number> | null {
  return deltas && deltas.length === n * 3 ? deltas : null;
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
