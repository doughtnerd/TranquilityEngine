// The editor's persistent import caches (ADR 0542 §1, "Disk cache"; ADR 0690 §2): generated LOD levels in `.myco/lod/`,
// lightmap UVs in `.myco/lightmap-uv/`, mesh distance fields in `.myco/distance-field/` (ADR 0784 §1), cluster meshes
// in `.myco/clusters/` (ADR 0781 §1) and colour textures' means for GI in `.myco/texture-mean/` (ADR 0821 gap 15) of a
// writable project folder, beside the thumbnail cache's `.myco/thumbnails/` (ADR 0061), so reopening a project skips
// generation. A project without a folder to write (the samples shipped beside the editor, a browser without a
// writable folder) keeps the same files, under the same names, in the editor's own
// per-user storage instead (`importCacheStore.ts`: under the app data folder in the desktop editor, IndexedDB in a
// browser), shared by every such project and held under a size budget; a project with a folder never reads or writes
// that store. The keys are `lodCacheKey`'s, `lightmapUvCacheKey`'s, `distanceFieldCacheKey`'s and `clusterCacheKey`'s,
// content hashes of the mesh, the settings and the builder's version (a texture mean's is its image bytes' hash and how
// it was averaged, `render/gi/textureMeans.ts`), so a stale entry can never be hit and a cache file is never wrong, only
// unused: nothing here needs invalidating, in a project's folder or in the shared store.
import type { FileSystem } from "../engine/platform/FileSystem";
import type { GeneratedLevel, GeneratedLods, LodGroup } from "../engine/models/lod/generate";
import { memoryLodCache, type LodCache } from "../engine/models/lod/cache";
import { memoryLightmapUvCache, type LightmapUvCache } from "../engine/models/lightmapUv/cache";
import { memoryDistanceFieldCache, type DistanceFieldCache } from "../engine/models/distanceField/cache";
import { decodeMeshFields, encodeMeshFields, type MeshField } from "../engine/models/distanceField/format";
import { memoryClusterCache, type ClusterCache } from "../engine/models/meshClusters";
import type { ClusterMesh } from "../engine/models/clusters/types";
import { memoryTextureMeanCache, type TextureMeanCache } from "../engine/render/gi/textureMeans";
import type { LightmapUvResult } from "../engine/models/lightmapUv/layout";
import type { MorphStreams, VertexStreams } from "../engine/models/lod/streams";
import type { Bounds6 } from "../engine/scene/lod/types";
import { editorImportCache, type ByteCacheStore } from "./importCacheStore";
import { joinPath } from "./projectPaths";
import { currentProject } from "./state";

type ArrayKind = "f32" | "u16" | "u32" | "u8";
type TypedArray = Float32Array | Uint16Array | Uint32Array | Uint8Array;
const CONSTRUCTORS = { f32: Float32Array, u16: Uint16Array, u32: Uint32Array, u8: Uint8Array } as const;
const kindOf = (a: TypedArray): ArrayKind => (a instanceof Float32Array ? "f32" : a instanceof Uint16Array ? "u16" : a instanceof Uint8Array ? "u8" : "u32");

/** The array table every blob's JSON carries: each array's kind, length and offset into the payload. */
interface ArrayTable {
  version: number;
  arrays: { kind: ArrayKind; length: number; offset: number }[];
}

/** `meta` and `arrays` as one blob: the magic, the JSON length and the JSON, then every array's bytes (4-byte aligned). */
function encodeBlob(magic: number, meta: ArrayTable, arrays: readonly TypedArray[]): Uint8Array {
  let offset = 0;
  for (const a of arrays) {
    meta.arrays.push({ kind: kindOf(a), length: a.length, offset });
    offset += Math.ceil(a.byteLength / 4) * 4;
  }
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const payloadStart = Math.ceil((8 + json.length) / 4) * 4;
  const out = new Uint8Array(payloadStart + offset);
  const view = new DataView(out.buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, json.length, true);
  out.set(json, 8);
  arrays.forEach((a, i) => out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), payloadStart + meta.arrays[i].offset));
  return out;
}

/**
 * A blob `encodeBlob` wrote with `magic` and `version`: its JSON and a reader of its arrays (which throws for one cut
 * short or missing), or null for bytes that aren't one.
 */
