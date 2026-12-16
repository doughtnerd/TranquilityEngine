/**
 * Vertex pulling for cluster draws (ADR 0781 §4 step 6): the WGSL a bin's vertex stage reads its vertex from, with no
 * vertex buffers. Renderer-neutral: the Babylon materials' cluster variant (`babylon/clusterVertexPull.ts`) and the raw
 * pipelines that draw the same bins (the id pass, the depth-only shadow draw) start from it. Internal: not public API.
 *
 * **What a vertex reads** (Bevy `visibility_buffer_hardware_raster.wesl:28-45`, MIT/Apache-2.0, `main` at `79896718`):
 * - `instance_index` is a slot of the visible list (a bin's draw starts at its first slot, `indirect-first-instance`),
 *   which gives the `(instance, cluster)` pair (Bevy `:30-33`);
 * - `vertex_index / 3` is the triangle; `vertex_index` the corner's index byte from the cluster's first (`:35-38`);
 * - a triangle past the cluster's count gets a NaN position, which the rasteriser drops (`:36`, `dummy_vertex`
 *   `:68-78`), made from a value read at run time as Bevy's `divide` (`:80-83`): a NaN WGSL can evaluate as a constant
 *   is a compile error;
 * - the index byte picks the cluster's vertex record in the pool (`:38`, `:42`);
 * - the instance's matrices and lightmap scale-offset come from the instance table (`:40`, `:43`).
 * Where we differ: Bevy computes the clip position here; the caller does, from `clusterPulled`.
 *
 * **Decoding**, as `models/clusters/quantize.ts` encodes a block (version 2, `QUANTIZED`) and `layout.ts` addresses it:
 * the cluster's `VERTEX` word is its block's header, which holds the mesh's streams, its position grid and the cluster's
 * UV range; a record is `clusterStride(streams)` words, a field's word is the position's two plus one for each stream
 * below it (`clusterFieldWord`). The position is three 21-bit grid steps (x in word 0's low 21 bits; y its top 11 and
 * word 1's low 10; z word 1's bits 10–30) times the step, plus the origin; the UV two unorm16 steps of the cluster's range;
 * normal and tangent octahedral (Cigolle et al. 2014, "A Survey of Efficient Representations for Independent Unit
 * Vectors", listing 1) in two snorm16 halves, the bitangent sign in the y half's lowest bit (`TANGENT_SIGN_BIT`); the
 * lightmap UV unorm16 × 2; the colour unorm8 × 4. An absent stream reads as a zero word (normal and tangent +z, UVs 0)
 * and an absent colour as opaque white. The maths is KSL (`VERTEX_DECODE`, ADR 0250), so `VERTEX_DECODE.js()` runs the
 * very code the GPU compiles; only the buffer reads (`clusterPull`) are WGSL.
 */
import { BLOCK, CLUSTER_PACKED, TANGENT_SIGN_BIT, clusterWgsl } from "./layout";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Which of `ClusterDrawBuffers` (`index.ts`) a binding holds. */
export type ClusterDrawBufferName = "pool" | "clusters" | "instances" | "visible";

/**
 * The pull's bindings, in binding order within their group: the name the WGSL declares, which of `ClusterDrawBuffers` it
 * is, and its type. Every one is read-only storage in the vertex stage (4 of the 8 WebGPU guarantees there).
 */
export const CLUSTER_DRAW_BINDINGS: readonly { readonly binding: number; readonly name: string; readonly buffer: ClusterDrawBufferName; readonly type: string }[] = [
  { binding: 0, name: "clusterPool", buffer: "pool", type: "array<u32>" },
  { binding: 1, name: "clusterRecords", buffer: "clusters", type: "array<Cluster>" },
  { binding: 2, name: "clusterInstances", buffer: "instances", type: "array<ClusterInstance>" },
  { binding: 3, name: "clusterVisible", buffer: "visible", type: "array<ClusterVisible>" },
];

/** `GPUShaderStage.VERTEX`. */
const VERTEX_STAGE = 1;

/** The bindings' group layout (a `GPUBindGroupLayoutDescriptor`), for a pipeline whose layout is built by hand. */
export const CLUSTER_DRAW_LAYOUT: { readonly entries: readonly { readonly binding: number; readonly visibility: number; readonly buffer: { readonly type: "read-only-storage" } }[] } = {
  entries: CLUSTER_DRAW_BINDINGS.map((b) => ({ binding: b.binding, visibility: VERTEX_STAGE, buffer: { type: "read-only-storage" as const } })),
};

