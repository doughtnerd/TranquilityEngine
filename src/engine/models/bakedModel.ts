/**
 * Baked models (ADR 0090): a model's meshes as the engine uses them, already baked into model space
 * with its import settings, in one binary file the exporter writes beside the model in game builds
 * (`models/robot.fbx` → `models/robot.fbx.mycomesh`). Loading one needs no model loader, no parsing
 * and no three.js: typed arrays are views of the file's bytes. Internal: nothing here is public API.
 *
 * Layout (little-endian): the magic `MYCOMESH`, a u32 version (8), a u32 JSON length, the JSON
 * (UTF-8, padded with spaces to 4 bytes), then the binary data every offset in the JSON points into
 * (each 4-byte aligned).
 *
 * ```jsonc
 * {
 *   "settings": { "scale": 1, "upAxis": "y", "normals": "import", "facing": "forward", "lod": {…} | null, "occluder": "auto", "lightmapUVs": "auto" },  // what it was baked with
 *   "meshes": [{ "name": "Body", "path": ["Robot"], "positions": [offset, count], "normals": …,
 *                "uvs": …, "uvs2": …, "colors": …, "indices": [offset, count], "groups": […], "surfaces": [0, 1],
 *                "pose": { … }, "variantSurfaces": { "Red": [2, 1] } }],          // pose, variants: ADR 0118
 *   "surfaces": [{ …SurfaceInfo, textures as { "path": "textures/a.png" } or { "image": 0 } }],
 *   "nodes": [{ …ModelNode }], "variants": ["Red", "Blue"],                     // ADR 0118
 *   "images": [{ "offset": 0, "length": 1234, "mimeType": "image/png", "mean": [0.2, 0.1, 0.05, 1] }],  // mean: ADR 0821 gap 15
 *   // ADR 0371: per mesh "skin": { "influences", "joints": [offset, count] (u16), "weights", "inverseBinds"? },
 *   // "morphTargets": [{ "name", "positions", "normals", "tangents" }], "tangents", "hidden"; and the model's
 *   "animation": { "skeleton": { "bones": […], "inverseBinds": [offset, count], "roles", "profile" },
 *                  "takes": [{ "name", "duration", "tracks": [0371 tracks] }], "clips": [{ "name", "take", "source": myco.anim-source@1, "settings" }],
 *                  "boneMap": {…}, "boneMapSource": "guessed" }
 *   // ADR 0542: per mesh with generated levels (LOD0 is its "indices", its vertices welded and reordered)
 *   // "lods": [{ "indices": [offset, count], "groups": […], "error": 0.006, "drawError": 0.002, "triangles": 512 }],
 *   // "occluder": { "indices", "error", "triangleErrors": [offset, count] (f32), "neighbors": [offset, count] (u32) },
 *   //   (ADR 0543 §3: hole-trimmed; a stand-in without its per-triangle arrays loads as none)
 *   // "bounds": [minX, minY, minZ, maxX, maxY, maxZ], "pixelError": 1
 *   // ADR 0781 §2: the model's cluster meshes, in a file of their own beside this one (absent: none was built)
 *   "clusters": { "file": "robot.fbx.mycoclusters", "hash": "…", "bytes": 123456, "residentHash": "…" }
 *   // ADR 0784 §1: per mesh with a distance field, its two levels one byte a voxel (`models/distanceField/format.ts`)
 *   // "distanceField": { "key", "dims", "mipDims", "min", "voxel", "flags", "triangles", "voxels": [offset, count], "mip": … }
 * }
 * ```
 *
 * Version 6 (ADR 0690 §2) keeps version 5's layout: its `uvs2` went through the `lightmapUVs` setting (kept, generated
 * by xatlas with every stream remapped, or left as it was), and its settings name that setting. A version 5 file still
 * loads as it is, whatever the setting: its `uvs2` is the model's own (the lightmap bake asks for such a model to be
 * re-imported). A file of any other version (older or newer) is refused, and the model loads from its file instead.
 *
 * Version 7 (ADR 0781 §2) keeps version 6's layout and adds the `clusters` setting and the `clusters` entry naming the
 * model's `.mycoclusters` file, with its hash and byte length (the hash is `hashArrays` over the whole file, so a file
 * from another export is caught). A version 6 file still loads as it is when the model asks for no clusters; one whose
 * model asks for them was baked without them, so it is refused like any file baked with other settings and the model
 * loads from its file (a stored bake is rebuilt by the next export, which always bakes afresh). A missing or mismatched
 * cluster file is not fatal: the model draws its classic levels, with a warning. A game opens the cluster file by range
 * (ADR 0781 §6: header, JSON and resident section, then pages as streaming wants them), so it can't hash the whole file:
 * `residentHash` (`hashArrays` over the resident section, which holds every table, the page table included) and the
 * length the file's JSON gives check it instead. An entry without `residentHash` (an older bake) can't be checked by
 * range and is refused the same way, with a warning; the next export writes it.
 *
 * Version 8 (ADR 0784 §1) keeps version 7's layout and adds the `distanceField` setting and each mesh's field, stored as
 * it is (not meshoptimizer-coded as in `.sdf`: the file's arrays are views, and a build is served compressed). A version
 * 7 file still loads as it is, whatever the setting: its meshes' fields are read from the model's `.sdf`, when the game
 * has one. A version 8 file baked with another setting is refused like any file baked with other settings.
 *
 * An image's `mean` (ADR 0821 gap 15; no new version: a file without it loads as before, and a reader that doesn't know
 * it ignores it) is the mean colour of a stored image a surface takes its colour or emission from: linear red, green,
 * blue and alpha, as dynamic GI's material colours average a texture (`render/gi/textureMeans.ts`). The export works it
 * out, so a game doesn't decode the image a second time for it. It sits beside the bytes it describes, in one file
 * written whole, so it can't be of another image.
 */