function decodeBlob<M extends ArrayTable>(bytes: Uint8Array, magic: number, version: number): { meta: M; array: <T extends TypedArray>(i: number | null) => T | null; need: <T extends TypedArray>(i: number | null) => T } | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== magic) return null;
  const jsonLength = view.getUint32(4, true);
  if (8 + jsonLength > bytes.length) return null;
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLength))) as M;
  if (meta.version !== version) return null;
  const payloadStart = Math.ceil((8 + jsonLength) / 4) * 4;
  const array = <T extends TypedArray>(i: number | null): T | null => {
    if (i === null) return null;
    const a = meta.arrays[i];
    const Ctor = CONSTRUCTORS[a.kind];
    const from = payloadStart + a.offset;
    const to = from + a.length * Ctor.BYTES_PER_ELEMENT;
    if (to > bytes.length) throw new Error("truncated");
    return new Ctor(bytes.slice(from, to).buffer) as T; // a copy: the file's buffer needn't be aligned
  };
  const need = <T extends TypedArray>(i: number | null): T => array<T>(i) ?? (() => { throw new Error("missing array"); })();
  return { meta, array, need };
}

// --- LOD levels ---------------------------------------------------------------------------------------------------

const LOD_MAGIC = 0x444f4c4d; // "MLOD" read little-endian
const LOD_VERSION = 3; // 3: `drawError` (ADR 0745); 2: the occluder's per-triangle errors and neighbours (ADR 0543 §3)

/** What `encodeLods` writes ahead of the array bytes: the structure, with each array a reference into `arrays`. */
interface LodMeta extends ArrayTable {
  streams: Record<"positions" | "normals" | "uvs" | "uvs2" | "colors" | "tangents" | "joints" | "weights", number | null> & {
    influences: number;
    morphs: Record<keyof MorphStreams, number | null>[];
  };
  levels: { indices: number; groups: readonly LodGroup[]; error: number; drawError: number; triangles: number }[];
  occluder: { indices: number; error: number; triangleErrors: number; neighbors: number } | null;
  bounds: Bounds6;
}

/** `lods` as one binary blob: a header and a JSON structure, then every array's bytes (4-byte aligned). */
export function encodeLods(lods: GeneratedLods): Uint8Array {
  const arrays: TypedArray[] = [];
  const ref = (a: TypedArray | null): number | null => (a ? arrays.push(a) - 1 : null);
  const s = lods.streams;
  const meta: LodMeta = {
    version: LOD_VERSION,
    arrays: [],
    streams: {
      positions: ref(s.positions), normals: ref(s.normals), uvs: ref(s.uvs), uvs2: ref(s.uvs2), colors: ref(s.colors),
      tangents: ref(s.tangents), joints: ref(s.joints), weights: ref(s.weights), influences: s.influences,
      morphs: s.morphs.map((m) => ({ positions: ref(m.positions), normals: ref(m.normals), tangents: ref(m.tangents) })),
    },
    levels: lods.levels.map((l) => ({ indices: ref(l.indices)!, groups: l.groups, error: l.error, drawError: l.drawError, triangles: l.triangles })),
    occluder: lods.occluder ? { indices: ref(lods.occluder.indices)!, error: lods.occluder.error, triangleErrors: ref(lods.occluder.triangleErrors)!, neighbors: ref(lods.occluder.neighbors)! } : null,
    bounds: lods.bounds,
  };
  return encodeBlob(LOD_MAGIC, meta, arrays);
}

/** The levels `encodeLods` wrote, or null for bytes that aren't a (current) cache file or are cut short. */
export function decodeLods(bytes: Uint8Array): GeneratedLods | null {
  try {
    const blob = decodeBlob<LodMeta>(bytes, LOD_MAGIC, LOD_VERSION);
    if (!blob) return null;
    const { meta, array, need } = blob;
    const m = meta.streams;
    const streams: VertexStreams = {
      positions: need<Float32Array>(m.positions), normals: array(m.normals), uvs: array(m.uvs), uvs2: array(m.uvs2), colors: array(m.colors),
      tangents: array(m.tangents), joints: array(m.joints), weights: array(m.weights), influences: m.influences,
      morphs: m.morphs.map((x) => ({ positions: array(x.positions), normals: array(x.normals), tangents: array(x.tangents) })),
    };
    const levels: GeneratedLevel[] = meta.levels.map((l) => ({ indices: need<Uint32Array>(l.indices), groups: l.groups, error: l.error, drawError: l.drawError, triangles: l.triangles }));
    if (levels.length === 0) return null;
    const o = meta.occluder;
    const occluder = o ? { indices: need<Uint32Array>(o.indices), error: o.error, triangleErrors: need<Float32Array>(o.triangleErrors), neighbors: need<Uint32Array>(o.neighbors) } : null;
    return { streams, levels, occluder, bounds: meta.bounds };
  } catch {
    return null;
  }
}

// --- Lightmap UVs -------------------------------------------------------------------------------------------------