/**
 * The decoding maths, in KSL. Constants come from `layout.ts` (`BLOCK`, `TANGENT_SIGN_BIT`, the triangle mask).
 * - `clusterCornerDrawn(packed, corner)`: the corner's triangle is one of the cluster's (`CLUSTER.PACKED`'s count).
 * - `clusterIndexByte(word, byte)`: the index byte at pool byte `byte`, from the pool word holding it (little-endian).
 * - `clusterStreamCount(bits)`: how many of the five stream bits are set.
 * - `clusterStride(streams)`: a record's words; `clusterFieldWord(streams, stream)`: a stream's word within a record.
 * - `clusterRecordWord(block, streams, local)`: the pool word of the cluster's `local`th record.
 * - `clusterGridPosition(origin, step, w0, w1)`: a position from its two words.
 * - `clusterRangeUv(origin, step, word)`: a UV from two unorm16 steps of the cluster's range.
 * - `clusterOctahedral(word)`: a unit vector from two snorm16 halves (each as WGSL's `unpack2x16snorm`); 0 is +z.
 * - `clusterTangentSign(word)`: the bitangent sign, −1 where `TANGENT_SIGN_BIT` is set.
 * - `clusterUnorm16x2(word)`, `clusterUnorm8x4(word)`: as WGSL's `unpack2x16unorm` and `unpack4x8unorm`.
 */
export const VERTEX_DECODE: ShaderSource = shaderSource(/* KSL */ `
FN(KB, clusterCornerDrawn, KU packed, KU corner) {
  return (corner / 3u) < (packed & ${CLUSTER_PACKED.TRIANGLES_MASK}u);
}

FN(KU, clusterIndexByte, KU word, KU byte) {
  return (word >> ((byte & 3u) * 8u)) & 255u;
}

FN(KU, clusterStreamCount, KU bits) {
  return (bits & 1u) + ((bits >> 1u) & 1u) + ((bits >> 2u) & 1u) + ((bits >> 3u) & 1u) + ((bits >> 4u) & 1u);
}

FN(KU, clusterStride, KU streams) {
  return ${BLOCK.POSITION_WORDS}u + clusterStreamCount(streams & 31u);
}

FN(KU, clusterFieldWord, KU streams, KU stream) {
  return ${BLOCK.POSITION_WORDS}u + clusterStreamCount(streams & (stream - 1u));
}

FN(KU, clusterRecordWord, KU block, KU streams, KU local) {
  return block + ${BLOCK.HEADER_WORDS}u + (local * clusterStride(streams));
}

FN(KV3, clusterGridPosition, KV3 origin, KF cell, KU w0, KU w1) {
  VAR(KF, x) = KF(w0 & ${2 ** BLOCK.POSITION_BITS - 1}u);
  VAR(KF, y) = KF((w0 >> 21u) | ((w1 & 1023u) << 11u));
  VAR(KF, z) = KF(w1 >> 10u);
  return origin + (KV3(x, y, z) * cell);
}

FN(KV2, clusterRangeUv, KV2 origin, KV2 cell, KU word) {
  return origin + (KV2(KF(word & 65535u), KF(word >> 16u)) * cell);
}

FN(KF, clusterSnorm16, KU bits) {
  VAR(KF, v) = KF(bits);
  if (bits >= 32768u) {
    v = v - 65536.0;
  }
  return max(v / 32767.0, -1.0);
}

FN(KV3, clusterOctahedral, KU word) {
  VAR(KF, x) = clusterSnorm16(word & 65535u);
  VAR(KF, y) = clusterSnorm16(word >> 16u);
  VAR(KF, z) = 1.0 - abs(x) - abs(y);
  if (z < 0.0) {
    VAR(KF, sx) = 1.0;
    if (x < 0.0) {
      sx = -1.0;
    }
    VAR(KF, sy) = 1.0;
    if (y < 0.0) {
      sy = -1.0;
    }
    VAR(KF, fx) = (1.0 - abs(y)) * sx;
    y = (1.0 - abs(x)) * sy;
    x = fx;
  }
  VAR(KF, len) = sqrt(x * x + y * y + z * z);
  return KV3(x / len, y / len, z / len);
}

FN(KF, clusterTangentSign, KU word) {
  if ((word & ${TANGENT_SIGN_BIT}u) != 0u) {
    return -1.0;
  }
  return 1.0;
}

FN(KV2, clusterUnorm16x2, KU word) {
  return KV2(KF(word & 65535u) / 65535.0, KF(word >> 16u) / 65535.0);
}

FN(KV4, clusterUnorm8x4, KU word) {
  return KV4(KF(word & 255u) / 255.0, KF((word >> 8u) & 255u) / 255.0, KF((word >> 16u) & 255u) / 255.0, KF(word >> 24u) / 255.0);
}
`);