import type { ImportSettings } from "../scene/importSettings";
import { LAYER_MAP_KEYS, type MeshData, type ModelData, type ModelMesh, type ModelNode, type NodePose, type SurfaceInfo, type TextureInfo } from "../scene/models";
import type { ModelAnimation } from "./types";
import { modelAnimationToJson, type ImportedClip } from "../animation/import/clips";
import type { ImportedBone, MeshSkin, MorphTargetData } from "../animation/import/skeleton";
import { animSourceToJson, parseAnimSource } from "../animation/animSource";
import { parseTracks, trackToJson } from "../animation/tracks";
import { LenientReader } from "../animation/shared";
import { attachLods } from "./lod/meshLods";
import type { Bounds6 } from "../scene/lod/types";
import { decodeClusterFile, encodeClusterFile, readClusterFileHeader, type ClusterFileMesh } from "./clusters/clusterFile";
import type { OpenedClusterFile } from "./clusters/pageSource";
import { hashArrays } from "./lod/streams";
import { meshWithClusters } from "./meshClusters";
import { meshWithField } from "./distanceField/meshFields";
import type { StoredMeshField } from "./distanceField/format";
import { DEFAULT_DISTANCE_FIELD } from "../scene/distanceField/types";

/** @internal The suffix of a baked model beside its model file. */
export const BAKED_SUFFIX = ".mycomesh";
const MAGIC = "MYCOMESH";
const VERSION = 8; // 8: per mesh `distanceField`, the `distanceField` setting (ADR 0784 §1); 7: the `clusters` setting and the `.mycoclusters` file it names (ADR 0781 §2); 2: node poses, lights and cameras, layer textures, variants (ADR 0118); 3: mirrored left-handed, `facing` (ADR 0164); 4: skins, morphs, tangents, skeleton, takes and clips, the `animation` settings (ADR 0371); 5: LOD levels, occluder stand-ins, bounds, the `lod` and `occluder` settings (ADR 0542); 6: lightmap UVs in `uvs2`, the `lightmapUVs` setting (ADR 0690 §2)
/** The older version still read: version 5, before lightmap UVs, loads with the model's own `uvs2`. */
const READS_BEFORE_LIGHTMAP_UVS = 5;
/** Version 6, before cluster meshes: read as it is, with no clusters (its settings have none). */
const READS_BEFORE_CLUSTERS = 6;
/** Version 7, before mesh distance fields: read as it is, its meshes' fields read from the model's `.sdf` (`parse.ts`). */
const READS_BEFORE_FIELDS = 7;

