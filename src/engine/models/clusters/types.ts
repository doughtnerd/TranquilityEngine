/**
 * Cluster meshes in memory (ADR 0781 §1–§2): the cluster DAG the import builder makes from one model mesh, and the
 * built mesh the `.mycoclusters` file stores and the renderer (`render/clusters/`) uploads. Renderer-neutral plain data:
 * typed arrays only, so a worker can transfer it and a file can be read as views of its bytes. Not public API.
 *
 * Contract written by the M3 lead before wave 1 (ADR 0781, Build plan, "Contracts"). Two shapes:
 * - `ClusterDag` is what the builder (`build.ts`, T1) gives the page split (`pages.ts`, T2): clusters and groups, each
 *   cluster's geometry as indices into the welded source streams.
 * - `ClusterMesh` is the result (`index.ts`'s `buildClusterMesh`): the same clusters and groups, reordered so each
 *   page's groups and each group's clusters are contiguous, with geometry encoded in pages and a BVH over the groups
 *   (`hierarchy.ts`, T2).
 *
 * Tables are structures of arrays: a table of `count` records keeps each field in its own typed array, `count × n`
 * long for a field of `n` components. Indices are local to the mesh (the renderer adds each mesh's base on upload).
 *
 * Units: positions, boxes, spheres and errors are model-space distances (metres at an import scale of 1), as the baked
 * mesh's positions; an instance scales them by its world matrix's largest axis scale.
 *
 * References: meshoptimizer `demo/clusterlod.h` (MIT, `67a14bf`; `clodCluster`, `clodGroup`, `clodBuildHierarchy`);
 * Bevy `crates/bevy_pbr/src/meshlet/asset.rs` (MIT/Apache-2.0, `79896718`; BVH8 `:66-75`); Karis et al., "Nanite: A
 * Deep Dive" (SIGGRAPH 2021): the DAG, monotonic errors, pages.
 */
import type { Bounds6 } from "../../scene/lod/types";
import type { VertexStreams } from "../lod/streams";

/** Most triangles a cluster has (a 7-bit triangle id; ADR 0781 glossary). */
export const CLUSTER_MAX_TRIANGLES = 128;
/** Most vertices a cluster has (its indices are one byte each). */
export const CLUSTER_MAX_VERTICES = 255;
/** The fewest triangles the builder aims for in a cluster (`clodDefaultConfig`); the last cluster of a DAG may have fewer. */
export const CLUSTER_MIN_TRIANGLES = 42;
/** Clusters a group aims for (`partitionClusters`' target); a group has 1–32 (8–32 but where a DAG ends). */
export const GROUP_TARGET_CLUSTERS = 16;
/** Most clusters a group has. */
export const GROUP_MAX_CLUSTERS = 32;
/** Children of a BVH node (BVH8, as Bevy's and `clodBuildHierarchy`'s). */
export const BVH_CHILDREN = 8;
/** The byte size a page aims to stay under. A single group larger than this is a page of its own. */
export const PAGE_TARGET_BYTES = 128 * 1024;

/** "No index": a level-0 cluster's `refined`, an empty BVH slot. */
export const CLUSTER_NONE = 0xffffffff;
/**
 * A terminal group's error: nothing coarser was built above it, so its clusters are never replaced by coarser ones. The
 * largest finite f32 (not Infinity: WGSL doesn't promise infinities survive).
 */
export const TERMINAL_ERROR = 3.4028234663852886e38;
/** A BVH slot's `children` value for a leaf: this bit set, the group's index in the low 31 bits. */
export const BVH_LEAF = 0x80000000;
/** A BVH slot's `children` value when the slot is empty (checked before `BVH_LEAF`, whose bit it also has). */
export const BVH_EMPTY = 0xffffffff;

/** The vertex streams a cluster mesh carries, as bits of `ClusterMesh.streams`. Positions always. */
export const CLUSTER_STREAM = { NORMAL: 1, TANGENT: 2, UV: 4, LIGHTMAP_UV: 8, COLOR: 16 } as const;