const LIGHTMAP_MAGIC = 0x56554c4d; // "MLUV" read little-endian
const LIGHTMAP_VERSION = 1;

interface LightmapMeta extends ArrayTable {
  kind: LightmapUvResult["kind"];
  /** The generated layout's uvs, source and indices arrays, when generated. */
  generated: [uvs: number, source: number, indices: number] | null;
}

/** A lightmap UV result as one binary blob, laid out as `encodeLods`'s. */
export function encodeLightmapUvs(result: LightmapUvResult): Uint8Array {
  const arrays = result.kind === "generated" ? [result.uvs, result.source, result.indices] : [];
  const meta: LightmapMeta = { version: LIGHTMAP_VERSION, arrays: [], kind: result.kind, generated: result.kind === "generated" ? [0, 1, 2] : null };
  return encodeBlob(LIGHTMAP_MAGIC, meta, arrays);
}

/** The result `encodeLightmapUvs` wrote, or null for bytes that aren't a (current) cache file or are cut short. */
export function decodeLightmapUvs(bytes: Uint8Array): LightmapUvResult | null {
  try {
    const blob = decodeBlob<LightmapMeta>(bytes, LIGHTMAP_MAGIC, LIGHTMAP_VERSION);
    if (!blob) return null;
    const { meta, need } = blob;
    if (meta.kind === "kept" || meta.kind === "inUse") return { kind: meta.kind };
    if (meta.kind !== "generated" || !meta.generated) return null;
    const [uvs, source, indices] = meta.generated;
    return { kind: "generated", uvs: need<Float32Array>(uvs), source: need<Uint32Array>(source), indices: need<Uint32Array>(indices) };
  } catch {
    return null;
  }
}

// --- Mesh distance fields -----------------------------------------------------------------------------------------

// A cached field is a `.sdf` file of one entry (`distanceField/format.ts`, the format of the companion beside a model):
// its levels compressed, and its key in the file, so a file under another key's name is a miss.

const encodeCachedField = (field: MeshField, key: string): Promise<Uint8Array> => encodeMeshFields([{ key, field }]);
const decodeCachedField = async (bytes: Uint8Array, key: string): Promise<MeshField | null> => (await decodeMeshFields(bytes))?.get(key) ?? null;

// --- Cluster meshes -----------------------------------------------------------------------------------------------

const CLUSTER_MAGIC = 0x554c434d; // "MCLU" read little-endian
const CLUSTER_VERSION = 1;
const CLUSTER_TABLES = ["clusters", "groups", "bvh", "pages"] as const;

/**
 * A cluster mesh's four tables are a record count and typed arrays (`clusters/types.ts`), so each is written as its
 * count and its arrays by field name, whatever fields the builder gave it: a file holds what its builder made, and
 * `clusterCacheKey` has the builder's version, so a file from a builder with other fields is never asked for.
 */
interface ClusterMeta extends ArrayTable {
  bounds: Bounds6;
  surfaces: number;
  levels: number;
  sourceTriangles: number;
  streams: number;
  tables: Record<(typeof CLUSTER_TABLES)[number], { count: number; fields: Record<string, number> }>;
  pageBytes: number;
}

/** A built cluster mesh (every page in memory) as one binary blob, laid out as `encodeLods`'s. */
function encodeClusters(mesh: ClusterMesh): Uint8Array {
  if (!mesh.pageBytes) throw new Error("a cluster mesh whose pages are read by range has no bytes to keep");
  const arrays: TypedArray[] = [];
  const tables = {} as ClusterMeta["tables"];
  for (const name of CLUSTER_TABLES) {
    const fields: Record<string, number> = {};
    for (const [field, value] of Object.entries(mesh[name])) if (ArrayBuffer.isView(value)) fields[field] = arrays.push(value as TypedArray) - 1;
    tables[name] = { count: mesh[name].count, fields };
  }
  const meta: ClusterMeta = { version: CLUSTER_VERSION, arrays: [], bounds: mesh.bounds, surfaces: mesh.surfaces, levels: mesh.levels, sourceTriangles: mesh.sourceTriangles, streams: mesh.streams, tables, pageBytes: arrays.push(mesh.pageBytes) - 1 };
  return encodeBlob(CLUSTER_MAGIC, meta, arrays);
}

