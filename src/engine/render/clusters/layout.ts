/**
 * Every GPU record of the cluster pipeline (ADR 0781 §3), as 32-bit word offsets, strides and flag bits, and the WGSL
 * structs and constants generated from them, so the CPU tables (`tables.ts`), the kernels (`culling.ts`, `kernels/`),
 * the pulled vertex inputs (`babylon/clusterVertexPull.ts`) and the id pass read one definition. Renderer-neutral, no
 * Babylon. Internal: not public API.
 *
 * Contract written by the M3 lead before wave 1. A record's constants are word offsets (multiply by 4 for bytes);
 * `WORDS` is its stride. Every record is laid out so WGSL's own rules for a storage-buffer struct put each field at its
 * word (no hidden padding): `wgslStruct` checks that and throws otherwise.
 *
 * Indices in GPU records are global (each mesh's nodes, groups, clusters and pages are placed at a base the tables add
 * on upload), unlike `ClusterMesh`'s, which are local to their mesh.
 *
 * References: Bevy `crates/bevy_pbr/src/meshlet/` (MIT/Apache-2.0, `79896718`): `asset.rs:66-108`, `cull_shared.wesl`;
 * meshoptimizer `demo/clusterlod.h:102-116` (the error projection).
 */
import { BVH_CHILDREN, BVH_EMPTY, BVH_LEAF, CLUSTER_MAX_TRIANGLES, CLUSTER_NONE, CLUSTER_STREAM, QUANTIZED, TANGENT_SIGN_BIT, TERMINAL_ERROR } from "../../models/clusters/types";

/** The WGSL types a record's field can have (storage address space). */
export type WgslType = "f32" | "u32" | "i32" | "vec2f" | "vec2u" | "vec2i" | "vec3f" | "vec3u" | "vec4f" | "vec4u" | "mat4x4f" | `array<${"f32" | "u32" | "vec4f" | "vec4u"}, ${number}>`;

/** One field of a record: its name in WGSL, its first word, its type, and whether kernels update it atomically. */
export interface RecordField {
  readonly name: string;
  readonly word: number;
  readonly type: WgslType;
  /** A `u32` field kernels add to or compare-exchange: `atomic<u32>` in the struct's atomic form. */
  readonly atomic?: boolean;
}