type BakeSettings = Pick<ImportSettings, "scale" | "upAxis" | "normals" | "facing"> & Partial<Pick<ImportSettings, "animation" | "lod" | "occluder" | "lightmapUVs" | "clusters" | "distanceField">>;
type Range = [offset: number, count: number];
type BakedTexture = { path: string; mimeType?: string | null; uvSet?: number } | { image: number; mimeType?: string | null; uvSet?: number };

interface BakedJson {
  settings: BakeSettings;
  meshes: {
    name: string;
    path: string[];
    positions: Range;
    normals?: Range;
    uvs?: Range;
    uvs2?: Range;
    colors?: Range;
    indices: Range;
    groups: MeshData["groups"];
    surfaces: number[];
    pose?: NodePose;
    variantSurfaces?: Record<string, number[]>;
    hidden?: true;
    skin?: { influences: 4 | 8; joints: Range; weights: Range; inverseBinds?: Range };
    morphTargets?: { name: string; positions?: Range; normals?: Range; tangents?: Range }[];
    tangents?: Range;
    lods?: { indices: Range; groups: MeshData["groups"]; error: number; drawError?: number; triangles: number }[];
    occluder?: { indices: Range; error: number; triangleErrors?: Range; neighbors?: Range };
    bounds?: Bounds6;
    pixelError?: number;
    distanceField?: { key: string; dims: [number, number, number]; mipDims: [number, number, number]; min: [number, number, number]; voxel: number; flags: number; triangles: number; voxels: Range; mip: Range };
  }[];
  surfaces: Record<string, unknown>[];
  images: { offset: number; length: number; mimeType: string | null; mean?: number[] }[];
  nodes?: ModelNode[];
  variants?: string[];
  animation?: {
    skeleton: { bones: ImportedBone[]; inverseBinds: Range; roles: (string | null)[]; profile: string | null } | null;
    takes: { name: string; duration: number; tracks: unknown[] }[];
    clips: { name: string; take: string; source: unknown; settings: ImportedClip["settings"] }[];
    boneMap: Record<string, string>;
    boneMapSource: ModelAnimation["boneMapSource"];
  };
  clusters?: { file: string; hash: string; bytes: number; residentHash?: string };
}

/** The animation settings a baked model was made with, as compared on load. */
const animationKey = (s: BakeSettings): string => JSON.stringify(modelAnimationToJson(s.animation) ?? null);

/** The LOD settings a baked model was made with, as compared on load (the occluder setting matters only with levels). */
const lodKey = (s: BakeSettings): string => JSON.stringify(s.lod ? [s.lod, s.occluder ?? "auto"] : null);

/** The cluster settings a baked model was made with, as compared on load (absent before version 7: none). */
const clustersKey = (s: BakeSettings): string => JSON.stringify(s.clusters ? [s.clusters.maxError, s.clusters.attributes, s.clusters.minTriangles] : null);

/** The distance-field setting a baked model was made with, as compared on load (absent before version 8: not compared). */
const fieldKey = (s: BakeSettings): string => JSON.stringify(s.distanceField === "off" ? "off" : [(s.distanceField ?? DEFAULT_DISTANCE_FIELD).resolution, (s.distanceField ?? DEFAULT_DISTANCE_FIELD).twoSided]);

/** @internal How `encodeBakedModel` names the cluster file it makes. */
export interface BakedModelOptions {
  /** The cluster file's name beside the baked model (`robot.fbx.mycoclusters`); without it no cluster file is made. */
  readonly clusterFile?: string;
  /** The means of the model's stored colour images (`storedColourImages`), which the file keeps with them (ADR 0821 gap 15). */
  readonly imageMeans?: ReadonlyMap<Uint8Array | string, readonly number[]>;
}

