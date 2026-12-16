/**
 * Cluster meshes (ADR 0781 §1–§2): building a model mesh into a cluster DAG at import, and its in-memory shape. This is
 * the folder's interface: the import worker (`lod/workerGenerator.ts`) and the export call `buildClusterMesh`; the
 * baker and loader use `clusterFile.ts`; the renderer reads the types. Internal: not public API.
 *
 * Files and their wave-1 owners (ADR 0781, Build plan):
 * - `types.ts`: the contract (the M3 lead).
 * - `build.ts`: the DAG builder (T1).
 * - `hierarchy.ts`, `pages.ts`: the BVH and the page split (T2).
 * - `clusterFile.ts`: the `.mycoclusters` file (T3; version 2, T20).
 * - `quantize.ts`: version 2's vertex compression (T20); `pageSource.ts`: pages by range (T19).
 * - `index.ts`: this composition (the M3 lead).
 */
import type { ClusterSettings } from "../../scene/clusters/types";
import type { LodSource } from "../lod/generate";
import { buildClusterDag } from "./build";
import { buildClusterHierarchy } from "./hierarchy";
import { packClusterPages } from "./pages";
import { quantizeClusterMesh } from "./quantize";
import type { ClusterMesh } from "./types";

export * from "./types";

/**
 * `source` built into a cluster mesh with `settings`, or null when it has fewer than `settings.minTriangles` triangles
 * (it stays classic). Rejects when the builder can't load.
 */
export async function buildClusterMesh(source: LodSource, settings: ClusterSettings): Promise<ClusterMesh | null> {
  if (source.indices.length / 3 < settings.minTriangles) return null;
  const dag = await buildClusterDag(source, settings);
  const packed = packClusterPages(dag);
  // The page split encodes version 1; a cluster mesh holds version 2 (`quantize.ts`).
  return quantizeClusterMesh({
    bounds: dag.bounds,
    surfaces: dag.surfaces,
    levels: dag.levels,
    sourceTriangles: dag.sourceTriangles,
    streams: dag.streams,
    clusters: packed.clusters,
    groups: packed.groups,
    bvh: buildClusterHierarchy(packed.groups),
    pages: packed.pages,
    pageBytes: packed.pageBytes,
  });
}
