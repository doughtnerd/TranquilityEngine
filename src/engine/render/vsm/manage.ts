/**
 * The page management kernels (ADR 0782 §3, wave-1 task T3): what a page-table entry becomes at a frame's start, and
 * per view the request lists, the LRU reclaim list, allocation, the render list (coarsest first, cut at
 * `pagesPerFrame`) and the compose list. WGSL plumbing over `rules.ts`'s rules; `pool.ts` lays out the buffers they
 * use and `shadows.ts` records them. Internal: not public API.
 *
 * **Frame start** (`FRAME_ENTRIES`, once a frame, before invalidation and marking; 2D: entries across, maps down):
 * a released map's entries, and a scrolled sun level's entries whose page left the window, give their static page back
 * to the free stack (`EVICTED`); every other live entry loses `RENDERED`, shifts `MOVER` into `MOVER_LAST`, loses
 * `VALID` when its map is invalidated whole (`INVALIDATED`), and loses its composite page (an index into last frame's
 * compose list, which is gone). An entry whose page is reclaimed loses its composite page too.
 *
 * **A view** (after its marking), in order:
 * 1. `RESET` empties the lists (not `FREE`), the buckets, the bins and the maps' work counts.
 * 2. `VIEW_ENTRIES` (2D as above): each requested entry's bit is cleared and counted (`REQUESTED`), its page touched
 *    (`PHYSICAL.USED` = frame), its composite page cleared; it goes to `NEED` or `DRAW` (`vsmEntryList`), and to `MOVERS`
 *    when a mover touched it this frame or last.
 * 3. `AGE_COUNT`, `AGE_PREFIX`, `AGE_SCATTER` over the static pages: pages unrequested for `EVICT_FRAMES` go to
 *    `RECLAIM` by age bucket, oldest first (`vsmAgeBucket`).
 * 4. `ARM`, then `ALLOCATE` over `NEED` (indirect): item `i` takes the free stack's `i`-th page from the top, then the
 *    reclaim list's (its old owner loses it), else counts a failure (it reads coarser); taken entries join `DRAW`.
 * 5. `ARM`, `RENDER_COUNT` over `DRAW` (indirect) counts ranks, `RENDER_PREFIX` orders them coarsest first and lowers
 *    the free stack by what step 4 took, `RENDER_SCATTER` (indirect) writes the first `pagesPerFrame` into `RENDER`,
 *    marks them `RENDERED | VALID` and counts them per map (`mapWork`), and counts the rest `PENDING`.
 * 6. `ARM`, `COMPOSE` over `MOVERS` (indirect): valid pages get a composite page, up to the composite pool.
 * Then `cull.ts` (pairs, bins) and `FINISH` (the quads' arguments, the counters).
 *
 * References: Sundial (MIT, `124a4fd`) `kernels.ts:41` (age before reclaim), `kernels.ts:300-420` (allocation from a
 * free list); Unreal's VSM documentation (cached pages, invalidation).
 */
import { MAP_ENTRIES_WGSL, RESERVE_WGSL, vsmKernel, type VsmKernelSpec } from "./kernel";


/** The map and its entry this invocation takes, in the 2D entry grid (entries across, maps down). */
const ENTRY_GRID = `
struct Slot { map: u32, index: u32, entry: u32, ok: bool }

fn entrySlot(group: vec3u, lane: u32, live: u32) -> Slot {
  let m = group.y;
  let index = group.x * WORKGROUP + lane;
  if (m >= params.maps || (maps[m].flags & live) == 0u || index >= vsmMapEntries(m)) { return Slot(m, index, 0u, false); }
  return Slot(m, index, maps[m].table + index, true);
}
`;

