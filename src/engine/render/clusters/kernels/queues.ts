/**
 * The queue kernels (ADR 0781 §4): `CLEAR` starts a phase; `ARM` closes a queue before the pass that drains it: its count
 * clamped to its capacity, the drain's indirect dispatch arguments written, and the queue the drain fills emptied (the
 * BVH's two queues swap each level).
 *
 * `CLEAR` by phase (`params.phase`), the bins emptied in each:
 * - early: every queue of the view and its counters emptied;
 * - late: the late visible list placed right after the early one (its first slot and the room left), so the merge has
 *   both in one run of slots;
 * - merge: the early list made to cover the late one too.
 *
 * The arguments go into the `dispatch` buffer (`ClusterQueue` records, at the same header index and `DISPATCH_X`
 * word), not into the queue headers themselves: a dispatch may not read its indirect arguments from a buffer it also
 * binds read-write (WebGPU usage scopes), and every drain fills a queue. Bevy counts its dispatches as it pushes
 * (`cull_instances.wesl:71-73`); a pass of one invocation instead clamps to the capacity and spreads a large count over
 * two dimensions, as `gpuKernels/layout.ts`'s `dispatchGroups`. Internal: not public API.
 */
import { clusterKernel, WORKGROUP } from "./shared";

export const CLEAR_KERNEL = clusterKernel(
  "mycoClusterClear",
  [
    ["queues", "storage"],
    ["bins", "storage"],
    ["counters", "storage"],
  ],
  false,
  [],
  `
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let t = itemOf(id, grid);
  if (t < params.bins) {
    let at = params.firstBin + t;
    atomicStore(&bins[at].count, 0u);
    atomicStore(&bins[at].cursor, 0u);
  }
  if (params.phase != PHASE_EARLY) {
    if (t == 0u) {
      let early = params.firstQueue + QUEUE_VISIBLE;
      let late = params.firstQueue + QUEUE_LATE_VISIBLE;
      let used = min(atomicLoad(&queues[early].count), queues[early].capacity);
      if (params.phase == PHASE_LATE) {
        queues[late].first = queues[early].first + used;
        queues[late].capacity = queues[early].capacity - used;
        atomicStore(&queues[late].count, 0u);
      } else {
        atomicStore(&queues[early].count, used + min(atomicLoad(&queues[late].count), queues[late].capacity));
      }
    }
    return;
  }
  if (t < QUEUES_PER_VIEW) {
    let h = params.firstQueue + t;
    atomicStore(&queues[h].count, 0u);
    atomicStore(&queues[h].dropped, 0u);
    if (t == QUEUE_LATE_VISIBLE) {
      // Nothing late until the late phase places it.
      queues[h].capacity = 0u;
    }
  }
  if (t == 0u) {
    let v = params.view;
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_VISIBLE_INSTANCES)], 0u);
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_VISIBLE_CLUSTERS)], 0u);
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_TRIANGLES)], 0u);
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_TESTED_CLUSTERS)], 0u);
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_NODES)], 0u);
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_CLUSTERS)], 0u);
    atomicStore(&counters[counterWord(v, CLUSTER_COUNTERS_DROPPED_VISIBLE)], 0u);
  }
}
`,
);

export const ARM_KERNEL = clusterKernel(
  "mycoClusterArm",
  [
    ["queues", "storage"],
    ["dispatch", "storage"],
  ],
  false,
  [],
  `
@compute @workgroup_size(1)
fn main() {
  let h = params.firstQueue + params.read;
  let count = min(atomicLoad(&queues[h].count), queues[h].capacity);
  atomicStore(&queues[h].count, count);
  let groups = (count * params.lanes + WORKGROUP - 1u) / WORKGROUP;
  let x = min(groups, 65535u);
  dispatch[h].dispatchX = x;
  dispatch[h].dispatchY = select(1u, (groups + x - 1u) / max(x, 1u), x > 0u);
  dispatch[h].dispatchZ = 1u;
  if (params.write != CLUSTER_NONE) {
    atomicStore(&queues[params.firstQueue + params.write].count, 0u);
  }
}
`,
);
