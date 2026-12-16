/**
 * The `.mycoclusters` file (ADR 0781 §2): a model's cluster meshes beside its baked model (`models/robot.fbx` →
 * `models/robot.fbx.mycoclusters` next to `models/robot.fbx.mycomesh`). Internal: not public API.
 *
 * Wave-1 task T3 fills the functions. The header's types, magic and version are the contract.
 *
 * Layout (little-endian, as `.mycomesh`):
 * - bytes 0–7: the magic `MYCOCLUS` (ASCII);
 * - bytes 8–11: a u32 version (`CLUSTER_FILE_VERSION`);
 * - bytes 12–15: a u32 JSON length in bytes (a multiple of 4);
 * - the JSON (`ClusterFileJson`, UTF-8, padded with spaces to a multiple of 4);
 * - the **resident section**, always loaded: every typed array of every mesh's `ClusterMesh` tables (clusters, groups,
 *   BVH, page table), each starting on a 4-byte boundary, located by an `ArrayRef` in the JSON;
 * - the **page section**, loaded whole in version 1 and by HTTP range once streaming arrives (wave 4): every mesh's pages
 *   back to back, each on a 4-byte boundary. A mesh's `pages.byteOffset` counts from the start of this section, so a
 *   page's place in the file is `json.pages[0] + byteOffset`.
 *
 * A file of another version is refused (the model loads its classic levels instead); a mesh whose `key` differs from
 * the one its source and settings give now is stale and rebuilt.
 */
import type { ClusterSettings } from "../../scene/clusters/types";
import type { Bounds6 } from "../../scene/lod/types";
import type { ClusterMesh } from "./types";

/** The suffix of a cluster file beside its model file. */
export const CLUSTERS_SUFFIX = ".mycoclusters";
/** The file's first 8 bytes. */
export const CLUSTER_FILE_MAGIC = "MYCOCLUS";
/** The version this engine writes and reads. */
export const CLUSTER_FILE_VERSION = 1;
/** Bytes before the JSON: magic, version, JSON length. */
export const CLUSTER_FILE_HEADER_BYTES = 16;

/** A byte range from the start of the file: offset, length. */
export type ByteRange = readonly [offset: number, length: number];
/** A typed array in the resident section: its first byte from the start of the section (a multiple of 4), and its element count. */
export type ArrayRef = readonly [offset: number, count: number];

/**
 * One table of a mesh in the JSON: its record count and each of its typed arrays by the field's name in the matching
 * `ClusterMesh` table (`boxes`, `spheres`, … for clusters). The element type is that field's.
 */
export interface ClusterFileTable {
  readonly count: number;
  readonly arrays: Readonly<Record<string, ArrayRef>>;
}

/** One mesh in the JSON. */
export interface ClusterFileMeshJson {
  /** The index, in the model's `.mycomesh` `meshes`, of the mesh this replaces on the cluster path. */
  readonly mesh: number;
  /** The build's cache key (the source's hash, the settings and the builder's version; T7's `clusterCacheKey`). */
  readonly key: string;
  readonly bounds: Bounds6;
  readonly surfaces: number;
  readonly levels: number;
  readonly sourceTriangles: number;
  /** `CLUSTER_STREAM` bits. */
  readonly streams: number;
  readonly clusters: ClusterFileTable;
  readonly groups: ClusterFileTable;
  readonly bvh: ClusterFileTable;
  readonly pages: ClusterFileTable;
}

/** The file's JSON. */
export interface ClusterFileJson {
  /** The settings every mesh was built with. */
  readonly settings: ClusterSettings;
  readonly meshes: readonly ClusterFileMeshJson[];
  /** The resident section's byte range in the file. */
  readonly resident: ByteRange;
  /** The page section's byte range in the file. */
  readonly pages: ByteRange;
}

/** What the header and the JSON say: enough to fetch the resident section, then pages, by range. */
export interface ClusterFileHeader {
  readonly version: number;
  /** The JSON's byte length (padding included). */
  readonly jsonLength: number;
  readonly json: ClusterFileJson;
}

/** One mesh as the file carries it. */
export interface ClusterFileMesh {
  /** As `ClusterFileMeshJson.mesh`. */
  readonly mesh: number;
  /** As `ClusterFileMeshJson.key`. */
  readonly key: string;
  readonly data: ClusterMesh;
}

/** A whole cluster file, as written and as read. */
export interface ClusterFileContent {
  readonly settings: ClusterSettings;
  readonly meshes: readonly ClusterFileMesh[];
}

/** True if `bytes` start with the magic (at least `CLUSTER_FILE_HEADER_BYTES` long). */
export function isClusterFile(bytes: ArrayBuffer): boolean {
  void bytes;
  throw new Error("isClusterFile: not built (ADR 0781 wave 1, T3)");
}

/**
 * The file's bytes. Every mesh's `pageBytes` must be non-null; its pages are copied into the page section and their
 * offsets rebased.
 */
export function encodeClusterFile(content: ClusterFileContent): Uint8Array {
  void content;
  throw new Error("encodeClusterFile: not built (ADR 0781 wave 1, T3)");
}

/**
 * The header and JSON from the start of a file (`bytes` holds at least the header and the JSON). Throws for a file that
 * isn't a cluster file, is of another version, or is cut short.
 */
export function readClusterFileHeader(bytes: ArrayBuffer): ClusterFileHeader {
  void bytes;
  throw new Error("readClusterFileHeader: not built (ADR 0781 wave 1, T3)");
}

/**
 * A whole file read: every typed array a view of `bytes` (no copies), every mesh's `pageBytes` the same view of the page
 * section. Throws as `readClusterFileHeader`, and for a range that runs past the end.
 */
export function decodeClusterFile(bytes: ArrayBuffer): ClusterFileContent {
  void bytes;
  throw new Error("decodeClusterFile: not built (ADR 0781 wave 1, T3)");
}