/** A quiet NaN's bits. */
const NAN_BITS = 0x7fc00000;

/** The buffer reads: `clusterPull(vertex_index, instance_index)` fills the private `clusterPulled`. */
const PULL = `
struct ClusterPulled {
  position: vec3f,
  normal: vec3f,
  uv: vec2f,
  tangent: vec4f,
  lightmapUv: vec2f,
  color: vec4f,
  world: mat4x4f,
  previous: mat4x4f,
  scaleOffset: vec4f,
}
var<private> clusterPulled : ClusterPulled;

fn clusterPoolF32(word: u32) -> f32 {
  return bitcast<f32>(clusterPool[word]);
}

fn clusterField(v: u32, streams: u32, stream: u32) -> u32 {
  if ((streams & stream) == 0u) {
    return 0u;
  }
  return clusterPool[v + clusterFieldWord(streams, stream)];
}

fn clusterPull(vertexIndex: u32, instanceIndex: u32) {
  let visible = clusterVisible[instanceIndex];
  let instance = clusterInstances[visible.instance];
  clusterPulled.world = instance.world;
  clusterPulled.previous = instance.previous;
  clusterPulled.scaleOffset = instance.scaleOffset;
  let cluster = clusterRecords[visible.cluster];
  if (!clusterCornerDrawn(cluster.packed, vertexIndex)) {
    clusterPulled.position = vec3f(bitcast<f32>(0x${NAN_BITS.toString(16)}u | (cluster.packed & 0u)));
    return;
  }
  let byte = cluster.index + vertexIndex;
  let local = clusterIndexByte(clusterPool[byte >> 2u], byte);
  let block = cluster.vertex;
  let streams = clusterPool[block + CLUSTER_BLOCK_STREAMS];
  let v = clusterRecordWord(block, streams, local);
  let o = block + CLUSTER_BLOCK_ORIGIN;
  let origin = vec3f(clusterPoolF32(o), clusterPoolF32(o + 1u), clusterPoolF32(o + 2u));
  clusterPulled.position = clusterGridPosition(origin, clusterPoolF32(block + CLUSTER_BLOCK_STEP), clusterPool[v], clusterPool[v + 1u]);
  clusterPulled.normal = clusterOctahedral(clusterField(v, streams, CLUSTER_STREAM_NORMAL));
  let tangent = clusterField(v, streams, CLUSTER_STREAM_TANGENT);
  clusterPulled.tangent = vec4f(clusterOctahedral(tangent), clusterTangentSign(tangent));
  let uvOrigin = vec2f(clusterPoolF32(block + CLUSTER_BLOCK_UV_ORIGIN), clusterPoolF32(block + CLUSTER_BLOCK_UV_ORIGIN + 1u));
  let uvStep = vec2f(clusterPoolF32(block + CLUSTER_BLOCK_UV_STEP), clusterPoolF32(block + CLUSTER_BLOCK_UV_STEP + 1u));
  clusterPulled.uv = clusterRangeUv(uvOrigin, uvStep, clusterField(v, streams, CLUSTER_STREAM_UV));
  clusterPulled.lightmapUv = clusterUnorm16x2(clusterField(v, streams, CLUSTER_STREAM_LIGHTMAP_UV));
  clusterPulled.color = vec4f(1.0);
  if ((streams & CLUSTER_STREAM_COLOR) != 0u) {
    clusterPulled.color = clusterUnorm8x4(clusterField(v, streams, CLUSTER_STREAM_COLOR));
  }
}
`;

const pulls = new Map<number, string>();

/**
 * The module-scope WGSL of a pulled vertex stage, its bindings in `group`: `clusterWgsl()` (the records' structs, word
 * constants and shared constants), the bindings, the decoding and `clusterPull`. Its `main` calls
 * `clusterPull(vertex_index, instance_index)` first and reads `clusterPulled`.
 */
export function clusterPullWgsl(group: number): string {
  let code = pulls.get(group);
  if (code === undefined) {
    const bindings = CLUSTER_DRAW_BINDINGS.map((b) => `@group(${group}) @binding(${b.binding}) var<storage, read> ${b.name} : ${b.type};`);
    pulls.set(group, (code = [clusterWgsl(), ...bindings, VERTEX_DECODE.text("wgsl"), PULL].join("\n\n") + "\n"));
  }
  return code;
}
