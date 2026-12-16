/**
 * A model mesh's cluster mesh (ADR 0781 §1, §2, §7): which meshes qualify, where the editor builds them (an installed
 * host with a cache, as LOD levels), and how a built or baked cluster mesh rides on the mesh's LOD data
 * (`ModelLods.clusters`, declared here so the scene's types don't import the models domain). The baked file is
 * `bakedModel.ts`'s; loading picks between the two in `parse.ts`. Internal: not public API.
 *
 * A cluster mesh is built from LOD0 (the welded, reordered streams the LOD pipeline leaves), so it goes after the levels
 * and before the impostor. Its classic levels stay: they are the fallback (WebGL2, views that don't draw clusters).
 */
import type { ClusterSettings } from "../scene/clusters/types";
import type { ModelData, ModelMesh, SurfaceInfo } from "../scene/models";
import type { Bounds6, ModelLods } from "../scene/lod/types";
import type { ClusterMesh } from "./clusters/types";
import { clusterCacheKey, type ClusterGenerator } from "./lod/cache";
import { lodSourceOf } from "./lod/meshLods";

/** A mesh's cluster mesh and the cache key it was built under (`clusterCacheKey`: the source's hash, settings, builder). */
export interface ModelClusters {
  readonly key: string;
  readonly mesh: ClusterMesh;
}

declare module "../scene/lod/types" {
  interface ModelLods {
    /**
     * ADR 0781: LOD0 built into a cluster DAG, drawn by the GPU-culled cluster pipeline where it can be; the classic
     * levels draw everywhere else. Absent: the mesh is classic.
     */
    readonly clusters?: ModelClusters;
  }
}

/** Why a mesh can't be a cluster mesh (ADR 0781 §1, "What qualifies"; §7). */
export type ClusterIneligibility = "skinned" | "morphs" | "blended";

/** A surface the opaque or cutout queue draws (ADR 0779): blended and transmissive surfaces don't. */
const queuedOpaque = (s: SurfaceInfo): boolean => {
  const mode = s.alphaMode ?? (s.transparent ? "blend" : "opaque");
  return mode !== "blend" && !(s.physical && s.physical.transmission > 0);
};

/**
 * Why `mesh` can't be built into clusters, or null when it can: a cluster's bounds and error assume a rigid mesh drawn
 * in the opaque or cutout queue, so skinned meshes, morph targets and blended (or transmissive) surfaces stay classic.
 * The import panel lists these; the build skips them.
 */
export function clusterIneligibility(mesh: ModelMesh): ClusterIneligibility | null {
  if (mesh.skin) return "skinned";
  if (mesh.morphTargets?.length) return "morphs";
  if (!mesh.surfaces.every(queuedOpaque)) return "blended";
  return null;
}

/** Built cluster meshes by key (`clusterCacheKey`). `get` resolves undefined for a miss. */
export interface ClusterCache {
  get(key: string): Promise<ClusterMesh | undefined>;
  set(key: string, value: ClusterMesh): Promise<void>;
}

/** Where cluster builds run (the editor's import worker, or the export's inline builder), and their cache. */
export interface ClusterHost {
  readonly generate: ClusterGenerator;
  readonly cache: ClusterCache;
}

let installed: ClusterHost | null = null;

/** @internal Installs the host model loading builds cluster meshes through (the editor); null removes it. */
export function setClusterHost(host: ClusterHost | null): void {
  installed = host;
}

/** @internal The installed host, or null (a game: cluster meshes come only from its `.mycoclusters`). */
export const clusterHost = (): ClusterHost | null => installed;

/** A cache in memory, for this session. */
export function memoryClusterCache(): ClusterCache {
  const entries = new Map<string, ClusterMesh>();
  return {
    get: async (key) => entries.get(key),
    set: async (key, value) => void entries.set(key, value),
  };
}

/** The LOD data of `mesh` with `clusters` on it; a mesh without levels gets one level, itself (as an impostor does). */
export function meshWithClusters(mesh: ModelMesh, clusters: ModelClusters): ModelMesh {
  const out = { ...mesh } as { -readonly [K in keyof ModelMesh]: ModelMesh[K] };
  const lods: ModelLods = mesh.lods
    ? { ...mesh.lods, clusters, levels: [{ ...mesh.lods.levels[0]!, mesh: out }, ...mesh.lods.levels.slice(1)] }
    : { levels: [{ mesh: out, error: 0, drawError: 0, triangles: mesh.data.indices.length / 3 }], occluder: null, bounds: clusters.mesh.bounds as Bounds6, pixelError: 1, clusters };
  out.lods = lods;
  return out;
}

/** What `withClusters` reports. */
export type ClusterWarn = (message: string) => void;

/**
 * `data` with each qualifying mesh's cluster mesh when `settings.clusters` asks for them (ADR 0781 §1): LOD0's source
 * keyed by `clusterCacheKey`, read from `host`'s cache or built and cached. A mesh under `minTriangles`, one that doesn't
 * qualify, and one whose build fails (with a warning) stay classic. Without a host (a game, whose cluster meshes come
 * only from its baked file) the model loads classic and says so once.
 */
export async function withClusters(path: string, data: ModelData, settings: ClusterSettings | null, host: ClusterHost | null, warn: ClusterWarn): Promise<ModelData> {
  if (!settings) return data;
  if (!host) {
    warn(`${path} asks for cluster meshes, which only the editor builds and game builds bake; it draws its classic levels.`);
    return data;
  }
  let changed = false;
  const meshes = await Promise.all(
    data.meshes.map(async (mesh) => {
      if (mesh.data.indices.length / 3 < Math.max(1, settings.minTriangles) || clusterIneligibility(mesh)) return mesh;
      const source = lodSourceOf(mesh);
      const key = clusterCacheKey(source, settings);
      try {
        let built = await host.cache.get(key);
        if (!built) {
          const fresh = await host.generate(source, settings);
          if (!fresh) return mesh;
          await host.cache.set(key, fresh);
          built = fresh;
        }
        changed = true;
        return meshWithClusters(mesh, { key, mesh: built });
      } catch (err) {
        warn(`${path}: couldn't build ${mesh.name} into clusters (${(err as Error)?.message ?? err}); it draws its classic levels.`);
        return mesh;
      }
    }),
  );
  return changed ? { ...data, meshes } : data;
}
