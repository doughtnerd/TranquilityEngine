/**
 * The invalidation kernel (ADR 0782 §3 step 1, wave-1 task T5): each of the frame's dirty boxes (`casters.ts` uploads
 * them) against each live map. A still caster's box clears `VALID` on every entry under it (`INVALIDATED` counts those
 * that were valid), so those pages are drawn again; a mover's box sets `MOVER` (`vsmDirtyKeep`, `vsmDirtyAdd`), so the
 * pages under it are composed. A sun level takes the pages of the box's light-space rectangle inside its window
 * (`vsmPageFirst`, `vsmPageLast`); a local map, the pages under the box's ndc rectangle in every mip (the whole map when
 * the box reaches behind the light's plane). Runs once a frame after `FRAME_ENTRIES`, which shifted last frame's movers
 * into `MOVER_LAST`. 2D: boxes across, maps down. Internal: not public API.
 *
 * A box at a fine level spans at most the level's window (128 × 128 pages) and one invocation walks it: a ground plane
 * that changes costs one long invocation a level. Split it across invocations if profiles say so (wave 3).
 *
 * References: Unreal's VSM documentation (cache invalidation by instance bounds).
 */
import { BOX_BOUNDS_WGSL, vsmKernel, type VsmKernelSpec } from "./kernel";
import { LOCAL_MIPS } from "./pageMath";

export const INVALIDATE_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm invalidate",
  [
    ["maps", "read"],
    ["dirty", "read"],
    ["pageTable", "storage"],
    ["counters", "storage"],
  ],
  [BOX_BOUNDS_WGSL],
  `
fn touch(e: u32, keep: u32, add: u32) {
  let old = atomicAnd(&pageTable[e].staticPage, keep);
  if ((old & ~keep & VSM_VALID) != 0u) { atomicAdd(&counters[0].invalidated, 1u); }
  if (add != 0u) { atomicOr(&pageTable[e].staticPage, add); }
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let m = group.y;
  let d = group.x * WORKGROUP + lane;
  if (m >= params.maps || d >= params.dirty || (maps[m].flags & VSM_MAP_LIVE) == 0u) { return; }
  let box = dirty[d];
  let keep = vsmDirtyKeep(box.kind);
  let add = vsmDirtyAdd(box.kind);
  let b = vsmBoxBounds(m, box.boxMin, box.boxMax);
  if (b.x > b.z || b.y > b.w) { return; }
  let table = maps[m].table;
  if (maps[m].kind == VSM_MAP_SUN) {
    let width = vsmLevelPageWidth(i32(maps[m].level));
    let x0 = vsmPageFirst(b.x, width, maps[m].originX);
    let x1 = vsmPageLast(b.z, width, maps[m].originX);
    let y0 = vsmPageFirst(b.y, width, maps[m].originY);
    let y1 = vsmPageLast(b.w, width, maps[m].originY);
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) { touch(table + u32(vsmSunEntry(x, y)), keep, add); }
    }
    return;
  }
  for (var mip = 0; mip < ${LOCAL_MIPS}; mip++) {
    let pages = vsmMipPages(mip);
    let x0 = vsmNdcPage(b.x, pages);
    let x1 = vsmNdcPage(b.z, pages);
    let y0 = vsmNdcPage(b.y, pages);
    let y1 = vsmNdcPage(b.w, pages);
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) { touch(table + u32(vsmLocalEntry(mip, x, y)), keep, add); }
    }
  }
}
`,
);