/**
 * One **version-1** vertex record: what the page split (`pages.ts`) encodes and a version-1 `.mycoclusters` file holds; a
 * `ClusterMesh` (and so the GPU's pool) holds version 2 instead (`QUANTIZED`, `quantize.ts`). 8 little-endian 32-bit
 * words, 32 bytes (ADR 0781 §2). Word offsets:
 * - `POSITION` 0–2: x, y, z as f32, model space.
 * - `NORMAL` 3: unit normal, octahedral (Cigolle et al. 2014, "A Survey of Efficient Representations for Independent
 *   Unit Vectors"), x in the low 16 bits and y in the high, each snorm16 (WGSL `unpack2x16snorm`). 0 when absent.
 * - `UV` 4–5: u, v as f32 (any range; tiling UVs). 0 when absent.
 * - `TANGENT` 6: unit tangent, octahedral as `NORMAL`, with the bitangent sign in bit 16 (the y half's lowest bit; set
 *   means −1). 0 when absent.
 * - `LIGHTMAP_UV` 7: the second UV set (ADR 0690), u in the low 16 bits and v in the high, each unorm16 over 0–1
 *   (WGSL `unpack2x16unorm`). 0 when absent.
 * Vertex colours, when the mesh has them, are a stream of their own after the page's vertices: one word a vertex,
 * RGBA unorm8 (r in the low byte; WGSL `unpack4x8unorm`), linear as `VertexStreams.colors`.
 */
export const CLUSTER_VERTEX = { WORDS: 8, BYTES: 32, POSITION: 0, NORMAL: 3, UV: 4, TANGENT: 6, LIGHTMAP_UV: 7 } as const;
/** The bit of a `TANGENT` word that holds the bitangent sign (set: −1). */
export const TANGENT_SIGN_BIT = 1 << 16;

/**
 * A **version-1** page's bytes (the page split's, a version-1 file's): its vertex records (`vertices × 32` bytes), then its colours
 * (`vertices × 4` bytes, only when the mesh has `CLUSTER_STREAM.COLOR`), then its triangles' indices, one byte each, 3 a
 * triangle, local to their cluster's vertices (0–254), padded with zeros to a multiple of 4 bytes. Every page starts on a
 * 4-byte boundary.
 */
export const pageByteLength = (vertices: number, triangles: number, colors: boolean): number =>
  vertices * (CLUSTER_VERTEX.BYTES + (colors ? 4 : 0)) + ((triangles * 3 + 3) & ~3);

/**
 * **Version 2**, quantised (ADR 0781 §2, wave 4; `quantize.ts` encodes it): what a `ClusterMesh`'s pages, a version-2
 * file and the GPU's pool hold. A page is each of its clusters' **blocks** in order, then every cluster's index bytes in
 * the same order (3 a triangle, local to the cluster's vertices), padded with zeros to a multiple of 4 bytes. A block is
 * a header of `HEADER_WORDS` words, then `vertexCount` records of `quantizedStride(streams)` words. Header words:
 * - `STREAMS`: the mesh's `CLUSTER_STREAM` bits, which say which fields a record has.
 * - `ORIGIN` (3 × f32), `STEP` (f32): the mesh's position grid, the same in every block of a mesh so a vertex two
 *   clusters share decodes to the same point (no cracks): `ORIGIN` its box's lower corner, `STEP` its largest side over
 *   `2^POSITION_BITS − 1`.
 * - `UV_ORIGIN` (2 × f32), `UV_STEP` (2 × f32): the cluster's own UV range over 16 bits a component.
 * A record: `POSITION` x, y, z as 21-bit grid steps (word 0: x in bits 0–20, y's low 11 bits in 21–31; word 1: y's high
 * 10 bits in 0–9, z in 10–30), then one word for each stream the mesh has, in bit order: normal and tangent as
 * `CLUSTER_VERTEX` encodes them, UV as two unorm16 steps of the block's UV range (u low), the lightmap UV as
 * `CLUSTER_VERTEX`'s, the colour RGBA unorm8. A position is `ORIGIN + q × STEP` (in f32), within `STEP / 2` of the source on each
 * axis, plus f32 rounding; a UV `UV_ORIGIN + q × UV_STEP`, within `UV_STEP / 2` plus f32 rounding.
 */