export const FRAME_ENTRIES_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm frame entries",
  [
    ["maps", "read"],
    ["pageTable", "storage"],
    ["lists", "storage"],
    ["pages", "storage"],
    ["physical", "storage"],
    ["counters", "storage"],
  ],
  [MAP_ENTRIES_WGSL, ENTRY_GRID],
  `
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let s = entrySlot(group, lane, VSM_MAP_LIVE | VSM_MAP_RELEASE);
  if (!s.ok) { return; }
  let flags = maps[s.map].flags;
  let word = atomicLoad(&pageTable[s.entry].staticPage);
  var release = (flags & VSM_MAP_RELEASE) != 0u;
  if (!release && maps[s.map].kind == VSM_MAP_SUN && (flags & VSM_MAP_SCROLLED) != 0u) {
    let sx = i32(s.index & 127u);
    let sy = i32(s.index >> 7u);
    release = vsmScrolledOut(sx, maps[s.map].originX, maps[s.map].previousX) || vsmScrolledOut(sy, maps[s.map].originY, maps[s.map].previousY);
  }
  if (release) {
    if ((word & VSM_ALLOCATED) != 0u) {
      let page = word & VSM_PAGE_MASK;
      let top = atomicAdd(&lists[VSM_LIST_FREE].count, 1u);
      pages[lists[VSM_LIST_FREE].first + top] = page;
      physical[page].owner = VSM_NONE;
      atomicAdd(&counters[0].evicted, 1u);
    }
    atomicStore(&pageTable[s.entry].staticPage, VSM_NO_PAGE);
    pageTable[s.entry].composite = VSM_NO_PAGE;
    return;
  }
  let invalidate = (flags & VSM_MAP_INVALIDATE) != 0u;
  if (invalidate && (word & VSM_VALID) != 0u) { atomicAdd(&counters[0].invalidated, 1u); }
  atomicStore(&pageTable[s.entry].staticPage, vsmAfterFrame(word, invalidate));
  // Last frame's compose list is gone: no entry keeps an index into it.
  pageTable[s.entry].composite = VSM_NO_PAGE;
}
`,
);

export const RESET_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm reset",
  [
    ["lists", "storage"],
    ["buckets", "storage"],
    ["bins", "storage"],
    ["mapWork", "storage"],
  ],
  [],
  `
@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) lane: u32) {
  if (lane < VSM_LISTS && lane != VSM_LIST_FREE) {
    atomicStore(&lists[lane].count, 0u);
    atomicStore(&lists[lane].dropped, 0u);
  }
  if (lane < VSM_RANKS + VSM_AGE_BUCKETS) {
    atomicStore(&buckets[lane].count, 0u);
    atomicStore(&buckets[lane].cursor, 0u);
    buckets[lane].start = 0u;
  }
  for (var b = lane; b < params.bins; b += WORKGROUP) {
    atomicStore(&bins[b].count, 0u);
    atomicStore(&bins[b].cursor, 0u);
  }
  for (var m = lane; m < params.maps; m += WORKGROUP) { atomicStore(&mapWork[m], 0u); }
}
`,
);

export const VIEW_ENTRIES_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm view entries",
  [
    ["maps", "read"],
    ["pageTable", "storage"],
    ["requests", "storage"],
    ["physical", "storage"],
    ["lists", "storage"],
    ["items", "storage"],
    ["counters", "storage"],
  ],
  [MAP_ENTRIES_WGSL, ENTRY_GRID, RESERVE_WGSL],
  `
fn push(l: u32, entry: u32, m: u32) {
  let at = vsmReserve(l);
  if (at != VSM_NONE) { items[at] = VsmItem(entry, m); }
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let s = entrySlot(group, lane, VSM_MAP_LIVE);
  if (!s.ok) { return; }
  let bit = 1u << (s.entry & 31u);
  if ((atomicLoad(&requests[s.entry >> 5u]) & bit) == 0u) { return; }
  atomicAnd(&requests[s.entry >> 5u], ~bit);
  atomicAdd(&counters[0].requested, 1u);
  let word = atomicLoad(&pageTable[s.entry].staticPage);
  if ((word & VSM_ALLOCATED) != 0u) { physical[word & VSM_PAGE_MASK].used = params.frame; }
  pageTable[s.entry].composite = VSM_NO_PAGE;
  let l = vsmEntryList(word);
  if (l >= 0) { push(u32(l), s.entry, s.map); }
  if (vsmComposes(word)) { push(VSM_LIST_MOVERS, s.entry, s.map); }
}
`,
);

/** The age bucket of static page `p`, or −1 (free, or touched within `EVICT_FRAMES`). Needs `physical`. */
const AGE_WGSL = `
fn ageOf(p: u32) -> i32 {
  if (p >= params.staticPages || physical[p].owner == VSM_NONE) { return -1; }
  return vsmAgeBucket(i32(params.frame - physical[p].used), i32(params.evictFrames));
}
`;

export const AGE_COUNT_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm age count",
  [
    ["physical", "read"],
    ["buckets", "storage"],
  ],
  [AGE_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let b = ageOf(itemOf(id, grid));
  if (b >= 0) { atomicAdd(&buckets[VSM_RANKS + u32(b)].count, 1u); }
}
`,
);

export const AGE_PREFIX_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm age prefix",
  [
    ["buckets", "storage"],
    ["lists", "storage"],
  ],
  [],
  `