/** A GPU record: its WGSL struct name, its stride in words, and its fields in word order, covering every word. */
export interface GpuRecord {
  readonly name: string;
  readonly words: number;
  readonly fields: readonly RecordField[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Geometry pool (one `array<u32>`; ADR 0781 §3 "Geometry pool"). Pages sit in it byte for byte, in the version-2 layout.

/**
 * A cluster's vertex block in the pool: `QUANTIZED` of `models/clusters/types.ts` (a header, then records whose fields
 * depend on the mesh's `CLUSTER_STREAM` bits). The pool is `array<u32>`, so the block is read word by word through the
 * `CLUSTER_BLOCK_*` and `CLUSTER_STREAM_*` constants rather than a struct.
 */
export const BLOCK = QUANTIZED;

// ---------------------------------------------------------------------------------------------------------------------
// Cull data (per mesh, uploaded when a mesh loads; residency bits with pages).

/** A mesh: where its records start in each table, and how many it has. */
export const MESH = { WORDS: 8, FIRST_NODE: 0, FIRST_GROUP: 1, FIRST_CLUSTER: 2, FIRST_PAGE: 3, NODES: 4, GROUPS: 5, CLUSTERS: 6, SURFACES: 7 } as const;

/**
 * One slot of a BVH node; a node is `NODE_CHILDREN` consecutive slots (node `n`'s slots are `n × 8 … n × 8 + 7`).
 * - `SPHERE` (vec4f): the error sphere's centre and radius, model space.
 * - `BOX_MIN` (vec3f), `BOX_MAX` (vec3f): the box, model space.
 * - `ERROR` (f32): the parent error, model space (`ClusterBvh.errors`).
 * - `CHILD` (u32): a global node index, `CHILD_LEAF | global group`, or `CHILD_EMPTY`.
 */
export const NODE_SLOT = { WORDS: 12, SPHERE: 0, BOX_MIN: 4, ERROR: 7, BOX_MAX: 8, CHILD: 11 } as const;
export const NODE_CHILDREN = BVH_CHILDREN;
export const CHILD_LEAF = BVH_LEAF;
export const CHILD_EMPTY = BVH_EMPTY;

/** A group, as a BVH leaf reads it: its clusters (global, contiguous), its page (global), residency flags. */
export const GROUP = { WORDS: 4, FIRST_CLUSTER: 0, CLUSTERS: 1, PAGE: 2, FLAGS: 3 } as const;
/** `GROUP.FLAGS` bits. */
export const GROUP_FLAGS = { RESIDENT: 1 } as const;

/**
 * A cluster.
 * - `SPHERE` (vec4f), `ERROR` (f32): its own error sphere and error, model space (`ClusterMesh.clusters`).
 * - `BOX_MIN`, `BOX_MAX` (vec3f): its box, model space.
 * - `PACKED` (u32): triangles (bits 0–7, 1–128), surface slot (bits 8–23), DAG level (bits 24–30, its group's `depth`,
 *   0 finest, clamped to 127; the id pass's level view reads it), `FINER_RESIDENT` (bit 31).
 * - `VERTEX` (u32): the pool word of its vertex block's header (`QUANTIZED`, version 2).
 * - `INDEX` (u32): the pool byte of its first index.
 * - `GROUP` (u32): the global group it belongs to (the drawn mark streaming reads back; its colours are in its vertex
 *   records since the version-2 layout).
 * - `REFINED` (u32): the global group it was simplified from, `NONE` at level 0 (streaming marks it wanted).
 */
export const CLUSTER = { WORDS: 16, SPHERE: 0, BOX_MIN: 4, ERROR: 7, BOX_MAX: 8, PACKED: 11, VERTEX: 12, INDEX: 13, GROUP: 14, REFINED: 15 } as const;
/** Fields of `CLUSTER.PACKED`. */
export const CLUSTER_PACKED = {
  TRIANGLES_MASK: 0xff,
  SURFACE_SHIFT: 8,
  SURFACE_MASK: 0xffff,
  /** Its DAG level (its group's `depth`, 0 finest), clamped to `LEVEL_MASK`. */
  LEVEL_SHIFT: 24,
  LEVEL_MASK: 0x7f,
  /** Its finer group (`REFINED`) is resident, so a cluster whose own error is too large leaves the drawing to it. */
  FINER_RESIDENT: 0x80000000,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Instance table (a row when its instance changes, as ADR 0740).

/**
 * A cluster instance.
 * - `WORLD`, `PREVIOUS` (mat4x4f): this frame's and last frame's model-to-world matrices (column-major, as WGSL).
 * - `SCALE_OFFSET` (vec4f): the lightmap scale (xy) and offset (zw), ADR 0690.
 * - `BOX_MIN`, `BOX_MAX` (vec3f): its world box (the mesh's bounds through `WORLD`).
 * - `ERROR_SCALE` (f32): `WORLD`'s largest axis scale, which model-space errors and radii are multiplied by.
 * - `MESH` (u32): its mesh's index in the mesh table.
 * - `FIRST_BIN` (u32): its first entry in the bin map; surface slot `s` uses entry `FIRST_BIN + s`.
 * - `FLAGS` (u32): `INSTANCE_FLAGS`.
 * - `LAYERS` (u32): its layer bits; a view draws it when they share one.
 */
export const INSTANCE = { WORDS: 48, WORLD: 0, PREVIOUS: 16, SCALE_OFFSET: 32, BOX_MIN: 36, ERROR_SCALE: 39, BOX_MAX: 40, MESH: 43, FIRST_BIN: 44, FLAGS: 45, LAYERS: 46, PAD: 47 } as const;
/** `INSTANCE.FLAGS` bits. */
export const INSTANCE_FLAGS = { CASTS: 1, OCCLUDABLE: 2, HIDDEN: 4, MIRRORED: 8 } as const;

/** A bin map entry: an instance surface's bin in camera views and in shadow views (`NONE`: not drawn there). */
export const BIN_MAP = { WORDS: 2, CAMERA: 0, SHADOW: 1 } as const;

// ---------------------------------------------------------------------------------------------------------------------
// View table (a row a frame per view).

/** Planes a view may have (as `visibility/gpuCulling.ts`). */
export const MAX_PLANES = 12;
/**
 * A view.
 * - `PLANES` (array<vec4f, 12>): inward planes (normal xyz, distance w); a box must reach inside every one of the first
 *   `PLANE_COUNT`.
 * - `CLIP` (mat4x4f): world to clip, this frame.
 * - `PYRAMID_CLIP` (mat4x4f): world to clip as the depth pyramid was drawn (last frame's in the early phase).
 * - `EYE` (vec4f): the eye's world position (xyz); w unused.
 * - `PIXEL_SCALE` (f32): pixels per model-space unit of error at distance 1: the internal viewport height in pixels ×
 *   `projection[1][1] / 2` for a perspective view; the viewport height ÷ the view's height in world units for an
 *   orthographic one (`VIEW_FLAGS.ORTHOGRAPHIC`), which divides by no distance.
 * - `PIXEL_ERROR` (f32): the threshold in pixels (1 × the tier's LOD bias; ADR 0781 §4.4).
 * - `NEAR` (f32): the near distance the error's distance is clamped to.
 * - `MIN_SIZE` (f32): the smallest projected size to draw (ADR 0710), 0 for none.
 * - `PLANE_COUNT`, `FLAGS` (`VIEW_FLAGS`), `BIN_SET` (`BIN_SET_*`), `LAYERS` (u32).
 * - `VISIBLE_FIRST`, `VISIBLE_CAPACITY` (u32): its region of the visible-cluster list, in slots.
 * - `FIRST_ARGS` (u32): its first draw-argument record (one per bin); `FIRST_QUEUE` (u32): its first queue header.
 *
 * The error in pixels (ADR 0781 §4.4; `clusterlod.h:102-105`): `error × s / max(distance(eye, centre) − radius × s,
 * NEAR) × PIXEL_SCALE` with `s` the instance's `ERROR_SCALE`; orthographic: `error × s × PIXEL_SCALE`.
 */
export const VIEW = {
  WORDS: 96,
  PLANES: 0,
  CLIP: 48,
  PYRAMID_CLIP: 64,
  EYE: 80,
  PIXEL_SCALE: 84,
  PIXEL_ERROR: 85,
  NEAR: 86,
  MIN_SIZE: 87,
  PLANE_COUNT: 88,
  FLAGS: 89,
  BIN_SET: 90,
  LAYERS: 91,
  VISIBLE_FIRST: 92,
  VISIBLE_CAPACITY: 93,
  FIRST_ARGS: 94,
  FIRST_QUEUE: 95,
} as const;
/** `VIEW.FLAGS` bits. */
export const VIEW_FLAGS = { ORTHOGRAPHIC: 1, OCCLUSION: 2 } as const;
/** `VIEW.BIN_SET`: which column of the bin map the view draws with. */
export const BIN_SET_CAMERA = 0;
export const BIN_SET_SHADOW = 1;

// ---------------------------------------------------------------------------------------------------------------------
// Work queues, visible clusters, bins, arguments, counters (every frame, GPU only).

/** A queue's header. `DISPATCH_X/Y/Z` are the indirect dispatch arguments of the pass that drains it (byte offset `4`). */
export const QUEUE = { WORDS: 8, COUNT: 0, DISPATCH_X: 1, DISPATCH_Y: 2, DISPATCH_Z: 3, FIRST: 4, CAPACITY: 5, DROPPED: 6, PAD: 7 } as const;
/** A queued item: an instance and a global node (BVH queues) or cluster (cluster queues). */
export const WORK_ITEM = { WORDS: 2, INSTANCE: 0, INDEX: 1 } as const;
/** A visible cluster: an instance and a global cluster. The vertex shader reads entry `instance_index`. */
export const VISIBLE = { WORDS: 2, INSTANCE: 0, CLUSTER: 1 } as const;
/** A bin of a view: visible clusters counted, their first slot after the prefix sum, the scatter cursor. */
export const BIN = { WORDS: 4, COUNT: 0, START: 1, CURSOR: 2, PAD: 3 } as const;
/** `drawIndirect`'s arguments for one bin of one view. `VERTEX_COUNT` is `CLUSTER_DRAW_VERTICES`; `FIRST_INSTANCE` the bin's first visible slot. */
export const DRAW_ARGS = { WORDS: 4, VERTEX_COUNT: 0, INSTANCE_COUNT: 1, FIRST_VERTEX: 2, FIRST_INSTANCE: 3 } as const;
/** A view's counters, read back a few frames late (ADR 0781 §7 "Stats"). */
export const COUNTERS = {
  WORDS: 8,
  VISIBLE_INSTANCES: 0,
  VISIBLE_CLUSTERS: 1,
  TRIANGLES: 2,
  TESTED_CLUSTERS: 3,
  DROPPED_NODES: 4,
  DROPPED_CLUSTERS: 5,
  DROPPED_VISIBLE: 6,
  PAD: 7,
} as const;

/**
 * Streaming's marks (ADR 0781 §6), in the counters buffer after every view's `COUNTERS`: for each 32 global groups,
 * `PER_32` words, `WANTED` then `DRAWN`, bit `group & 31` in each. The cluster pass sets `DRAWN` for a drawn cluster's own
 * group (`CLUSTER.GROUP`) and `WANTED` for its `REFINED` group when that isn't resident and its own error is perceptible
 * (it is drawn coarser than wanted). Read back with the counters a few frames late and cleared once copied, so a frame
 * whose copy is skipped keeps its marks for the next.
 */
export const MARKS = { PER_32: 2, WANTED: 0, DRAWN: 1 } as const;
/** The marks' words for `groups` global groups. */
export const marksWords = (groups: number): number => Math.ceil(groups / 32) * MARKS.PER_32;

/** "No index" in any record. */
export const NONE = CLUSTER_NONE;
/** A bin map entry for a surface a view kind doesn't draw (`ClusterScene.setInstanceBins`). */
export const NO_BIN = NONE;
/** Vertices of one cluster's draw: 128 triangles × 3. Triangles past a cluster's count get a NaN position. */
export const CLUSTER_DRAW_VERTICES = CLUSTER_MAX_TRIANGLES * 3;
/** The id pass's value is `visible slot << ID_TRIANGLE_BITS | triangle`. */
export const ID_TRIANGLE_BITS = 7;
/** Most visible-cluster slots in all (the id's 25 bits). */
export const MAX_VISIBLE_SLOTS = 1 << (32 - ID_TRIANGLE_BITS);
export { TANGENT_SIGN_BIT, TERMINAL_ERROR };

// ---------------------------------------------------------------------------------------------------------------------
// Records as WGSL.

const u32 = (name: string, word: number, atomic = false): RecordField => ({ name, word, type: "u32", atomic });

/** Every record, as its WGSL struct is generated. */
export const RECORDS: readonly GpuRecord[] = [
  {
    name: "ClusterMeshRecord",
    words: MESH.WORDS,
    fields: [u32("firstNode", MESH.FIRST_NODE), u32("firstGroup", MESH.FIRST_GROUP), u32("firstCluster", MESH.FIRST_CLUSTER), u32("firstPage", MESH.FIRST_PAGE), u32("nodes", MESH.NODES), u32("groups", MESH.GROUPS), u32("clusters", MESH.CLUSTERS), u32("surfaces", MESH.SURFACES)],
  },
  {
    name: "ClusterNodeSlot",
    words: NODE_SLOT.WORDS,
    fields: [
      { name: "sphere", word: NODE_SLOT.SPHERE, type: "vec4f" },
      { name: "boxMin", word: NODE_SLOT.BOX_MIN, type: "vec3f" },
      { name: "error", word: NODE_SLOT.ERROR, type: "f32" },
      { name: "boxMax", word: NODE_SLOT.BOX_MAX, type: "vec3f" },
      u32("child", NODE_SLOT.CHILD),
    ],
  },
  {
    name: "ClusterGroup",
    words: GROUP.WORDS,
    fields: [u32("firstCluster", GROUP.FIRST_CLUSTER), u32("clusters", GROUP.CLUSTERS), u32("page", GROUP.PAGE), u32("flags", GROUP.FLAGS)],
  },
  {
    name: "Cluster",
    words: CLUSTER.WORDS,
    fields: [
      { name: "sphere", word: CLUSTER.SPHERE, type: "vec4f" },
      { name: "boxMin", word: CLUSTER.BOX_MIN, type: "vec3f" },
      { name: "error", word: CLUSTER.ERROR, type: "f32" },
      { name: "boxMax", word: CLUSTER.BOX_MAX, type: "vec3f" },
      u32("packed", CLUSTER.PACKED),
      u32("vertex", CLUSTER.VERTEX),
      u32("index", CLUSTER.INDEX),
      u32("group", CLUSTER.GROUP),
      u32("refined", CLUSTER.REFINED),
    ],
  },
  {
    name: "ClusterInstance",
    words: INSTANCE.WORDS,
    fields: [
      { name: "world", word: INSTANCE.WORLD, type: "mat4x4f" },
      { name: "previous", word: INSTANCE.PREVIOUS, type: "mat4x4f" },
      { name: "scaleOffset", word: INSTANCE.SCALE_OFFSET, type: "vec4f" },
      { name: "boxMin", word: INSTANCE.BOX_MIN, type: "vec3f" },
      { name: "errorScale", word: INSTANCE.ERROR_SCALE, type: "f32" },
      { name: "boxMax", word: INSTANCE.BOX_MAX, type: "vec3f" },
      u32("mesh", INSTANCE.MESH),
      u32("firstBin", INSTANCE.FIRST_BIN),
      u32("flags", INSTANCE.FLAGS),
      u32("layers", INSTANCE.LAYERS),
      u32("pad", INSTANCE.PAD),
    ],
  },
  { name: "ClusterBinMap", words: BIN_MAP.WORDS, fields: [u32("camera", BIN_MAP.CAMERA), u32("shadow", BIN_MAP.SHADOW)] },
  {
    name: "ClusterView",
    words: VIEW.WORDS,
    fields: [
      { name: "planes", word: VIEW.PLANES, type: `array<vec4f, ${MAX_PLANES}>` },
      { name: "clip", word: VIEW.CLIP, type: "mat4x4f" },
      { name: "pyramidClip", word: VIEW.PYRAMID_CLIP, type: "mat4x4f" },
      { name: "eye", word: VIEW.EYE, type: "vec4f" },
      { name: "pixelScale", word: VIEW.PIXEL_SCALE, type: "f32" },
      { name: "pixelError", word: VIEW.PIXEL_ERROR, type: "f32" },
      { name: "near", word: VIEW.NEAR, type: "f32" },
      { name: "minSize", word: VIEW.MIN_SIZE, type: "f32" },
      u32("planeCount", VIEW.PLANE_COUNT),
      u32("flags", VIEW.FLAGS),
      u32("binSet", VIEW.BIN_SET),
      u32("layers", VIEW.LAYERS),
      u32("visibleFirst", VIEW.VISIBLE_FIRST),
      u32("visibleCapacity", VIEW.VISIBLE_CAPACITY),
      u32("firstArgs", VIEW.FIRST_ARGS),
      u32("firstQueue", VIEW.FIRST_QUEUE),
    ],
  },
  {
    name: "ClusterQueue",
    words: QUEUE.WORDS,
    fields: [u32("count", QUEUE.COUNT, true), u32("dispatchX", QUEUE.DISPATCH_X), u32("dispatchY", QUEUE.DISPATCH_Y), u32("dispatchZ", QUEUE.DISPATCH_Z), u32("first", QUEUE.FIRST), u32("capacity", QUEUE.CAPACITY), u32("dropped", QUEUE.DROPPED, true), u32("pad", QUEUE.PAD)],
  },
  { name: "ClusterWorkItem", words: WORK_ITEM.WORDS, fields: [u32("instance", WORK_ITEM.INSTANCE), u32("index", WORK_ITEM.INDEX)] },
  { name: "ClusterVisible", words: VISIBLE.WORDS, fields: [u32("instance", VISIBLE.INSTANCE), u32("cluster", VISIBLE.CLUSTER)] },
  { name: "ClusterBin", words: BIN.WORDS, fields: [u32("count", BIN.COUNT, true), u32("start", BIN.START), u32("cursor", BIN.CURSOR, true), u32("pad", BIN.PAD)] },
  {
    name: "ClusterDrawArgs",
    words: DRAW_ARGS.WORDS,
    fields: [u32("vertexCount", DRAW_ARGS.VERTEX_COUNT), u32("instanceCount", DRAW_ARGS.INSTANCE_COUNT, true), u32("firstVertex", DRAW_ARGS.FIRST_VERTEX), u32("firstInstance", DRAW_ARGS.FIRST_INSTANCE)],
  },
  {
    name: "ClusterCounters",
    words: COUNTERS.WORDS,
    fields: [
      u32("visibleInstances", COUNTERS.VISIBLE_INSTANCES, true),
      u32("visibleClusters", COUNTERS.VISIBLE_CLUSTERS, true),
      u32("triangles", COUNTERS.TRIANGLES, true),
      u32("testedClusters", COUNTERS.TESTED_CLUSTERS, true),
      u32("droppedNodes", COUNTERS.DROPPED_NODES, true),
      u32("droppedClusters", COUNTERS.DROPPED_CLUSTERS, true),
      u32("droppedVisible", COUNTERS.DROPPED_VISIBLE, true),
      u32("pad", COUNTERS.PAD),
    ],
  },
];

/** The WGSL constants every cluster shader shares, beside the records' word offsets. */
const CONSTANTS: readonly (readonly [string, number, "u32" | "f32"])[] = [
  ["CLUSTER_NONE", NONE, "u32"],
  ["CLUSTER_NODE_CHILDREN", NODE_CHILDREN, "u32"],
  ["CLUSTER_CHILD_LEAF", CHILD_LEAF, "u32"],
  ["CLUSTER_CHILD_EMPTY", CHILD_EMPTY, "u32"],
  ["CLUSTER_GROUP_RESIDENT", GROUP_FLAGS.RESIDENT, "u32"],
  ["CLUSTER_TRIANGLES_MASK", CLUSTER_PACKED.TRIANGLES_MASK, "u32"],
  ["CLUSTER_SURFACE_SHIFT", CLUSTER_PACKED.SURFACE_SHIFT, "u32"],
  ["CLUSTER_SURFACE_MASK", CLUSTER_PACKED.SURFACE_MASK, "u32"],
  ["CLUSTER_LEVEL_SHIFT", CLUSTER_PACKED.LEVEL_SHIFT, "u32"],
  ["CLUSTER_LEVEL_MASK", CLUSTER_PACKED.LEVEL_MASK, "u32"],
  ["CLUSTER_FINER_RESIDENT", CLUSTER_PACKED.FINER_RESIDENT, "u32"],
  ["CLUSTER_INSTANCE_CASTS", INSTANCE_FLAGS.CASTS, "u32"],
  ["CLUSTER_INSTANCE_OCCLUDABLE", INSTANCE_FLAGS.OCCLUDABLE, "u32"],
  ["CLUSTER_INSTANCE_HIDDEN", INSTANCE_FLAGS.HIDDEN, "u32"],
  ["CLUSTER_INSTANCE_MIRRORED", INSTANCE_FLAGS.MIRRORED, "u32"],
  ["CLUSTER_VIEW_ORTHOGRAPHIC", VIEW_FLAGS.ORTHOGRAPHIC, "u32"],
  ["CLUSTER_VIEW_OCCLUSION", VIEW_FLAGS.OCCLUSION, "u32"],
  ["CLUSTER_BIN_SET_CAMERA", BIN_SET_CAMERA, "u32"],
  ["CLUSTER_BIN_SET_SHADOW", BIN_SET_SHADOW, "u32"],
  ["CLUSTER_MAX_PLANES", MAX_PLANES, "u32"],
  ["CLUSTER_DRAW_VERTICES", CLUSTER_DRAW_VERTICES, "u32"],
  ["CLUSTER_ID_TRIANGLE_BITS", ID_TRIANGLE_BITS, "u32"],
  ["CLUSTER_TANGENT_SIGN_BIT", TANGENT_SIGN_BIT, "u32"],
  ["CLUSTER_TERMINAL_ERROR", TERMINAL_ERROR, "f32"],
  ["CLUSTER_BLOCK_HEADER_WORDS", BLOCK.HEADER_WORDS, "u32"],
  ["CLUSTER_BLOCK_STREAMS", BLOCK.STREAMS, "u32"],
  ["CLUSTER_BLOCK_ORIGIN", BLOCK.ORIGIN, "u32"],
  ["CLUSTER_BLOCK_STEP", BLOCK.STEP, "u32"],
  ["CLUSTER_BLOCK_UV_ORIGIN", BLOCK.UV_ORIGIN, "u32"],
  ["CLUSTER_BLOCK_UV_STEP", BLOCK.UV_STEP, "u32"],
  ["CLUSTER_STREAM_NORMAL", CLUSTER_STREAM.NORMAL, "u32"],
  ["CLUSTER_STREAM_TANGENT", CLUSTER_STREAM.TANGENT, "u32"],
  ["CLUSTER_STREAM_UV", CLUSTER_STREAM.UV, "u32"],
  ["CLUSTER_STREAM_LIGHTMAP_UV", CLUSTER_STREAM.LIGHTMAP_UV, "u32"],
  ["CLUSTER_STREAM_COLOR", CLUSTER_STREAM.COLOR, "u32"],
];

/** Size and alignment in bytes of each WGSL type a field can have (WGSL §"Memory layout", storage address space). */
function sizeAndAlign(type: WgslType): { size: number; align: number } {
  const array = /^array<(\w+), (\d+)>$/.exec(type);
  if (array) {
    const element = sizeAndAlign(array[1] as WgslType);
    const stride = Math.ceil(element.size / element.align) * element.align;
    return { size: stride * Number(array[2]), align: element.align };
  }
  switch (type) {
    case "f32":
    case "u32":
    case "i32":
      return { size: 4, align: 4 };
    case "vec2f":
    case "vec2u":
    case "vec2i":
      return { size: 8, align: 8 };
    case "vec3f":
    case "vec3u":
      return { size: 12, align: 16 };
    case "vec4f":
    case "vec4u":
      return { size: 16, align: 16 };
    case "mat4x4f":
      return { size: 64, align: 16 };
  }
  throw new Error(`cluster layout: unknown WGSL type ${type}`);
}

/** `FOO_BAR` from `fooBar`. */
const upperSnake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

/**
 * `record` as a WGSL struct whose fields WGSL lays out at exactly their words, with `atomic<u32>` for atomic fields when
 * `atomics` (named `<name>Atomic`; read-only bindings take the plain form). Throws when a field's word isn't where WGSL
 * would put it (misaligned, overlapping or leaving a gap), or the struct's size isn't `words × 4`.
 */
export function wgslStruct(record: GpuRecord, atomics = false): string {
  let end = 0;
  let align = 4;
  const lines: string[] = [];
  for (const field of record.fields) {
    const { size, align: a } = sizeAndAlign(field.type);
    const at = Math.ceil(end / a) * a;
    if (at !== field.word * 4) throw new Error(`cluster layout: ${record.name}.${field.name} is at word ${field.word}, where WGSL puts byte ${at}`);
    if (field.atomic && field.type !== "u32") throw new Error(`cluster layout: ${record.name}.${field.name} is atomic but not u32`);
    end = at + size;
    align = Math.max(align, a);
    lines.push(`  ${field.name}: ${atomics && field.atomic ? "atomic<u32>" : field.type},`);
  }
  const size = Math.ceil(end / align) * align;
  if (size !== record.words * 4) throw new Error(`cluster layout: ${record.name} is ${size} bytes in WGSL, not ${record.words} words`);
  return `struct ${record.name}${atomics ? "Atomic" : ""} {\n${lines.join("\n")}\n}`;
}

/** `record`'s stride and word offsets as WGSL constants: `<RECORD>_WORDS` and `<RECORD>_<FIELD>` (u32 words). */
export function wgslWordConstants(record: GpuRecord): string {
  const prefix = upperSnake(record.name);
  return [`const ${prefix}_WORDS: u32 = ${record.words}u;`, ...record.fields.map((f) => `const ${prefix}_${upperSnake(f.name)}: u32 = ${f.word}u;`)].join("\n");
}

const constantText = ([name, value, type]: readonly [string, number, "u32" | "f32"]): string =>
  type === "u32" ? `const ${name}: u32 = 0x${(value >>> 0).toString(16)}u;` : `const ${name}: f32 = ${value.toExponential()};`;

let prelude: string | null = null;

/**
 * The WGSL every cluster shader starts with: each record's struct, its atomic form where it has atomic fields, its word
 * constants, and the shared constants (`CLUSTER_NONE`, flags, masks). Generated once.
 */
export function clusterWgsl(): string {
  prelude ??= [
    ...RECORDS.flatMap((r) => [wgslStruct(r), ...(r.fields.some((f) => f.atomic) ? [wgslStruct(r, true)] : []), wgslWordConstants(r)]),
    ...CONSTANTS.map(constantText),
  ].join("\n\n");
  return prelude;
}
