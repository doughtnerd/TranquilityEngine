/**
 * The cluster DAG builder (ADR 0781 §1): meshoptimizer's `clusterlod` (`demo/clusterlod.h`, MIT, `67a14bf`) ported to
 * TypeScript over the meshoptimizer wasm modules the editor ships (ADR 0542) and the vendored clusterizer
 * (`models/vendor/meshopt_clusterizer.*`, for `partitionClusters`). Runs in the editor's import worker and inline in the
 * export; games never load it. Internal: not public API.
 *
 * Wave-1 task T1 fills this file. Until then it throws "not built".
 *
 * The pipeline (ADR 0781 §1.1–§1.5), per surface of the source (a group never mixes surfaces; vertices shared with other
 * surfaces are locked, as `lod/generate.ts` does):
 * 1. Weld (`lod/streams.ts`), then split into clusters with `buildMeshletsFlex`: ≤ 128 triangles, ≤ 255 vertices,
 *    aiming for ≥ 42.
 * 2. Partition the clusters into groups of about 16 by shared boundary (`partitionClusters`).
 * 3. Lock each group's border, merge it, simplify it to half with `simplifyWithAttributes` (`Sparse`, `ErrorAbsolute`,
 *    `Permissive` with UV-seam protection; attributes weighted when `settings.attributes`). A group that won't drop below
 *    85 %, or whose error would pass `settings.maxError` × the diagonal, is terminal.
 * 4. Monotonic errors and spheres (`clusterlod.h:822-836`).
 * 5. Split each simplified group into new clusters (their `refined` is the group) and repeat until one cluster is left;
 *    the last level's clusters form terminal groups, so every cluster is in a group.
 */
import type { ClusterSettings } from "../../scene/clusters/types";
import type { LodSource } from "../lod/generate";
import type { ClusterDag } from "./types";

/**
 * The cluster DAG of `source` built with `settings`. Rejects when meshoptimizer can't load. Doesn't check
 * `settings.minTriangles` (the caller, `buildClusterMesh`, does).
 */
export async function buildClusterDag(source: LodSource, settings: ClusterSettings): Promise<ClusterDag> {
  void source;
  void settings;
  throw new Error("buildClusterDag: not built (ADR 0781 wave 1, T1)");
}