/** @internal How `decodeBakedModel` reads the cluster file the baked model names. */
export interface BakedModelReadOptions {
  /**
   * The `.mycoclusters` file: its bytes (its arrays read as views of them, no copies), the file opened by range
   * (`openClusterFile`: its pages stream from it), or null when there is none.
   */
  readonly clusters?: ArrayBuffer | OpenedClusterFile | null;
  /** Where a missing or mismatched cluster file is reported (the model then draws its classic levels). */
  readonly warn?: (message: string) => void;
}

const TEXTURE_KEYS = ["map", "emissiveMap", "normalMap", "metalRoughMap", "occlusionMap"] as const;

/**
 * @internal A loaded model as a baked model file. Textures are kept by project path, or with
 * their bytes when the model file holds them; one that's neither (an image decoded from somewhere
 * else) is left out and listed in `dropped`.
 */
export function encodeBakedModel(data: ModelData, settings: BakeSettings, options: BakedModelOptions = {}): { bytes: Uint8Array; dropped: string[]; clusters: Uint8Array | null } {
  const chunks: Uint8Array[] = [];
  let at = 0;
  const put = (bytes: Uint8Array): number => {
    const offset = at;
    chunks.push(bytes);
    at += bytes.byteLength;
    const pad = (4 - (at % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      at += pad;
    }
    return offset;
  };
  // An array stored once however often it's referenced (an occluder stand-in is its coarsest level's indices).
  const stored = new Map<ArrayBufferView, Range>();
  const array = (a: Float32Array | Uint32Array | Uint16Array | Uint8Array | null | undefined): Range | undefined => {
    if (!a) return undefined;
    let r = stored.get(a);
    if (!r) stored.set(a, (r = [put(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)), a.length]));
    return r;
  };
  const dropped: string[] = [];
  const images: BakedJson["images"] = [];
  const imageIndex = new Map<Uint8Array | string, number>();
  const surfaceIndex = new Map<SurfaceInfo, number>();
  const surfaces: BakedJson["surfaces"] = [];
  const texture = (t: TextureInfo | null | undefined, where: string): BakedTexture | null => {
    if (!t) return null;
    const extra = { ...(t.mimeType ? { mimeType: t.mimeType } : {}), ...(t.uvSet ? { uvSet: t.uvSet } : {}) };
    if (t.path) return { path: t.path, ...extra };
    const bytes = t.bytes ?? (t.src ? dataUriBytes(t.src) : null);
    if (bytes) {
      const key = t.bytes ?? t.src!;
      let i = imageIndex.get(key);
      if (i === undefined) {
        imageIndex.set(key, (i = images.length));
        const mean = options.imageMeans?.get(key);
        images.push({ offset: put(bytes), length: bytes.byteLength, mimeType: t.mimeType ?? null, ...(mean && { mean: [...mean] }) });
      }
      return { image: i, ...extra };
    }
    dropped.push(where);
    return null;
  };
  const surfaceOf = (s: SurfaceInfo): number => {
    let i = surfaceIndex.get(s);
    if (i !== undefined) return i;
    const out: Record<string, unknown> = { ...s };
    for (const key of TEXTURE_KEYS) if (key in s) out[key] = texture(s[key], `${s.name} ${key}`);
    if (s.layerMaps) {
      const maps: Record<string, BakedTexture | null> = {};
      for (const key of LAYER_MAP_KEYS) if (s.layerMaps[key]) maps[key] = texture(s.layerMaps[key], `${s.name} ${key} map`);
      out.layerMaps = maps;
    }
    surfaceIndex.set(s, (i = surfaces.length));
    surfaces.push(out);
    return i;
  };
  const meshes: BakedJson["meshes"] = data.meshes.map((m) => ({
    name: m.name,
    path: [...(m.path ?? [])],
    positions: array(m.data.positions)!,
    normals: array(m.data.normals),
    uvs: array(m.data.uvs),
    uvs2: array(m.data.uvs2),
    colors: array(m.data.colors),
    indices: array(m.data.indices)!,
    groups: m.data.groups.map((g) => ({ ...g })),
    surfaces: m.surfaces.map(surfaceOf),
    ...(m.pose ? { pose: m.pose } : {}),
    ...(m.variantSurfaces ? { variantSurfaces: Object.fromEntries(Object.entries(m.variantSurfaces).map(([k, list]) => [k, list.map(surfaceOf)])) } : {}),
    ...(m.hidden ? { hidden: true as const } : {}),
    ...(m.skin ? { skin: { influences: m.skin.influences, joints: array(Uint16Array.from(m.skin.joints))!, weights: array(Float32Array.from(m.skin.weights))!, ...(m.skin.inverseBinds ? { inverseBinds: array(m.skin.inverseBinds) } : {}) } } : {}),
    ...(m.morphTargets?.length ? { morphTargets: m.morphTargets.map((t) => ({ name: t.name, positions: array(t.positions), normals: array(t.normals), tangents: array(t.tangents) })) } : {}),
    ...(m.tangents ? { tangents: array(m.tangents) } : {}),
    ...(m.lods
      ? {
          lods: m.lods.levels.slice(1).map((l) => ({ indices: array(l.mesh.data.indices)!, groups: l.mesh.data.groups.map((g) => ({ ...g })), error: l.error, drawError: l.drawError, triangles: l.triangles })),
          ...(m.lods.occluder
            ? { occluder: { indices: array(m.lods.occluder.indices)!, error: m.lods.occluder.error, triangleErrors: array(m.lods.occluder.triangleErrors)!, neighbors: array(m.lods.occluder.neighbors)! } }
            : {}),
          bounds: m.lods.bounds,
          pixelError: m.lods.pixelError,
        }
      : {}),
    // ADR 0784 §1: the field's two levels as they are (one byte a voxel), read as views of the file.
    ...(m.distanceField && settings.distanceField !== "off" ? { distanceField: fieldJson(m.distanceField, array) } : {}),
  }));
  // ADR 0781 §2: every mesh's cluster mesh in one file beside this one, named with its hash.
  const clusterMeshes: ClusterFileMesh[] = [];
  data.meshes.forEach((m, mesh) => {
    const c = m.lods?.clusters;
    if (c) clusterMeshes.push({ mesh, key: c.key, data: c.mesh });
  });
  const clusters = settings.clusters && options.clusterFile && clusterMeshes.length ? encodeClusterFile({ settings: settings.clusters, meshes: clusterMeshes }) : null;
  const a = data.animation;
  const json: BakedJson = {
    settings: { scale: settings.scale, upAxis: settings.upAxis, normals: settings.normals, facing: settings.facing, ...(settings.animation ? { animation: settings.animation } : {}), lod: settings.lod ?? null, occluder: settings.occluder ?? "auto", lightmapUVs: settings.lightmapUVs ?? "auto", clusters: settings.clusters ?? null, distanceField: settings.distanceField ?? DEFAULT_DISTANCE_FIELD },
    meshes,
    surfaces,
    images,
    ...(data.nodes?.length ? { nodes: [...data.nodes] } : {}),
    ...(data.variants?.length ? { variants: [...data.variants] } : {}),
    ...(a
      ? {
          animation: {
            skeleton: a.skeleton ? { bones: [...a.skeleton.bones], inverseBinds: array(a.skeleton.inverseBinds)!, roles: [...a.skeleton.roles], profile: a.skeleton.profile } : null,
            takes: a.takes.map((t) => ({ name: t.name, duration: t.duration, tracks: t.tracks.map(trackToJson) })),
            clips: a.clips.map((c) => ({ name: c.name, take: c.take, source: animSourceToJson(c.source), settings: c.settings })),
            boneMap: { ...a.boneMap },
            boneMapSource: a.boneMapSource,
          },
        }
      : {}),
    ...(clusters ? { clusters: { file: options.clusterFile!, hash: hashArrays([clusters]), bytes: clusters.byteLength, residentHash: residentHashOf(clusters) } } : {}),
  };
  let text = new TextEncoder().encode(JSON.stringify(json));
  if (text.length % 4) {
    const padded = new Uint8Array(text.length + ((4 - (text.length % 4)) % 4)).fill(0x20);
    padded.set(text);
    text = padded;
  }
  const out = new Uint8Array(16 + text.length + at);
  out.set(new TextEncoder().encode(MAGIC), 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, VERSION, true);
  view.setUint32(12, text.length, true);
  out.set(text, 16);
  let p = 16 + text.length;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return { bytes: out, dropped, clusters };
}

