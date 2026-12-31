/**
 * Pair culling and binning (ADR 0782 §4, wave-1 task T6): which caster draws into which page this frame, grouped by
 * bin, and each bin's `drawIndexedIndirect` arguments. WGSL plumbing over `rules.ts`'s rules; `shadows.ts` records
 * them after the page management (`manage.ts`). Internal: not public API.
 *
 * **A page whose pairs had no room** is not read: it was cleared and would lack casters, so `CULL` takes its `VALID`
 * and `RENDERED` back (`vsmUnfilled`). A pixel reads the coarser level behind it, and the next frame that asks for the
 * page draws it. A mover's pair with no room is left out of the frame's composite page alone.
 *
 * 1. `CULL` (indirect through `LISTS.CULL`: casters across, the render list's items down) and `CULL_MOVERS` (through
 *    `LISTS.CULL_MOVERS`: the movers, `moverIds`, across, the compose list's items down; ADR 0794: a compose page takes
 *    only movers, so it no longer walks every caster): a render-list page takes the still casters (static pool), a
 *    compose-list page the movers (composite pool) (`vsmCasterTakes`), a sun level no finer than the caster's `minLevel` (`vsmLevelTakes`, ADR 0786 §2.4); live, casting, not hidden, big enough from the view's eye (`vsmBigEnough`, ADR 0710), and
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
 * **Cluster pairs** (wave 5, T25; driven by `clusterPairs.ts`): `CLUSTER_PREP` (one workgroup: the view's two opaque
 * cluster shadow bins' visible counts and first slots, read from the cluster pipeline's draw arguments, into the
 * header), `CLUSTER_PAIRS` (indirect: visible clusters across, render then compose items down; still clusters into
 * render-list pages, moving ones into compose-list pages, by box-over-page overlap; static pairs from the front half of
 * `pairs`, composite from the back) and `CLUSTER_FINISH` (the raster's two `drawIndirect` records).
 *
 * References: Bevy `meshlet` binning (MIT/Apache-2.0, `79896718`), as `render/clusters/kernels/binning.ts`.
 */
import { CLUSTER_DRAW_VERTICES, clusterWgsl } from "../clusters/index";
import { BOX_BOUNDS_WGSL, PREFIX_WORKGROUP, RESERVE_WGSL, vsmKernel, type VsmKernelSpec } from "./kernel";
import { vsmWgsl } from "./layout";
import { VSM_RULES } from "./rules";

const LIST_COUNT_WGSL = `
fn listCount(l: u32) -> u32 {
  return min(atomicLoad(&lists[l].count), lists[l].capacity);
}
`;

/**
 * `CULL`'s pair test and output, for a caster and a list item in a pool (both culling kernels). Needs `vsmNoRoom`: what
 * a pair without room does.
 */
const CULL_PAIR_WGSL = `
fn vsmCullPair(caster: u32, item: VsmItem, pool: u32) {
  if (!vsmCasterTakes(casters[caster].flags, pool)) { return; }
  let lo = casters[caster].boxMin;
  let hi = casters[caster].boxMax;
  if (!vsmBigEnough(lo, hi, params.eye.xyz, params.minSize)) { return; }
  let m = item.map;
  if (!vsmLevelTakes(casters[caster].minLevel, maps[m].kind, maps[m].level)) { return; }
  if (!vsmOverlaps(vsmBoxBounds(m, lo, hi), vsmPageRect(m, item.entry - maps[m].table))) { return; }
  let at = vsmReserve(VSM_LIST_PAIRS);
  if (at == VSM_NONE) {
    vsmNoRoom(item.entry);
    return;
  }
  flatPairs[at] = VsmPair(caster, item.entry, m, pool);
  atomicAdd(&bins[casters[caster].bin].count, 1u);
}
`;

/** `CULL`'s `vsmNoRoom`: the page is not read, and is drawn again. */
const UNFILLED_WGSL = `
fn vsmNoRoom(entry: u32) {
  atomicAnd(&pageTable[entry].staticPage, vsmUnfilled(VSM_NONE));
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
    ["pageTable", "storage"],
  ],
  [LIST_COUNT_WGSL, RESERVE_WGSL, BOX_BOUNDS_WGSL, UNFILLED_WGSL, CULL_PAIR_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let caster = group.x * WORKGROUP + lane;
  if (caster >= params.casters) { return; }
  if (group.y >= listCount(VSM_LIST_RENDER)) { return; }
  vsmCullPair(caster, items[lists[VSM_LIST_RENDER].first + group.y], VSM_POOL_STATIC);
}
`,
);

