/**
 * A model's cluster import setting (ADR 0781 §1): whether its meshes are built into a cluster DAG at import and drawn
 * by the GPU-culled cluster pipeline on WebGPU. The sidecar's `clusters`, beside `lod`, `occluder` and `impostor`;
 * null (absent) for none. Not public API apart from the sidecar key itself.
 *
 * Contract written by the M3 lead before wave 1 (ADR 0781, Build plan, "Contracts"). T6 parses and writes it in
 * `scene/importSettings.ts`.
 *
 * ```jsonc
 * "clusters": { "maxError": 0, "attributes": true, "minTriangles": 20000 }
 * ```
 */

/** The sidecar's `clusters` (null in the sidecar: classic levels only). */
export interface ClusterSettings {
  /**
   * The largest simplification error a group may take, as a fraction of the mesh's bounding-box diagonal (the unit of
   * `LodLevelSettings.error`), 0–1. A group whose simplification would go past it is terminal: nothing coarser is built
   * above it. 0 means no limit: the DAG is built until one cluster is left or a group stops shrinking (ADR 0781 §1.3).
   */
  readonly maxError: number;
  /** Weight normals, UVs and vertex colours in simplification (`simplifyWithAttributes`), as `LodSettings.attributes`. */
  readonly attributes: boolean;
  /**
   * The fewest LOD0 triangles a mesh needs to be built into clusters, a whole number ≥ 0. A mesh with fewer stays
   * classic (its discrete levels), since clusters aren't worth their cost on it.
   */
  readonly minTriangles: number;
}

/** What the import panel's switch fills in (ADR 0781 §1). */
export const DEFAULT_CLUSTER_SETTINGS: ClusterSettings = Object.freeze({ maxError: 0, attributes: true, minTriangles: 20000 });

/** The range of `ClusterSettings.maxError`. */
export const CLUSTER_MAX_ERROR_MIN = 0;
export const CLUSTER_MAX_ERROR_MAX = 1;
/** The range of `ClusterSettings.minTriangles` (whole numbers). */
export const CLUSTER_MIN_TRIANGLES_MIN = 0;
export const CLUSTER_MIN_TRIANGLES_MAX = 100_000_000;
