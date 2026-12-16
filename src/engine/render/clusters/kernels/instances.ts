/**
 * The instance pass (ADR 0781 §4.1): one invocation an instance row. An instance is dropped when it is hidden, shares no
 * layer with the view, casts no shadow in a shadow view, its world box reaches outside a plane or is smaller than the
 * view's smallest size (ADR 0710), or is behind the pyramid; a survivor pushes its mesh's BVH root into queue A. Bevy
 * `cull_instances.wesl:40-74` (MIT/Apache-2.0, `79896718`).
 *
 * Occlusion here uses the instance's world box, which is this frame's; an instance that moved since last frame (its
 * `previous` matrix differs) skips it, and its nodes and clusters are tested with last frame's matrix, which is how the
 * pyramid saw them (Bevy `cull_shared.wesl:179-188`, the first pass). Internal: not public API.
 */
import { BOX_WGSL, clusterKernel, OCCLUSION_WGSL, PLANES_WGSL, RESERVE_WGSL, WORKGROUP } from "./shared";

export const INSTANCES_KERNEL = clusterKernel(
  "mycoClusterInstances",
  [
    ["views", "read"],
    ["instances", "read"],
    ["meshes", "read"],
    ["queues", "storage"],
    ["items", "storage"],
    ["counters", "storage"],
  ],
  true,
  [BOX_WGSL, PLANES_WGSL, OCCLUSION_WGSL, RESERVE_WGSL],
  `
/** Its matrix is last frame's: the pyramid saw it where its box is now. */
fn still(i: u32) -> bool {
  let a = instances[i].world;
  let b = instances[i].previous;
  return all(a[0] == b[0]) && all(a[1] == b[1]) && all(a[2] == b[2]) && all(a[3] == b[3]);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= arrayLength(&instances)) { return; }
  let v = params.view;
  let flags = instances[i].flags;
  if ((flags & CLUSTER_INSTANCE_HIDDEN) != 0u || (instances[i].layers & views[v].layers) == 0u) { return; }
  if (views[v].binSet == CLUSTER_BIN_SET_SHADOW && (flags & CLUSTER_INSTANCE_CASTS) == 0u) { return; }
  let mesh = instances[i].mesh;
  if (mesh >= arrayLength(&meshes)) { return; }
  let b = Box(instances[i].boxMin, instances[i].boxMax);
  if (!inPlanes(v, b) || !bigEnough(v, b)) { return; }
  if (testsOcclusion(v, flags) && still(i) && occluded(v, b)) { return; }
  atomicAdd(&counters[v].visibleInstances, 1u);
  let room = reserve(params.firstQueue + QUEUE_NODES_A, 1u);
  if (room.y == 0u) {
    atomicAdd(&counters[v].droppedNodes, 1u);
    return;
  }
  items[room.x] = ClusterWorkItem(i, meshes[mesh].firstNode);
}
`,
);
