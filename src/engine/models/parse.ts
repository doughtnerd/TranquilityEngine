// Reading model files (ADR 0044, 0088, 0090, 0394): a game build's baked copy when it matches the import settings, else
// the file through three.js's loaders (OBJ with its MTL libraries, FBX, glTF in `gltf.ts`), baked (`bake.ts`) and its
// animation finished (`animation.ts`). three.js loads with the first file parsed (ADR 0082).
import type { LoadingManager, Object3D } from "three";
import { Assets, fetchAssetBytes, normalizeAssetPath } from "../scene/Assets";
import { LIGHTMAP_UV_SUFFIX, splitSpriteRef, type ImportSettings } from "../scene/importSettings";
import { DISTANCE_FIELD_SUFFIX } from "../scene/distanceField/types";
import type { ModelData } from "../scene/models";
import { fileName, folderOf, resolveRelative } from "../core/projectPath";
import { finishAnimation } from "./animation";
import { cachedLods, lodHost, memoryLodCache, type LodHost } from "./lod/cache";
import { lodSourceOf, meshWithLods } from "./lod/meshLods";
import { cachedLightmapUvs, lightmapUvCacheKey, lightmapUvHost, memoryLightmapUvCache, type LightmapUvHost } from "./lightmapUv/cache";
import type { LightmapUvResult } from "./lightmapUv/layout";
import { lightmapUvSourceOf, meshWithLightmapUvs } from "./lightmapUv/meshUvs";
import { decodeStoredLightmapUvs, encodeStoredLightmapUvs, type StoredLightmapUv } from "./lightmapUv/stored";
import { bakeMeshes } from "./bake";
import { withImpostor } from "./impostor";
import { BAKED_SUFFIX, decodeBakedModel, encodeBakedModel, storedColourImages } from "./bakedModel";
import { CLUSTERS_SUFFIX } from "./clusters/clusterFile";
import { httpByteSource, memoryByteSource, openClusterFile, type ByteSource } from "./clusters/pageSource";
import { clusterHost, memoryClusterCache, withClusters, type ClusterHost } from "./meshClusters";
import { BUILD_MESH_FIELDS, distanceFieldHost, memoryDistanceFieldCache, type DistanceFieldHost } from "./distanceField/cache";
import { fieldIneligibility, withDistanceFields, type FieldStore } from "./distanceField/meshFields";
import { setImageSource } from "./imageSources";
import { texturePaths } from "./surfaces";
import { lib, loadThree, warnOnce } from "./three";
import { isTextureMapStatement, materialLibraryFiles, readTextureMap, wavefrontStatements } from "./wavefront";

/** A 1×1 white PNG: what a texture the model names but the project lacks draws as. */
const WHITE_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

/** A file's bytes from its URL (`fetchAssetBytes`: fetched, or read from disk for the server's `file:` URLs), as the loaders' ArrayBuffer. */
async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const bytes = await fetchAssetBytes(url);
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

/**
 * Where a baked model's cluster file is read from (ADR 0781 §6): an HTTP(S) or relative URL by `Range` (an exported
 * game's server); a `file:`, `blob:` or `data:` URL, which has no ranges, read whole once and served from memory.
 */
async function clusterByteSource(url: string): Promise<ByteSource> {
  if (/^(file|blob|data):/i.test(url)) return memoryByteSource(new Uint8Array(await fetchBytes(url)));
  return httpByteSource(url);
}

/**
 * A texture a model names, found among the project's assets: beside the model, by name, or in a `textures/` folder
 * there. Its URL and project path; a `data:` or `blob:` URL (or a project URL) as it is, without a path; null (with a
 * warning) when the project lacks it.
 */
