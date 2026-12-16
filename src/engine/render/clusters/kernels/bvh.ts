/**
 * One BVH level (ADR 0781 §4.2): eight invocations a queued node, one a slot (Bevy `cull_bvh.wesl:27-109`,
 * MIT/Apache-2.0, `79896718`). A slot is dropped when it is empty, **its parent error is already under the threshold**
 * (something coarser is good enough: meshoptimizer `clusterlod.h:152-164`), its box reaches outside a plane, or it is
 * behind the pyramid (with last frame's matrix). An inner slot pushes its node into the queue the next level drains
 * (`params.write`); a leaf pushes its group's clusters into the cluster queue, when the group is resident (ADR 0781 §6:
 * a group that isn't leaves the drawing to the coarser clusters, whose `FINER_RESIDENT` is clear).
 *
 * One indirect dispatch a level, the deepest mesh's depth of them, the queues swapping (`queues.ts`'s `ARM_KERNEL`
 * closes each). Bevy runs the same shape (`cull_bvh.wesl:110`, `read_from_front`) from both ends of one queue; two
 * queues keep the indices plain. Internal: not public API.
 */
import { BOX_WGSL, clusterKernel, ERROR_WGSL, OCCLUSION_WGSL, PLANES_WGSL, RESERVE_WGSL, WORKGROUP } from "./shared";

export const BVH_KERNEL = clusterKernel(
  "mycoClusterBvh",
  [
    ["views", "read"],
    ["instances", "read"],
    ["nodes", "read"],
    ["groups", "read"],
    ["queues", "storage"],
    ["items", "storage"],
    ["counters", "storage"],
  ],
  true,
  [BOX_WGSL, PLANES_WGSL, ERROR_WGSL, OCCLUSION_WGSL, RESERVE_WGSL],
  `
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let t = itemOf(id, grid);
  let h = params.firstQueue + params.read;
  let n = t / CLUSTER_NODE_CHILDREN;
  if (n >= atomicLoad(&queues[h].count)) { return; }
  let item = items[queues[h].first + n];
  let v = params.view;
  let instance = item.instance;
  let slot = nodes[item.index * CLUSTER_NODE_CHILDREN + t % CLUSTER_NODE_CHILDREN];
  let child = slot.child;
  if (child == CLUSTER_CHILD_EMPTY) { return; }
  if (imperceptible(v, instance, slot.sphere, slot.error)) { return; }
  if (!inPlanes(v, toWorld(instances[instance].world, slot.boxMin, slot.boxMax))) { return; }
  if (testsOcclusion(v, instances[instance].flags) && occluded(v, toWorld(instances[instance].previous, slot.boxMin, slot.boxMax))) { return; }
  if ((child & CLUSTER_CHILD_LEAF) == 0u) {
    let room = reserve(params.firstQueue + params.write, 1u);
    if (room.y == 0u) {
      atomicAdd(&counters[v].droppedNodes, 1u);
      return;
    }
    items[room.x] = ClusterWorkItem(instance, child);
    return;
  }
  let group = groups[child & ~CLUSTER_CHILD_LEAF];
  if ((group.flags & CLUSTER_GROUP_RESIDENT) == 0u) { return; }
  let room = reserve(params.firstQueue + QUEUE_CLUSTERS, group.clusters);
  for (var k = 0u; k < room.y; k++) { items[room.x + k] = ClusterWorkItem(instance, group.firstCluster + k); }
  if (room.y < group.clusters) { atomicAdd(&counters[v].droppedClusters, group.clusters - room.y); }
}
`,
);