@compute @workgroup_size(1)
fn main() {
  var start = 0u;
  for (var b = 0u; b < VSM_AGE_BUCKETS; b++) {
    buckets[VSM_RANKS + b].start = start;
    start += atomicLoad(&buckets[VSM_RANKS + b].count);
  }
  atomicStore(&lists[VSM_LIST_RECLAIM].count, min(start, lists[VSM_LIST_RECLAIM].capacity));
}
`,
);

export const AGE_SCATTER_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm age scatter",
  [
    ["physical", "read"],
    ["buckets", "storage"],
    ["lists", "read"],
    ["pages", "storage"],
  ],
  [AGE_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let p = itemOf(id, grid);
  let b = ageOf(p);
  if (b < 0) { return; }
  let bucket = VSM_RANKS + u32(b);
  let at = buckets[bucket].start + atomicAdd(&buckets[bucket].cursor, 1u);
  if (at < lists[VSM_LIST_RECLAIM].capacity) { pages[lists[VSM_LIST_RECLAIM].first + at] = p; }
}
`,
);

/**
 * Each list's dispatch arguments from its count (`vsmGroupsX`/`Y`), `CULL`'s (casters across, the render items down)
 * and `CULL_MOVERS`' (the movers across, the compose items down: ADR 0794). Written into `dispatch` (the lists' headers' twin): the indirect dispatches read it while their
 * kernels bind `lists` read-write.
 */
export const ARM_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm arm",
  [
    ["lists", "read"],
    ["dispatch", "storage"],
  ],
  [],
  `
@compute @workgroup_size(16)
fn main(@builtin(local_invocation_index) lane: u32) {
  if (lane >= VSM_LISTS) { return; }
  if (lane == VSM_LIST_CULL) {
    let rows = min(lists[VSM_LIST_RENDER].count, lists[VSM_LIST_RENDER].capacity);
    dispatch[lane].dispatchX = select(vsmGroupsX(params.casters), 0u, rows == 0u);
    dispatch[lane].dispatchY = max(rows, 1u);
    dispatch[lane].dispatchZ = 1u;
    return;
  }
  if (lane == VSM_LIST_CULL_MOVERS) {
    let rows = min(lists[VSM_LIST_COMPOSE].count, lists[VSM_LIST_COMPOSE].capacity);
    dispatch[lane].dispatchX = select(vsmGroupsX(params.movers), 0u, rows == 0u);
    dispatch[lane].dispatchY = max(rows, 1u);
    dispatch[lane].dispatchZ = 1u;
    return;
  }
  let n = min(lists[lane].count, lists[lane].capacity);
  dispatch[lane].dispatchX = vsmGroupsX(n);
  dispatch[lane].dispatchY = vsmGroupsY(n);
  dispatch[lane].dispatchZ = 1u;
}
`,
);

/** List `l`'s items this frame (its count, up to its capacity). Needs `lists`, read-write or read-only. */
const LIST_ITEM_WGSL = `
fn listCount(l: u32) -> u32 {
  return min(atomicLoad(&lists[l].count), lists[l].capacity);
}
`;
const LIST_ITEM_READ_WGSL = `
fn listCount(l: u32) -> u32 {
  return min(lists[l].count, lists[l].capacity);
}
`;

export const ALLOCATE_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm allocate",
  [
    ["lists", "storage"],
    ["items", "storage"],
    ["pages", "read"],
    ["physical", "storage"],
    ["pageTable", "storage"],
    ["counters", "storage"],
  ],
  [LIST_ITEM_WGSL, RESERVE_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= listCount(VSM_LIST_NEED)) { return; }
  let item = items[lists[VSM_LIST_NEED].first + i];
  let free = i32(atomicLoad(&lists[VSM_LIST_FREE].count));
  let reclaim = i32(listCount(VSM_LIST_RECLAIM));
  var page = VSM_NONE;
  let f = vsmTakeFree(i32(i), free);
  if (f >= 0) {
    page = pages[lists[VSM_LIST_FREE].first + u32(f)];
  } else {
    let r = vsmTakeReclaim(i32(i), free, reclaim);
    if (r < 0) {
      atomicAdd(&counters[0].failures, 1u);
      return;
    }
    page = pages[lists[VSM_LIST_RECLAIM].first + u32(r)];
    let old = physical[page].owner;
    atomicStore(&pageTable[old].staticPage, vsmEvicted(atomicLoad(&pageTable[old].staticPage)));
    pageTable[old].composite = VSM_NO_PAGE;
    atomicAdd(&counters[0].evicted, 1u);
  }
  physical[page] = VsmPhysical(item.entry, params.frame);
  atomicStore(&pageTable[item.entry].staticPage, vsmAllocated(atomicLoad(&pageTable[item.entry].staticPage), page));
  atomicAdd(&counters[0].allocated, 1u);
  let at = vsmReserve(VSM_LIST_DRAW);
  if (at != VSM_NONE) { items[at] = item; }
}
`,
);

/** A `DRAW` item's render rank (`vsmRenderRank`). Needs `maps`. */
const RANK_WGSL = `
fn rankOf(item: VsmItem) -> u32 {
  return u32(vsmRenderRank(i32(maps[item.map].kind), i32(maps[item.map].rankBase), i32(item.entry - maps[item.map].table)));
}
`;

export const RENDER_COUNT_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm render count",
  [
    ["lists", "read"],
    ["items", "read"],
    ["maps", "read"],
    ["buckets", "storage"],
  ],
  [LIST_ITEM_READ_WGSL, RANK_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= listCount(VSM_LIST_DRAW)) { return; }
  atomicAdd(&buckets[rankOf(items[lists[VSM_LIST_DRAW].first + i])].count, 1u);
}
`,
);