function findTexture(modelPath: string, url: string): { url: string; path: string | null } | null {
  if (/^(data|blob):/.test(url) || (/^[a-z]+:\/\//i.test(url) && Assets.has(url))) return { url, path: null };
  const name = url.replace(/\\/g, "/");
  const dir = folderOf(modelPath);
  const folder = dir ? `${dir}/` : "";
  const base = fileName(name);
  for (const candidate of [resolveRelative(modelPath, name), folder + base, `${folder}textures/${base}`, base]) {
    if (candidate && Assets.has(candidate)) return { url: Assets.url(candidate), path: candidate };
  }
  warnOnce(`${modelPath} uses the texture "${url}", which isn't in the project; it draws white.`);
  return null;
}

/** A texture's URL for the loaders (white when missing), its project path noted for the decoded image (`surfaces.ts`). */
function textureUrl(modelPath: string, url: string): string {
  const found = findTexture(modelPath, url);
  if (!found) return WHITE_PIXEL;
  if (found.path) texturePaths.set(found.url, found.path);
  return found.url;
}

/** A loading manager that also says when the textures it started have loaded (or failed). */
type ModelLoadingManager = LoadingManager & { settled(): Promise<void> };

/** A loading manager that finds a model's textures in the project, and (headless) leaves them blank. */
function manager(modelPath: string): ModelLoadingManager {
  const { LoadingManager } = lib();
  const m = new LoadingManager() as ModelLoadingManager;
  m.setURLModifier((url) => textureUrl(modelPath, url));
  if (typeof document === "undefined") {
    // Headless: no image is decoded, but the texture keeps its URL and project path (a baked model refers to it, ADR 0090).
    const load = (url: string) => {
      const t = new (lib().Texture)();
      const found = findTexture(modelPath, url);
      setImageSource(t, found && { src: found.url, mimeType: null, ...(found.path ? { path: found.path } : {}) });
      return t;
    };
    const blank = { path: "", setPath() { return blank; }, setCrossOrigin() { return blank; }, load };
    // Every texture, whatever its extension (`.exr`, `.avif`, none…): three's image loader needs a DOM.
    m.addHandler(/(?:)/, blank as never);
  }
  // The loaders hand textures back at once and fill their images in later. The renderer-neutral
  // surfaces (`neutralMesh`) are a snapshot of them, so a model waits for its textures before it's
  // baked; otherwise every texture is missing from the snapshot and the Babylon backend draws white.
  let pending = 0;
  let waiters: (() => void)[] = [];
  const start = m.itemStart, end = m.itemEnd;
  m.itemStart = (url) => {
    pending++;
    start(url);
  };
  m.itemEnd = (url) => {
    end(url);
    if (--pending > 0) return;
    const done = waiters;
    waiters = [];
    for (const w of done) w();
  };
  m.settled = () => (pending > 0 ? new Promise<void>((resolve) => waiters.push(resolve)) : Promise.resolve());
  return m;
}

/**
 * An `.mtl` as three.js's MTLLoader reads it right. Its map reader takes the rest of the line after `-bm`, `-mm`, and
 * a three-number `-s`/`-o` as the file name, so every other option (`-clamp on`, `-imfchan r`…) and a shorter `-s`/`-o`
 * ended up in the name. Each map statement is rewritten as the specifications read it (`wavefront.ts`, ADR 0394): the
 * options three.js uses, padded to their full arguments with the specification's defaults, then the one file name.
 * Continued lines are joined; everything else is kept as written.
 */
function forMtlLoader(text: string): string {
  const lines: string[] = [];
  for (const s of wavefrontStatements(text)) {
    const keyword = s.keyword.text.toLowerCase();
    const last = s.args.at(-1) ?? s.keyword;
    const written = text.slice(s.keyword.start, last.end);
    if (!isTextureMapStatement(keyword)) {
      lines.push(written.includes("\n") ? [s.keyword, ...s.args].map((t) => t.text).join(" ") : written);
      continue;
    }
    const map = readTextureMap(s.args);
    if (!map.file) continue;
    if (map.extra.length) warnOnce(`A material library's "${written}" names one file, "${map.file.text}"; the rest of the line isn't part of it (Wavefront file names have no spaces).`);
    const out = [keyword];
    for (const o of map.options) {
      const a = o.args.map((t) => t.text);
      if (o.name === "-bm" && (keyword === "bump" || keyword === "map_bump" || keyword === "norm")) out.push("-bm", a[0]!);
      else if (o.name === "-mm" && keyword === "disp") out.push("-mm", a[0]!, a[1] ?? "1");
      else if (o.name === "-s") out.push("-s", a[0]!, a[1] ?? "1", a[2] ?? "1");
      else if (o.name === "-o") out.push("-o", a[0]!, a[1] ?? "0", a[2] ?? "0");
    }
    out.push(map.file.text);
    lines.push(out.join(" "));
  }
  return lines.join("\n");
}

/** Space between the centres of a material library's swatch spheres (each one unit across). */
const SWATCH_SPACING = 1.25;

/**
 * A material library (`.mtl`) as a model to look at: one unit sphere per material, named after it and drawing it
 * (textures found as an .obj's are), in rows of a square grid. It's what the library's preview shows; an .obj
 * that uses the library still loads it itself.
 */
async function materialLibraryRoot(text: string, loading: LoadingManager): Promise<Object3D> {
  const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
  const creator = new MTLLoader(loading).parse(forMtlLoader(text), "");
  creator.preload();
  const names = Object.keys(creator.materialsInfo);
  const root = new (lib().Group)();
  const sphere = new (lib().SphereGeometry)(0.5, 48, 24);
  const columns = Math.max(1, Math.ceil(Math.sqrt(names.length)));
  names.forEach((name, i) => {
    const mesh = new (lib().Mesh)(sphere, creator.create(name));
    mesh.name = name;
    mesh.position.set((i % columns) * SWATCH_SPACING, -Math.floor(i / columns) * SWATCH_SPACING, 0);
    root.add(mesh);
  });
  return root;
}

/**
 * A model file's data: its baked copy when `useBaked` and one matches `settings`, else the file itself, baked with them,
 * with lightmap UVs (through `lightmapUvs`) and then LOD levels (through `lods`) generated as its settings ask.
 */
export async function parseModel(path: string, url: string, settings: ImportSettings, useBaked = true, lods: LodHost | null = lodHost(), lightmapUvs: LightmapUvHost | null = lightmapUvHost(), generateUvs = false, clusters: ClusterHost | null = clusterHost(), fields: DistanceFieldHost | null = distanceFieldHost()): Promise<ModelData> {
  // A game build's baked copy (ADR 0090), when it was baked with these import settings, and its cluster file (ADR 0781 §2).
  if (useBaked && Assets.has(path + BAKED_SUFFIX)) {
    try {
      const bakedBytes = await fetchBytes(Assets.url(path + BAKED_SUFFIX));
      const clusterPath = path + CLUSTERS_SUFFIX;
      // ADR 0781 §6: opened by range (header, JSON, resident section); streaming reads its pages as it wants them.
      const clusterFile = settings.clusters && Assets.has(clusterPath) ? await openClusterFile(await clusterByteSource(Assets.url(clusterPath))).catch(() => null) : null;
      const baked = decodeBakedModel(bakedBytes, settings, (p) => Assets.url(p), { clusters: clusterFile, warn: (m) => warnOnce(`${path}: ${m}`) });
      // ADR 0784 §1: a baked file from before mesh fields (version 7) reads them from the model's `.sdf`.
      if (baked) return withImpostor(path, await withDistanceFields(baked, settings.distanceField, null, fieldStore(path)), settings, warnOnce);
      warnOnce(`${path}${BAKED_SUFFIX} was baked with other import settings; loading ${path} instead.`);
    } catch (err) {
      warnOnce(`Couldn't read ${path}${BAKED_SUFFIX} (${(err as Error).message}); loading ${path} instead.`);
    }
  }
  await loadThree();
  const bytes = await fetchBytes(url);
  if (/\.(gltf|glb)$/i.test(path)) {
    const { parseGltf, projectFiles } = await import("./gltf");
    const gltf = await parseGltf(bytes, projectFiles(path, fetchBytes, warnOnce)).catch((err: unknown) => {
      throw new Error(`${path}: ${(err as Error)?.message ?? err}`);
    });
    if (gltf.ignored.length) warnOnce(`${path}: not imported yet: ${gltf.ignored.join(", ")}.`);
    const data = bakeMeshes(gltf.root, settings, { flipV: true, gltf: gltf.animation, warn: (m) => warnOnce(`${path}: ${m}`) });
    if (!data.meshes.length) warnOnce(`${path} has no meshes.`);
    return generated(path, await finishAnimation(path, data, settings), settings, lods, lightmapUvs, generateUvs, clusters, fields);
  }
  const loading = manager(path);
  let root: Object3D;
  if (/\.fbx$/i.test(path)) {
    const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
    root = new FBXLoader(loading).parse(bytes, "");
  } else if (/\.mtl$/i.test(path)) {
    root = await materialLibraryRoot(new TextDecoder().decode(bytes), loading);
  } else {
    const text = new TextDecoder().decode(bytes);
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    const loader = new OBJLoader(loading);
    // Every file of every `mtllib` statement is a library, the first named searched first (ADR 0394).
    const libraries: string[] = [];
    for (const lib of materialLibraryFiles(text)) {
      const mtl = resolveRelative(path, lib.text);
      if (mtl && Assets.has(mtl)) libraries.push(forMtlLoader(new TextDecoder().decode(await fetchBytes(Assets.url(mtl)))));
      else warnOnce(`${path} uses the material library "${lib.text}", which isn't in the project; the materials only it defines draw with the default material.`);
    }
    if (libraries.length) {
      const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
      // MTLLoader keeps the last definition of a name, so the libraries go in last first.
      const creator = new MTLLoader(loading).parse(libraries.reverse().join("\n"), "");
      creator.preload();
      loader.setMaterials(creator);
    }
    root = loader.parse(text);
  }
  await loading.settled();
  const data = bakeMeshes(root, settings, { warn: (m) => warnOnce(`${path}: ${m}`) });
  if (!data.meshes.length) warnOnce(`${path} has no meshes.`);
  return generated(path, await finishAnimation(path, data, settings), settings, lods, lightmapUvs, generateUvs, clusters, fields);
}

/**
 * `data` with what the import generates: lightmap UVs first, so every LOD level shares LOD0's (ADR 0690 §2); cluster
 * meshes from LOD0 after the levels (ADR 0781 §1).
 */
async function generated(path: string, data: ModelData, settings: ImportSettings, lods: LodHost | null, lightmapUvs: LightmapUvHost | null, generateUvs: boolean, clusters: ClusterHost | null, fields: DistanceFieldHost | null): Promise<ModelData> {
  const withLevels = await withLods(path, await withLightmapUvs(path, data, settings, lightmapUvs, generateUvs), settings, lods);
  // ADR 0784 §1: from LOD0, as the export's bake and a game key them. A load that has neither the levels its sidecar
  // asks for nor a host to build fields (a headless world, a game run from its project's files) holds other vertices than
  // the stored fields were built from: it leaves the file unread, and `withLods` has said that the levels are missing.
  const withFields = settings.lod && !lods && !fields ? withLevels : await withDistanceFields(withLevels, settings.distanceField, fields, fieldStore(path));
  const withClusterMeshes = await withClusters(path, withFields, settings.clusters, clusters, warnOnce);
  return withImpostor(path, withClusterMeshes, settings, warnOnce); // ADR 0770: after the mesh levels, the last level
}

/**
 * `data` with each mesh's lightmap UVs (ADR 0690 §2, ADR 0695 as amended) under `auto`: its own `uvs2` kept when it can
 * hold a lightmap, else a generated layout. What the import decided is read from `<model>.lightmapuv` beside the model
 * (an entry per mesh, by its cache key). Only lightmapped models get one: a mesh without a current entry goes to `host`
 * (the editor's import worker, or the export's inline xatlas) when `generateUvs` asks (`storeModelLightmapUvs`, for a
 * model a lightmapped renderer uses) or the model already has a stored file (it was lightmapped, and its model changed);
 * the host's `store` (the editor's) then writes the file again. Any other model loads as it is, with no file. Without a
 * host (a game) a mesh without a current entry keeps its own `uvs2`, so it can't be lightmapped, and a stale file says so
 * once. Skinned and morphed meshes are skipped. `keep` and `off` leave the meshes as they are and have the host remove a
 * stored file. A mesh whose generation fails keeps its own data, with a warning.
 */
async function withLightmapUvs(path: string, data: ModelData, settings: ImportSettings, host: LightmapUvHost | null, generateUvs: boolean): Promise<ModelData> {
  const storedPath = path + LIGHTMAP_UV_SUFFIX;
  const hasStored = Assets.has(storedPath);
  if (settings.lightmapUVs !== "auto") {
    if (hasStored) await host?.store?.(storedPath, null);
    return data;
  }
  let stored: Map<string, LightmapUvResult> | null = null;
  if (hasStored) {
    stored = await fetchBytes(Assets.url(storedPath)).then((b) => decodeStoredLightmapUvs(new Uint8Array(b)), () => null);
    if (!stored) warnOnce(`${storedPath} can't be read as stored lightmap UVs; ${host ? "they're generated again" : "the model's meshes keep their own second UV set"}.`);
  }
  // A stored file marks the model as lightmapped, so its stale entries are generated again; otherwise only when asked.
  const mayGenerate = host !== null && (generateUvs || stored !== null);
  if (!stored && !mayGenerate) return data;
  const entries: (StoredLightmapUv | null)[] = new Array(data.meshes.length).fill(null);
  const stale: string[] = [];
  let generated = false;
  const meshes = await Promise.all(
    data.meshes.map(async (mesh, i) => {
      // Skinned and morphed meshes deform, so they never bake (their renderer has no `contributeGI`).
      if (mesh.data.indices.length < 3 || mesh.skin || mesh.morphTargets?.length) return mesh;
      const source = lightmapUvSourceOf(mesh);
      const key = lightmapUvCacheKey(source, "auto");
      let result = stored?.get(key);
      if (!result) {
        if (!mayGenerate || !host) {
          stale.push(mesh.name);
          return mesh;
        }
        try {
          result = await cachedLightmapUvs(host, source, key);
          generated = true;
        } catch (err) {
          warnOnce(`${path}: couldn't generate lightmap UVs for ${mesh.name} (${(err as Error)?.message ?? err}); it keeps its own.`);
          return mesh;
        }
      }
      entries[i] = { key, result };
      if (result.kind === "inUse") warnOnce(`${path}: ${mesh.name}'s second UV set overlaps or lacks padding, but its textures read it, so it isn't replaced; it can't be lightmapped.`);
      return result.kind === "generated" ? meshWithLightmapUvs(mesh, result) : mesh;
    }),
  );
  if (stale.length) warnOnce(`${storedPath} is out of date for ${stale.join(", ")} (the model or its import settings changed since the editor stored its lightmap UVs): ${stale.length === 1 ? "that mesh keeps its" : "those meshes keep their"} own second UV set and can't be lightmapped. Open the project in the editor to store them again.`);
  const kept = entries.filter((e): e is StoredLightmapUv => e !== null);
  if (host?.store && (generated || !stored || stored.size !== kept.length)) await host.store(storedPath, kept.length ? await encodeStoredLightmapUvs(kept) : null);
  return { ...data, meshes };
}

/**
 * `data` with each mesh's LOD levels (ADR 0542 §1) when its sidecar asks for them (`lod`), generated through `host`
 * (cached). Without a host (a game: levels come only from its baked file) the model loads without levels and says so
 * once. A mesh whose generation fails keeps its own data, with a warning.
 */
async function withLods(path: string, data: ModelData, settings: ImportSettings, host: LodHost | null): Promise<ModelData> {
  const lod = settings.lod;
  if (!lod) return data;
  if (!host) {
    warnOnce(`${path} asks for LOD levels, which only the editor generates and game builds bake; it loads without them.`);
    return data;
  }
  const meshes = await Promise.all(
    data.meshes.map(async (mesh) => {
      if (mesh.data.indices.length < 3) return mesh;
      try {
        return meshWithLods(mesh, await cachedLods(host, lodSourceOf(mesh), lod, settings.occluder), lod.pixelError);
      } catch (err) {
        warnOnce(`${path}: couldn't generate LOD levels for ${mesh.name} (${(err as Error)?.message ?? err}); it draws at full detail.`);
        return mesh;
      }
    }),
  );
  return { ...data, meshes };
}

/**
 * The bake's own lightmap UV host when the editor installed none (the export CLI), cached for the session. A model's
 * stored `.lightmapuv` is read first (`withLightmapUvs`) and marks it as lightmapped, so this generates, loading xatlas,
 * only for a lightmapped model whose stored entries are stale, and says so once per model (ADR 0695 as amended); a model
 * without a stored file isn't lightmapped and gets none.
 */
const inlineLightmapCache = memoryLightmapUvCache();
function bakeLightmapUvHost(path: string): LightmapUvHost {
  const installed = lightmapUvHost();
  if (installed) return installed;
  return {
    cache: inlineLightmapCache,
    generate: async (source) => {
      warnOnce(`${path}: its stored lightmap UVs are out of date, so the build generates them again. Open the project in the editor (or bake its lighting) to store them.`);
      return (await import("./lightmapUv/generate")).lightmapUvsFor(source);
    },
  };
}

/** Where a model's stored mesh fields are read (`<model>.sdf`, ADR 0784 §1). */
function fieldStore(path: string): FieldStore {
  const stored = path + DISTANCE_FIELD_SUFFIX;
  return { path: stored, exists: Assets.has(stored), read: async () => new Uint8Array(await fetchBytes(Assets.url(stored))), warn: warnOnce };
}

/**
 * The bake's own mesh field host when the editor installed none (the export CLI): built inline, cached for the session.
 * The model's stored `.sdf` is read first, so this builds only meshes whose stored entry is missing or stale, and says
 * so once per model: the editor stores them on import, and an export that builds them takes seconds a mesh.
 */
const inlineFieldCache = memoryDistanceFieldCache();
function bakeDistanceFieldHost(path: string): DistanceFieldHost {
  const installed = distanceFieldHost();
  if (installed) return installed;
  return {
    cache: inlineFieldCache,
    generate: async (source, setting) => {
      warnOnce(`${path}: its stored distance fields are missing or out of date, so the build makes them again. Open the project in the editor to store them.`);
      return (await import("./distanceField/build")).buildMeshField(source, setting);
    },
  };
}

/** The bake's own LOD host when the editor installed none (the export CLI): generation inline, cached for the session. */
let inlineLodHost: LodHost | null = null;
async function bakeLodHost(): Promise<LodHost> {
  const installed = lodHost();
  if (installed) return installed;
  if (!inlineLodHost) {
    const { generateLods } = await import("./lod/generate");
    inlineLodHost = { generate: generateLods, cache: memoryLodCache() };
  }
  return inlineLodHost;
}

/** The bake's own cluster host when the editor installed none (the export CLI): built inline, cached for the session. */
let inlineClusterHost: ClusterHost | null = null;
async function bakeClusterHost(): Promise<ClusterHost> {
  const installed = clusterHost();
  if (installed) return installed;
  if (!inlineClusterHost) {
    const { buildClusterMesh } = await import("./clusters/index");
    inlineClusterHost = { generate: buildClusterMesh, cache: memoryClusterCache() };
  }
  return inlineClusterHost;
}

/**
 * @internal A model file baked for a game build (ADR 0090): loaded from the file itself (never an
 * earlier baked copy) with its import settings, then encoded. `dropped` lists textures that
 * couldn't be kept (neither a project file nor stored in the model). Its lightmap UVs (ADR 0690 §2: read from the
 * model's stored `.lightmapuv`, ADR 0695, generated again only where a stored file is stale), LOD levels (ADR 0542) and
 * cluster meshes (ADR 0781 §2: `clusters`, the bytes of `<model>.mycoclusters`, null when none was built) and mesh
 * distance fields (ADR 0784 §1: read from the model's `.sdf`, built only where it is stale; stored in the baked file) are generated
 * here when its sidecar asks for them, so the game only reads them. `carriesFields`: the game will never read the
 * model's `.sdf` (every mesh that takes a field has it in the baked file, or the setting is off).
 *
 * ADR 0821 gap 15: `mean` gives an image file's mean colour (linear red, green, blue and alpha; null when it has none).
 * With it the baked file keeps the mean of each image it stores that a surface takes its colour or emission from, so
 * the game's GI needn't decode those again. `colourTextures` lists the project files its surfaces take them from, by
 * path, for the build's own table of means.
 */
export async function bakeModelFile(ref: string, mean?: (bytes: Uint8Array) => Promise<ArrayLike<number> | null>): Promise<{ bytes: Uint8Array; dropped: string[]; clusters: Uint8Array | null; carriesFields: boolean; colourTextures: string[] }> {
  const path = splitSpriteRef(normalizeAssetPath(ref)).path;
  const settings = Assets.importSettings(path);
  const data = await parseModel(path, Assets.url(path), settings, false, settings.lod ? await bakeLodHost() : null, settings.lightmapUVs === "auto" ? bakeLightmapUvHost(path) : null, false, settings.clusters ? await bakeClusterHost() : null, settings.distanceField === "off" || !(BUILD_MESH_FIELDS || distanceFieldHost()) ? null : bakeDistanceFieldHost(path));
  try {
    // ADR 0784 §1: a game reads the model's `.sdf` only for a mesh the baked file has no field for; with none such, the
    // export can leave it out.
    const carriesFields = settings.distanceField === "off" || data.meshes.every((m) => m.distanceField || fieldIneligibility(m) !== null);
    const colour = await storedColourImages(data, mean ?? null);
    return { ...encodeBakedModel(data, settings, { clusterFile: fileName(path) + CLUSTERS_SUFFIX, imageMeans: colour.means }), carriesFields, colourTextures: colour.paths };
  } finally {
    disposeModel(data);
  }
}

/**
 * @internal `ModelImporter.storeLightmapUvs` (ADR 0695 as amended): the model file at `path` loaded on its own with
 * lightmap UV generation asked for, through the installed host, whose `store` writes `<model>.lightmapuv` when an entry
 * was missing or stale. True when it stored a file; false when nothing can store (no host, or one without `store`).
 */
export async function storeModelLightmapUvs(path: string, url: string, settings: ImportSettings): Promise<boolean> {
  const host = lightmapUvHost();
  if (!host?.store) return false;
  let stored = false;
  const storing: LightmapUvHost = { ...host, store: async (p, bytes) => ((stored = true), host.store!(p, bytes)) };
  disposeModel(await parseModel(path, url, settings, false, null, storing, true, null, null));
  return stored;
}

/** Frees the three.js geometry and materials of a model this pipeline loaded. */
export function disposeModel(data: ModelData): void {
  for (const mesh of data.meshes) {
    mesh.geometry?.dispose();
    for (const m of mesh.materials ?? []) m.dispose();
  }
}