/** The cluster mesh `encodeClusters` wrote, or null for bytes that aren't a (current) cache file or are cut short. */
function decodeClusters(bytes: Uint8Array): ClusterMesh | null {
  try {
    const blob = decodeBlob<ClusterMeta>(bytes, CLUSTER_MAGIC, CLUSTER_VERSION);
    if (!blob) return null;
    const { meta, need } = blob;
    const table = (name: (typeof CLUSTER_TABLES)[number]) => {
      const out: Record<string, unknown> = { count: meta.tables[name].count };
      for (const [field, index] of Object.entries(meta.tables[name].fields)) out[field] = need(index);
      return out;
    };
    const [clusters, groups, bvh, pages] = CLUSTER_TABLES.map(table);
    return { bounds: meta.bounds, surfaces: meta.surfaces, levels: meta.levels, sourceTriangles: meta.sourceTriangles, streams: meta.streams, clusters, groups, bvh, pages, pageBytes: need<Uint8Array>(meta.pageBytes) } as unknown as ClusterMesh;
  } catch {
    return null;
  }
}

// --- Texture means ------------------------------------------------------------------------------------------------

/** A texture mean's file: its four numbers (linear red, green, blue and alpha) as little-endian floats, 16 bytes. */
function encodeTextureMean(mean: Float32Array): Uint8Array {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) view.setFloat32(i * 4, mean[i] ?? 1, true);
  return out;
}

/** The mean `encodeTextureMean` wrote, or null for bytes that aren't four finite numbers. */
function decodeTextureMean(bytes: Uint8Array): Float32Array | null {
  if (bytes.length !== 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 16);
  const mean = new Float32Array(4);
  for (let i = 0; i < 4; i++) {
    mean[i] = view.getFloat32(i * 4, true);
    if (!Number.isFinite(mean[i])) return null;
  }
  return mean;
}

// --- On disk ------------------------------------------------------------------------------------------------------

/** Where a project keeps its caches: its writable folder, or null (read-only). */
export interface LodCacheFolder {
  readonly fs: FileSystem;
  readonly root: string;
}

/** A key as a file name (the key has a `:`, which Windows file names can't). */
const fileName = (key: string, ext: string): string => `${key.replace(/[^0-9a-zA-Z_-]/g, "-")}.${ext}`;

/** One kind of cache file: its folder under `.myco/`, extension and codec (which is given the entry's key, for a file that names it). */
interface CacheKind<T> {
  readonly folder: string;
  readonly ext: string;
  readonly what: string;
  readonly memory: () => { get(key: string): Promise<T | undefined>; set(key: string, value: T): Promise<void> };
  readonly encode: (value: T, key: string) => Uint8Array | Promise<Uint8Array>;
  readonly decode: (bytes: Uint8Array, key: string) => T | null | Promise<T | null>;
}

/**
 * A cache that remembers in memory and, where `folder()` gives a writable project folder, on disk. `folder` is asked on
 * every call, so it follows the open project. A file that can't be read or written is a miss (and a warning, once).
 * Where there is no folder the same file goes to `app` (the editor's app-level store), when one is given.
 */
function diskCache<T>(folder: () => LodCacheFolder | null, kind: CacheKind<T>, app: ByteCacheStore | null): { get(key: string): Promise<T | undefined>; set(key: string, value: T): Promise<void> } {
  const memory = kind.memory();
  /** The file's name in the app-level store: as in the project's `.myco/`. */
  const appName = (key: string): string => `${kind.folder}/${fileName(key, kind.ext)}`;
  let made: string | null = null;
  let warned = false;
  const warn = (what: string, err: unknown) => {
    if (warned) return;
    warned = true;
    console.warn(`[myco] couldn't ${what} the ${kind.what} cache:`, err);
  };
  return {
    async get(key) {
      const hit = await memory.get(key);
      if (hit) return hit;
      const where = folder();
      if (!where) {
        // The store never rejects; bytes that aren't this kind's file (damaged, or of another version) are a miss.
        const bytes = await app?.get(appName(key));
        const decoded = bytes ? await Promise.resolve(kind.decode(bytes, key)).catch(() => null) : null;
        if (decoded) await memory.set(key, decoded);
        return decoded ?? undefined;
      }
      try {
        const path = joinPath(where.root, `.myco/${kind.folder}/${fileName(key, kind.ext)}`);
        if (!(await where.fs.exists(path))) return undefined;
        const decoded = await kind.decode(await where.fs.readBinary(path), key);
        if (decoded) await memory.set(key, decoded);
        return decoded ?? undefined;
      } catch (err) {
        warn("read", err);
        return undefined;
      }
    },
    async set(key, value) {
      await memory.set(key, value);
      const where = folder();
      if (!where) {
        if (!app) return;
        try {
          await app.set(appName(key), await kind.encode(value, key));
        } catch (err) {
          warn("write", err); // the encoding's: the store never rejects
        }
        return;
      }
      try {
        const dir = joinPath(where.root, `.myco/${kind.folder}`);
        if (made !== dir) {
          await where.fs.mkdir(dir);
          made = dir;
        }
        await where.fs.writeBinary(joinPath(dir, fileName(key, kind.ext)), await kind.encode(value, key));
      } catch (err) {
        warn("write", err);
      }
    },
  };
}