export const RENDER_PREFIX_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm render prefix",
  [
    ["buckets", "storage"],
    ["lists", "storage"],
    ["counters", "storage"],
  ],
  [LIST_ITEM_WGSL],
  `
@compute @workgroup_size(1)
fn main() {
  // Coarsest first: rank \`RANKS − 1\` starts at 0.
  var start = 0u;
  for (var r = i32(VSM_RANKS) - 1; r >= 0; r--) {
    buckets[r].start = start;
    start += atomicLoad(&buckets[r].count);
  }
  let taken = min(start, params.pagesPerFrame);
  atomicStore(&lists[VSM_LIST_RENDER].count, taken);
  atomicAdd(&counters[0].pending, start - taken);
  // What allocation took from the free stack's top.
  let free = atomicLoad(&lists[VSM_LIST_FREE].count);
  atomicStore(&lists[VSM_LIST_FREE].count, vsmFreeAfter(free, listCount(VSM_LIST_NEED)));
}
`,
);

export const RENDER_SCATTER_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm render scatter",
  [
    ["lists", "read"],
    ["items", "storage"],
    ["maps", "read"],
    ["buckets", "storage"],
    ["pageTable", "storage"],
    ["mapWork", "storage"],
    ["counters", "storage"],
  ],
  [LIST_ITEM_READ_WGSL, RANK_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= listCount(VSM_LIST_DRAW)) { return; }
  let item = items[lists[VSM_LIST_DRAW].first + i];
  let r = rankOf(item);
  let at = buckets[r].start + atomicAdd(&buckets[r].cursor, 1u);
  if (!vsmRenderTaken(at, params.pagesPerFrame)) { return; }
  items[lists[VSM_LIST_RENDER].first + at] = item;
  atomicOr(&pageTable[item.entry].staticPage, VSM_RENDERED | VSM_VALID);
  atomicAdd(&mapWork[item.map], 1u);
  atomicAdd(&counters[0].drawn, 1u);
}
`,
);

export const COMPOSE_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm compose",
  [
    ["lists", "storage"],
    ["items", "storage"],
    ["pageTable", "storage"],
    ["counters", "storage"],
  ],
  [LIST_ITEM_WGSL, RESERVE_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= listCount(VSM_LIST_MOVERS)) { return; }
  let item = items[lists[VSM_LIST_MOVERS].first + i];
  if (!vsmComposable(atomicLoad(&pageTable[item.entry].staticPage))) { return; }
  let at = vsmReserve(VSM_LIST_COMPOSE);
  if (at == VSM_NONE) {
    atomicAdd(&counters[0].failures, 1u);
    return;
  }
  items[at] = item;
  pageTable[item.entry].composite = at - lists[VSM_LIST_COMPOSE].first;
  atomicAdd(&counters[0].composed, 1u);
}
`,
);

export const FINISH_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm finish",
  [
    ["lists", "storage"],
    ["quadArgs", "storage"],
    ["counters", "storage"],
  ],
  [LIST_ITEM_WGSL],
  `
@compute @workgroup_size(1)
fn main() {
  quadArgs[VSM_QUAD_CLEAR] = VsmQuadArgs(VSM_QUAD_VERTICES, listCount(VSM_LIST_RENDER), 0u, 0u);
  quadArgs[VSM_QUAD_COMPOSE] = VsmQuadArgs(VSM_QUAD_VERTICES, listCount(VSM_LIST_COMPOSE), 0u, 0u);
  atomicAdd(&counters[0].pairs, listCount(VSM_LIST_PAIRS));
  atomicAdd(&counters[0].pairsDropped, atomicLoad(&lists[VSM_LIST_PAIRS].dropped));
  atomicStore(&counters[0].resident, params.staticPages - atomicLoad(&lists[VSM_LIST_FREE].count));
  counters[0].lodBias = params.pressureBias;
}
`,
);