/** A base64 `data:` URI's bytes, or null for any other URL. */
/** True for a stored mean: four finite numbers. */
const isMean = (m: unknown): m is number[] => Array.isArray(m) && m.length === 4 && m.every((v) => typeof v === "number" && Number.isFinite(v));

/**
 * @internal The images `data`'s surfaces take their colour or emission from (variants' surfaces included), as a game
 * build keeps them (ADR 0821 gap 15): `paths`, the project files among them, and `means`, the mean `mean` gives each
 * image the baked file stores itself, by the key `encodeBakedModel` stores it under (its `imageMeans`). A compressed
 * (KTX2) image has no mean; nor has one `mean` fails for or answers null for.
 */
export async function storedColourImages(data: ModelData, mean: ((bytes: Uint8Array) => Promise<ArrayLike<number> | null>) | null): Promise<{ paths: string[]; means: Map<Uint8Array | string, number[]> }> {
  const paths = new Set<string>();
  const means = new Map<Uint8Array | string, number[]>();
  const seen = new Set<Uint8Array | string>();
  const surfaces = data.meshes.flatMap((m) => [...m.surfaces, ...Object.values(m.variantSurfaces ?? {}).flat()]);
  for (const surface of new Set(surfaces)) {
    for (const t of [surface.map, surface.emissiveMap]) {
      if (!t || t.mimeType === "image/ktx2") continue;
      if (t.path) {
        paths.add(t.path);
        continue;
      }
      const key = t.bytes ?? t.src;
      if (!mean || !key || seen.has(key)) continue;
      seen.add(key);
      const bytes = t.bytes ?? dataUriBytes(t.src!);
      const m = bytes ? await mean(bytes).catch(() => null) : null;
      if (m && m.length >= 4) {
        const stored = [m[0]!, m[1]!, m[2]!, m[3]!];
        if (isMean(stored)) means.set(key, stored);
      }
    }
  }
  return { paths: [...paths].sort(), means };
}

