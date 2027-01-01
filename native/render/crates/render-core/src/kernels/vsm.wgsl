struct VsmPageEntry {
  staticPage: u32,
  composite: u32,
}
struct VsmPageEntryAtomic {
  staticPage: atomic<u32>,
  composite: u32,
}
const VSM_PAGE_ENTRY_WORDS: u32 = 2u;
const VSM_PAGE_ENTRY_STATIC_PAGE: u32 = 0u;
const VSM_PAGE_ENTRY_COMPOSITE: u32 = 1u;
struct VsmMap {
  toLight: mat4x4f,
  kind: u32,
  level: u32,
  table: u32,
  flags: u32,
  originX: i32,
  originY: i32,
  previousX: i32,
  previousY: i32,
  texel: f32,
  light: u32,
  mips: u32,
  rankBase: u32,
  depthNear: f32,
  depthFar: f32,
  castersNear: f32,
  pad1: u32,
}
const VSM_MAP_WORDS: u32 = 32u;
const VSM_MAP_TO_LIGHT: u32 = 0u;
const VSM_MAP_KIND: u32 = 16u;
const VSM_MAP_LEVEL: u32 = 17u;
const VSM_MAP_TABLE: u32 = 18u;
const VSM_MAP_FLAGS: u32 = 19u;
const VSM_MAP_ORIGIN_X: u32 = 20u;
const VSM_MAP_ORIGIN_Y: u32 = 21u;
const VSM_MAP_PREVIOUS_X: u32 = 22u;
const VSM_MAP_PREVIOUS_Y: u32 = 23u;
const VSM_MAP_TEXEL: u32 = 24u;
const VSM_MAP_LIGHT: u32 = 25u;
const VSM_MAP_MIPS: u32 = 26u;
const VSM_MAP_RANK_BASE: u32 = 27u;
const VSM_MAP_DEPTH_NEAR: u32 = 28u;
const VSM_MAP_DEPTH_FAR: u32 = 29u;
const VSM_MAP_CASTERS_NEAR: u32 = 30u;
const VSM_MAP_PAD1: u32 = 31u;
struct VsmLight {
  position: vec3f,
  range: f32,
  rect: vec4f,
  depthMin: f32,
  depthMax: f32,
  firstMap: u32,
  kind: u32,
  softness: f32,
  normalBias: f32,
  pad0: u32,
  pad1: u32,
}
const VSM_LIGHT_WORDS: u32 = 16u;
const VSM_LIGHT_POSITION: u32 = 0u;
const VSM_LIGHT_RANGE: u32 = 3u;
const VSM_LIGHT_RECT: u32 = 4u;
const VSM_LIGHT_DEPTH_MIN: u32 = 8u;
const VSM_LIGHT_DEPTH_MAX: u32 = 9u;
const VSM_LIGHT_FIRST_MAP: u32 = 10u;
const VSM_LIGHT_KIND: u32 = 11u;
const VSM_LIGHT_SOFTNESS: u32 = 12u;
const VSM_LIGHT_NORMAL_BIAS: u32 = 13u;
const VSM_LIGHT_PAD0: u32 = 14u;
const VSM_LIGHT_PAD1: u32 = 15u;
struct VsmCaster {
  world: mat4x4f,
  boxMin: vec3f,
  bin: u32,
  boxMax: vec3f,
  flags: u32,
  geometry: u32,
  material: u32,
  version: u32,
  minLevel: u32,
}
const VSM_CASTER_WORDS: u32 = 28u;
const VSM_CASTER_WORLD: u32 = 0u;
const VSM_CASTER_BOX_MIN: u32 = 16u;
const VSM_CASTER_BIN: u32 = 19u;
const VSM_CASTER_BOX_MAX: u32 = 20u;
const VSM_CASTER_FLAGS: u32 = 23u;
const VSM_CASTER_GEOMETRY: u32 = 24u;
const VSM_CASTER_MATERIAL: u32 = 25u;
const VSM_CASTER_VERSION: u32 = 26u;
const VSM_CASTER_MIN_LEVEL: u32 = 27u;
struct VsmDirty {
  boxMin: vec3f,
  kind: u32,
  boxMax: vec3f,
  pad: u32,
}
const VSM_DIRTY_WORDS: u32 = 8u;
const VSM_DIRTY_BOX_MIN: u32 = 0u;
const VSM_DIRTY_KIND: u32 = 3u;
const VSM_DIRTY_BOX_MAX: u32 = 4u;
const VSM_DIRTY_PAD: u32 = 7u;
struct VsmPhysical {
  owner: u32,
  used: u32,
}
const VSM_PHYSICAL_WORDS: u32 = 2u;
const VSM_PHYSICAL_OWNER: u32 = 0u;
const VSM_PHYSICAL_USED: u32 = 1u;
struct VsmList {
  count: u32,
  dispatchX: u32,
  dispatchY: u32,
  dispatchZ: u32,
  capacity: u32,
  dropped: u32,
  first: u32,
  pad: u32,
}
struct VsmListAtomic {
  count: atomic<u32>,
  dispatchX: u32,
  dispatchY: u32,
  dispatchZ: u32,
  capacity: u32,
  dropped: atomic<u32>,
  first: u32,
  pad: u32,
}
const VSM_LIST_WORDS: u32 = 8u;
const VSM_LIST_COUNT: u32 = 0u;
const VSM_LIST_DISPATCH_X: u32 = 1u;
const VSM_LIST_DISPATCH_Y: u32 = 2u;
const VSM_LIST_DISPATCH_Z: u32 = 3u;
const VSM_LIST_CAPACITY: u32 = 4u;
const VSM_LIST_DROPPED: u32 = 5u;
const VSM_LIST_FIRST: u32 = 6u;
const VSM_LIST_PAD: u32 = 7u;
struct VsmItem {
  entry: u32,
  map: u32,
}
const VSM_ITEM_WORDS: u32 = 2u;
const VSM_ITEM_ENTRY: u32 = 0u;
const VSM_ITEM_MAP: u32 = 1u;
struct VsmBucket {
  count: u32,
  start: u32,
  cursor: u32,
  pad: u32,
}
struct VsmBucketAtomic {
  count: atomic<u32>,
  start: u32,
  cursor: atomic<u32>,
  pad: u32,
}
const VSM_BUCKET_WORDS: u32 = 4u;
const VSM_BUCKET_COUNT: u32 = 0u;
const VSM_BUCKET_START: u32 = 1u;
const VSM_BUCKET_CURSOR: u32 = 2u;
const VSM_BUCKET_PAD: u32 = 3u;
struct VsmPair {
  caster: u32,
  entry: u32,
  map: u32,
  pool: u32,
}
const VSM_PAIR_WORDS: u32 = 4u;
const VSM_PAIR_CASTER: u32 = 0u;
const VSM_PAIR_ENTRY: u32 = 1u;
const VSM_PAIR_MAP: u32 = 2u;
const VSM_PAIR_POOL: u32 = 3u;
struct VsmBin {
  count: u32,
  start: u32,
  cursor: u32,
  indexCount: u32,
  firstIndex: u32,
  baseVertex: i32,
  pad0: u32,
  pad1: u32,
}
struct VsmBinAtomic {
  count: atomic<u32>,
  start: u32,
  cursor: atomic<u32>,
  indexCount: u32,
  firstIndex: u32,
  baseVertex: i32,
  pad0: u32,
  pad1: u32,
}
const VSM_BIN_WORDS: u32 = 8u;
const VSM_BIN_COUNT: u32 = 0u;
const VSM_BIN_START: u32 = 1u;
const VSM_BIN_CURSOR: u32 = 2u;
const VSM_BIN_INDEX_COUNT: u32 = 3u;
const VSM_BIN_FIRST_INDEX: u32 = 4u;
const VSM_BIN_BASE_VERTEX: u32 = 5u;
const VSM_BIN_PAD0: u32 = 6u;
const VSM_BIN_PAD1: u32 = 7u;
struct VsmDrawArgs {
  indexCount: u32,
  instanceCount: u32,
  firstIndex: u32,
  baseVertex: i32,
  firstInstance: u32,
}
const VSM_DRAW_ARGS_WORDS: u32 = 5u;
const VSM_DRAW_ARGS_INDEX_COUNT: u32 = 0u;
const VSM_DRAW_ARGS_INSTANCE_COUNT: u32 = 1u;
const VSM_DRAW_ARGS_FIRST_INDEX: u32 = 2u;
const VSM_DRAW_ARGS_BASE_VERTEX: u32 = 3u;
const VSM_DRAW_ARGS_FIRST_INSTANCE: u32 = 4u;
struct VsmClusterPairs {
  stillFirst: u32,
  stillCount: u32,
  movingFirst: u32,
  movingCount: u32,
  rendered: u32,
  composed: u32,
  staticPairs: u32,
  compositePairs: u32,
  dropped: u32,
  capacity: u32,
  pad0: u32,
  pad1: u32,
}
struct VsmClusterPairsAtomic {
  stillFirst: u32,
  stillCount: u32,
  movingFirst: u32,
  movingCount: u32,
  rendered: u32,
  composed: u32,
  staticPairs: atomic<u32>,
  compositePairs: atomic<u32>,
  dropped: atomic<u32>,
  capacity: u32,
  pad0: u32,
  pad1: u32,
}
const VSM_CLUSTER_PAIRS_WORDS: u32 = 12u;
const VSM_CLUSTER_PAIRS_STILL_FIRST: u32 = 0u;
const VSM_CLUSTER_PAIRS_STILL_COUNT: u32 = 1u;
const VSM_CLUSTER_PAIRS_MOVING_FIRST: u32 = 2u;
const VSM_CLUSTER_PAIRS_MOVING_COUNT: u32 = 3u;
const VSM_CLUSTER_PAIRS_RENDERED: u32 = 4u;
const VSM_CLUSTER_PAIRS_COMPOSED: u32 = 5u;
const VSM_CLUSTER_PAIRS_STATIC_PAIRS: u32 = 6u;
const VSM_CLUSTER_PAIRS_COMPOSITE_PAIRS: u32 = 7u;
const VSM_CLUSTER_PAIRS_DROPPED: u32 = 8u;
const VSM_CLUSTER_PAIRS_CAPACITY: u32 = 9u;
const VSM_CLUSTER_PAIRS_PAD0: u32 = 10u;
const VSM_CLUSTER_PAIRS_PAD1: u32 = 11u;
struct VsmClusterPairParams {
  stillArgs: u32,
  movingArgs: u32,
  capacity: u32,
  pad: u32,
}
const VSM_CLUSTER_PAIR_PARAMS_WORDS: u32 = 4u;
const VSM_CLUSTER_PAIR_PARAMS_STILL_ARGS: u32 = 0u;
const VSM_CLUSTER_PAIR_PARAMS_MOVING_ARGS: u32 = 1u;
const VSM_CLUSTER_PAIR_PARAMS_CAPACITY: u32 = 2u;
const VSM_CLUSTER_PAIR_PARAMS_PAD: u32 = 3u;
struct VsmQuadArgs {
  vertexCount: u32,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
}
const VSM_QUAD_ARGS_WORDS: u32 = 4u;
const VSM_QUAD_ARGS_VERTEX_COUNT: u32 = 0u;
const VSM_QUAD_ARGS_INSTANCE_COUNT: u32 = 1u;
const VSM_QUAD_ARGS_FIRST_VERTEX: u32 = 2u;
const VSM_QUAD_ARGS_FIRST_INSTANCE: u32 = 3u;
struct VsmCounters {
  requested: u32,
  resident: u32,
  allocated: u32,
  drawn: u32,
  composed: u32,
  invalidated: u32,
  evicted: u32,
  failures: u32,
  pairs: u32,
  pairsDropped: u32,
  pending: u32,
  lodBias: f32,
}
struct VsmCountersAtomic {
  requested: atomic<u32>,
  resident: atomic<u32>,
  allocated: atomic<u32>,
  drawn: atomic<u32>,
  composed: atomic<u32>,
  invalidated: atomic<u32>,
  evicted: atomic<u32>,
  failures: atomic<u32>,
  pairs: atomic<u32>,
  pairsDropped: atomic<u32>,
  pending: atomic<u32>,
  lodBias: f32,
}
const VSM_COUNTERS_WORDS: u32 = 12u;
const VSM_COUNTERS_REQUESTED: u32 = 0u;
const VSM_COUNTERS_RESIDENT: u32 = 1u;
const VSM_COUNTERS_ALLOCATED: u32 = 2u;
const VSM_COUNTERS_DRAWN: u32 = 3u;
const VSM_COUNTERS_COMPOSED: u32 = 4u;
const VSM_COUNTERS_INVALIDATED: u32 = 5u;
const VSM_COUNTERS_EVICTED: u32 = 6u;
const VSM_COUNTERS_FAILURES: u32 = 7u;
const VSM_COUNTERS_PAIRS: u32 = 8u;
const VSM_COUNTERS_PAIRS_DROPPED: u32 = 9u;
const VSM_COUNTERS_PENDING: u32 = 10u;
const VSM_COUNTERS_LOD_BIAS: u32 = 11u;
struct VsmParams {
  toWorld: mat4x4f,
  rayX: vec4f,
  rayY: vec4f,
  eye: vec4f,
  viewport: vec4u,
  depthWidth: u32,
  depthHeight: u32,
  footprint: f32,
  footprintBase: f32,
  far: f32,
  sunBias: f32,
  localBias: f32,
  frame: u32,
  stride: u32,
  view: u32,
  sunMap: u32,
  sunLevels: u32,
  coarseLevel: u32,
  maps: u32,
  entries: u32,
  lights: u32,
  firstLight: u32,
  tilesX: u32,
  tilesY: u32,
  pagesPerFrame: u32,
  staticPages: u32,
  compositePages: u32,
  evictFrames: u32,
  casters: u32,
  dirty: u32,
  bins: u32,
  pairCapacity: u32,
  minSize: f32,
  rowEntries: u32,
  pressureBias: f32,
  movers: u32,
  pad2: u32,
  froxelColumns: u32,
  froxelRows: u32,
  froxelSlices: u32,
  froxelStart: f32,
  froxelEnd: f32,
  froxelDistribution: f32,
  pad3: u32,
  pad4: u32,
  padRest: array<vec4u, 14>,
}
const VSM_PARAMS_WORDS: u32 = 128u;
const VSM_PARAMS_TO_WORLD: u32 = 0u;
const VSM_PARAMS_RAY_X: u32 = 16u;
const VSM_PARAMS_RAY_Y: u32 = 20u;
const VSM_PARAMS_EYE: u32 = 24u;
const VSM_PARAMS_VIEWPORT: u32 = 28u;
const VSM_PARAMS_DEPTH_WIDTH: u32 = 32u;
const VSM_PARAMS_DEPTH_HEIGHT: u32 = 33u;
const VSM_PARAMS_FOOTPRINT: u32 = 34u;
const VSM_PARAMS_FOOTPRINT_BASE: u32 = 35u;
const VSM_PARAMS_FAR: u32 = 36u;
const VSM_PARAMS_SUN_BIAS: u32 = 37u;
const VSM_PARAMS_LOCAL_BIAS: u32 = 38u;
const VSM_PARAMS_FRAME: u32 = 39u;
const VSM_PARAMS_STRIDE: u32 = 40u;
const VSM_PARAMS_VIEW: u32 = 41u;
const VSM_PARAMS_SUN_MAP: u32 = 42u;
const VSM_PARAMS_SUN_LEVELS: u32 = 43u;
const VSM_PARAMS_COARSE_LEVEL: u32 = 44u;
const VSM_PARAMS_MAPS: u32 = 45u;
const VSM_PARAMS_ENTRIES: u32 = 46u;
const VSM_PARAMS_LIGHTS: u32 = 47u;
const VSM_PARAMS_FIRST_LIGHT: u32 = 48u;
const VSM_PARAMS_TILES_X: u32 = 49u;
const VSM_PARAMS_TILES_Y: u32 = 50u;
const VSM_PARAMS_PAGES_PER_FRAME: u32 = 51u;
const VSM_PARAMS_STATIC_PAGES: u32 = 52u;
const VSM_PARAMS_COMPOSITE_PAGES: u32 = 53u;
const VSM_PARAMS_EVICT_FRAMES: u32 = 54u;
const VSM_PARAMS_CASTERS: u32 = 55u;
const VSM_PARAMS_DIRTY: u32 = 56u;
const VSM_PARAMS_BINS: u32 = 57u;
const VSM_PARAMS_PAIR_CAPACITY: u32 = 58u;
const VSM_PARAMS_MIN_SIZE: u32 = 59u;
const VSM_PARAMS_ROW_ENTRIES: u32 = 60u;
const VSM_PARAMS_PRESSURE_BIAS: u32 = 61u;
const VSM_PARAMS_MOVERS: u32 = 62u;
const VSM_PARAMS_PAD2: u32 = 63u;
const VSM_PARAMS_FROXEL_COLUMNS: u32 = 64u;
const VSM_PARAMS_FROXEL_ROWS: u32 = 65u;
const VSM_PARAMS_FROXEL_SLICES: u32 = 66u;
const VSM_PARAMS_FROXEL_START: u32 = 67u;
const VSM_PARAMS_FROXEL_END: u32 = 68u;
const VSM_PARAMS_FROXEL_DISTRIBUTION: u32 = 69u;
const VSM_PARAMS_PAD3: u32 = 70u;
const VSM_PARAMS_PAD4: u32 = 71u;
const VSM_PARAMS_PAD_REST: u32 = 72u;
const VSM_NONE: u32 = 0xffffffffu;
const VSM_PAGE_MASK: u32 = 0xffffu;
const VSM_NO_PAGE: u32 = 0xffffu;
const VSM_ALLOCATED: u32 = 0x10000u;
const VSM_VALID: u32 = 0x20000u;
const VSM_RENDERED: u32 = 0x40000u;
const VSM_MINMAX: u32 = 0x80000u;
const VSM_MOVER: u32 = 0x100000u;
const VSM_MOVER_LAST: u32 = 0x200000u;
const VSM_COARSE: u32 = 0x400000u;
const VSM_MAP_SUN: u32 = 0x0u;
const VSM_MAP_SPOT: u32 = 0x1u;
const VSM_MAP_POINT: u32 = 0x2u;
const VSM_MAP_LIVE: u32 = 0x1u;
const VSM_MAP_INVALIDATE: u32 = 0x2u;
const VSM_MAP_SCROLLED: u32 = 0x4u;
const VSM_MAP_RELEASE: u32 = 0x8u;
const VSM_CASTER_LIVE: u32 = 0x1u;
const VSM_CASTER_CASTS: u32 = 0x2u;
const VSM_CASTER_CUTOUT: u32 = 0x4u;
const VSM_CASTER_MOVER: u32 = 0x8u;
const VSM_CASTER_MIRRORED: u32 = 0x10u;
const VSM_CASTER_HIDDEN: u32 = 0x20u;
const VSM_CASTER_CLUSTERS: u32 = 0x40u;
const VSM_DIRTY_STILL: u32 = 0x0u;
const VSM_DIRTY_MOVER: u32 = 0x1u;
const VSM_POOL_STATIC: u32 = 0x0u;
const VSM_POOL_COMPOSITE: u32 = 0x1u;
const VSM_LIST_NEED: u32 = 0x0u;
const VSM_LIST_DRAW: u32 = 0x1u;
const VSM_LIST_MOVERS: u32 = 0x2u;
const VSM_LIST_RENDER: u32 = 0x3u;
const VSM_LIST_COMPOSE: u32 = 0x4u;
const VSM_LIST_PAIRS: u32 = 0x5u;
const VSM_LIST_RECLAIM: u32 = 0x6u;
const VSM_LIST_FREE: u32 = 0x7u;
const VSM_LIST_CULL: u32 = 0x8u;
const VSM_LIST_CULL_MOVERS: u32 = 0x9u;
const VSM_LISTS: u32 = 0xau;
const VSM_RANKS: u32 = 0x20u;
const VSM_AGE_BUCKETS: u32 = 0x8u;
const VSM_QUAD_CLEAR: u32 = 0x0u;
const VSM_QUAD_COMPOSE: u32 = 0x1u;
const VSM_QUAD_VERTICES: u32 = 0x6u;
const VSM_MAX_SLOTS: u32 = 0x10u;
const VSM_TILE: u32 = 0x8u;
fn vsmLevelTexel(level: i32) -> f32 {
  return exp2(f32(level - 13));
}
fn vsmLevelPageWidth(level: i32) -> f32 {
  return exp2(f32(level - 6));
}
fn vsmLevelOrigin(coord: f32, level: i32) -> i32 {
  return i32(floor(coord / vsmLevelPageWidth(level) + 0.5));
}
fn vsmSlotOf(page: i32) -> i32 {
  return page & 127;
}
fn vsmSlotPage(slot: i32, origin: i32) -> i32 {
  var lo: i32 = origin - 64;
  return lo + ((slot - vsmSlotOf(lo)) & 127);
}
fn vsmInWindow(page: i32, origin: i32) -> bool {
  return page >= origin - 64 && page < origin + 64;
}
fn vsmSunEntry(x: i32, y: i32) -> i32 {
  return vsmSlotOf(y) * 128 + vsmSlotOf(x);
}
fn vsmPageFirst(lo: f32, width: f32, origin: i32) -> i32 {
  return max(i32(floor(lo / width)), origin - 64);
}
fn vsmPageLast(hi: f32, width: f32, origin: i32) -> i32 {
  return min(i32(floor(hi / width)), origin + 63);
}
fn vsmSunLevel(footprint: f32, firstLevel: i32, lastLevel: i32, bias: f32) -> i32 {
  if (footprint <= 0.0) {
    return firstLevel;
  }
  var level: f32 = floor(log2(footprint) + 13.0 + bias);
  return i32(clamp(level, f32(firstLevel), f32(lastLevel)));
}
fn vsmMipPages(mip: i32) -> i32 {
  return 128 >> u32(mip);
}
fn vsmMipStart(mip: i32) -> i32 {
  return (65536 - (1 << u32(2 * (8 - mip)))) / 3;
}
fn vsmLocalEntry(mip: i32, x: i32, y: i32) -> i32 {
  return vsmMipStart(mip) + y * vsmMipPages(mip) + x;
}
fn vsmEntryMip(entry: i32) -> i32 {
  var mip: i32 = 0;
  for (var m: i32 = 1; m < 8; m++) {
    if (entry >= vsmMipStart(m)) {
      mip = m;
    }
  }
  return mip;
}
fn vsmLocalMip(footprint: f32, w: f32, texel: f32, bias: f32) -> i32 {
  var t0: f32 = texel * w;
  if (footprint <= 0.0 || t0 <= 0.0) {
    return 0;
  }
  return i32(clamp(floor(log2(footprint / t0) + bias), 0.0, 7.0));
}
fn vsmNdcPage(ndc: f32, pages: i32) -> i32 {
  return i32(clamp(floor((ndc * 0.5 + 0.5) * f32(pages)), 0.0, f32(pages - 1)));
}
fn vsmCubeFace(d: vec3f) -> i32 {
  var a: vec3f = abs(d);
  if (a.x >= a.y && a.x >= a.z) {
    return select(1, 0, d.x >= 0.0);
  }
  if (a.y >= a.z) {
    return select(2, 3, d.y >= 0.0);
  }
  return select(5, 4, d.z >= 0.0);
}
fn vsmClipPoint(c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, lo: vec3f, hi: vec3f, corner: i32) -> vec4f {
  var p: vec3f = vec3f(select(lo.x, hi.x, (corner & 1) != 0), select(lo.y, hi.y, (corner & 2) != 0), select(lo.z, hi.z, (corner & 4) != 0));
  return c0 * p.x + c1 * p.y + c2 * p.z + c3;
}
fn vsmClipGrow(r: vec4f, p: vec4f) -> vec4f {
  var x: f32 = p.x / p.w;
  var y: f32 = p.y / p.w;
  return vec4f(min(r.x, x), min(r.y, y), max(r.z, x), max(r.w, y));
}
fn vsmLocalBounds(c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, lo: vec3f, hi: vec3f) -> vec4f {
  var r: vec4f = vec4f(1.0e30, 1.0e30, -1.0e30, -1.0e30);
  var inRange: bool = false;
  for (var c: i32 = 0; c < 8; c++) {
    var p: vec4f = vsmClipPoint(c0, c1, c2, c3, lo, hi, c);
    var front: bool = p.w > 1.0e-4;
    if (front) {
      r = vsmClipGrow(r, p);
    }
    if (p.z <= p.w) {
      inRange = true;
    }
    for (var b: i32 = 1; b < 8; b = b * 2) {
      if ((c & b) == 0) {
        var q: vec4f = vsmClipPoint(c0, c1, c2, c3, lo, hi, c + b);
        if (front != (q.w > 1.0e-4)) {
          r = vsmClipGrow(r, mix(p, q, (1.0e-4 - p.w) / (q.w - p.w)));
        }
      }
    }
  }
  r = vec4f(max(r.x, -1.0), max(r.y, -1.0), min(r.z, 1.0), min(r.w, 1.0));
  if (!inRange || r.x > r.z || r.y > r.w) {
    return vec4f(1.0, 1.0, -1.0, -1.0);
  }
  return r;
}
fn vsmRankOf(rankBase: i32, mip: i32) -> i32 {
  return min(rankBase + mip, 31);
}
fn vsmAgeBucket(age: i32, evictFrames: i32) -> i32 {
  if (age < evictFrames) {
    return -1;
  }
  var doublings: i32 = i32(floor(log2(f32(age) / f32(evictFrames))));
  return 7 - min(doublings, 7);
}
fn vsmLocalPack(word: u32, nibble: u32, visibility: f32) -> u32 {
  var shift: u32 = 4u * (nibble % 8u);
  var q: u32 = u32(round(clamp(visibility, 0.0, 1.0) * 15.0));
  return (word & ~(15u << shift)) | (q << shift);
}
fn vsmLocalUnpack(word: u32, nibble: u32) -> f32 {
  return f32((word >> (4u * (nibble % 8u))) & 15u) / 15.0;
}
fn vsmLocalMap(firstMap: i32, kind: i32, d: vec3f) -> i32 {
  return select(firstMap, firstMap + vsmCubeFace(d), kind == 2);
}
fn vsmLocalTexel(texel: f32, w: f32, mip: i32) -> f32 {
  return texel * w * exp2(f32(mip));
}
fn vsmLocalReaches(firstMap: u32, d: vec3f, range: f32) -> bool {
  return firstMap != 4294967295u && dot(d, d) <= range * range;
}
fn vsmLocalPageTexel(ndc: vec2f, mip: i32, x: i32, y: i32) -> vec2f {
  var uv: vec2f = (ndc * 0.5 + 0.5) * f32(vsmMipPages(mip)) - vec2f(f32(x), f32(y));
  return vec2f(uv.x, 1.0 - uv.y) * 128.0;
}
fn vsmBilinear(lit: vec4f, f: vec2f) -> f32 {
  return mix(mix(lit.x, lit.y, f.x), mix(lit.z, lit.w, f.x), f.y);
}
fn vsmMarked(x: i32, y: i32, frame: i32, stride: i32) -> bool {
  if (stride <= 1) {
    return true;
  }
  var o: i32 = frame & 3;
  var dx: i32 = (o ^ (o >> 1)) & 1;
  var dy: i32 = o >> 1;
  return (x & 1) == dx && (y & 1) == dy;
}
fn vsmIsSurface(z: f32, far: f32) -> bool {
  return z > 0.0 && z < far;
}
fn vsmPixelNdc(p: f32, origin: f32, size: f32) -> f32 {
  return 2.0 * (p + 0.5 - origin) / size - 1.0;
}
fn vsmForward(z: f32, ndc: f32, k: vec4f) -> f32 {
  return z * (k.x + k.y * ndc) + k.z + k.w * ndc;
}
fn vsmFootprint(z: f32, footprint: f32, base: f32) -> f32 {
  return z * footprint + base;
}
fn vsmSliceScale(slices: f32, start: f32, end: f32, distribution: f32) -> f32 {
  return (exp2(slices / distribution) - 1.0) / max(end - start, 1e-6);
}
fn vsmSliceAt(w: f32, start: f32, distribution: f32, scale: f32) -> f32 {
  return start + (exp2(w / distribution) - 1.0) / scale;
}
fn vsmSliceDepth(w: f32, slices: f32, start: f32, end: f32, distribution: f32) -> f32 {
  return vsmSliceAt(w, start, distribution, vsmSliceScale(slices, start, end, distribution));
}
fn vsmFroxelFootprint(z: f32, k: vec4f, columns: f32) -> f32 {
  return 2.0 * abs(z * k.y + k.w) / max(columns, 1.0);
}
fn vsmTileHit(rect: vec4f, tile: vec4f, near: f32, far: f32, depthMin: f32, depthMax: f32) -> bool {
  if (rect.x >= tile.z || rect.z <= tile.x || rect.y >= tile.w || rect.w <= tile.y) {
    return false;
  }
  return far >= depthMin && near <= depthMax;
}
fn vsmCoarseOffset(lane: i32, axis: i32) -> i32 {
  return select(lane & 7, lane >> 3, axis == 1) - 4;
}
fn vsmAfterFrame(word: u32, invalidate: bool) -> u32 {
  var w: u32 = word & ~3407872u;
  if ((word & 1048576u) != 0u) {
    w = w | 2097152u;
  }
  if (invalidate) {
    w = w & ~131072u;
  }
  return w;
}
fn vsmScrolledOut(slot: i32, origin: i32, previous: i32) -> bool {
  return vsmSlotPage(slot, origin) != vsmSlotPage(slot, previous);
}
fn vsmEntryList(word: u32) -> i32 {
  if ((word & 65536u) == 0u) {
    return 0;
  }
  if ((word & 393216u) == 0u) {
    return 1;
  }
  return -1;
}
fn vsmComposes(word: u32) -> bool {
  return (word & 3145728u) != 0u;
}
fn vsmComposable(word: u32) -> bool {
  return (word & 196608u) == 196608u;
}
fn vsmTakeFree(i: i32, free: i32) -> i32 {
  return select(-1, free - 1 - i, i < free);
}
fn vsmTakeReclaim(i: i32, free: i32, reclaim: i32) -> i32 {
  var j: i32 = i - free;
  return select(-1, j, j >= 0 && j < reclaim);
}
fn vsmAllocated(word: u32, page: u32) -> u32 {
  return (word & 3145728u) | 65536u | page;
}
fn vsmEvicted(word: u32) -> u32 {
  return (word & 3145728u) | 65535u;
}
fn vsmFreeAfter(free: u32, need: u32) -> u32 {
  return free - min(free, need);
}
fn vsmRenderRank(kind: i32, rankBase: i32, index: i32) -> i32 {
  if (kind == 0) {
    return vsmRankOf(rankBase, 0);
  }
  return vsmRankOf(rankBase, vsmEntryMip(index));
}
fn vsmRenderTaken(position: u32, pagesPerFrame: u32) -> bool {
  return position < pagesPerFrame;
}
fn vsmGroupsX(n: u32) -> u32 {
  var g: u32 = (n + 63u) / 64u;
  return min(g, 65535u);
}
fn vsmGroupsY(n: u32) -> u32 {
  var x: u32 = vsmGroupsX(n);
  if (x == 0u) {
    return 1u;
  }
  return ((n + 63u) / 64u + x - 1u) / x;
}
fn vsmDirtyKeep(kind: u32) -> u32 {
  return select(~131072u, 4294967295u, kind == 1u);
}
fn vsmDirtyAdd(kind: u32) -> u32 {
  return select(0u, 1048576u, kind == 1u);
}
fn vsmClusterPairSlot(x: u32, y: u32, rendered: u32, stillFirst: u32, stillCount: u32, movingFirst: u32, movingCount: u32) -> i32 {
  if (y < rendered) {
    if (x >= stillCount) {
      return -1;
    }
    return i32(stillFirst + x);
  }
  if (x >= movingCount) {
    return -1;
  }
  return i32(movingFirst + x);
}
fn vsmClusterPairPool(y: u32, rendered: u32) -> u32 {
  return select(1u, 0u, y < rendered);
}
fn vsmClusterPairAt(pool: u32, at: u32, capacity: u32) -> i32 {
  var room: u32 = capacity / 2u;
  if (at >= room) {
    return -1;
  }
  if (pool == 0u) {
    return i32(at);
  }
  return i32(room + at);
}
fn vsmClusterPairDrawn(reserved: u32, capacity: u32) -> u32 {
  return min(reserved, capacity / 2u);
}
fn vsmClusterPairGroups(still: u32, moving: u32) -> u32 {
  return vsmGroupsX(max(still, moving));
}
fn vsmClusterPairRows(rendered: u32, composed: u32, still: u32, moving: u32) -> u32 {
  if (moving > 0u && composed > 0u) {
    return min(rendered + composed, 65535u);
  }
  if (still > 0u) {
    return min(rendered, 65535u);
  }
  return 0u;
}
fn vsmCasterTakes(flags: u32, pool: u32) -> bool {
  var need: u32 = 3u;
  if ((flags & need) != need || (flags & 32u) != 0u) {
    return false;
  }
  return ((flags & 8u) != 0u) == (pool == 1u);
}
fn vsmLevelTakes(levels: u32, kind: u32, level: u32) -> bool {
  if (kind != 0u) {
    return (levels & 65536u) == 0u;
  }
  var past: u32 = (levels >> 8u) & 255u;
  return level >= (levels & 255u) && (past == 0u || level < past);
}
fn vsmUnfilled(word: u32) -> u32 {
  return word & ~393216u;
}
fn vsmErrorTexels(c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, kind: u32, texel: f32, mip: i32, centre: vec3f, radius: f32, error: f32) -> f32 {
  if (kind == 0u) {
    return error / texel;
  }
  var p: vec4f = c0 * centre.x + c1 * centre.y + c2 * centre.z + c3;
  var scale2: f32 = c0.x * c0.x + c1.x * c1.x + c2.x * c2.x;
  var beside2: f32 = (p.x * p.x + p.y * p.y) / scale2;
  var far2: f32 = p.w * p.w + beside2;
  var tangent2: f32 = far2 - radius * radius;
  var cosine: f32 = 1.0 / sqrt(1.0 + 2.0 / scale2);
  if (tangent2 > 0.0) {
    cosine = max(cosine, (p.w * sqrt(tangent2) - sqrt(beside2) * radius) / far2);
  }
  return error / (texel * exp2(f32(mip)) * max(p.w - radius, 0.05) * cosine);
}
fn vsmBigEnough(lo: vec3f, hi: vec3f, eye: vec3f, minSize: f32) -> bool {
  if (minSize <= 0.0) {
    return true;
  }
  var extent: vec3f = (hi - lo) * 0.5;
  var away: vec3f = lo + extent - eye;
  return dot(extent, extent) >= minSize * minSize * dot(away, away);
}
fn vsmOverlaps(a: vec4f, b: vec4f) -> bool {
  return a.x < b.z && b.x < a.z && a.y < b.w && b.y < a.w;
}
fn vsmNoise(x: f32, y: f32, frame: u32) -> f32 {
  var f: f32 = f32(frame % 64u) * 5.588238;
  return fract(52.9829189 * fract(0.06711056 * (x + f) + 0.00583715 * (y + f)));
}
fn vsmTraces(rays: u32, tanHalf: f32) -> bool {
  return rays > 0u && tanHalf > 0.0;
}
fn vsmRayOffset(ray: u32, rays: u32, noise: f32, tanHalf: f32) -> vec2f {
  var r: f32 = sqrt((f32(ray) + 0.5) / f32(rays)) * tanHalf;
  var a: f32 = 6.2831853 * noise + f32(ray) * 2.3999632;
  return vec2f(cos(a), sin(a)) * r;
}
fn vsmRayLength(height: f32, shortest: f32) -> f32 {
  return max(height, shortest);
}
fn vsmRayStep(k: u32, steps: u32, jitter: f32, shortest: f32, longest: f32) -> f32 {
  var t: f32 = (f32(k) + jitter) / f32(steps);
  return shortest * pow(longest / shortest, t);
}
fn vsmRayBlocked(rayDepth: f32, stored: f32) -> bool {
  return rayDepth > stored;
}
fn vsmRayReach(tanHalf: f32, longest: f32, texel: f32) -> f32 {
  return tanHalf * longest / texel;
}
fn vsmRaysClear(receiver: f32, nearest: f32) -> bool {
  return receiver <= nearest;
}
fn vsmRaysLit(blocked: u32, rays: u32) -> f32 {
  return 1.0 - f32(blocked) / f32(max(rays, 1u));
}
fn vsmRayProbes(rays: u32) -> u32 {
  if (rays >= 8u) {
    return 3u;
  }
  if (rays >= 4u) {
    return 2u;
  }
  return rays;
}
fn vsmRayOrder(k: u32, rays: u32) -> u32 {
  return rays - min(k, rays - 1u) - 1u;
}
fn vsmRaysSettled(shot: u32, blocked: u32, rays: u32) -> bool {
  return shot == vsmRayProbes(rays) && shot < rays && (blocked == 0u || blocked == shot);
}
fn vsmLocalTanHalf(radius: f32, distance: f32, widest: f32) -> f32 {
  if (radius <= 0.0 || distance <= 0.0) {
    return 0.0;
  }
  return min(radius / distance, widest);
}
fn vsmLocalRayLength(distance: f32, near: f32, shortest: f32) -> f32 {
  return max(distance - near, shortest);
}
fn vsmCacheState(word: u32, composite: bool) -> u32 {
  if (composite) {
    return 2u;
  }
  if ((word & 262144u) != 0u) {
    return 3u;
  }
  return 1u;
}
fn vsmDebugCode(state: u32, page: u32) -> u32 {
  return state | (((page * 37u) % 64u) << 2u);
}
const WORKGROUP: u32 = 64u;
fn itemOf(id: vec3u, grid: vec3u) -> u32 {
  return id.x + id.y * grid.x * WORKGROUP;
}
@group(0) @binding(0) var<uniform> params: VsmParams;
@group(0) @binding(1) var<storage, read> maps: array<VsmMap>;
@group(0) @binding(2) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;
@group(0) @binding(3) var<storage, read_write> lists: array<VsmListAtomic>;
@group(0) @binding(4) var<storage, read_write> pages: array<u32>;
@group(0) @binding(5) var<storage, read_write> physical: array<VsmPhysical>;
@group(0) @binding(6) var<storage, read_write> counters: array<VsmCountersAtomic>;
fn vsmMapEntries(m: u32) -> u32 {
  return select(16384u, 21845u, maps[m].kind != VSM_MAP_SUN);
}
struct Slot { map: u32, index: u32, entry: u32, ok: bool }
fn entrySlot(group: vec3u, lane: u32, live: u32) -> Slot {
  let m = group.y;
  let index = group.x * WORKGROUP + lane;
  if (m >= params.maps || (maps[m].flags & live) == 0u || index >= vsmMapEntries(m)) { return Slot(m, index, 0u, false); }
  return Slot(m, index, maps[m].table + index, true);
}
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
  pageTable[s.entry].composite = VSM_NO_PAGE;
}
@group(0) @binding(2) var<storage, read> dirty: array<VsmDirty>;
@group(0) @binding(3) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;
@group(0) @binding(4) var<storage, read_write> counters: array<VsmCountersAtomic>;
fn vsmBoxBounds(m: u32, lo: vec3f, hi: vec3f) -> vec4f {
  let t = maps[m].toLight;
  if (maps[m].kind != VSM_MAP_SUN) { return vsmLocalBounds(t[0], t[1], t[2], t[3], lo, hi); }
  var b = vec4f(1e30, 1e30, -1e30, -1e30);
  for (var c = 0u; c < 8u; c++) {
    let corner = select(lo, hi, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
    let p = t * vec4f(corner, 1.0);
    b = vec4f(min(b.xy, p.xy), max(b.zw, p.xy));
  }
  return b;
}
fn vsmPageRect(m: u32, i: u32) -> vec4f {
  if (maps[m].kind == VSM_MAP_SUN) {
    let pw = vsmLevelPageWidth(i32(maps[m].level));
    let x = f32(vsmSlotPage(i32(i & 127u), maps[m].originX));
    let y = f32(vsmSlotPage(i32(i >> 7u), maps[m].originY));
    return vec4f(x * pw, y * pw, (x + 1.0) * pw, (y + 1.0) * pw);
  }
  let mip = vsmEntryMip(i32(i));
  let pages = vsmMipPages(mip);
  let local = i32(i) - vsmMipStart(mip);
  let step = 2.0 / f32(pages);
  let x = f32(local % pages) * step - 1.0;
  let y = f32(local / pages) * step - 1.0;
  return vec4f(x, y, x + step, y + step);
}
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
  for (var mip = 0; mip < 8; mip++) {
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
@group(0) @binding(2) var<storage, read_write> requests: array<atomic<u32>>;
fn vsmRequest(e: u32) {
  atomicOr(&requests[e >> 5u], 1u << (e & 31u));
}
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
  if (lane == 0u) { vsmRequest(maps[m].table + 21844u); }
}
@group(0) @binding(2) var<storage, read> lights: array<VsmLight>;
@group(0) @binding(3) var<storage, read_write> requests: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> tileMasks: array<u32>;
@group(0) @binding(100) var depth: texture_2d<f32>;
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
fn froxelSunEntry(world: vec3f, footprint: f32) -> u32 {
  let first = i32(maps[params.sunMap].level);
  let last = first + i32(params.sunLevels) - 1;
  for (var k = vsmSunLevel(footprint, first, last, params.sunBias); k <= last; k += 1) {
    let m = params.sunMap + u32(k - first);
    let p = (maps[m].toLight * vec4f(world, 1.0)).xy;
    let width = vsmLevelPageWidth(k);
    let x = i32(floor(p.x / width));
    let y = i32(floor(p.y / width));
    if (vsmInWindow(x, maps[m].originX) && vsmInWindow(y, maps[m].originY)) {
      return maps[m].table + u32(vsmSunEntry(x, y));
    }
  }
  return VSM_NONE;
}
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
  let scale = vsmSliceScale(f32(params.froxelSlices), params.froxelStart, params.froxelEnd, params.froxelDistribution);
  var last = VSM_NONE;
  var near = vsmSliceAt(0.0, params.froxelStart, params.froxelDistribution, scale);
  var z = near;
  for (var b = 0u; b <= params.froxelSlices; b++) {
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
@group(0) @binding(1) var<storage, read_write> lists: array<VsmListAtomic>;
@group(0) @binding(2) var<storage, read_write> buckets: array<VsmBucketAtomic>;
@group(0) @binding(3) var<storage, read_write> bins: array<VsmBinAtomic>;
@group(0) @binding(4) var<storage, read_write> mapWork: array<atomic<u32>>;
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
@group(0) @binding(4) var<storage, read_write> physical: array<VsmPhysical>;
@group(0) @binding(5) var<storage, read_write> lists: array<VsmListAtomic>;
@group(0) @binding(6) var<storage, read_write> items: array<VsmItem>;
@group(0) @binding(7) var<storage, read_write> counters: array<VsmCountersAtomic>;
fn vsmReserve(l: u32) -> u32 {
  let at = atomicAdd(&lists[l].count, 1u);
  if (at >= lists[l].capacity) {
    atomicAdd(&lists[l].dropped, 1u);
    return VSM_NONE;
  }
  return lists[l].first + at;
}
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
@group(0) @binding(1) var<storage, read> physical: array<VsmPhysical>;
fn ageOf(p: u32) -> i32 {
  if (p >= params.staticPages || physical[p].owner == VSM_NONE) { return -1; }
  return vsmAgeBucket(i32(params.frame - physical[p].used), i32(params.evictFrames));
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let b = ageOf(itemOf(id, grid));
  if (b >= 0) { atomicAdd(&buckets[VSM_RANKS + u32(b)].count, 1u); }
}
@group(0) @binding(1) var<storage, read_write> buckets: array<VsmBucketAtomic>;
@group(0) @binding(2) var<storage, read_write> lists: array<VsmListAtomic>;
@compute @workgroup_size(1)
fn main() {
  var start = 0u;
  for (var b = 0u; b < VSM_AGE_BUCKETS; b++) {
    buckets[VSM_RANKS + b].start = start;
    start += atomicLoad(&buckets[VSM_RANKS + b].count);
  }
  atomicStore(&lists[VSM_LIST_RECLAIM].count, min(start, lists[VSM_LIST_RECLAIM].capacity));
}
@group(0) @binding(3) var<storage, read> lists: array<VsmList>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let p = itemOf(id, grid);
  let b = ageOf(p);
  if (b < 0) { return; }
  let bucket = VSM_RANKS + u32(b);
  let at = buckets[bucket].start + atomicAdd(&buckets[bucket].cursor, 1u);
  if (at < lists[VSM_LIST_RECLAIM].capacity) { pages[lists[VSM_LIST_RECLAIM].first + at] = p; }
}
@group(0) @binding(1) var<storage, read> lists: array<VsmList>;
@group(0) @binding(2) var<storage, read_write> dispatch: array<VsmListAtomic>;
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
@group(0) @binding(2) var<storage, read_write> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> pages: array<u32>;
@group(0) @binding(5) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;
fn listCount(l: u32) -> u32 {
  return min(atomicLoad(&lists[l].count), lists[l].capacity);
}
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
@group(0) @binding(2) var<storage, read> items: array<VsmItem>;
@group(0) @binding(3) var<storage, read> maps: array<VsmMap>;
@group(0) @binding(4) var<storage, read_write> buckets: array<VsmBucketAtomic>;
fn listCount(l: u32) -> u32 {
  return min(lists[l].count, lists[l].capacity);
}
fn rankOf(item: VsmItem) -> u32 {
  return u32(vsmRenderRank(i32(maps[item.map].kind), i32(maps[item.map].rankBase), i32(item.entry - maps[item.map].table)));
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= listCount(VSM_LIST_DRAW)) { return; }
  atomicAdd(&buckets[rankOf(items[lists[VSM_LIST_DRAW].first + i])].count, 1u);
}
@group(0) @binding(3) var<storage, read_write> counters: array<VsmCountersAtomic>;
@compute @workgroup_size(1)
fn main() {
  var start = 0u;
  for (var r = i32(VSM_RANKS) - 1; r >= 0; r--) {
    buckets[r].start = start;
    start += atomicLoad(&buckets[r].count);
  }
  let taken = min(start, params.pagesPerFrame);
  atomicStore(&lists[VSM_LIST_RENDER].count, taken);
  atomicAdd(&counters[0].pending, start - taken);
  let free = atomicLoad(&lists[VSM_LIST_FREE].count);
  atomicStore(&lists[VSM_LIST_FREE].count, vsmFreeAfter(free, listCount(VSM_LIST_NEED)));
}
@group(0) @binding(6) var<storage, read_write> mapWork: array<atomic<u32>>;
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
@group(0) @binding(4) var<storage, read> casters: array<VsmCaster>;
@group(0) @binding(5) var<storage, read_write> flatPairs: array<VsmPair>;
@group(0) @binding(6) var<storage, read_write> bins: array<VsmBinAtomic>;
@group(0) @binding(7) var<storage, read_write> pageTable: array<VsmPageEntryAtomic>;
fn vsmNoRoom(entry: u32) {
  atomicAnd(&pageTable[entry].staticPage, vsmUnfilled(VSM_NONE));
}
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
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let caster = group.x * WORKGROUP + lane;
  if (caster >= params.casters) { return; }
  if (group.y >= listCount(VSM_LIST_RENDER)) { return; }
  vsmCullPair(caster, items[lists[VSM_LIST_RENDER].first + group.y], VSM_POOL_STATIC);
}
@group(0) @binding(7) var<storage, read> moverIds: array<u32>;
fn vsmNoRoom(entry: u32) {}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let i = group.x * WORKGROUP + lane;
  if (i >= params.movers) { return; }
  if (group.y >= listCount(VSM_LIST_COMPOSE)) { return; }
  vsmCullPair(moverIds[i], items[lists[VSM_LIST_COMPOSE].first + group.y], VSM_POOL_COMPOSITE);
}
@group(0) @binding(1) var<storage, read_write> bins: array<VsmBinAtomic>;
@group(0) @binding(2) var<storage, read_write> drawArgs: array<VsmDrawArgs>;
var<workgroup> sums: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) lane: u32) {
  let chunk = (params.bins + 255u) / 256u;
  let lo = min(lane * chunk, params.bins);
  let hi = min(lo + chunk, params.bins);
  var sum = 0u;
  for (var b = lo; b < hi; b++) { sum += atomicLoad(&bins[b].count); }
  sums[lane] = sum;
  workgroupBarrier();
  if (lane == 0u) {
    var total = 0u;
    for (var i = 0u; i < 256u; i++) {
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
@group(0) @binding(2) var<storage, read> flatPairs: array<VsmPair>;
@group(0) @binding(3) var<storage, read> casters: array<VsmCaster>;
@group(0) @binding(4) var<storage, read_write> bins: array<VsmBinAtomic>;
@group(0) @binding(5) var<storage, read_write> pairs: array<VsmPair>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = itemOf(id, grid);
  if (i >= min(lists[VSM_LIST_PAIRS].count, lists[VSM_LIST_PAIRS].capacity)) { return; }
  let pair = flatPairs[lists[VSM_LIST_PAIRS].first + i];
  let b = casters[pair.caster].bin;
  pairs[bins[b].start + atomicAdd(&bins[b].cursor, 1u)] = pair;
}
@group(0) @binding(2) var<storage, read_write> quadArgs: array<VsmQuadArgs>;
@compute @workgroup_size(1)
fn main() {
  quadArgs[VSM_QUAD_CLEAR] = VsmQuadArgs(VSM_QUAD_VERTICES, listCount(VSM_LIST_RENDER), 0u, 0u);
  quadArgs[VSM_QUAD_COMPOSE] = VsmQuadArgs(VSM_QUAD_VERTICES, listCount(VSM_LIST_COMPOSE), 0u, 0u);
  atomicAdd(&counters[0].pairs, listCount(VSM_LIST_PAIRS));
  atomicAdd(&counters[0].pairsDropped, atomicLoad(&lists[VSM_LIST_PAIRS].dropped));
  atomicStore(&counters[0].resident, params.staticPages - atomicLoad(&lists[VSM_LIST_FREE].count));
  counters[0].lodBias = params.pressureBias;
}
struct ClusterMeshRecord {
  firstNode: u32,
  firstGroup: u32,
  firstCluster: u32,
  firstPage: u32,
  nodes: u32,
  groups: u32,
  clusters: u32,
  surfaces: u32,
}
const CLUSTER_MESH_RECORD_WORDS: u32 = 8u;
const CLUSTER_MESH_RECORD_FIRST_NODE: u32 = 0u;
const CLUSTER_MESH_RECORD_FIRST_GROUP: u32 = 1u;
const CLUSTER_MESH_RECORD_FIRST_CLUSTER: u32 = 2u;
const CLUSTER_MESH_RECORD_FIRST_PAGE: u32 = 3u;
const CLUSTER_MESH_RECORD_NODES: u32 = 4u;
const CLUSTER_MESH_RECORD_GROUPS: u32 = 5u;
const CLUSTER_MESH_RECORD_CLUSTERS: u32 = 6u;
const CLUSTER_MESH_RECORD_SURFACES: u32 = 7u;
struct ClusterNodeSlot {
  sphere: vec4f,
  boxMin: vec3f,
  error: f32,
  boxMax: vec3f,
  child: u32,
}
const CLUSTER_NODE_SLOT_WORDS: u32 = 12u;
const CLUSTER_NODE_SLOT_SPHERE: u32 = 0u;
const CLUSTER_NODE_SLOT_BOX_MIN: u32 = 4u;
const CLUSTER_NODE_SLOT_ERROR: u32 = 7u;
const CLUSTER_NODE_SLOT_BOX_MAX: u32 = 8u;
const CLUSTER_NODE_SLOT_CHILD: u32 = 11u;
struct ClusterGroup {
  firstCluster: u32,
  clusters: u32,
  page: u32,
  flags: u32,
}
const CLUSTER_GROUP_WORDS: u32 = 4u;
const CLUSTER_GROUP_FIRST_CLUSTER: u32 = 0u;
const CLUSTER_GROUP_CLUSTERS: u32 = 1u;
const CLUSTER_GROUP_PAGE: u32 = 2u;
const CLUSTER_GROUP_FLAGS: u32 = 3u;
struct Cluster {
  sphere: vec4f,
  boxMin: vec3f,
  error: f32,
  boxMax: vec3f,
  packed: u32,
  vertex: u32,
  index: u32,
  group: u32,
  refined: u32,
}
const CLUSTER_WORDS: u32 = 16u;
const CLUSTER_SPHERE: u32 = 0u;
const CLUSTER_BOX_MIN: u32 = 4u;
const CLUSTER_ERROR: u32 = 7u;
const CLUSTER_BOX_MAX: u32 = 8u;
const CLUSTER_PACKED: u32 = 11u;
const CLUSTER_VERTEX: u32 = 12u;
const CLUSTER_INDEX: u32 = 13u;
const CLUSTER_GROUP: u32 = 14u;
const CLUSTER_REFINED: u32 = 15u;
struct ClusterInstance {
  world: mat4x4f,
  previous: mat4x4f,
  scaleOffset: vec4f,
  boxMin: vec3f,
  errorScale: f32,
  boxMax: vec3f,
  mesh: u32,
  firstBin: u32,
  flags: u32,
  layers: u32,
  pad: u32,
}
const CLUSTER_INSTANCE_WORDS: u32 = 48u;
const CLUSTER_INSTANCE_WORLD: u32 = 0u;
const CLUSTER_INSTANCE_PREVIOUS: u32 = 16u;
const CLUSTER_INSTANCE_SCALE_OFFSET: u32 = 32u;
const CLUSTER_INSTANCE_BOX_MIN: u32 = 36u;
const CLUSTER_INSTANCE_ERROR_SCALE: u32 = 39u;
const CLUSTER_INSTANCE_BOX_MAX: u32 = 40u;
const CLUSTER_INSTANCE_MESH: u32 = 43u;
const CLUSTER_INSTANCE_FIRST_BIN: u32 = 44u;
const CLUSTER_INSTANCE_FLAGS: u32 = 45u;
const CLUSTER_INSTANCE_LAYERS: u32 = 46u;
const CLUSTER_INSTANCE_PAD: u32 = 47u;
struct ClusterBinMap {
  camera: u32,
  shadow: u32,
}
const CLUSTER_BIN_MAP_WORDS: u32 = 2u;
const CLUSTER_BIN_MAP_CAMERA: u32 = 0u;
const CLUSTER_BIN_MAP_SHADOW: u32 = 1u;
struct ClusterView {
  planes: array<vec4f, 12>,
  clip: mat4x4f,
  pyramidClip: mat4x4f,
  eye: vec4f,
  pixelScale: f32,
  pixelError: f32,
  near: f32,
  minSize: f32,
  planeCount: u32,
  flags: u32,
  binSet: u32,
  layers: u32,
  visibleFirst: u32,
  visibleCapacity: u32,
  firstArgs: u32,
  firstQueue: u32,
}
const CLUSTER_VIEW_WORDS: u32 = 96u;
const CLUSTER_VIEW_PLANES: u32 = 0u;
const CLUSTER_VIEW_CLIP: u32 = 48u;
const CLUSTER_VIEW_PYRAMID_CLIP: u32 = 64u;
const CLUSTER_VIEW_EYE: u32 = 80u;
const CLUSTER_VIEW_PIXEL_SCALE: u32 = 84u;
const CLUSTER_VIEW_PIXEL_ERROR: u32 = 85u;
const CLUSTER_VIEW_NEAR: u32 = 86u;
const CLUSTER_VIEW_MIN_SIZE: u32 = 87u;
const CLUSTER_VIEW_PLANE_COUNT: u32 = 88u;
const CLUSTER_VIEW_FLAGS: u32 = 89u;
const CLUSTER_VIEW_BIN_SET: u32 = 90u;
const CLUSTER_VIEW_LAYERS: u32 = 91u;
const CLUSTER_VIEW_VISIBLE_FIRST: u32 = 92u;
const CLUSTER_VIEW_VISIBLE_CAPACITY: u32 = 93u;
const CLUSTER_VIEW_FIRST_ARGS: u32 = 94u;
const CLUSTER_VIEW_FIRST_QUEUE: u32 = 95u;
struct ClusterQueue {
  count: u32,
  dispatchX: u32,
  dispatchY: u32,
  dispatchZ: u32,
  first: u32,
  capacity: u32,
  dropped: u32,
  pad: u32,
}
struct ClusterQueueAtomic {
  count: atomic<u32>,
  dispatchX: u32,
  dispatchY: u32,
  dispatchZ: u32,
  first: u32,
  capacity: u32,
  dropped: atomic<u32>,
  pad: u32,
}
const CLUSTER_QUEUE_WORDS: u32 = 8u;
const CLUSTER_QUEUE_COUNT: u32 = 0u;
const CLUSTER_QUEUE_DISPATCH_X: u32 = 1u;
const CLUSTER_QUEUE_DISPATCH_Y: u32 = 2u;
const CLUSTER_QUEUE_DISPATCH_Z: u32 = 3u;
const CLUSTER_QUEUE_FIRST: u32 = 4u;
const CLUSTER_QUEUE_CAPACITY: u32 = 5u;
const CLUSTER_QUEUE_DROPPED: u32 = 6u;
const CLUSTER_QUEUE_PAD: u32 = 7u;
struct ClusterWorkItem {
  instance: u32,
  index: u32,
}
const CLUSTER_WORK_ITEM_WORDS: u32 = 2u;
const CLUSTER_WORK_ITEM_INSTANCE: u32 = 0u;
const CLUSTER_WORK_ITEM_INDEX: u32 = 1u;
struct ClusterVisible {
  instance: u32,
  cluster: u32,
}
const CLUSTER_VISIBLE_WORDS: u32 = 2u;
const CLUSTER_VISIBLE_INSTANCE: u32 = 0u;
const CLUSTER_VISIBLE_CLUSTER: u32 = 1u;
struct ClusterBin {
  count: u32,
  start: u32,
  cursor: u32,
  pad: u32,
}
struct ClusterBinAtomic {
  count: atomic<u32>,
  start: u32,
  cursor: atomic<u32>,
  pad: u32,
}
const CLUSTER_BIN_WORDS: u32 = 4u;
const CLUSTER_BIN_COUNT: u32 = 0u;
const CLUSTER_BIN_START: u32 = 1u;
const CLUSTER_BIN_CURSOR: u32 = 2u;
const CLUSTER_BIN_PAD: u32 = 3u;
struct ClusterDrawArgs {
  vertexCount: u32,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
}
struct ClusterDrawArgsAtomic {
  vertexCount: u32,
  instanceCount: atomic<u32>,
  firstVertex: u32,
  firstInstance: u32,
}
const CLUSTER_DRAW_ARGS_WORDS: u32 = 4u;
const CLUSTER_DRAW_ARGS_VERTEX_COUNT: u32 = 0u;
const CLUSTER_DRAW_ARGS_INSTANCE_COUNT: u32 = 1u;
const CLUSTER_DRAW_ARGS_FIRST_VERTEX: u32 = 2u;
const CLUSTER_DRAW_ARGS_FIRST_INSTANCE: u32 = 3u;
struct ClusterCounters {
  visibleInstances: u32,
  visibleClusters: u32,
  triangles: u32,
  testedClusters: u32,
  droppedNodes: u32,
  droppedClusters: u32,
  droppedVisible: u32,
  pad: u32,
}
struct ClusterCountersAtomic {
  visibleInstances: atomic<u32>,
  visibleClusters: atomic<u32>,
  triangles: atomic<u32>,
  testedClusters: atomic<u32>,
  droppedNodes: atomic<u32>,
  droppedClusters: atomic<u32>,
  droppedVisible: atomic<u32>,
  pad: u32,
}
const CLUSTER_COUNTERS_WORDS: u32 = 8u;
const CLUSTER_COUNTERS_VISIBLE_INSTANCES: u32 = 0u;
const CLUSTER_COUNTERS_VISIBLE_CLUSTERS: u32 = 1u;
const CLUSTER_COUNTERS_TRIANGLES: u32 = 2u;
const CLUSTER_COUNTERS_TESTED_CLUSTERS: u32 = 3u;
const CLUSTER_COUNTERS_DROPPED_NODES: u32 = 4u;
const CLUSTER_COUNTERS_DROPPED_CLUSTERS: u32 = 5u;
const CLUSTER_COUNTERS_DROPPED_VISIBLE: u32 = 6u;
const CLUSTER_COUNTERS_PAD: u32 = 7u;
const CLUSTER_NONE: u32 = 0xffffffffu;
const CLUSTER_NODE_CHILDREN: u32 = 0x8u;
const CLUSTER_CHILD_LEAF: u32 = 0x80000000u;
const CLUSTER_CHILD_EMPTY: u32 = 0xffffffffu;
const CLUSTER_GROUP_RESIDENT: u32 = 0x1u;
const CLUSTER_TRIANGLES_MASK: u32 = 0xffu;
const CLUSTER_SURFACE_SHIFT: u32 = 0x8u;
const CLUSTER_SURFACE_MASK: u32 = 0xffffu;
const CLUSTER_LEVEL_SHIFT: u32 = 0x18u;
const CLUSTER_LEVEL_MASK: u32 = 0x7fu;
const CLUSTER_FINER_RESIDENT: u32 = 0x80000000u;
const CLUSTER_INSTANCE_CASTS: u32 = 0x1u;
const CLUSTER_INSTANCE_OCCLUDABLE: u32 = 0x2u;
const CLUSTER_INSTANCE_HIDDEN: u32 = 0x4u;
const CLUSTER_INSTANCE_MIRRORED: u32 = 0x8u;
const CLUSTER_VIEW_ORTHOGRAPHIC: u32 = 0x1u;
const CLUSTER_VIEW_OCCLUSION: u32 = 0x2u;
const CLUSTER_BIN_SET_CAMERA: u32 = 0x0u;
const CLUSTER_BIN_SET_SHADOW: u32 = 0x1u;
const CLUSTER_MAX_PLANES: u32 = 0xcu;
const CLUSTER_DRAW_VERTICES: u32 = 0x180u;
const CLUSTER_ID_TRIANGLE_BITS: u32 = 0x7u;
const CLUSTER_TANGENT_SIGN_BIT: u32 = 0x10000u;
const CLUSTER_TERMINAL_ERROR: f32 = 3.4028234663852886e+38;
const CLUSTER_BLOCK_HEADER_WORDS: u32 = 0x9u;
const CLUSTER_BLOCK_STREAMS: u32 = 0x0u;
const CLUSTER_BLOCK_ORIGIN: u32 = 0x1u;
const CLUSTER_BLOCK_STEP: u32 = 0x4u;
const CLUSTER_BLOCK_UV_ORIGIN: u32 = 0x5u;
const CLUSTER_BLOCK_UV_STEP: u32 = 0x7u;
const CLUSTER_STREAM_NORMAL: u32 = 0x1u;
const CLUSTER_STREAM_TANGENT: u32 = 0x2u;
const CLUSTER_STREAM_UV: u32 = 0x4u;
const CLUSTER_STREAM_LIGHTMAP_UV: u32 = 0x8u;
const CLUSTER_STREAM_COLOR: u32 = 0x10u;
@group(0) @binding(0) var<uniform> params: VsmClusterPairParams;
@group(0) @binding(1) var<storage, read> clusterArgs: array<u32>;
@group(0) @binding(2) var<storage, read> lists: array<VsmList>;
@group(0) @binding(3) var<storage, read_write> header: VsmClusterPairsAtomic;
@group(0) @binding(4) var<storage, read_write> dispatch: array<u32>;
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
@group(0) @binding(1) var<storage, read_write> header: VsmClusterPairsAtomic;
@group(0) @binding(3) var<storage, read> items: array<VsmItem>;
@group(0) @binding(4) var<storage, read> maps: array<VsmMap>;
@group(0) @binding(5) var<storage, read> instances: array<ClusterInstance>;
@group(0) @binding(6) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(7) var<storage, read> visible: array<ClusterVisible>;
@group(0) @binding(8) var<storage, read_write> pairs: array<VsmPair>;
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
@group(0) @binding(1) var<storage, read> header: VsmClusterPairs;
@group(0) @binding(2) var<storage, read_write> drawArgs: array<u32>;
@compute @workgroup_size(1)
fn main() {
  let counts = array<u32, 2>(header.staticPairs, header.compositePairs);
  for (var p = 0u; p < 2u; p++) {
    drawArgs[p * 4u] = 384u;
    drawArgs[p * 4u + 1u] = vsmClusterPairDrawn(counts[p], header.capacity);
    drawArgs[p * 4u + 2u] = 0u;
    drawArgs[p * 4u + 3u] = 0u;
  }
}
struct VsmRasterParams {
  staticSize: vec2f,
  compositeSize: vec2f,
  staticColumns: u32,
  compositeColumns: u32,
  pad0: u32,
  pad1: u32,
}
struct VsmRasterDraw {
  bin: u32,
  channel: u32,
  cutoff: f32,
  pad: u32,
  uvTransform: vec4f,
  field: vec4f,
  toField: mat4x4f,
}
@group(0) @binding(0) var<uniform> raster: VsmRasterParams;
@group(0) @binding(3) var<storage, read> pageTable: array<VsmPageEntry>;
fn vsmQuadCorner(v: u32) -> vec2f {
  let c = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  return c[v];
}
fn vsmQuadClip(page: u32, corner: vec2f, size: vec2f, columns: u32, depth: f32) -> vec4f {
  let texel = vsmPoolOrigin(page, columns) + corner * 128.0;
  return vec4f(texel.x / size.x * 2.0 - 1.0, 1.0 - texel.y / size.y * 2.0, depth, 1.0);
}
fn vsmPoolOrigin(page: u32, columns: u32) -> vec2f {
  return vec2f(f32(page % columns), f32(page / columns)) * 128.0;
}
@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
  let item = items[lists[VSM_LIST_RENDER].first + i];
  let page = pageTable[item.entry].staticPage & VSM_PAGE_MASK;
  return vsmQuadClip(page, vsmQuadCorner(v), raster.staticSize, raster.staticColumns, 1.0);
}
@group(0) @binding(1) var<storage, read> pairs: array<VsmPair>;
@group(0) @binding(2) var<storage, read> pageTable: array<VsmPageEntry>;
@group(0) @binding(100) var<uniform> draw: VsmRasterDraw;
@group(0) @binding(200) var<storage, read> clusterPool : array<u32>;
@group(0) @binding(201) var<storage, read> clusterRecords : array<Cluster>;
@group(0) @binding(202) var<storage, read> clusterInstances : array<ClusterInstance>;
@group(0) @binding(203) var<storage, read> clusterVisible : array<ClusterVisible>;
fn clusterCornerDrawn(packed: u32, corner: u32) -> bool {
  return (corner / 3u) < (packed & 255u);
}
fn clusterIndexByte(word: u32, byte: u32) -> u32 {
  return (word >> ((byte & 3u) * 8u)) & 255u;
}
fn clusterStreamCount(bits: u32) -> u32 {
  return (bits & 1u) + ((bits >> 1u) & 1u) + ((bits >> 2u) & 1u) + ((bits >> 3u) & 1u) + ((bits >> 4u) & 1u);
}
fn clusterStride(streams: u32) -> u32 {
  return 2u + clusterStreamCount(streams & 31u);
}
fn clusterFieldWord(streams: u32, stream: u32) -> u32 {
  return 2u + clusterStreamCount(streams & (stream - 1u));
}
fn clusterRecordWord(block: u32, streams: u32, local: u32) -> u32 {
  return block + 9u + (local * clusterStride(streams));
}
fn clusterGridPosition(origin: vec3f, cell: f32, w0: u32, w1: u32) -> vec3f {
  var x: f32 = f32(w0 & 2097151u);
  var y: f32 = f32((w0 >> 21u) | ((w1 & 1023u) << 11u));
  var z: f32 = f32(w1 >> 10u);
  return origin + (vec3f(x, y, z) * cell);
}
fn clusterRangeUv(origin: vec2f, cell: vec2f, word: u32) -> vec2f {
  return origin + (vec2f(f32(word & 65535u), f32(word >> 16u)) * cell);
}
fn clusterSnorm16(bits: u32) -> f32 {
  var v: f32 = f32(bits);
  if (bits >= 32768u) {
    v = v - 65536.0;
  }
  return max(v / 32767.0, -1.0);
}
fn clusterOctahedral(word: u32) -> vec3f {
  var x: f32 = clusterSnorm16(word & 65535u);
  var y: f32 = clusterSnorm16(word >> 16u);
  var z: f32 = 1.0 - abs(x) - abs(y);
  if (z < 0.0) {
    var sx: f32 = 1.0;
    if (x < 0.0) {
      sx = -1.0;
    }
    var sy: f32 = 1.0;
    if (y < 0.0) {
      sy = -1.0;
    }
    var fx: f32 = (1.0 - abs(y)) * sx;
    y = (1.0 - abs(x)) * sy;
    x = fx;
  }
  var len: f32 = sqrt(x * x + y * y + z * z);
  return vec3f(x / len, y / len, z / len);
}
fn clusterTangentSign(word: u32) -> f32 {
  if ((word & 65536u) != 0u) {
    return -1.0;
  }
  return 1.0;
}
fn clusterUnorm16x2(word: u32) -> vec2f {
  return vec2f(f32(word & 65535u) / 65535.0, f32(word >> 16u) / 65535.0);
}
fn clusterUnorm8x4(word: u32) -> vec4f {
  return vec4f(f32(word & 255u) / 255.0, f32((word >> 8u) & 255u) / 255.0, f32((word >> 16u) & 255u) / 255.0, f32(word >> 24u) / 255.0);
}
struct ClusterPulled {
  position: vec3f,
  normal: vec3f,
  uv: vec2f,
  tangent: vec4f,
  lightmapUv: vec2f,
  color: vec4f,
  world: mat4x4f,
  previous: mat4x4f,
  scaleOffset: vec4f,
}
var<private> clusterPulled : ClusterPulled;
fn clusterPoolF32(word: u32) -> f32 {
  return bitcast<f32>(clusterPool[word]);
}
fn clusterField(v: u32, streams: u32, stream: u32) -> u32 {
  if ((streams & stream) == 0u) {
    return 0u;
  }
  return clusterPool[v + clusterFieldWord(streams, stream)];
}
fn clusterPull(vertexIndex: u32, instanceIndex: u32) {
  let visible = clusterVisible[instanceIndex];
  let instance = clusterInstances[visible.instance];
  clusterPulled.world = instance.world;
  clusterPulled.previous = instance.previous;
  clusterPulled.scaleOffset = instance.scaleOffset;
  let cluster = clusterRecords[visible.cluster];
  if (!clusterCornerDrawn(cluster.packed, vertexIndex)) {
    clusterPulled.position = vec3f(bitcast<f32>(0x7fc00000u | (cluster.packed & 0u)));
    return;
  }
  let byte = cluster.index + vertexIndex;
  let local = clusterIndexByte(clusterPool[byte >> 2u], byte);
  let block = cluster.vertex;
  let streams = clusterPool[block + CLUSTER_BLOCK_STREAMS];
  let v = clusterRecordWord(block, streams, local);
  let o = block + CLUSTER_BLOCK_ORIGIN;
  let origin = vec3f(clusterPoolF32(o), clusterPoolF32(o + 1u), clusterPoolF32(o + 2u));
  clusterPulled.position = clusterGridPosition(origin, clusterPoolF32(block + CLUSTER_BLOCK_STEP), clusterPool[v], clusterPool[v + 1u]);
  clusterPulled.normal = clusterOctahedral(clusterField(v, streams, CLUSTER_STREAM_NORMAL));
  let tangent = clusterField(v, streams, CLUSTER_STREAM_TANGENT);
  clusterPulled.tangent = vec4f(clusterOctahedral(tangent), clusterTangentSign(tangent));
  let uvOrigin = vec2f(clusterPoolF32(block + CLUSTER_BLOCK_UV_ORIGIN), clusterPoolF32(block + CLUSTER_BLOCK_UV_ORIGIN + 1u));
  let uvStep = vec2f(clusterPoolF32(block + CLUSTER_BLOCK_UV_STEP), clusterPoolF32(block + CLUSTER_BLOCK_UV_STEP + 1u));
  clusterPulled.uv = clusterRangeUv(uvOrigin, uvStep, clusterField(v, streams, CLUSTER_STREAM_UV));
  clusterPulled.lightmapUv = clusterUnorm16x2(clusterField(v, streams, CLUSTER_STREAM_LIGHTMAP_UV));
  clusterPulled.color = vec4f(1.0);
  if ((streams & CLUSTER_STREAM_COLOR) != 0u) {
    clusterPulled.color = clusterUnorm8x4(clusterField(v, streams, CLUSTER_STREAM_COLOR));
  }
}
fn vsmPairPage(pair: VsmPair) -> u32 {
  if (pair.pool == VSM_POOL_COMPOSITE) { return pageTable[pair.entry].composite; }
  return pageTable[pair.entry].staticPage & VSM_PAGE_MASK;
}
fn vsmMapPosition(pair: VsmPair, world: vec4f) -> vec4f {
  let m = pair.map;
  let rect = vsmPageRect(m, pair.entry - maps[m].table);
  let l = maps[m].toLight * world;
  if (maps[m].kind == VSM_MAP_SUN) {
    return vec4f((l.xy - rect.xy) / (rect.zw - rect.xy), (l.z - maps[m].depthNear) / (maps[m].depthFar - maps[m].depthNear), 1.0);
  }
  return vec4f((l.xy - rect.xy * l.w) / (rect.zw - rect.xy), l.z, l.w);
}
struct VsmPlaced {
  clip: vec4f,
  rect: vec4f,
  edges: vec4f,
}
fn vsmPlace(p: vec4f, page: u32, pool: u32) -> VsmPlaced {
  var size = raster.staticSize;
  var columns = raster.staticColumns;
  if (pool == VSM_POOL_COMPOSITE) {
    size = raster.compositeSize;
    columns = raster.compositeColumns;
  }
  let origin = vsmPoolOrigin(page, columns);
  let w = p.w;
  let tx = origin.x * w + p.x * 128.0;
  let ty = origin.y * w + (w - p.y) * 128.0;
  var o: VsmPlaced;
  o.clip = vec4f(tx / size.x * 2.0 - w, w - ty / size.y * 2.0, p.z, w);
  o.rect = vec4f(origin, origin + vec2f(128.0));
  o.edges = vec4f(tx - origin.x * w, (origin.x + 128.0) * w - tx, ty - origin.y * w, (origin.y + 128.0) * w - ty);
  return o;
}
fn vsmOutside(position: vec4f, rect: vec4f) -> bool {
  return any(position.xy < rect.xy) || any(position.xy >= rect.zw);
}
struct VsmRasterOut {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) rect: vec4f,
}
struct VsmRasterIn {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) rect: vec4f,
}
@vertex
fn vs(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> VsmRasterOut {
  let pair = pairs[draw.bin + instance];
  clusterPull(vertex, pair.caster);
  let placed = vsmPlace(vsmMapPosition(pair, clusterPulled.world * vec4f(clusterPulled.position, 1.0)), vsmPairPage(pair), pair.pool);
  var o: VsmRasterOut;
  o.position = placed.clip;
  o.rect = placed.rect;
  return o;
}
@fragment
fn fs(o: VsmRasterIn) {
  if (vsmOutside(o.position, o.rect)) { discard; }
}
@group(0) @binding(4) var staticPool: texture_depth_2d;
struct VsmComposeOut {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) shift: vec2f,
}
@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VsmComposeOut {
  let item = items[lists[VSM_LIST_COMPOSE].first + i];
  let source = pageTable[item.entry].staticPage & VSM_PAGE_MASK;
  var o: VsmComposeOut;
  o.position = vsmQuadClip(i, vsmQuadCorner(v), raster.compositeSize, raster.compositeColumns, 0.0);
  o.shift = vsmPoolOrigin(source, raster.staticColumns) - vsmPoolOrigin(i, raster.compositeColumns);
  return o;
}
@fragment
fn fs(o: VsmComposeOut) -> @builtin(frag_depth) f32 {
  return textureLoad(staticPool, vec2i(o.position.xy + o.shift), 0);
}
@group(0) @binding(2) var<storage, read> casters: array<VsmCaster>;
@group(0) @binding(5) var<storage, read> bins: array<VsmBin>;
@vertex
fn vs(@location(0) position: vec3f, @builtin(instance_index) instance: u32) -> VsmRasterOut {
  let pair = pairs[bins[draw.bin].start + instance];
  let world = casters[pair.caster].world;
  let placed = vsmPlace(vsmMapPosition(pair, world * vec4f(position, 1.0)), vsmPairPage(pair), pair.pool);
  var o: VsmRasterOut;
  o.position = placed.clip;
  o.rect = placed.rect;
  return o;
}
@group(0) @binding(200) var alphaTexture: texture_2d<f32>;
@group(0) @binding(201) var alphaSampler: sampler;
struct VsmRasterOut {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) rect: vec4f,
  @location(1) uv: vec2f,
}
struct VsmRasterIn {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) rect: vec4f,
  @location(1) uv: vec2f,
}
@vertex
fn vs(@location(0) position: vec3f, @location(1) uv: vec2f, @builtin(instance_index) instance: u32) -> VsmRasterOut {
  let pair = pairs[bins[draw.bin].start + instance];
  let world = casters[pair.caster].world;
  let placed = vsmPlace(vsmMapPosition(pair, world * vec4f(position, 1.0)), vsmPairPage(pair), pair.pool);
  var o: VsmRasterOut;
  o.position = placed.clip;
  o.rect = placed.rect;
  o.uv = uv * draw.uvTransform.xy + draw.uvTransform.zw;
  return o;
}
@fragment
fn fs(o: VsmRasterIn) {
  let alpha = textureSample(alphaTexture, alphaSampler, o.uv)[draw.channel];
  if (alpha < draw.cutoff) { discard; }
  if (vsmOutside(o.position, o.rect)) { discard; }
}
@group(0) @binding(200) var fieldHeights: texture_2d<f32>;
fn vsmFieldHeight(g: vec2f) -> f32 {
  let t = textureLoad(fieldHeights, vec2i(clamp(g, vec2f(0.0), vec2f(draw.field.w - 1.0))), 0);
  return (t.r * 65280.0 + t.g * 255.0) / 65535.0 * draw.field.z;
}
fn vsmFieldLift(position: vec3f, world: mat4x4f) -> vec4f {
  let inField = draw.toField * world;
  let cell = draw.field.xy / (draw.field.w - 1.0);
  let local = vec2f(inField[3].x + position.x * inField[0].x, inField[3].z + position.z * inField[2].z);
  let depth = max(inField[1].y, 1e-4);
  let skirt = select(0.0, 1.0, position.y < -0.5);
  return vec4f(position.x, (vsmFieldHeight(floor(local / cell + 0.5)) - skirt * depth) / depth, position.z, 1.0);
}
@vertex
fn vs(@location(0) position: vec3f, @builtin(instance_index) instance: u32) -> VsmRasterOut {
  let pair = pairs[bins[draw.bin].start + instance];
  let world = casters[pair.caster].world;
  let placed = vsmPlace(vsmMapPosition(pair, world * vsmFieldLift(position, world)), vsmPairPage(pair), pair.pool);
  var o: VsmRasterOut;
  o.position = placed.clip;
  o.rect = placed.rect;
  return o;
}
struct VsmProjectParams {
  toWorld: mat4x4f,
  rayX: vec4f,
  rayY: vec4f,
  viewport: vec4u,
  far: f32,
  footprint: f32,
  footprintBase: f32,
  sunBias: f32,
  sunMap: u32,
  sunLevels: u32,
  normalBias: f32,
  lightBias: f32,
  staticColumns: u32,
  compositeColumns: u32,
  staticPages: u32,
  compositePages: u32,
  eye: vec4f,
  rays: u32,
  steps: u32,
  tanHalf: f32,
  frame: u32,
  localBias: f32,
  localRays: u32,
  localSteps: u32,
  firstLight: u32,
  lights: u32,
  tilesX: u32,
  localWidest: f32,
  pad0: u32,
}
@group(0) @binding(0) var<uniform> params: VsmProjectParams;
@group(0) @binding(4) var<storage, read_write> staticMinMax: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> compositeMinMax: array<vec2f>;
@group(0) @binding(6) var staticPool: texture_depth_2d;
@group(0) @binding(7) var compositePool: texture_depth_2d;
fn vsmBlock(page: u32, bx: u32, by: u32) -> u32 {
  return page * 1024u + by * 32u + bx;
}
fn vsmPoolOrigin(page: u32, columns: u32) -> vec2u {
  return vec2u(page % columns, page / columns) * 128u;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let composite = group.y == 1u;
  let l = select(VSM_LIST_RENDER, VSM_LIST_COMPOSE, composite);
  if (group.x >= lists[l].count) { return; }
  var page = group.x;
  var columns = params.compositeColumns;
  if (!composite) {
    page = pageTable[items[lists[l].first + group.x].entry].staticPage & VSM_PAGE_MASK;
    columns = params.staticColumns;
  }
  let origin = vsmPoolOrigin(page, columns);
  for (var b = lane; b < 1024u; b += 64u) {
    let bx = b % 32u;
    let by = b / 32u;
    var lo = 1.0;
    var hi = 0.0;
    for (var t = 0u; t < 16u; t++) {
      let at = origin + vec2u(bx * 4u + (t & 3u), by * 4u + t / 4u);
      var d = 0.0;
      if (composite) { d = textureLoad(compositePool, at, 0); } else { d = textureLoad(staticPool, at, 0); }
      lo = min(lo, d);
      hi = max(hi, d);
    }
    if (composite) { compositeMinMax[vsmBlock(page, bx, by)] = vec2f(lo, hi); } else { staticMinMax[vsmBlock(page, bx, by)] = vec2f(lo, hi); }
  }
}
@group(0) @binding(5) var<storage, read> staticMinMax: array<vec2f>;
@group(0) @binding(6) var<storage, read> compositeMinMax: array<vec2f>;
@group(0) @binding(7) var staticPool: texture_depth_2d;
@group(0) @binding(8) var compositePool: texture_depth_2d;
@group(0) @binding(9) var<storage, read> lights: array<VsmLight>;
@group(0) @binding(10) var<storage, read> tileMasks: array<u32>;
@group(0) @binding(101) var mask: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(102) var localMask: texture_storage_2d<rg32uint, write>;
fn vsmViewPosition(px: f32, py: f32, z: f32) -> vec3f {
  let size = vec2f(f32(params.viewport.z), f32(params.viewport.w));
  let nx = vsmPixelNdc(px, f32(params.viewport.x), size.x);
  let ny = vsmPixelNdc(py, f32(params.viewport.y), size.y);
  return vec3f(vsmForward(z, nx, params.rayX), vsmForward(z, ny, params.rayY), z);
}
fn vsmDepthAt(x: i32, y: i32) -> f32 {
  let v = vec4i(params.viewport);
  if (x < v.x || y < v.y || x >= v.x + v.z || y >= v.y + v.w) { return 0.0; }
  return textureLoad(depth, vec2i(x, y), 0).r;
}
fn vsmTangent(c: vec3f, z: f32, x: i32, y: i32, dx: i32, dy: i32) -> vec3f {
  let za = vsmDepthAt(x + dx, y + dy);
  let zb = vsmDepthAt(x - dx, y - dy);
  let okA = vsmIsSurface(za, params.far);
  let okB = vsmIsSurface(zb, params.far);
  if (okA && (!okB || abs(za - z) <= abs(zb - z))) {
    return vsmViewPosition(f32(x + dx), f32(y + dy), za) - c;
  }
  if (okB) { return c - vsmViewPosition(f32(x - dx), f32(y - dy), zb); }
  return vec3f(0.0);
}
struct VsmLookup {
  origin: vec2u,
  page: u32,
  composite: bool,
  texel: vec2f,
  depth: f32,
  level: i32,
  map: u32,
  word: u32,
}
fn vsmFirstLevel() -> i32 {
  return i32(maps[params.sunMap].level);
}
fn vsmPhysical(entry: u32, word: u32, o: ptr<function, VsmLookup>) {
  let c = pageTable[entry].composite;
  let composite = c != VSM_NO_PAGE && c < lists[VSM_LIST_COMPOSE].count && items[lists[VSM_LIST_COMPOSE].first + c].entry == entry;
  (*o).composite = composite;
  if (composite) {
    (*o).page = c;
    (*o).origin = vsmPoolOrigin(c, params.compositeColumns);
  } else {
    (*o).page = word & VSM_PAGE_MASK;
    (*o).origin = vsmPoolOrigin((*o).page, params.staticColumns);
  }
}
fn vsmSunPageAt(k: i32, w: vec3f, o: ptr<function, VsmLookup>) -> bool {
  let m = params.sunMap + u32(k - vsmFirstLevel());
  let texel = vsmLevelTexel(k);
  let p = maps[m].toLight * vec4f(w, 1.0);
  let width = vsmLevelPageWidth(k);
  let x = i32(floor(p.x / width));
  let y = i32(floor(p.y / width));
  if (!vsmInWindow(x, maps[m].originX) || !vsmInWindow(y, maps[m].originY)) { return false; }
  let entry = maps[m].table + u32(vsmSunEntry(x, y));
  let word = pageTable[entry].staticPage;
  if ((word & (VSM_ALLOCATED | VSM_VALID)) != (VSM_ALLOCATED | VSM_VALID)) { return false; }
  vsmPhysical(entry, word, o);
  let uv = p.xy / width - vec2f(f32(x), f32(y));
  (*o).texel = vec2f(uv.x, 1.0 - uv.y) * 128.0;
  let range = maps[m].depthFar - maps[m].depthNear;
  (*o).depth = (p.z - maps[m].depthNear) / range - texel / range;
  (*o).level = k;
  (*o).map = m;
  (*o).word = word;
  return true;
}
fn vsmSunLookup(world: vec3f, normal: vec3f, footprint: f32, biased: ptr<function, vec3f>, found: ptr<function, bool>) -> VsmLookup {
  var o: VsmLookup;
  *found = false;
  if (params.sunLevels == 0u) { return o; }
  let first = vsmFirstLevel();
  let last = first + i32(params.sunLevels) - 1;
  var k = vsmSunLevel(footprint, first, last, params.sunBias);
  loop {
    if (k > last) { return o; }
    let w = world + normal * (params.normalBias * vsmLevelTexel(k) + params.lightBias);
    if (vsmSunPageAt(k, w, &o)) {
      *biased = w;
      *found = true;
      return o;
    }
    k += 1;
  }
  return o;
}
fn vsmRayLookup(k0: i32, w: vec3f, q: ptr<function, VsmLookup>) -> bool {
  let last = vsmFirstLevel() + i32(params.sunLevels) - 1;
  for (var k = k0; k <= last; k++) {
    if (vsmSunPageAt(k, w, q)) { return true; }
  }
  return false;
}
fn vsmPoolDepth(o: VsmLookup, t: vec2i) -> f32 {
  let at = vec2i(o.origin) + clamp(t, vec2i(0), vec2i(127));
  if (o.composite) { return textureLoad(compositePool, at, 0); }
  return textureLoad(staticPool, at, 0);
}
fn vsmBlocksRange(o: VsmLookup, lo: vec2i, hi: vec2i) -> vec2f {
  let a = vec2u(clamp(lo, vec2i(0), vec2i(127))) / 4u;
  let b = vec2u(clamp(hi, vec2i(0), vec2i(127))) / 4u;
  var r = vec2f(1.0, 0.0);
  for (var by = a.y; by <= b.y; by++) {
    for (var bx = a.x; bx <= b.x; bx++) {
      var m = vec2f(0.0, 1.0);
      if (o.composite) { m = compositeMinMax[vsmBlock(o.page, bx, by)]; } else { m = staticMinMax[vsmBlock(o.page, bx, by)]; }
      r = vec2f(min(r.x, m.x), max(r.y, m.y));
    }
  }
  return r;
}
fn vsmPcf(o: VsmLookup) -> f32 {
  let t = o.texel - 0.5;
  let base = vec2i(floor(t)) - vec2i(1);
  let f = t - floor(t);
  let range = vsmBlocksRange(o, base, base + vec2i(3));
  if (o.depth <= range.x) { return 1.0; }
  if (o.depth > range.y) { return 0.0; }
  let wx = array<f32, 4>(1.0 - f.x, 1.0, 1.0, f.x);
  let wy = array<f32, 4>(1.0 - f.y, 1.0, 1.0, f.y);
  var sum = 0.0;
  for (var j = 0; j < 4; j++) {
    var row = 0.0;
    for (var i = 0; i < 4; i++) {
      row += wx[i] * select(0.0, 1.0, o.depth <= vsmPoolDepth(o, base + vec2i(i, j)));
    }
    sum += wy[j] * row;
  }
  return sum / 9.0;
}
fn vsmSmrt(o: VsmLookup, biased: vec3f, px: f32, py: f32) -> vec2f {
  let m = o.map;
  let texel = vsmLevelTexel(o.level);
  let p = maps[m].toLight * vec4f(biased, 1.0);
  let shortest = 2.0 * texel;
  let longest = vsmRayLength(p.z - maps[m].castersNear, shortest);
  let reach = i32(ceil(vsmRayReach(params.tanHalf, longest, texel)));
  let c = vec2i(floor(o.texel));
  if (reach <= 12 && all(c - vec2i(reach) >= vec2i(0)) && all(c + vec2i(reach) <= vec2i(127))) {
    let range = vsmBlocksRange(o, c - vec2i(reach), c + vec2i(reach));
    if (vsmRaysClear(o.depth, range.x)) { return vec2f(1.0, 0.0); }
  }
  let basis = mat3x3f(maps[m].toLight[0].xyz, maps[m].toLight[1].xyz, maps[m].toLight[2].xyz);
  let toWorld = transpose(basis);
  let noise = vsmNoise(px, py, params.frame);
  let jitter = vsmNoise(py, px, params.frame + 17u);
  var blocked = 0u;
  var shot = 0u;
  for (var k = 0u; k < params.rays; k++) {
    let r = vsmRayOrder(k, params.rays);
    let offset = vsmRayOffset(r, params.rays, noise, params.tanHalf);
    let direction = toWorld * vec3f(offset.x, offset.y, -1.0);
    let j = fract(jitter + f32(r) * 0.618034);
    for (var s = 0u; s < params.steps; s++) {
      let w = biased + direction * vsmRayStep(s, params.steps, j, shortest, longest);
      var q: VsmLookup;
      if (vsmRayLookup(o.level, w, &q) && vsmRayBlocked(q.depth, vsmPoolDepth(q, vec2i(floor(q.texel))))) {
        blocked += 1u;
        break;
      }
    }
    shot += 1u;
    if (vsmRaysSettled(shot, blocked, params.rays)) { break; }
  }
  return vec2f(vsmRaysLit(blocked, shot), f32(shot) / f32(max(params.rays, 1u)));
}
fn vsmLocalPageAt(m: u32, mip: i32, clip: vec4f, o: ptr<function, VsmLookup>) -> bool {
  if (clip.w <= 0.0) { return false; }
  let ndc = clip.xy / clip.w;
  if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) { return false; }
  let pages = vsmMipPages(mip);
  let x = vsmNdcPage(ndc.x, pages);
  let y = vsmNdcPage(ndc.y, pages);
  let entry = maps[m].table + u32(vsmLocalEntry(mip, x, y));
  let word = pageTable[entry].staticPage;
  if ((word & (VSM_ALLOCATED | VSM_VALID)) != (VSM_ALLOCATED | VSM_VALID)) { return false; }
  vsmPhysical(entry, word, o);
  let uv = (ndc * 0.5 + 0.5) * f32(pages) - vec2f(f32(x), f32(y));
  (*o).texel = vec2f(uv.x, 1.0 - uv.y) * 128.0;
  (*o).depth = clip.z / clip.w;
  (*o).level = mip;
  (*o).map = m;
  (*o).word = word;
  return true;
}
fn vsmLightMap(light: VsmLight, w: vec3f) -> u32 {
  return u32(vsmLocalMap(i32(light.firstMap), i32(light.kind), w - light.position));
}
fn vsmLocalRayLookup(light: VsmLight, mip: i32, w: vec3f, q: ptr<function, VsmLookup>) -> bool {
  let m = vsmLightMap(light, w);
  let clip = maps[m].toLight * vec4f(w, 1.0);
  for (var k = mip; k < 8; k++) {
    if (vsmLocalPageAt(m, k, clip, q)) { return true; }
  }
  return false;
}
fn vsmLocalSmrt(light: VsmLight, mip: i32, start: vec3f, dir: vec3f, distance: f32, texel: f32, tanHalf: f32, px: f32, py: f32) -> f32 {
  let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(dir.y) > 0.9);
  let t = normalize(cross(up, dir));
  let b = cross(dir, t);
  let shortest = 2.0 * texel;
  let longest = vsmLocalRayLength(distance, 0.05, shortest);
  let noise = vsmNoise(px, py, params.frame);
  let jitter = vsmNoise(py, px, params.frame + 17u);
  var blocked = 0u;
  var shot = 0u;
  for (var k = 0u; k < params.localRays; k++) {
    let r = vsmRayOrder(k, params.localRays);
    let offset = vsmRayOffset(r, params.localRays, noise, tanHalf);
    let direction = dir + t * offset.x + b * offset.y;
    let j = fract(jitter + f32(r) * 0.618034);
    for (var s = 0u; s < params.localSteps; s++) {
      let w = start + direction * vsmRayStep(s, params.localSteps, j, shortest, longest);
      var q: VsmLookup;
      if (vsmLocalRayLookup(light, mip, w, &q) && vsmRayBlocked(q.depth, vsmPoolDepth(q, vec2i(floor(q.texel))))) {
        blocked += 1u;
        break;
      }
    }
    shot += 1u;
    if (vsmRaysSettled(shot, blocked, params.localRays)) { break; }
  }
  return vsmRaysLit(blocked, shot);
}
fn vsmLocalShadow(slot: u32, world: vec3f, normal: vec3f, footprint: f32, px: f32, py: f32) -> f32 {
  let light = lights[params.firstLight + slot];
  if (light.firstMap == VSM_NONE) { return 1.0; }
  let d = world - light.position;
  if (dot(d, d) > light.range * light.range) { return 1.0; }
  let m0 = vsmLightMap(light, world);
  let w0 = (maps[m0].toLight * vec4f(world, 1.0)).w;
  if (w0 <= 0.0) { return 1.0; }
  var o: VsmLookup;
  for (var k = vsmLocalMip(footprint, w0, maps[m0].texel, params.localBias); k < 8; k++) {
    let texel = vsmLocalTexel(maps[m0].texel, w0, k);
    let biased = world + normal * (params.normalBias * texel + light.normalBias);
    let toLight = light.position - biased;
    let distance = length(toLight);
    if (distance <= texel) { return 1.0; }
    let dir = toLight / distance;
    let m = vsmLightMap(light, biased);
    if (vsmLocalPageAt(m, k, maps[m].toLight * vec4f(biased + dir * texel, 1.0), &o)) {
      let tanHalf = vsmLocalTanHalf(light.softness, distance, params.localWidest);
      if (vsmTraces(params.localRays, tanHalf)) { return vsmLocalSmrt(light, k, biased, dir, distance, texel, tanHalf, px, py); }
      return vsmPcf(o);
    }
  }
  return 1.0;
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.viewport.z || id.y >= params.viewport.w) { return; }
  let px = i32(params.viewport.x + id.x);
  let py = i32(params.viewport.y + id.y);
  let z = textureLoad(depth, vec2i(px, py), 0).r;
  var sun = 1.0;
  var ran = 0.0;
  var level = 0.0;
  var code = 0.0;
  var local = vec2u(0xffffffffu);
  if (vsmIsSurface(z, params.far)) {
    let c = vsmViewPosition(f32(px), f32(py), z);
    let world = (params.toWorld * vec4f(c, 1.0)).xyz;
    var n = cross(vsmTangent(c, z, px, py, 0, 1), vsmTangent(c, z, px, py, 1, 0));
    var normal = vec3f(0.0);
    if (dot(n, n) > 0.0) {
      n = normalize((params.toWorld * vec4f(n, 0.0)).xyz);
      normal = select(n, -n, dot(n, params.eye.xyz - world) < 0.0);
    }
    var found = false;
    var biased = world;
    let o = vsmSunLookup(world, normal, vsmFootprint(z, params.footprint, params.footprintBase), &biased, &found);
    if (found) {
      if (vsmTraces(params.rays, params.tanHalf)) {
        let traced = vsmSmrt(o, biased, f32(px), f32(py));
        sun = traced.x;
        ran = traced.y;
      } else {
        sun = vsmPcf(o);
      }
      level = f32(o.level - vsmFirstLevel() + 1) / 255.0;
      code = f32(vsmDebugCode(vsmCacheState(o.word, o.composite), o.page)) / 255.0;
    }
    let rows = arrayLength(&tileMasks) / max(params.tilesX, 1u);
    if (params.lights > 0u && id.y / 8u < rows) {
      var slots = tileMasks[(id.y / 8u) * params.tilesX + id.x / 8u] & ((1u << min(params.lights, 16u)) - 1u);
      let footprint = vsmFootprint(z, params.footprint, params.footprintBase);
      while (slots != 0u) {
        let slot = firstTrailingBit(slots);
        slots &= slots - 1u;
        let v = vsmLocalShadow(slot, world, normal, footprint, f32(px), f32(py));
        if (slot < 8u) { local.x = vsmLocalPack(local.x, slot, v); } else { local.y = vsmLocalPack(local.y, slot, v); }
      }
    }
  }
  textureStore(localMask, vec2i(px, py), vec4u(local, 0u, 0u));
  textureStore(mask, vec2i(px, py), vec4f(sun, ran, level, code));
}
