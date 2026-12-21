/**
 * Marking (ADR 0782 §2, wave-1 task T4): which pages a view needs, from its depth, as bits in the request mask; the
 * coarse pages every frame keeps; and each 8 × 8 tile's mask of the view's local lights (`tileMasks`, read by the
 * projection). WGSL plumbing over `rules.ts`'s rules; `shadows.ts` records them. Internal: not public API.
 *
 * **`MARK`** (per view, after its geometry pass): one 8 × 8 workgroup a tile of the internal viewport. Every pixel reads
 * its depth for the tile's depth range; the slots' screen rectangles and depth ranges against the tile give its light
 * mask (`vsmTileHit`). Then one pixel per `stride`² cell, rotating through the cell over frames (`vsmMarked`; G0: stride
 * 2 cost 0.13 ms against 0.45 ms at 1440p for 6% fewer pages), rebuilds its world position (`vsmPixelNdc`,
 * `vsmForward`: `contactShadowMarch.ts`'s rays), and requests:
 * - the sun's page at the level its footprint asks for (`vsmSunLevel`), or the first coarser level whose window holds it;
 * - each light of the tile's mask it is in range of: the face it lies in (`vsmLocalMap`), the mip its footprint asks
 *   for at its distance (`vsmLocalMip`), the page under it (`vsmNdcPage`).
 *
 * **`MARK_FROXELS`** (per view with a volumetric fog grid, after `MARK`; ADR 0812, as Unreal's page marking from
 * froxels): one invocation a froxel column, 8 × 8 a workgroup. The column's furthest surface among its centre and
 * corners (or the grid's end where any of them sees no surface) bounds it; every slice in front of that, at its near and
 * far depth (`vsmSliceAt`: each boundary between slices once, as one slice's far depth is the next's near), requests the
 * sun's page under the column's centre at the level of the froxel's width there (`vsmFroxelFootprint`), skipping a
 * request equal to the column's last. The fog's lookup asks for the same level, so it
 * reads pages as fine as its froxels instead of the coarse level's.
 *
 * **`COARSE`** (once a frame, before the views): a workgroup a map; the sun level `coarseLevel` requests its 8 × 8
 * pages around the window's centre (`vsmCoarseOffset`), and every live local map its last mip's single page, so every
 * receiver within `shadowDistance` reads something while finer pages arrive.
 *
 * References: Unreal's VSM documentation (marking from the depth buffer, coarse pages; coarse pages serve volumetric
 * fog only until it marks its own pages); Sundial (MIT, `124a4fd`)
 * `kernels.ts:678-707` (level from the footprint).
 */
import { REQUEST_WGSL, vsmKernel, type VsmKernelSpec } from "./kernel";
import { LOCAL_ENTRIES } from "./pageMath";

