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
 * - the **page section**, read whole or by HTTP range (`pageSource.ts`): every mesh's pages back to back, each on a
 *   4-byte boundary. A mesh's `pages.byteOffset` counts from the start of this section, so a page's place in the file is
 *   `json.pages[0] + byteOffset`.
 *
 * **Versions.** Version 2 (written now, wave 4's T20) stores pages quantised (`types.ts`'s `QUANTIZED`), as a
 * `ClusterMesh` holds them, so a page can be fetched by range and placed in the GPU's pool as it is. Version 1 stored
 * 32-byte records (`CLUSTER_VERTEX`); it is still read, its page section whole, and quantised on reading
 * (`quantize.ts`). A file of any other version is refused (the model loads its classic levels instead); a mesh whose
 * `key` differs from the one its source and settings give now is stale and rebuilt.
 */
import type { ClusterSettings } from "../../scene/clusters/types";
import type { Bounds6 } from "../../scene/lod/types";
import { quantizeClusterMesh } from "./quantize";
import type { ClusterMesh } from "./types";

type ArrayCtor = Float32ArrayConstructor | Uint32ArrayConstructor | Uint16ArrayConstructor | Uint8ArrayConstructor;
type TableName = "clusters" | "groups" | "bvh" | "pages";

const F32 = Float32Array;
const U32 = Uint32Array;
const U16 = Uint16Array;
const U8 = Uint8Array;

/** Each table's typed fields, by the name in `ClusterMesh` and the element type (the JSON refers to them by name). */
const FIELDS: Readonly<Record<TableName, Readonly<Record<string, ArrayCtor>>>> = {
  clusters: { boxes: F32, spheres: F32, errors: F32, refined: U32, group: U32, surface: U16, vertexOffset: U32, vertexCount: U8, indexOffset: U32, triangleCount: U8 },
  groups: { boxes: F32, spheres: F32, errors: F32, firstCluster: U32, clusterCount: U8, depth: U8, page: U32 },
  bvh: { boxes: F32, spheres: F32, errors: F32, children: U32 },
  pages: { byteOffset: U32, byteLength: U32, vertices: U32, triangles: U32, firstGroup: U32, groupCount: U32, level: U8, dependencyStart: U32, dependencies: U32 },
};
const TABLES: readonly TableName[] = ["clusters", "groups", "bvh", "pages"];


/** The suffix of a cluster file beside its model file. */
export const CLUSTERS_SUFFIX = ".mycoclusters";
/** The file's first 8 bytes. */
export const CLUSTER_FILE_MAGIC = "MYCOCLUS";
/** The version this engine writes (pages quantised); it reads this one and version 1. */
export const CLUSTER_FILE_VERSION = 2;
/** The oldest version this engine reads (32-byte vertex records, quantised on reading). */
const OLDEST_VERSION = 1;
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

const align4 = (n: number): number => (n + 3) & ~3;

type TypedArray = Float32Array | Uint32Array | Uint16Array | Uint8Array;

/** True if `bytes` start with the magic (at least `CLUSTER_FILE_HEADER_BYTES` long). */
export function isClusterFile(bytes: ArrayBuffer): boolean {
  return bytes.byteLength >= CLUSTER_FILE_HEADER_BYTES && new TextDecoder().decode(new Uint8Array(bytes, 0, 8)) === CLUSTER_FILE_MAGIC;
}

/**
 * The file's bytes. Every mesh's `pageBytes` must be non-null; its pages are copied into the page section and their
 * offsets rebased.
 */
