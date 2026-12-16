/**
 * The cluster pass (ADR 0781 §4.3): one invocation a queued cluster. A cluster is drawn when **its own error is under
 * the threshold, or its finer group isn't resident** (`FINER_RESIDENT` clear), and its box reaches inside the planes and
 * isn't behind the pyramid (with last frame's matrix). Its parent error was over the threshold, or the BVH would have
 * dropped its group, so together this is Nanite's cut (Karis et al., "Nanite: A Deep Dive", SIGGRAPH 2021): draw a
 * cluster when its parent's error is too large and its own isn't, each cluster deciding alone. Bevy
 * `cull_clusters.wesl:27-92` (MIT/Apache-2.0, `79896718`), without its software-raster split; meshoptimizer
 * `clusterlod.h:134-146`.
 *
 * A drawn cluster is appended to the view's visible list (the candidates, in no order; binning sorts them). A full list
 * drops it and counts `DROPPED_VISIBLE`. A drawn cluster also sets streaming's marks (wave 4's T18, `marks.ts`): `DRAWN`
 * for its own group, and `WANTED` for its finer group when that isn't resident and its own error is perceptible. Clusters tested, drawn and their triangles are summed in the workgroup and added
 * to `COUNTERS` once a workgroup.
 *
 * **Two phases** (two-pass occlusion, Karis et al. 2021): the early phase drains `CLUSTERS` into `VISIBLE` and defers a
 * cluster behind last frame's depth, and only that, to `LATE_CLUSTERS`; the late phase drains `LATE_CLUSTERS` (those and
 * the late BVH's) into `LATE_VISIBLE`, against this frame's depth, and drops what is still hidden. Internal: not public
 * API.
 */
import { MARKS_WGSL } from "./marks";
import { BOX_WGSL, clusterKernel, ERROR_WGSL, OCCLUSION_WGSL, PLANES_WGSL, RESERVE_WGSL, WORKGROUP } from "./shared";

export const CLUSTERS_KERNEL = clusterKernel(
  "mycoClusterClusters",
  [
    ["views", "read"],
    ["instances", "read"],
    ["clusters", "read"],
    ["queues", "storage"],
    ["items", "storage"],
    ["candidates", "storage"],
    ["counters", "storage"],
  ],
  true,
  [BOX_WGSL, PLANES_WGSL, ERROR_WGSL, OCCLUSION_WGSL, RESERVE_WGSL, MARKS_WGSL],
  `
var<workgroup> tested: atomic<u32>;
var<workgroup> drawn: atomic<u32>;
var<workgroup> triangles: atomic<u32>;

fn test(v: u32, item: ClusterWorkItem) {
  atomicAdd(&tested, 1u);
  let instance = item.instance;
  let cluster = clusters[item.index];
  let finer = (cluster.packed & CLUSTER_FINER_RESIDENT) != 0u;
  // Its own error against the threshold, where it decides something: whether the finer group draws instead, or wants loading.
  var fineEnough = true;
  if (finer || cluster.refined != CLUSTER_NONE) { fineEnough = imperceptible(v, instance, cluster.sphere, cluster.error); }
  if (finer && !fineEnough) { return; }
  if (!inPlanes(v, toWorld(instances[instance].world, cluster.boxMin, cluster.boxMax))) { return; }
  let late = isLate();
  if (testsOcclusion(v, instances[instance].flags) && occluded(v, toWorld(seenWorld(instance), cluster.boxMin, cluster.boxMax))) {
    // Behind last frame's depth: tested again once this frame's early draws are in the pyramid.
    if (late) { return; }
    let deferred = reserve(params.firstQueue + QUEUE_LATE_CLUSTERS, 1u);
    if (deferred.y == 0u) {
      atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_CLUSTERS)], 1u);
      return;
    }
    items[deferred.x] = item;
    return;
  }
  let room = reserve(params.firstQueue + select(QUEUE_VISIBLE, QUEUE_LATE_VISIBLE, late), 1u);
  if (room.y == 0u) {
    atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_VISIBLE)], 1u);
    return;
  }
  candidates[room.x] = ClusterVisible(instance, item.index);
  mark(cluster.group, CLUSTER_MARK_DRAWN);
  if (clusterWantsFiner(cluster.packed, cluster.refined, fineEnough)) { mark(cluster.refined, CLUSTER_MARK_WANTED); }
  atomicAdd(&drawn, 1u);
  atomicAdd(&triangles, cluster.packed & CLUSTER_TRIANGLES_MASK);
}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) local: u32, @builtin(num_workgroups) grid: vec3u) {
  if (local == 0u) {
    atomicStore(&tested, 0u);
    atomicStore(&drawn, 0u);
    atomicStore(&triangles, 0u);
  }
  workgroupBarrier();
  let t = itemOf(id, grid);
  let h = params.firstQueue + params.read;
  let v = params.view;
  if (t < atomicLoad(&queues[h].count)) { test(v, items[queues[h].first + t]); }
  workgroupBarrier();
  if (local == 0u) {
    atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_TESTED_CLUSTERS)], atomicLoad(&tested));
    atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_VISIBLE_CLUSTERS)], atomicLoad(&drawn));
    atomicAdd(&counters[counterWord(v, CLUSTER_COUNTERS_TRIANGLES)], atomicLoad(&triangles));
  }
}
`,
);
