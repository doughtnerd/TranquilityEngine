/**
 * One BVH level (ADR 0781 §4.2): eight invocations a queued node, one a slot (Bevy `cull_bvh.wesl:27-109`,
 * MIT/Apache-2.0, `79896718`). A slot is dropped when it is empty, **its parent error is already under the threshold**
 * (something coarser is good enough: meshoptimizer `clusterlod.h:152-164`), its box reaches outside a plane, or it is
 * behind the pyramid. An inner slot pushes its node into the queue the next level drains (`params.write`); a leaf pushes
 * its group's clusters into the phase's cluster queue, when the group is resident (ADR 0781 §6: a group that isn't
 * leaves the drawing to the coarser clusters, whose `FINER_RESIDENT` is clear).
 *
 * **Two phases** (Karis et al., "Nanite: A Deep Dive", SIGGRAPH 2021, two-pass occlusion): in the early phase a slot
 * behind last frame's depth (tested with last frame's matrix) is deferred, not dropped: an inner one's node goes to
 * `LATE_NODES`, a leaf's clusters to `LATE_CLUSTERS`, for the late phase to test against this frame's. The early phase's
 * leaves push into `CLUSTERS`; the late phase's, which test this frame's matrix and drop what is still hidden, into
 * `LATE_CLUSTERS`.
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
/** Queues node \`node\` of \`instance\` in queue \`q\`. */
fn pushNode(v: u32, q: u32, instance: u32, node: u32) {
  let room = reserve(params.firstQueue + q, 1u);
  if (room.y == 0u) {
    atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_NODES)], 1u);
    return;
  }
  items[room.x] = ClusterWorkItem(instance, node);
}

/** Queues the clusters of group \`g\` (global) of \`instance\` in queue \`q\`, when the group is resident. */
fn pushGroup(v: u32, q: u32, instance: u32, g: u32) {
  let group = groups[g];
  if ((group.flags & CLUSTER_GROUP_RESIDENT) == 0u) { return; }
  let room = reserve(params.firstQueue + q, group.clusters);
  for (var k = 0u; k < room.y; k++) { items[room.x + k] = ClusterWorkItem(instance, group.firstCluster + k); }
  if (room.y < group.clusters) { atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_CLUSTERS)], group.clusters - room.y); }
}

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
  let leaf = (child & CLUSTER_CHILD_LEAF) != 0u;
  let late = isLate();
  if (testsOcclusion(v, instances[instance].flags) && occluded(v, toWorld(seenWorld(instance), slot.boxMin, slot.boxMax))) {
    // Behind last frame's depth: its children are tested again once this frame's early draws are in the pyramid.
    if (late) { return; }
    if (leaf) { pushGroup(v, QUEUE_LATE_CLUSTERS, instance, child & ~CLUSTER_CHILD_LEAF); } else { pushNode(v, QUEUE_LATE_NODES, instance, child); }
    return;
  }
  if (leaf) { pushGroup(v, select(QUEUE_CLUSTERS, QUEUE_LATE_CLUSTERS, late), instance, child & ~CLUSTER_CHILD_LEAF); } else { pushNode(v, params.write, instance, child); }
}
`,
);
