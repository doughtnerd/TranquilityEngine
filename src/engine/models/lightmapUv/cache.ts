/**
 * Where lightmap UV generation runs and how its results are kept (ADR 0690 §2), as LOD generation's are
 * (`lod/cache.ts`). Internal: not public API.
 *
 * The editor installs a host (`setLightmapUvHost`): a generator (the import worker, `lod/workerGenerator.ts`) and a
 * cache (`.myco/lightmap-uv/` on disk). Model loading generates only through an installed host, so a game, which installs
 * none and reads baked models, never loads xatlas. The export's bake passes its own inline host.
 *
 * The key hashes what the result depends on: positions, normals, the mesh's own `uvs2`, the triangles, whether textures
 * read `uvs2`, the setting, the reference measures and the xatlas build. The result is only a gather table and the new
 * layout (never the other streams), so two meshes with the same shape and different colours share an entry correctly.
 */
import { hashArrays } from "../lod/streams";
import { LIGHTMAP_UV_OPTIONS, type LightmapUvOptions, type LightmapUvResult, type LightmapUvSetting, type LightmapUvSource } from "./layout";
import { XATLAS_VERSION } from "./version";

/** Decides one mesh's layout (`lightmapUvsFor`, inline or through a worker). */
export type LightmapUvGenerator = (source: LightmapUvSource) => Promise<LightmapUvResult>;

/** Results by key. `get` resolves undefined for a miss. */
export interface LightmapUvCache {
  get(key: string): Promise<LightmapUvResult | undefined>;
  set(key: string, value: LightmapUvResult): Promise<void>;
}

/** Where generation runs, and its cache. */
export interface LightmapUvHost {
  readonly generate: LightmapUvGenerator;
  readonly cache: LightmapUvCache;
}

let installed: LightmapUvHost | null = null;

/** @internal Installs the host model loading generates lightmap UVs through (the editor); null removes it. */
export function setLightmapUvHost(host: LightmapUvHost | null): void {
  installed = host;
}

/** @internal The installed host, or null (a game). */
export const lightmapUvHost = (): LightmapUvHost | null => installed;

/** A cache in memory, for this session. */
export function memoryLightmapUvCache(): LightmapUvCache {
  const entries = new Map<string, LightmapUvResult>();
  return {
    get: async (key) => entries.get(key),
    set: async (key, value) => void entries.set(key, value),
  };
}

/** The cache key of `source` under `setting`. */
export function lightmapUvCacheKey(source: LightmapUvSource, setting: LightmapUvSetting, options: LightmapUvOptions = LIGHTMAP_UV_OPTIONS): string {
  const shape = JSON.stringify({ normals: source.normals?.length ?? 0, uvs2: source.uvs2?.length ?? 0, inUse: source.uvs2InUse, setting, options, xatlas: XATLAS_VERSION });
  const arrays: ArrayBufferView[] = [source.positions, source.indices, new TextEncoder().encode(shape)];
  if (source.normals) arrays.push(source.normals);
  if (source.uvs2) arrays.push(source.uvs2);
  return `${hashArrays(arrays)}:${source.positions.length / 3}:${source.indices.length}`;
}

/** `source`'s layout under `auto` from `host`'s cache, deciding and caching it on a miss. */
export async function cachedLightmapUvs(host: LightmapUvHost, source: LightmapUvSource): Promise<LightmapUvResult> {
  const key = lightmapUvCacheKey(source, "auto");
  const hit = await host.cache.get(key);
  if (hit) return hit;
  const result = await host.generate(source);
  await host.cache.set(key, result);
  return result;
}