export const MARK_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm mark",
  [
    ["maps", "read"],
    ["lights", "read"],
    ["requests", "storage"],
    ["tileMasks", "storage"],
  ],
  [REQUEST_WGSL],
  `
var<workgroup> tileNear: atomic<u32>;
var<workgroup> tileFar: atomic<u32>;
var<workgroup> tileLights: atomic<u32>;

fn markSun(world: vec3f, footprint: f32) {
  if (params.sunMap == VSM_NONE || params.sunLevels == 0u) { return; }
  let first = i32(maps[params.sunMap].level);
  let last = first + i32(params.sunLevels) - 1;
  var k = vsmSunLevel(footprint, first, last, params.sunBias);
  loop {
    if (k > last) { return; }
    let m = params.sunMap + u32(k - first);
    let p = (maps[m].toLight * vec4f(world, 1.0)).xy;
    let width = vsmLevelPageWidth(k);
    let x = i32(floor(p.x / width));
    let y = i32(floor(p.y / width));
    if (vsmInWindow(x, maps[m].originX) && vsmInWindow(y, maps[m].originY)) {
      vsmRequest(maps[m].table + u32(vsmSunEntry(x, y)));
      return;
    }
    k += 1;
  }
}

fn markLocal(world: vec3f, footprint: f32, slot: u32) {
  let light = lights[params.firstLight + slot];
  let d = world - light.position;
  if (dot(d, d) > light.range * light.range) { return; }
  let m = u32(vsmLocalMap(i32(light.firstMap), i32(light.kind), d));
  let clip = maps[m].toLight * vec4f(world, 1.0);
  if (clip.w <= 0.0) { return; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) { return; }
  let mip = vsmLocalMip(footprint, clip.w, maps[m].texel, params.localBias);
  let pages = vsmMipPages(mip);
  vsmRequest(maps[m].table + u32(vsmLocalEntry(mip, vsmNdcPage(ndc.x, pages), vsmNdcPage(ndc.y, pages))));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(workgroup_id) tile: vec3u, @builtin(local_invocation_id) local: vec3u, @builtin(local_invocation_index) lane: u32) {
  if (lane == 0u) {
    atomicStore(&tileNear, 0x7f7fffffu);
    atomicStore(&tileFar, 0u);
    atomicStore(&tileLights, 0u);
  }
  workgroupBarrier();
  let corner = params.viewport.xy + tile.xy * VSM_TILE;
  let px = corner.x + local.x;
  let py = corner.y + local.y;
  let inside = px < params.viewport.x + params.viewport.z && py < params.viewport.y + params.viewport.w;
  var z = 0.0;
  if (inside) { z = textureLoad(depth, vec2u(px, py), 0).r; }
  let surface = vsmIsSurface(z, params.far);
  // Positive floats order as their bits.
  if (surface) {
    atomicMin(&tileNear, bitcast<u32>(z));
    atomicMax(&tileFar, bitcast<u32>(z));
  }
  workgroupBarrier();
  let far = atomicLoad(&tileFar);
  if (lane < min(params.lights, VSM_MAX_SLOTS) && far != 0u) {
    let light = lights[params.firstLight + lane];
    let box = vec4f(f32(corner.x), f32(corner.y), f32(corner.x + VSM_TILE), f32(corner.y + VSM_TILE));
    if (vsmTileHit(light.rect, box, bitcast<f32>(atomicLoad(&tileNear)), bitcast<f32>(far), light.depthMin, light.depthMax)) {
      atomicOr(&tileLights, 1u << lane);
    }
  }
  workgroupBarrier();
  var mask = atomicLoad(&tileLights);
  if (lane == 0u) { tileMasks[tile.y * params.tilesX + tile.x] = mask; }
  if (!surface || !vsmMarked(i32(px), i32(py), i32(params.frame), i32(params.stride))) { return; }
  let size = vec2f(f32(params.viewport.z), f32(params.viewport.w));
  let nx = vsmPixelNdc(f32(px), f32(params.viewport.x), size.x);
  let ny = vsmPixelNdc(f32(py), f32(params.viewport.y), size.y);
  let forward = vec4f(vsmForward(z, nx, params.rayX), vsmForward(z, ny, params.rayY), z, 1.0);
  let world = (params.toWorld * forward).xyz;
  let footprint = vsmFootprint(z, params.footprint, params.footprintBase);
  markSun(world, footprint);
  while (mask != 0u) {
    let slot = firstTrailingBit(mask);
    mask &= mask - 1u;
    markLocal(world, footprint, slot);
  }
}
`,
  true,
);

export const COARSE_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm coarse",
  [
    ["maps", "read"],
    ["requests", "storage"],
  ],
  [REQUEST_WGSL],
  `
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let m = group.x;
  if (m >= params.maps || (maps[m].flags & VSM_MAP_LIVE) == 0u) { return; }
  if (maps[m].kind == VSM_MAP_SUN) {
    if (maps[m].level != params.coarseLevel) { return; }
    let x = maps[m].originX + vsmCoarseOffset(i32(lane), 0);
    let y = maps[m].originY + vsmCoarseOffset(i32(lane), 1);
    vsmRequest(maps[m].table + u32(vsmSunEntry(x, y)));
    return;
  }
  if (lane == 0u) { vsmRequest(maps[m].table + ${LOCAL_ENTRIES - 1}u); }
}
`,
);

