/**
 * Where LOD generation runs and how its results are kept (ADR 0542 §1, "Cost, caching and the main thread"). Internal:
 * not public API.
 *
 * The editor installs a host (`setLodHost`): a generator (the worker, `workerGenerator.ts`) and a cache. Model loading
 * generates levels only through an installed host, so a game, which installs none and reads baked levels, never
 * generates and never loads meshoptimizer. The export's bake passes its own inline host.
 *
 * Results are cached by a key made of the mesh's input (every stream, the indices and groups, hashed) and the settings.
 * Keying by the mesh rather than the file's bytes alone also covers the sidecar's other settings (scale, axes, normals)
 * that change the mesh. The in-memory cache is the default; the editor can swap in one that persists to disk (T6).
 */
import type { ClusterSettings } from "../../scene/clusters/types";
import type { ClusterMesh } from "../clusters/types";
import type { LodSettings, OccluderSetting } from "../../scene/lod/types";
import type { GeneratedLods, LodSource } from "./generate";
import { hashArrays, streamArrays } from "./streams";

/** Generates a mesh's levels (`generate.ts`'s `generateLods`, inline or through a worker). */
export type LodGenerator = (source: LodSource, settings: LodSettings, occluder: OccluderSetting) => Promise<GeneratedLods>;

/** Builds a mesh's cluster mesh (`clusters/index.ts`'s `buildClusterMesh`, inline or through a worker); null when it stays classic. */
export type ClusterGenerator = (source: LodSource, settings: ClusterSettings) => Promise<ClusterMesh | null>;

/** Generated levels by key. `get` resolves undefined for a miss. */
export interface LodCache {
  get(key: string): Promise<GeneratedLods | undefined>;
  set(key: string, value: GeneratedLods): Promise<void>;
}

/** Where generation runs, and its cache. */
export interface LodHost {
  readonly generate: LodGenerator;
  readonly cache: LodCache;
}

let installed: LodHost | null = null;

/** @internal Installs the host model loading generates levels through (the editor); null removes it. */
export function setLodHost(host: LodHost | null): void {
  installed = host;
}

/** @internal The installed host, or null (a game). */
export const lodHost = (): LodHost | null => installed;

/** A cache in memory, for this session. */
export function memoryLodCache(): LodCache {
  const entries = new Map<string, GeneratedLods>();
  return {
    get: async (key) => entries.get(key),
    set: async (key, value) => void entries.set(key, value),
  };
}

/**
 * What the generator makes, beyond its input: bumped whenever the same input would give other output, so entries made by
 * an older generator (memory or `.myco/lod/` files) are never hit. 2: hole-trimmed stand-ins with per-triangle errors
 * and neighbours (ADR 0543 §3).
 */
const GENERATOR_VERSION = 5; // 5: `drawError` (ADR 0745); 2: trimmed stand-ins; 3: lighter normals under Permissive; 4: the second UV set weighted (ADR 0690 §2)

/** The cache key of `source` generated with `settings` and `occluder`. */
export function lodCacheKey(source: LodSource, settings: LodSettings, occluder: OccluderSetting): string {
  const s = source.streams;
  const shape = JSON.stringify({
    streams: [s.normals, s.uvs, s.uvs2, s.colors, s.tangents, s.joints, s.weights].map((a) => (a ? a.length : 0)),
    influences: s.influences,
    morphs: s.morphs.map((m) => [m.positions?.length ?? 0, m.normals?.length ?? 0, m.tangents?.length ?? 0]),
    groups: source.groups,
    settings,
    occluder,
    generator: GENERATOR_VERSION,
  });
  return `${hashArrays([...streamArrays(s), source.indices, new TextEncoder().encode(shape)])}:${s.positions.length / 3}:${source.indices.length}`;
}

/** `source`'s levels from `host`'s cache, generating and caching them on a miss. */
export async function cachedLods(host: LodHost, source: LodSource, settings: LodSettings, occluder: OccluderSetting): Promise<GeneratedLods> {
  const key = lodCacheKey(source, settings, occluder);
  const hit = await host.cache.get(key);
  if (hit) return hit;
  const generated = await host.generate(source, settings, occluder);
  await host.cache.set(key, generated);
  return generated;
}

/**
 * What the cluster builder makes, beyond its input: bumped whenever the same input would give another cluster mesh (the
 * DAG builder, the page split, the BVH, the file layout), so a `.mycoclusters` entry made by an older builder is never hit.
 */
const CLUSTER_BUILDER_VERSION = 2; // 2: quantised pages (`.mycoclusters` version 2, ADR 0781 wave 4)

/** The cache key of `source` built into clusters with `settings`: what `ClusterFileMeshJson.key` stores. */
export function clusterCacheKey(source: LodSource, settings: ClusterSettings): string {
  const s = source.streams;
  const shape = JSON.stringify({
    streams: [s.normals, s.uvs, s.uvs2, s.colors, s.tangents, s.joints, s.weights].map((a) => (a ? a.length : 0)),
    influences: s.influences,
    morphs: s.morphs.map((m) => [m.positions?.length ?? 0, m.normals?.length ?? 0, m.tangents?.length ?? 0]),
    groups: source.groups,
    clusters: [settings.maxError, settings.attributes, settings.minTriangles],
    builder: CLUSTER_BUILDER_VERSION,
  });
  return `${hashArrays([...streamArrays(s), source.indices, new TextEncoder().encode(shape)])}:${s.positions.length / 3}:${source.indices.length}`;
}