const LOD_KIND: CacheKind<GeneratedLods> = { folder: "lod", ext: "lod", what: "LOD", memory: memoryLodCache, encode: encodeLods, decode: decodeLods };
const LIGHTMAP_KIND: CacheKind<LightmapUvResult> = { folder: "lightmap-uv", ext: "luv", what: "lightmap UV", memory: memoryLightmapUvCache, encode: encodeLightmapUvs, decode: decodeLightmapUvs };
const DISTANCE_FIELD_KIND: CacheKind<MeshField> = { folder: "distance-field", ext: "sdf", what: "mesh distance field", memory: memoryDistanceFieldCache, encode: encodeCachedField, decode: decodeCachedField };
const CLUSTER_KIND: CacheKind<ClusterMesh> = { folder: "clusters", ext: "clusters", what: "cluster mesh", memory: memoryClusterCache, encode: encodeClusters, decode: decodeClusters };
const TEXTURE_MEAN_KIND: CacheKind<Float32Array> = { folder: "texture-mean", ext: "mean", what: "texture mean", memory: memoryTextureMeanCache, encode: encodeTextureMean, decode: decodeTextureMean };

// Each cache below keeps its files in `folder()`'s `.myco/` and in memory; while there is no folder, in `app` when one
// is given (the editor's app-level store), else in memory only.

/** Generated levels, in `.myco/lod/`. */
export const diskLodCache = (folder: () => LodCacheFolder | null, app: ByteCacheStore | null = null): LodCache => diskCache(folder, LOD_KIND, app);

/** Lightmap UV results, in `.myco/lightmap-uv/`. */
export const diskLightmapUvCache = (folder: () => LodCacheFolder | null, app: ByteCacheStore | null = null): LightmapUvCache => diskCache(folder, LIGHTMAP_KIND, app);

/** Mesh distance fields, in `.myco/distance-field/`. */
export const diskDistanceFieldCache = (folder: () => LodCacheFolder | null, app: ByteCacheStore | null = null): DistanceFieldCache => diskCache(folder, DISTANCE_FIELD_KIND, app);

/** Built cluster meshes, in `.myco/clusters/`. */
export const diskClusterCache = (folder: () => LodCacheFolder | null, app: ByteCacheStore | null = null): ClusterCache => diskCache(folder, CLUSTER_KIND, app);

/** Colour textures' means for GI's material rows, in `.myco/texture-mean/`: 16 bytes an image. */
export const diskTextureMeanCache = (folder: () => LodCacheFolder | null, app: ByteCacheStore | null = null): TextureMeanCache => diskCache(folder, TEXTURE_MEAN_KIND, app);

/** The open project's writable folder, or null. */
function projectFolder(): LodCacheFolder | null {
  const p = currentProject.peek();
  return p?.canSave && p.root && p.fileSystem ? { fs: p.fileSystem, root: p.root } : null;
}

// The editor's caches: the open project's `.myco/` when it can be saved, the editor's app-level store otherwise.

/** The editor's LOD cache (`.myco/lod/`). */
export const projectLodCache = (): LodCache => diskLodCache(projectFolder, editorImportCache());

/** The editor's lightmap UV cache (`.myco/lightmap-uv/`). */
export const projectLightmapUvCache = (): LightmapUvCache => diskLightmapUvCache(projectFolder, editorImportCache());

/**
 * The editor's mesh distance field cache (`.myco/distance-field/`). Beside it the model's own `<model>.sdf`
 * (`lightmapUvStore.ts`) is what loading reads first; this spares the build when that file is missing or out of date but
 * the mesh was built under this setting before, and in a sample, which can't store that file.
 */
export const projectDistanceFieldCache = (): DistanceFieldCache => diskDistanceFieldCache(projectFolder, editorImportCache());

/** The editor's cluster mesh cache (`.myco/clusters/`). */
export const projectClusterCache = (): ClusterCache => diskClusterCache(projectFolder, editorImportCache());

/**
 * The editor's texture mean cache (`.myco/texture-mean/`): the mean colour GI's material rows multiply a material by,
 * kept by the image's content, so a session after the first reads it instead of decoding the image a second time.
 */
export const projectTextureMeanCache = (): TextureMeanCache => diskTextureMeanCache(projectFolder, editorImportCache());