/** ADR 0812: the sun's pages a view's volumetric fog froxels read (see the header). */
export const MARK_FROXELS_KERNEL: VsmKernelSpec = vsmKernel(
  "vsm mark froxels",
  [
    ["maps", "read"],
    ["requests", "storage"],
  ],
  [REQUEST_WGSL],
  `
/** The page-table entry of the sun's page under \`world\` at the level \`footprint\` asks for (or the first coarser level whose window holds it), or \`VSM_NONE\`. */
fn froxelSunEntry(world: vec3f, footprint: f32) -> u32 {
  let first = i32(maps[params.sunMap].level);
  let last = first + i32(params.sunLevels) - 1;
  var k = vsmSunLevel(footprint, first, last, params.sunBias);
  loop {
    if (k > last) { return VSM_NONE; }
    let m = params.sunMap + u32(k - first);
    let p = (maps[m].toLight * vec4f(world, 1.0)).xy;
    let width = vsmLevelPageWidth(k);
    let x = i32(floor(p.x / width));
    let y = i32(floor(p.y / width));
    if (vsmInWindow(x, maps[m].originX) && vsmInWindow(y, maps[m].originY)) {
      return maps[m].table + u32(vsmSunEntry(x, y));
    }
    k += 1;
  }
}

/** The view depth at texel \`(x, y)\` of the viewport (clamped into it), or 0 for no surface. */
fn froxelDepth(x: f32, y: f32) -> f32 {
  let v = params.viewport;
  let px = v.x + min(u32(max(x, 0.0)), v.z - 1u);
  let py = v.y + min(u32(max(y, 0.0)), v.w - 1u);
  let z = textureLoad(depth, vec2u(px, py), 0).r;
  return select(0.0, z, vsmIsSurface(z, params.far));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.froxelColumns || id.y >= params.froxelRows) { return; }
  if (params.sunMap == VSM_NONE || params.sunLevels == 0u) { return; }
  let columns = f32(params.froxelColumns);
  let rows = f32(params.froxelRows);
  let size = vec2f(f32(params.viewport.z), f32(params.viewport.w));
  let cell = size / vec2f(columns, rows);
  let x0 = f32(id.x) * cell.x;
  let y0 = f32(id.y) * cell.y;
  // The column's furthest surface: its centre and corners; the grid's end where any of them sees none.
  var bound = 0.0;
  var open = false;
  for (var i = 0u; i < 5u; i++) {
    var t = vec2f(0.5, 0.5);
    if (i > 0u) { t = vec2f(f32(i & 1u), f32((i >> 1u) & 1u)); }
    let z = froxelDepth(x0 + t.x * (cell.x - 1.0), y0 + t.y * (cell.y - 1.0));
    if (z <= 0.0) { open = true; }
    bound = max(bound, z);
  }
  if (open) { bound = params.froxelEnd; }
  let nx = 2.0 * (f32(id.x) + 0.5) / columns - 1.0;
  let ny = 2.0 * (f32(id.y) + 0.5) / rows - 1.0;
  // Each slice's near and far depth is a boundary between slices, and a slice's far one is the next's near: the walk
  // visits every boundary once (boundary b closes slice b − 1), with the grid's part of the depth worked out once.
  let scale = vsmSliceScale(f32(params.froxelSlices), params.froxelStart, params.froxelEnd, params.froxelDistribution);
  var last = VSM_NONE;
  var near = vsmSliceAt(0.0, params.froxelStart, params.froxelDistribution, scale);
  var z = near;
  for (var b = 0u; b <= params.froxelSlices; b++) {
    // \`near\`: where the slice this boundary closes starts (the first boundary: the slice it opens).
    if (near > bound) { break; }
    let world = (params.toWorld * vec4f(vsmForward(z, nx, params.rayX), vsmForward(z, ny, params.rayY), z, 1.0)).xyz;
    let entry = froxelSunEntry(world, vsmFroxelFootprint(z, params.rayX, columns));
    if (entry != VSM_NONE && entry != last) {
      vsmRequest(entry);
      last = entry;
    }
    near = z;
    z = vsmSliceAt(f32(b + 1u), params.froxelStart, params.froxelDistribution, scale);
  }
}
`,
  true,
);