export const QUANTIZED = { HEADER_WORDS: 9, STREAMS: 0, ORIGIN: 1, STEP: 4, UV_ORIGIN: 5, UV_STEP: 7, POSITION_WORDS: 2, POSITION_BITS: 21 } as const;
/** The words of one version-2 vertex record for a mesh with `streams`: 2 for the position, 1 for each other stream. */
export const quantizedStride = (streams: number): number => {
  const s = streams & 31;
  return QUANTIZED.POSITION_WORDS + (s & 1) + ((s >> 1) & 1) + ((s >> 2) & 1) + ((s >> 3) & 1) + ((s >> 4) & 1);
};

/** Fields every cluster table has, in the DAG and in the built mesh. */
export interface ClusterLodTable {
  /** Clusters, ≥ 1. */
  readonly count: number;
  /** Axis-aligned box per cluster: minX, minY, minZ, maxX, maxY, maxZ (6 a cluster), model space. */
  readonly boxes: Float32Array;
  /**
   * The cluster's own error sphere (4 a cluster: centre x, y, z, radius ≥ 0), model space: the sphere of the group it was
   * simplified from (`refined`), shared by every cluster made from that group, so they all choose alike; for a level-0
   * cluster its own bounding sphere.
   */
  readonly spheres: Float32Array;
  /**
   * The cluster's own error (1 a cluster), model-space distance ≥ 0: the error of the simplification that made it, which
   * is its `refined` group's `errors` entry; 0 at level 0. Drawn when this projects under the pixel threshold.
   */
  readonly errors: Float32Array;
  /** The finer group this cluster was simplified from (1 a cluster), an index into the groups; `CLUSTER_NONE` at level 0. */
  readonly refined: Uint32Array;
  /** The group this cluster belongs to (1 a cluster), an index into the groups. Every cluster is in exactly one. */
  readonly group: Uint32Array;
  /**
   * The surface slot (1 a cluster), 0–65535: the source's `LodGroup.materialIndex`, `ModelMesh.surfaces[slot]`. A cluster
   * never spans two surfaces; neither does a group.
   */
  readonly surface: Uint16Array;
}

/** Fields every group table has. Each group's clusters are contiguous: `firstCluster … firstCluster + clusterCount − 1`. */
export interface ClusterGroups {
  /** Groups, ≥ 1. */
  readonly count: number;
  /** Axis-aligned box per group, enclosing its clusters' boxes (6 a group), model space. */
  readonly boxes: Float32Array;
  /**
   * The group's simplified error sphere (4 a group: centre, radius), model space: it encloses its clusters' own spheres
   * (monotonic, `clusterlod.h:822-836`), and is the own sphere of every cluster made from it.
   */
  readonly spheres: Float32Array;
  /**
   * The group's simplified error (1 a group), model-space distance ≥ 0: the larger of its simplification's error and its
   * clusters' own errors, so errors never shrink going coarser. `TERMINAL_ERROR` for a group nothing was built above (a
   * DAG's last cluster, a group that wouldn't drop below 85 %, or one past `ClusterSettings.maxError`). The parent error
   * of its clusters: they are replaced by coarser ones where this projects under the pixel threshold.
   */
  readonly errors: Float32Array;
  /** Its first cluster (1 a group), an index into the clusters. */
  readonly firstCluster: Uint32Array;
  /** Its clusters (1 a group), 1–`GROUP_MAX_CLUSTERS`. */
  readonly clusterCount: Uint8Array;
  /** Its DAG level (1 a group), 0 (finest) to `levels − 1`. A group's clusters are all of one level. */
  readonly depth: Uint8Array;
}