function dataUriBytes(uri: string): Uint8Array | null {
  const m = /^data:[^,]*;base64,(.*)$/s.exec(uri);
  if (!m) return null;
  const text = atob(m[1]);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** True if `bytes` start like a baked model. */
function isBakedModel(bytes: ArrayBuffer): boolean {
  return bytes.byteLength >= 16 && new TextDecoder().decode(new Uint8Array(bytes, 0, 8)) === MAGIC;
}

/**
 * @internal A baked model file's meshes, or null when it was baked with other import settings than
 * `settings` (the caller loads the model file instead). `url` gives a texture's URL by project path.
 * Throws for a file that isn't a baked model of this version.
 */
export function decodeBakedModel(bytes: ArrayBuffer, settings: BakeSettings, url: (path: string) => string, options: BakedModelReadOptions = {}): ModelData | null {
  if (!isBakedModel(bytes)) throw new Error("not a baked model");
  const view = new DataView(bytes);
  const version = view.getUint32(8, true);
  if (version !== VERSION && version !== READS_BEFORE_FIELDS && version !== READS_BEFORE_CLUSTERS && version !== READS_BEFORE_LIGHTMAP_UVS) throw new Error(`baked model version ${version}; this engine reads ${READS_BEFORE_LIGHTMAP_UVS}, ${READS_BEFORE_CLUSTERS}, ${READS_BEFORE_FIELDS} and ${VERSION}`);
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 16, length))) as BakedJson;
  if (json.settings.scale !== settings.scale || json.settings.upAxis !== settings.upAxis || json.settings.normals !== settings.normals || json.settings.facing !== settings.facing || animationKey(json.settings) !== animationKey(settings) || lodKey(json.settings) !== lodKey(settings) || clustersKey(json.settings) !== clustersKey(settings)) return null;
  if (version !== READS_BEFORE_LIGHTMAP_UVS && (json.settings.lightmapUVs ?? "auto") !== (settings.lightmapUVs ?? "auto")) return null;
  if (version === VERSION && fieldKey(json.settings) !== fieldKey(settings)) return null;
  const base = 16 + length;
  const f32 = (r: Range | undefined) => (r ? new Float32Array(bytes, base + r[0], r[1]) : null);
  const u16 = (r: Range) => new Uint16Array(bytes, base + r[0], r[1]);
  const u32 = (r: Range) => new Uint32Array(bytes, base + r[0], r[1]);
  const u8 = (r: Range) => new Uint8Array(bytes, base + r[0], r[1]);
  const images = json.images.map((i) => new Uint8Array(bytes, base + i.offset, i.length));
  const texture = (t: BakedTexture | null | undefined): TextureInfo | null => {
    if (!t) return null;
    const extra = { mimeType: t.mimeType ?? null, ...(t.uvSet ? { uvSet: t.uvSet } : {}) };
    if ("path" in t) {
      let src: string | null = null;
      try {
        src = url(t.path);
      } catch {
        // a texture the build lacks draws white
      }
      return { image: null, src, path: t.path, ...extra };
    }
    const mean = json.images[t.image]?.mean;
    return { image: null, src: null, bytes: images[t.image], ...extra, ...(isMean(mean) && { mean }) };
  };
  const surfaces = json.surfaces.map((raw): SurfaceInfo => {
    const s = { ...raw } as Record<string, unknown>;
    for (const key of TEXTURE_KEYS) if (key in s) s[key] = texture(s[key] as BakedTexture | null);
    if (s.layerMaps) {
      const maps: Record<string, TextureInfo> = {};
      for (const [key, t] of Object.entries(s.layerMaps as Record<string, BakedTexture | null>)) {
        const info = texture(t);
        if (info) maps[key] = info;
      }
      s.layerMaps = maps;
    }
    return s as unknown as SurfaceInfo;
  });
  const meshes: ModelMesh[] = json.meshes.map((m): ModelMesh => {
    const data: MeshData = {
      positions: f32(m.positions)!,
      normals: f32(m.normals),
      uvs: f32(m.uvs),
      uvs2: f32(m.uvs2),
      colors: f32(m.colors),
      indices: u32(m.indices),
      groups: m.groups,
    };
    // No three.js geometry: everything reads `data`, so a baked game never loads three.js (ADR 0082, 0090).
    const mesh: ModelMesh = {
      name: m.name,
      path: m.path,
      materials: [],
      data,
      surfaces: m.surfaces.map((i) => surfaces[i]),
      ...(m.pose ? { pose: m.pose } : {}),
      ...(m.variantSurfaces ? { variantSurfaces: Object.fromEntries(Object.entries(m.variantSurfaces).map(([k, list]) => [k, list.map((i) => surfaces[i])])) } : {}),
      ...(m.hidden ? { hidden: true as const } : {}),
      ...(m.skin ? { skin: { influences: m.skin.influences, joints: u16(m.skin.joints), weights: f32(m.skin.weights)!, ...(m.skin.inverseBinds ? { inverseBinds: f32(m.skin.inverseBinds) } : {}) } satisfies MeshSkin } : {}),
      ...(m.morphTargets ? { morphTargets: m.morphTargets.map((t): MorphTargetData => ({ name: t.name, positions: f32(t.positions), normals: f32(t.normals), ...(t.tangents ? { tangents: f32(t.tangents) } : {}) })) } : {}),
      ...(m.tangents ? { tangents: f32(m.tangents) } : {}),
    };
    const f = m.distanceField;
    const field = f ? meshWithField(mesh, { key: f.key, field: { dims: f.dims, mipDims: f.mipDims, min: f.min, voxel: f.voxel, flags: f.flags, triangles: f.triangles, voxels: u8(f.voxels), mip: u8(f.mip) } }) : mesh;
    if (!m.lods || !m.bounds) return field;
    return attachLods(field, {
      levels: m.lods.map((l) => ({ indices: u32(l.indices), groups: l.groups, error: l.error, drawError: l.drawError ?? l.error /* baked before ADR 0745 */, triangles: l.triangles })),
      // A stand-in baked before trimming has no per-triangle arrays, and an untrimmed stand-in isn't conservative.
      occluder: m.occluder?.triangleErrors && m.occluder.neighbors ? { indices: u32(m.occluder.indices), error: m.occluder.error, triangleErrors: f32(m.occluder.triangleErrors)!, neighbors: u32(m.occluder.neighbors) } : null,
      bounds: m.bounds,
      pixelError: m.pixelError ?? 1,
    });
  });
  if (json.clusters) withBakedClusters(meshes, json.clusters, options);
  let animation: ModelAnimation | undefined;
  if (json.animation) {
    const a = json.animation;
    const problems: string[] = [];
    const r = new LenientReader(problems);
    animation = {
      skeleton: a.skeleton ? { bones: a.skeleton.bones, inverseBinds: f32(a.skeleton.inverseBinds)!, roles: a.skeleton.roles, profile: a.skeleton.profile } : null,
      takes: a.takes.map((t) => ({ name: t.name, duration: t.duration, tracks: parseTracks(r, t.tracks, "tracks", { duration: t.duration, bones: true }) })),
      clips: a.clips.map((c) => ({ name: c.name, take: c.take, source: parseAnimSource(c.source).value, settings: c.settings })),
      boneMap: a.boneMap,
      boneMapSource: a.boneMapSource,
    };
  }
  return { meshes, ...(json.nodes ? { nodes: json.nodes } : {}), ...(json.variants ? { variants: json.variants } : {}), ...(animation ? { animation } : {}) };
}