export function encodeClusterFile(content: ClusterFileContent): Uint8Array {
  // Pass 1: lay out the resident section (every array 4-aligned) and the page section.
  interface Planned { readonly array: TypedArray; readonly offset: number }
  const planned: Planned[] = [];
  let residentLength = 0;
  let pageLength = 0;
  const meshJson: ClusterFileMeshJson[] = [];
  const pageCopies: { readonly bytes: Uint8Array; readonly at: number }[] = [];
  for (const { mesh, key, data } of content.meshes) {
    if (!data.pageBytes) throw new Error(`cluster mesh ${mesh}: pageBytes is null; a cluster file needs every page's bytes`);
    let end = 0;
    for (let i = 0; i < data.pages.count; i++) end = Math.max(end, data.pages.byteOffset[i]! + data.pages.byteLength[i]!);
    if (end > data.pageBytes.byteLength) throw new Error(`cluster mesh ${mesh}: pages run to byte ${end}, past the ${data.pageBytes.byteLength} page bytes`);
    const base = pageLength;
    pageCopies.push({ bytes: data.pageBytes.subarray(0, end), at: base });
    pageLength = align4(base + end);
    const tables = {} as Record<TableName, ClusterFileTable>;
    for (const name of TABLES) {
      const table = data[name] as unknown as Record<string, unknown> & { readonly count: number };
      const arrays: Record<string, ArrayRef> = {};
      for (const field of Object.keys(FIELDS[name])) {
        let array = table[field] as TypedArray;
        if (name === "pages" && field === "byteOffset") {
          const rebased = new Uint32Array(array.length);
          for (let i = 0; i < array.length; i++) rebased[i] = array[i]! + base;
          array = rebased;
        }
        arrays[field] = [residentLength, array.length];
        planned.push({ array, offset: residentLength });
        residentLength = align4(residentLength + array.byteLength);
      }
      tables[name] = { count: table.count, arrays };
    }
    meshJson.push({ mesh, key, bounds: data.bounds, surfaces: data.surfaces, levels: data.levels, sourceTriangles: data.sourceTriangles, streams: data.streams, ...tables });
  }

  // The JSON holds the sections' file offsets, which depend on its own length: iterate until the length settles.
  const encoder = new TextEncoder();
  let jsonLength = 0;
  let text = new Uint8Array(0);
  for (let attempt = 0; attempt < 8; attempt++) {
    const residentStart = CLUSTER_FILE_HEADER_BYTES + jsonLength;
    const json: ClusterFileJson = { settings: content.settings, meshes: meshJson, resident: [residentStart, residentLength], pages: [residentStart + residentLength, pageLength] };
    text = encoder.encode(JSON.stringify(json));
    const padded = align4(text.length);
    if (padded === jsonLength) break;
    jsonLength = padded;
  }
  const residentStart = CLUSTER_FILE_HEADER_BYTES + jsonLength;
  const pageStart = residentStart + residentLength;
  const out = new Uint8Array(pageStart + pageLength);
  out.set(encoder.encode(CLUSTER_FILE_MAGIC), 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, CLUSTER_FILE_VERSION, true);
  view.setUint32(12, jsonLength, true);
  out.set(text, CLUSTER_FILE_HEADER_BYTES);
  out.fill(0x20, CLUSTER_FILE_HEADER_BYTES + text.length, residentStart);
  for (const { array, offset } of planned) {
    out.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), residentStart + offset);
  }
  for (const { bytes, at } of pageCopies) out.set(bytes, pageStart + at);
  return out;
}

/**
 * The header and JSON from the start of a file (`bytes` holds at least the header and the JSON). Throws for a file that
 * isn't a cluster file, is of another version, or is cut short.
 */
export function readClusterFileHeader(bytes: ArrayBuffer): ClusterFileHeader {
  if (!isClusterFile(bytes)) throw new Error("not a cluster file");
  const view = new DataView(bytes);
  const version = view.getUint32(8, true);
  if (version < OLDEST_VERSION || version > CLUSTER_FILE_VERSION) throw new Error(`cluster file version ${version}; this engine reads ${OLDEST_VERSION} to ${CLUSTER_FILE_VERSION}`);
  const jsonLength = view.getUint32(12, true);
  if (CLUSTER_FILE_HEADER_BYTES + jsonLength > bytes.byteLength) {
    throw new Error(`cluster file is cut short: its JSON needs ${CLUSTER_FILE_HEADER_BYTES + jsonLength} bytes, ${bytes.byteLength} given`);
  }
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, CLUSTER_FILE_HEADER_BYTES, jsonLength))) as ClusterFileJson;
  return { version, jsonLength, json };
}

