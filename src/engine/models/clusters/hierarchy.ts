/**
 * The BVH over a cluster mesh's groups (ADR 0781 §1.6): 8 children a node, built level by level as meshoptimizer's
 * `clodBuildHierarchy` (`demo/clusterlod.h:886`, MIT) and Bevy's BVH8 (`asset.rs:66-75`, MIT/Apache-2.0). Pure: typed
 * arrays in, typed arrays out. Internal: not public API.
 *
 * Wave-1 task T2 fills this file. Until then it throws "not built".
 *
 * Leaves are groups (one a slot). A slot's box encloses everything under it; its sphere encloses the `spheres` of every
 * group under it and its error is the largest of their `errors`, so the GPU's skip test ("the parent error is already
 * under a pixel") is conservative. Node 0 is the root.
 */
import type { ClusterBvh, ClusterGroups } from "./types";

/** The BVH over `groups` (the final, page-ordered groups: leaf slots hold their indices). */
export function buildClusterHierarchy(groups: ClusterGroups): ClusterBvh {
  void groups;
  throw new Error("buildClusterHierarchy: not built (ADR 0781 wave 1, T2)");
}