/** A mesh's field as the baked file's JSON, its two levels stored through `array`. */
function fieldJson(stored: StoredMeshField, array: (a: Uint8Array) => Range | undefined): NonNullable<BakedJson["meshes"][number]["distanceField"]> {
  const f = stored.field;
  return { key: stored.key, dims: [...f.dims], mipDims: [...f.mipDims], min: [...f.min], voxel: f.voxel, flags: f.flags, triangles: f.triangles, voxels: array(f.voxels)!, mip: array(f.mip)! };
}

/** `hashArrays` over a cluster file's resident section (what a file opened by range is checked by). */
function residentHashOf(file: Uint8Array): string {
  const [offset, length] = readClusterFileHeader(file.slice().buffer).json.resident;
  return hashArrays([file.subarray(offset, offset + length)]);
}

/**
 * `meshes` with the cluster meshes of the file `named` names (ADR 0781 §2): views of `options.clusters` read whole, or
 * the meshes of the file opened by range (their pages streamed from it, §6). A file that is missing, isn't the one baked
 * with this model (hash or length; by range, the resident section's hash), or can't be read leaves the meshes classic,
 * with a warning.
 */
function withBakedClusters(meshes: ModelMesh[], named: NonNullable<BakedJson["clusters"]>, options: BakedModelReadOptions): void {
  const warn = options.warn ?? (() => {});
  const file = options.clusters;
  if (!file) {
    warn(`its cluster file ${named.file} is missing; it draws its classic levels.`);
    return;
  }
  const opened = "content" in file ? file : null;
  if (opened && !named.residentHash) {
    warn(`${named.file} was baked before cluster files were read by range; export the game again. It draws its classic levels.`);
    return;
  }
  const same = opened ? opened.byteLength === named.bytes && hashArrays([opened.resident]) === named.residentHash : file.byteLength === named.bytes && hashArrays([new Uint8Array(file as ArrayBuffer)]) === named.hash;
  if (!same) {
    warn(`${named.file} wasn't baked with this model (another export's?); it draws its classic levels.`);
    return;
  }
  try {
    for (const { mesh, key, data } of opened ? opened.content.meshes : decodeClusterFile(file as ArrayBuffer).meshes) {
      const target = meshes[mesh];
      if (target) meshes[mesh] = meshWithClusters(target, { key, mesh: data });
    }
  } catch (err) {
    warn(`couldn't read ${named.file} (${(err as Error).message}); it draws its classic levels.`);
  }
}