/** `CULL_MOVERS` (ADR 0794): the movers across (`moverIds`, `params.movers` of them), the compose list's items down. */
export const CULL_MOVERS_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm cull movers",
  [
    ["lists", "storage"],
    ["items", "read"],
    ["maps", "read"],
    ["casters", "read"],
    ["flatPairs", "storage"],
    ["bins", "storage"],
    ["moverIds", "read"],
  ],
  [LIST_COUNT_WGSL, RESERVE_WGSL, BOX_BOUNDS_WGSL, "fn vsmNoRoom(entry: u32) {}", CULL_PAIR_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x * WORKGROUP + lane;
  if (i >= params.movers) { return; }
  if (group.y >= listCount(VSM_LIST_COMPOSE)) { return; }
  vsmCullPair(moverIds[i], items[lists[VSM_LIST_COMPOSE].first + group.y], VSM_POOL_COMPOSITE);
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

// ---------------------------------------------------------------------------------------------------------------------
// Cluster pairs (ADR 0782 §4 "The cluster path", wave-5 task T25; `clusterPairs.ts` records them).

/** A cluster-pair kernel's bindings: group 0, in order, after its uniform at binding 0 (`clusterPairBinding`). */
export type VsmClusterPairResource = "clusterArgs" | "lists" | "items" | "maps" | "header" | "dispatch" | "drawArgs" | "instances" | "clusters" | "visible" | "pairs";

/** A cluster-pair kernel: its WGSL and its storage bindings after the uniform. */
export interface VsmClusterPairKernel {
  readonly label: string;
  readonly code: string;
  readonly storage: readonly (readonly [VsmClusterPairResource, "read" | "storage"])[];
}

const PAIR_DECLARATIONS: Record<VsmClusterPairResource, (write: boolean) => string> = {
  clusterArgs: () => "array<u32>",
  lists: () => "array<VsmList>",
  items: () => "array<VsmItem>",
  maps: () => "array<VsmMap>",
  header: (w) => (w ? "VsmClusterPairsAtomic" : "VsmClusterPairs"),
  dispatch: () => "array<u32>",
  drawArgs: () => "array<u32>",
  instances: () => "array<ClusterInstance>",
  clusters: () => "array<Cluster>",
  visible: () => "array<ClusterVisible>",
  pairs: () => "array<VsmPair>",
};

function clusterPairKernel(label: string, storage: VsmClusterPairKernel["storage"], helpers: readonly string[], body: string): VsmClusterPairKernel {
  const lines = [
    vsmWgsl(),
    clusterWgsl(),
    VSM_RULES.text("wgsl"),
    `@group(0) @binding(0) var<uniform> params: VsmClusterPairParams;`,
    ...storage.map(([name, kind], i) => `@group(0) @binding(${i + 1}) var<storage, ${kind === "read" ? "read" : "read_write"}> ${name}: ${PAIR_DECLARATIONS[name](kind === "storage")};`),
    ...helpers,
    body,
  ];
  return { label, code: lines.join("\n\n"), storage };
}

/**
 * `CLUSTER_PREP` (one invocation): this view's header, from the cluster pipeline's arguments of its opaque shadow bins
 * (still casters', movers'; `params`' words, `VSM_NONE` for a bin that doesn't exist) and the render and compose lists'
 * lengths; the pair counts cleared; and `CLUSTER_PAIRS`' dispatch (`vsmClusterPairGroups` across, `vsmClusterPairRows`
 * down).
 */
export const CLUSTER_PREP_KERNEL = clusterPairKernel(
  "vsm cluster prep",
  [
    ["clusterArgs", "read"],
    ["lists", "read"],
    ["header", "storage"],
    ["dispatch", "storage"],
  ],
  [],
  `
fn listLength(l: u32) -> u32 {
  return min(lists[l].count, lists[l].capacity);
}

@compute @workgroup_size(1)
fn main() {
  var stillFirst = 0u;
  var stillCount = 0u;
  if (params.stillArgs != VSM_NONE) {
    stillCount = clusterArgs[params.stillArgs + CLUSTER_DRAW_ARGS_INSTANCE_COUNT];
    stillFirst = clusterArgs[params.stillArgs + CLUSTER_DRAW_ARGS_FIRST_INSTANCE];
  }
  var movingFirst = 0u;
  var movingCount = 0u;
  if (params.movingArgs != VSM_NONE) {
    movingCount = clusterArgs[params.movingArgs + CLUSTER_DRAW_ARGS_INSTANCE_COUNT];
    movingFirst = clusterArgs[params.movingArgs + CLUSTER_DRAW_ARGS_FIRST_INSTANCE];
  }
  let rendered = listLength(VSM_LIST_RENDER);
  let composed = listLength(VSM_LIST_COMPOSE);
  header.stillFirst = stillFirst;
  header.stillCount = stillCount;
  header.movingFirst = movingFirst;
  header.movingCount = movingCount;
  header.rendered = rendered;
  header.composed = composed;
  atomicStore(&header.staticPairs, 0u);
  atomicStore(&header.compositePairs, 0u);
  atomicStore(&header.dropped, 0u);
  header.capacity = params.capacity;
  dispatch[0] = vsmClusterPairGroups(stillCount, movingCount);
  dispatch[1] = vsmClusterPairRows(rendered, composed, stillCount, movingCount);
  dispatch[2] = 1u;
}
`,
);

/**
 * `CLUSTER_PAIRS` (indirect, `CLUSTER_PREP`'s grid: visible clusters across, the render list's then the compose list's
 * items down): a render-list page takes the still casters' visible clusters (static pool), a compose-list page the
 * movers' (composite pool), each where the cluster's world box reaches the page's rectangle in its map
 * (`vsmBoxBounds`, `vsmPageRect`, `vsmOverlaps`: the classic casters' test, `CULL`). The pair (visible slot, entry, map,
 * pool) goes to its pool's half of `pairs`; past it, dropped and counted.
 */
export const CLUSTER_PAIRS_KERNEL = clusterPairKernel(
  "vsm cluster pairs",
  [
    ["header", "storage"],
    ["lists", "read"],
    ["items", "read"],
    ["maps", "read"],
    ["instances", "read"],
    ["clusters", "read"],
    ["visible", "read"],
    ["pairs", "storage"],
  ],
  [BOX_BOUNDS_WGSL],
  `
/** A model box through \`m\` (centre and extent, Arvo 1990). */
fn worldBox(m: mat4x4f, lo: vec3f, hi: vec3f) -> array<vec3f, 2> {
  let centre = (m * vec4f((lo + hi) * 0.5, 1.0)).xyz;
  let e = (hi - lo) * 0.5;
  let extent = abs(m[0].xyz) * e.x + abs(m[1].xyz) * e.y + abs(m[2].xyz) * e.z;
  return array<vec3f, 2>(centre - extent, centre + extent);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) group: vec3u) {
  let rendered = header.rendered;
  let slot = vsmClusterPairSlot(id.x, group.y, rendered, header.stillFirst, header.stillCount, header.movingFirst, header.movingCount);
  if (slot < 0) { return; }
  var item: VsmItem;
  if (group.y < rendered) {
    item = items[lists[VSM_LIST_RENDER].first + group.y];
  } else {
    if (group.y - rendered >= header.composed) { return; }
    item = items[lists[VSM_LIST_COMPOSE].first + group.y - rendered];
  }
  let seen = visible[u32(slot)];
  let cluster = clusters[seen.cluster];
  let box = worldBox(instances[seen.instance].world, cluster.boxMin, cluster.boxMax);
  let m = item.map;
  if (!vsmOverlaps(vsmBoxBounds(m, box[0], box[1]), vsmPageRect(m, item.entry - maps[m].table))) { return; }
  let pool = vsmClusterPairPool(group.y, rendered);
  var reserved = 0u;
  if (pool == VSM_POOL_STATIC) {
    reserved = atomicAdd(&header.staticPairs, 1u);
  } else {
    reserved = atomicAdd(&header.compositePairs, 1u);
  }
  let at = vsmClusterPairAt(pool, reserved, header.capacity);
  if (at < 0) {
    atomicAdd(&header.dropped, 1u);
    return;
  }
  pairs[u32(at)] = VsmPair(u32(slot), item.entry, m, pool);
}
`,
);

/**
 * `CLUSTER_FINISH` (one invocation): the two `drawIndirect` records the raster draws the pairs with (static pool's,
 * composite pool's): a cluster's vertices (`CLUSTER_DRAW_VERTICES`) an instance, an instance a pair, from each pool's
 * half (the raster's uniform says where it starts).
 */
export const CLUSTER_FINISH_KERNEL = clusterPairKernel(
  "vsm cluster finish",
  [
    ["header", "read"],
    ["drawArgs", "storage"],
  ],
  [],
  `
@compute @workgroup_size(1)
fn main() {
  let counts = array<u32, 2>(header.staticPairs, header.compositePairs);
  for (var p = 0u; p < 2u; p++) {
    drawArgs[p * 4u] = ${CLUSTER_DRAW_VERTICES}u;
    drawArgs[p * 4u + 1u] = vsmClusterPairDrawn(counts[p], header.capacity);
    drawArgs[p * 4u + 2u] = 0u;
    drawArgs[p * 4u + 3u] = 0u;
  }
}
`,
);
