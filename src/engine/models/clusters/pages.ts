/**
 * The page split of a cluster DAG (ADR 0781 §2): groups of one DAG level that are near each other go into pages of up to
 * `PAGE_TARGET_BYTES`, each page's geometry encoded as `pageByteLength` lays it out (32-byte vertex records, optional
 * colours, byte indices). Pure. Internal: not public API.
 *
 * Wave-1 task T2 fills this file. Until then it throws "not built".
 *
 * The result reorders the DAG's groups so each page's groups are contiguous, and its clusters so each group's are, and
 * remaps every index that points at them (`refined`, `group`, `firstCluster`). It fills each page's dependencies (the
 * pages of the coarser groups made from its groups).
 */
import type { ClusterDag, PackedClusterPages } from "./types";

/** `dag`'s clusters and groups in page order, with their geometry encoded into pages. */
export function packClusterPages(dag: ClusterDag): PackedClusterPages {
  void dag;
  throw new Error("packClusterPages: not built (ADR 0781 wave 1, T2)");
}