/** The builder's clusters: each one's geometry as indices into the DAG's welded streams. */
export interface ClusterDagClusters extends ClusterLodTable {
  /** Where each cluster's vertices start in `vertices` (`count + 1` entries, the last the total). */
  readonly vertexStart: Uint32Array;
  /** Each cluster's vertices in order, as indices into `ClusterDag.streams` (1–255 a cluster). */
  readonly vertices: Uint32Array;
  /** Where each cluster's triangles start, in triangles (`count + 1` entries, the last the total). */
  readonly triangleStart: Uint32Array;
  /** Each cluster's triangles, 3 bytes a triangle: positions in its own run of `vertices` (0–254). 1–128 a cluster. */
  readonly triangles: Uint8Array;
}

/** What the builder (`build.ts`) makes: the DAG before pages and the BVH. */
export interface ClusterDag {
  /** The mesh's model-space box. */
  readonly bounds: Bounds6;
  /** Surface slots: one more than the largest `surface` (1 when the source has no groups). */
  readonly surfaces: number;
  /** DAG levels, ≥ 1: one more than the largest group `depth`. */
  readonly levels: number;
  /** Triangles at level 0 (the source's, after welding drops degenerate ones). */
  readonly sourceTriangles: number;
  /** `CLUSTER_STREAM` bits of the streams the mesh has. */
  readonly streams: number;
  /** The welded source streams every level indexes into (simplification moves no vertex; only positions, normals, tangents, UVs, second UVs and colours are read). */
  readonly vertexStreams: VertexStreams;
  readonly clusters: ClusterDagClusters;
  readonly groups: ClusterGroups;
}

/** The built mesh's clusters: each one's geometry located in its group's page. */
export interface ClusterMeshClusters extends ClusterLodTable {
  /**
   * Where its vertices start (1 a cluster). In a `ClusterMesh` (version 2, `QUANTIZED`): its block's header, counted in
   * words from its page's first byte. In the page split's `PackedClusterPages` (version 1): its first record, counted in
   * vertices from its page's first.
   */
  readonly vertexOffset: Uint32Array;
  /** Its vertex records (1 a cluster), 1–255. */
  readonly vertexCount: Uint8Array;
  /**
   * Its first index (1 a cluster), in bytes: from its page's first byte in a `ClusterMesh` (version 2); from the start of
   * its page's indices (a multiple of 3) in the page split's `PackedClusterPages` (version 1).
   */
  readonly indexOffset: Uint32Array;
  /** Its triangles (1 a cluster), 1–128. */
  readonly triangleCount: Uint8Array;
}

/** The built mesh's groups. Each page's groups are contiguous. */
export interface ClusterMeshGroups extends ClusterGroups {
  /** The page holding its clusters' geometry (1 a group), an index into the pages. A group's geometry is in one page. */
  readonly page: Uint32Array;
}

/**
 * The BVH over a mesh's groups (ADR 0781 §1.6): nodes of `BVH_CHILDREN` slots, node 0 the root; slot `s` of node `n` is
 * entry `n × 8 + s` of each array. A slot holds an inner node or a leaf (one group).
 */
export interface ClusterBvh {
  /** Nodes, ≥ 1. */
  readonly count: number;
  /** Each slot's box (6 a slot), enclosing everything under it, model space. Zero for an empty slot. */
  readonly boxes: Float32Array;
  /**
   * Each slot's error sphere (4 a slot: centre, radius), model space: it encloses the `spheres` of every group under it,
   * so its projected error is never smaller than theirs (conservative). Zero for an empty slot.
   */
  readonly spheres: Float32Array;
  /**
   * Each slot's parent error (1 a slot), model-space distance ≥ 0: the largest group `errors` under it (`TERMINAL_ERROR`
   * if any is terminal). Where it projects under the threshold the whole slot is skipped: something coarser is good
   * enough. 0 for an empty slot.
   */
  readonly errors: Float32Array;
  /** Each slot's child (1 a slot): a node index, `BVH_LEAF | group`, or `BVH_EMPTY`. */
  readonly children: Uint32Array;
}

/**
 * The page table (ADR 0781 §2): a page holds the geometry of whole groups of one DAG level that are near each other,
 * up to `PAGE_TARGET_BYTES` (measured in version 1). Its bytes are laid out as `QUANTIZED` says in a `ClusterMesh`, as
 * `pageByteLength` says in the page split's output.
 */
