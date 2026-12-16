/**
 * Pair culling and binning (ADR 0782 §4, wave-1 task T6): which caster draws into which page this frame, grouped by
 * bin, and each bin's `drawIndexedIndirect` arguments. WGSL plumbing over `rules.ts`'s rules; `shadows.ts` records
 * them after the page management (`manage.ts`). Internal: not public API.
 *
 * 1. `CULL` (indirect through `LISTS.CULL`: casters across, the render list's then the compose list's items down):
 *    a render-list page takes the still casters (static pool), a compose-list page the movers (composite pool)
 *    (`vsmCasterTakes`); live, casting, not hidden, big enough from the view's eye (`vsmBigEnough`, ADR 0710), and
 *    over the page (`vsmOverlaps` of the box's bounds in the map and the page's rectangle). Each pair goes to the flat
 *    list (`LISTS.PAIRS`, `pairs` capacity; past it pairs are dropped and counted) and counts in its caster's bin.
 * 2. `BIN_PREFIX` (one workgroup): each bin's first pair, and its draw arguments: the bin's indexed range, one
 *    instance a pair. `firstInstance` is 0 (`indirect-first-instance` is optional in WebGPU); the raster reads its
 *    bin's `start` and adds `instance_index`.
 * 3. `BIN_SCATTER` (indirect over the flat pairs): pairs into `pairs` in bin order.
 *
 * The bins and their arguments are the current view's: the raster draws a view's pages before the next view's
 * `encodeView` resets them.
 *
 * References: Bevy `meshlet` binning (MIT/Apache-2.0, `79896718`), as `render/clusters/kernels/binning.ts`.
 */
import { BOX_BOUNDS_WGSL, PREFIX_WORKGROUP, RESERVE_WGSL, vsmKernel, type VsmKernelSpec } from "./kernel";

const LIST_COUNT_WGSL = `
fn listCount(l: u32) -> u32 {
  return min(atomicLoad(&lists[l].count), lists[l].capacity);
}
`;

export const CULL_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm cull",
  [
    ["lists", "storage"],
    ["items", "read"],
    ["maps", "read"],
    ["casters", "read"],
    ["flatPairs", "storage"],
    ["bins", "storage"],
  ],
  [LIST_COUNT_WGSL, RESERVE_WGSL, BOX_BOUNDS_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let caster = group.x * WORKGROUP + lane;
  if (caster >= params.casters) { return; }
  let rendered = listCount(VSM_LIST_RENDER);
  var item: VsmItem;
  var pool = VSM_POOL_STATIC;
  if (group.y < rendered) {
    item = items[lists[VSM_LIST_RENDER].first + group.y];
  } else {
    let c = group.y - rendered;
    if (c >= listCount(VSM_LIST_COMPOSE)) { return; }
    item = items[lists[VSM_LIST_COMPOSE].first + c];
    pool = VSM_POOL_COMPOSITE;
  }
  if (!vsmCasterTakes(casters[caster].flags, pool)) { return; }
  let lo = casters[caster].boxMin;
  let hi = casters[caster].boxMax;
  if (!vsmBigEnough(lo, hi, params.eye.xyz, params.minSize)) { return; }
  let m = item.map;
  if (!vsmOverlaps(vsmBoxBounds(m, lo, hi), vsmPageRect(m, item.entry - maps[m].table))) { return; }
  let at = vsmReserve(VSM_LIST_PAIRS);
  if (at == VSM_NONE) { return; }
  flatPairs[at] = VsmPair(caster, item.entry, m, pool);
  atomicAdd(&bins[casters[caster].bin].count, 1u);
}
`,
);

export const BIN_PREFIX_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm bin prefix",
  [
    ["bins", "storage"],
    ["drawArgs", "storage"],
  ],
  [],
  `
var<workgroup> sums: array<u32, ${PREFIX_WORKGROUP}>;

@compute @workgroup_size(${PREFIX_WORKGROUP})
fn main(@builtin(local_invocation_index) lane: u32) {
  let chunk = (params.bins + ${PREFIX_WORKGROUP - 1}u) / ${PREFIX_WORKGROUP}u;
  let lo = min(lane * chunk, params.bins);
  let hi = min(lo + chunk, params.bins);
  var sum = 0u;
  for (var b = lo; b < hi; b++) { sum += atomicLoad(&bins[b].count); }
  sums[lane] = sum;
  workgroupBarrier();
  if (lane == 0u) {
    var total = 0u;
    for (var i = 0u; i < ${PREFIX_WORKGROUP}u; i++) {
      let s = sums[i];
      sums[i] = total;
      total += s;
    }
  }
  workgroupBarrier();
  var start = sums[lane];
  for (var b = lo; b < hi; b++) {
    let count = atomicLoad(&bins[b].count);
    bins[b].start = start;
    drawArgs[b] = VsmDrawArgs(bins[b].indexCount, count, bins[b].firstIndex, bins[b].baseVertex, 0u);
    start += count;
  }
}
`,
);

export const BIN_SCATTER_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm bin scatter",
  [
    ["lists", "read"],
    ["flatPairs", "read"],
    ["casters", "read"],
    ["bins", "storage"],
    ["pairs", "storage"],
  ],
  [],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= min(lists[VSM_LIST_PAIRS].count, lists[VSM_LIST_PAIRS].capacity)) { return; }
  let pair = flatPairs[lists[VSM_LIST_PAIRS].first + i];
  let b = casters[pair.caster].bin;
  pairs[bins[b].start + atomicAdd(&bins[b].cursor, 1u)] = pair;
}
`,
);