/**
 * A whole file read: every typed array a view of `bytes` (no copies), every mesh's `pageBytes` the same view of the page
 * section. Throws as `readClusterFileHeader`, and for a range that runs past the end.
 */
export function decodeClusterFile(bytes: ArrayBuffer): ClusterFileContent {
  const header = readClusterFileHeader(bytes);
  const { json } = header;
  const [residentStart, residentLength] = json.resident;
  const [pageStart, pageLength] = json.pages;
  if (residentStart + residentLength > bytes.byteLength) {
    throw new Error(`cluster file is cut short: its resident section ends at ${residentStart + residentLength}, ${bytes.byteLength} bytes given`);
  }
  if (pageStart + pageLength > bytes.byteLength) {
    throw new Error(`cluster file is cut short: its page section ends at ${pageStart + pageLength}, ${bytes.byteLength} bytes given`);
  }
  return decodeClusterResident(header, new Uint8Array(bytes, residentStart, residentLength), new Uint8Array(bytes, pageStart, pageLength));
}

/**
 * A file's meshes from its header and its resident section's bytes (`json.resident[1]` of them; views of them where
 * they sit on a 4-byte boundary, else of a copy). `pages` is the page section's bytes, which every mesh's `pageBytes`
 * views, or null where pages are fetched by range (`pageSource.ts`): then `pageBytes` is null. A version-1 file needs its
 * pages (they are quantised to version 2 here) and throws without them.
 */
export function decodeClusterResident(header: ClusterFileHeader, resident: Uint8Array, pages: Uint8Array | null): ClusterFileContent {
  const { json } = header;
  const residentLength = json.resident[1];
  if (resident.byteLength < residentLength) throw new Error(`cluster file: its resident section is ${residentLength} bytes, ${resident.byteLength} given`);
  if (resident.byteOffset % 4 !== 0) resident = resident.slice(0, residentLength);
  if (header.version < CLUSTER_FILE_VERSION && !pages) throw new Error(`cluster file version ${header.version} can't be read by range; read it whole`);
  const bytes = resident.buffer;
  const residentStart = resident.byteOffset;
  const pageBytes = pages;
  const meshes: ClusterFileMesh[] = json.meshes.map((m) => {
    const tables = {} as Record<TableName, Record<string, unknown>>;
    for (const name of TABLES) {
      const table: Record<string, unknown> = { count: m[name].count };
      for (const [field, ctor] of Object.entries(FIELDS[name])) {
        const ref = m[name].arrays[field];
        if (!ref) throw new Error(`cluster file: mesh ${m.mesh} has no ${name}.${field}`);
        const [offset, count] = ref;
        const size = (ctor as ArrayCtor).BYTES_PER_ELEMENT;
        if (offset < 0 || offset % size !== 0 || offset + count * size > residentLength) {
          throw new Error(`cluster file: ${name}.${field} of mesh ${m.mesh} runs past the resident section`);
        }
        table[field] = new (ctor as Uint8ArrayConstructor)(bytes, residentStart + offset, count);
      }
      tables[name] = table;
    }
    const data = {
      bounds: m.bounds,
      surfaces: m.surfaces,
      levels: m.levels,
      sourceTriangles: m.sourceTriangles,
      streams: m.streams,
      clusters: tables.clusters,
      groups: tables.groups,
      bvh: tables.bvh,
      pages: tables.pages,
      pageBytes,
    } as unknown as ClusterMesh;
    // Version 1: its 32-byte records become version 2's (each mesh then has pages of its own).
    return { mesh: m.mesh, key: m.key, data: header.version < CLUSTER_FILE_VERSION ? quantizeClusterMesh(data) : data };
  });
  return { settings: json.settings, meshes };
}