export interface ClusterPages {
  /** Pages, ≥ 1. */
  readonly count: number;
  /** Each page's first byte (1 a page), from the start of `ClusterMesh.pageBytes`, a multiple of 4. */
  readonly byteOffset: Uint32Array;
  /** Each page's byte length (1 a page), a multiple of 4 (version 1: `pageByteLength(vertices, triangles, colours)`). */
  readonly byteLength: Uint32Array;
  /** Vertex records in each page (1 a page). */
  readonly vertices: Uint32Array;
  /** Triangles in each page (1 a page). */
  readonly triangles: Uint32Array;
  /** Each page's first group (1 a page), an index into the groups. */
  readonly firstGroup: Uint32Array;
  /** Each page's groups (1 a page), ≥ 1. */
  readonly groupCount: Uint32Array;
  /** Each page's DAG level (1 a page), the `depth` of its groups. */
  readonly level: Uint8Array;
  /** Where each page's dependencies start in `dependencies` (`count + 1` entries, the last the total). */
  readonly dependencyStart: Uint32Array;
  /**
   * The pages each page depends on: those holding the coarser groups made from its groups (their clusters' `refined` is
   * one of its groups). A page is resident only if all of these are (ADR 0781 §6), so pages load top-down.
   */
  readonly dependencies: Uint32Array;
}

/** A model mesh built into clusters: what the `.mycoclusters` file stores per mesh and the renderer uploads. */
export interface ClusterMesh {
  /** The mesh's model-space box. */
  readonly bounds: Bounds6;
  /** Surface slots: one more than the largest cluster `surface`. */
  readonly surfaces: number;
  /** DAG levels, ≥ 1. */
  readonly levels: number;
  /** Triangles at level 0. */
  readonly sourceTriangles: number;
  /** `CLUSTER_STREAM` bits of the streams its vertex records carry. */
  readonly streams: number;
  readonly clusters: ClusterMeshClusters;
  readonly groups: ClusterMeshGroups;
  readonly bvh: ClusterBvh;
  readonly pages: ClusterPages;
  /**
   * The bytes the page table points into (version 2, `QUANTIZED`), when every page is in memory; null where pages are
   * fetched on demand by range (`pageSource.ts`). In a decoded version-2 file every mesh shares one view of the file's page
   * section. Either way the renderer streams pages into its pool by need and budget (`render/clusters/streaming.ts`).
   */
  readonly pageBytes: Uint8Array | null;
  /**
   * Where pages come from when `pageBytes` is null: a file opened by range (`pageSource.ts`'s `openClusterFile`) sets
   * it, and the renderer's streaming reads each page from it as marks want it. Absent on meshes built in memory (which
   * are plain typed arrays, so a worker can transfer them).
   */
  readonly pageSource?: ClusterPageSource;
}

/** Called once per `ClusterPageSource.read`: the `tag` it was given and the page's bytes, or null when it couldn't be read. */
export type ClusterPageLanded = (tag: number, bytes: Uint8Array | null) => void;

/**
 * A mesh's pages, read one at a time (ADR 0781 §6; the sources are `pageSource.ts`'s). Callback-shaped, not a promise, so
 * a fetch costs its reader nothing per call: the streaming side keeps one `landed` for every fetch and tells them apart
 * by `tag`. `landed` may run during `read` (pages in memory) or later (a range read).
 */
export interface ClusterPageSource {
  /** Reads page `page` (`pages.byteLength[page]` bytes) and calls `landed(tag, bytes)` once, with null on failure. */
  read(page: number, tag: number, landed: ClusterPageLanded): void;
}

/** What the page split (`pages.ts`) gives back: the DAG's clusters and groups reordered by page, and the pages. */
export interface PackedClusterPages {
  readonly clusters: ClusterMeshClusters;
  readonly groups: ClusterMeshGroups;
  readonly pages: ClusterPages;
  /** Every page's bytes, back to back. */
  readonly pageBytes: Uint8Array;
}
