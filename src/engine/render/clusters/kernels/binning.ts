/**
 * Binning (ADR 0781 §4.5), three kernels over a view's visible list (its candidates):
 * - `BIN_COUNT_KERNEL`: each visible cluster's bin, from its surface slot and its instance's bin map in the view's
 *   column (`BIN_SET`), counted. A surface with no bin there (`NO_BIN`, or past the bins) isn't drawn.
 * - `BIN_PREFIX_KERNEL`: one workgroup sums the counts into each bin's first slot (a Hillis–Steele scan over chunks of
 *   bins) and writes each bin's `drawIndirect` arguments: `CLUSTER_DRAW_VERTICES` vertices, an instance a visible
 *   cluster, `firstInstance = VISIBLE_FIRST + START` (`indirect-first-instance`, ADR 0781 §5).
 * - `BIN_SCATTER_KERNEL`: each visible cluster written to its bin's next slot of the view's region of `visible`.
 *
 * The list binned is the step's queue (`params.read`): the early phase's `VISIBLE`, the late phase's `LATE_VISIBLE`, then
 * the merge's `VISIBLE` covering both. Each binning rewrites the view's region of `visible` and its arguments, which the
 * draws recorded before it have already read (GPU order): the geometry pass draws the early phase, its late pass the late
 * phase, and the render pass the merge, each bin once (ADR 0781 §4).
 *
 * The prefix sum and the scatter's slot are `gpuKernels/binning.ts`'s, shared with crowd culling (ADR 0786 §4.5); the
 * count (a cluster's bin) and the arguments written are the clusters'.
 *
 * Bevy writes one list for its one hardware-raster draw (`cull_clusters.wesl:263-274`); bins per material are ours.
 * Internal: not public API.
 */
import { BIN_PREFIX_LANES, BINNING_RULES, binPrefixWgsl, binScatterSlotWgsl } from "../../gpuKernels/binning";
import { clusterKernel, WORKGROUP } from "./shared";

/** A visible cluster's bin in view `v`, or `CLUSTER_NONE`. Needs `views`, `instances`, `clusters` and `binMap`. */
const BIN_OF_WGSL = `
fn binOf(v: u32, item: ClusterVisible) -> u32 {
  let surface = (clusters[item.cluster].packed >> CLUSTER_SURFACE_SHIFT) & CLUSTER_SURFACE_MASK;
  let entry = binMap[instances[item.instance].firstBin + surface];
  let bin = select(entry.camera, entry.shadow, views[v].binSet == CLUSTER_BIN_SET_SHADOW);
  return select(CLUSTER_NONE, bin, bin < params.bins);
}
`;

export const BIN_COUNT_KERNEL = clusterKernel(
  "mycoClusterBinCount",
  [
    ["views", "read"],
    ["instances", "read"],
    ["clusters", "read"],
    ["binMap", "read"],
    ["queues", "read"],
    ["candidates", "read"],
    ["bins", "storage"],
  ],
  false,
  [BIN_OF_WGSL],
  `
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let t = itemOf(id, grid);
  let h = params.firstQueue + params.read;
  if (t >= queues[h].count) { return; }
  let bin = binOf(params.view, candidates[queues[h].first + t]);
  if (bin == CLUSTER_NONE) { return; }
  atomicAdd(&bins[params.firstBin + bin].count, 1u);
}
`,
);

export const BIN_PREFIX_KERNEL = clusterKernel(
  "mycoClusterBinPrefix",
  [
    ["views", "read"],
    ["bins", "storage"],
    ["args", "storage"],
  ],
  false,
  [BINNING_RULES.text("wgsl")],
  binPrefixWgsl({
    bins: "params.bins",
    count: (b) => `atomicLoad(&bins[params.firstBin + ${b}].count)`,
    write: `
      let at = params.firstBin + b;
      bins[at].start = start;
      args[at].vertexCount = CLUSTER_DRAW_VERTICES;
      atomicStore(&args[at].instanceCount, count);
      args[at].firstVertex = 0u;
      args[at].firstInstance = views[params.view].visibleFirst + start;`,
  }),
  BIN_PREFIX_LANES,
);

export const BIN_SCATTER_KERNEL = clusterKernel(
  "mycoClusterBinScatter",
  [
    ["views", "read"],
    ["instances", "read"],
    ["clusters", "read"],
    ["binMap", "read"],
    ["queues", "read"],
    ["candidates", "read"],
    ["bins", "storage"],
    ["visible", "storage"],
  ],
  false,
  [BIN_OF_WGSL, binScatterSlotWgsl("binSlot", "bins", "start", "cursor")],
  `
@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let t = itemOf(id, grid);
  let h = params.firstQueue + params.read;
  if (t >= queues[h].count) { return; }
  let item = candidates[queues[h].first + t];
  let v = params.view;
  let bin = binOf(v, item);
  if (bin == CLUSTER_NONE) { return; }
  visible[views[v].visibleFirst + binSlot(params.firstBin + bin)] = item;
}
`,
);
