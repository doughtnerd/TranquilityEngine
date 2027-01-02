const ML_CHAIN_LEVELS: u32 = 6u;
const ML_CHAIN_EMPTY: f32 = 3.0e38;
fn mlChainOffset(level: u32, width: u32, height: u32) -> u32 {
  var at: u32 = 0u;
  for (var i: u32 = 0u; i < level; i++) {
    at = at + (width >> i) * (height >> i);
  }
  return at;
}
fn mlIsSky(depth: f32, far: f32) -> bool {
  if (depth <= 0.0) {
    return true;
  }
  if (far > 0.0) {
    return depth >= far * 0.9999;
  }
  return false;
}
fn mlChainSeed(depth: f32, inside: bool, far: f32) -> vec2f {
  if (!inside) {
    return vec2f(ML_CHAIN_EMPTY, 0.0);
  }
  if (mlIsSky(depth, far)) {
    return vec2f(ML_CHAIN_EMPTY, 0.0);
  }
  return vec2f(depth, depth);
}
fn mlChainReduce(a: vec2f, b: vec2f, c: vec2f, d: vec2f) -> vec2f {
  return vec2f(min(min(a.x, b.x), min(c.x, d.x)), max(max(a.y, b.y), max(c.y, d.y)));
}
@group(0) @binding(0) var<storage, read> chainParams: array<u32, 8>;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> chain: array<vec2f>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let w = chainParams[0];
  let i = gid.x + gid.y * groups.x * 64u;
  if (i >= w * chainParams[1]) {
    return;
  }
  let p = vec2u(i % w, i / w);
  let inside = p.x < chainParams[2] && p.y < chainParams[3];
  var d = 0.0;
  if (inside) {
    d = textureLoad(depth, vec2i(p + vec2u(chainParams[5], chainParams[6])), 0).r;
  }
  chain[i] = mlChainSeed(d, inside, bitcast<f32>(chainParams[4]));
}
fn reduceLevel(level: u32, i: u32) {
  let w0 = chainParams[0];
  let h0 = chainParams[1];
  let w = w0 >> level;
  if (i >= w * (h0 >> level)) {
    return;
  }
  let pw = w0 >> (level - 1u);
  let below = mlChainOffset(level - 1u, w0, h0);
  let p = vec2u(i % w, i / w) * 2u;
  let a = below + p.y * pw + p.x;
  chain[mlChainOffset(level, w0, h0) + i] = mlChainReduce(chain[a], chain[a + 1u], chain[a + pw], chain[a + pw + 1u]);
}
@compute @workgroup_size(64)
fn reduce1(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  reduceLevel(1u, gid.x + gid.y * groups.x * 64u);
}
@compute @workgroup_size(64)
fn reduce2(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  reduceLevel(2u, gid.x + gid.y * groups.x * 64u);
}
@compute @workgroup_size(64)
fn reduce3(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  reduceLevel(3u, gid.x + gid.y * groups.x * 64u);
}
@compute @workgroup_size(64)
fn reduce4(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  reduceLevel(4u, gid.x + gid.y * groups.x * 64u);
}
@compute @workgroup_size(64)
fn reduce5(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  reduceLevel(5u, gid.x + gid.y * groups.x * 64u);
}
struct MlLight {
  position: vec3f,
  range: f32,
  color: vec3f,
  kind: u32,
  direction: vec3f,
  sourceRadius: f32,
  axisX: vec3f,
  coneScale: f32,
  axisY: vec3f,
  coneOffset: f32,
  ies: u32,
  cookie: u32,
  flags: u32,
  virtualMap: u32,
}
const ML_LIGHT_WORDS: u32 = 24u;
const ML_LIGHT_POSITION: u32 = 0u;
const ML_LIGHT_RANGE: u32 = 3u;
const ML_LIGHT_COLOR: u32 = 4u;
const ML_LIGHT_KIND: u32 = 7u;
const ML_LIGHT_DIRECTION: u32 = 8u;
const ML_LIGHT_SOURCE_RADIUS: u32 = 11u;
const ML_LIGHT_AXIS_X: u32 = 12u;
const ML_LIGHT_CONE_SCALE: u32 = 15u;
const ML_LIGHT_AXIS_Y: u32 = 16u;
const ML_LIGHT_CONE_OFFSET: u32 = 19u;
const ML_LIGHT_IES: u32 = 20u;
const ML_LIGHT_COOKIE: u32 = 21u;
const ML_LIGHT_FLAGS: u32 = 22u;
const ML_LIGHT_VIRTUAL_MAP: u32 = 23u;
struct MlCell {
  offset: u32,
  count: u32,
}
const ML_CELL_WORDS: u32 = 2u;
const ML_CELL_OFFSET: u32 = 0u;
const ML_CELL_COUNT: u32 = 1u;
struct MlSample {
  light: u32,
  weight: f32,
}
const ML_SAMPLE_WORDS: u32 = 2u;
const ML_SAMPLE_LIGHT: u32 = 0u;
const ML_SAMPLE_WEIGHT: u32 = 1u;
struct MlList {
  count: u32,
  entries: array<u32, 16>,
}
const ML_LIST_WORDS: u32 = 17u;
const ML_LIST_COUNT: u32 = 0u;
const ML_LIST_ENTRIES: u32 = 1u;
struct MlParams {
  view: mat4x4f,
  inverseView: mat4x4f,
  previousClip: mat4x4f,
  size: vec2f,
  inverseSize: vec2f,
  near: f32,
  far: f32,
  projectX: f32,
  projectY: f32,
  jitter: vec2f,
  exposure: f32,
  threshold: f32,
  tilesX: u32,
  tilesY: u32,
  coarseX: u32,
  coarseY: u32,
  lightCount: u32,
  frame: u32,
  poolCapacity: u32,
  cellLights: u32,
  gridLights: u32,
  listLights: u32,
  samples: u32,
  sampleStride: u32,
  screenSteps: u32,
  depthLevels: u32,
  flags: u32,
  listTilesX: u32,
  sampleWidth: u32,
  sampleHeight: u32,
  previousSize: vec2f,
  origin: vec2i,
  gone: u32,
  came: u32,
}
const ML_PARAMS_WORDS: u32 = 84u;
const ML_PARAMS_VIEW: u32 = 0u;
const ML_PARAMS_INVERSE_VIEW: u32 = 16u;
const ML_PARAMS_PREVIOUS_CLIP: u32 = 32u;
const ML_PARAMS_SIZE: u32 = 48u;
const ML_PARAMS_INVERSE_SIZE: u32 = 50u;
const ML_PARAMS_NEAR: u32 = 52u;
const ML_PARAMS_FAR: u32 = 53u;
const ML_PARAMS_PROJECT_X: u32 = 54u;
const ML_PARAMS_PROJECT_Y: u32 = 55u;
const ML_PARAMS_JITTER: u32 = 56u;
const ML_PARAMS_EXPOSURE: u32 = 58u;
const ML_PARAMS_THRESHOLD: u32 = 59u;
const ML_PARAMS_TILES_X: u32 = 60u;
const ML_PARAMS_TILES_Y: u32 = 61u;
const ML_PARAMS_COARSE_X: u32 = 62u;
const ML_PARAMS_COARSE_Y: u32 = 63u;
const ML_PARAMS_LIGHT_COUNT: u32 = 64u;
const ML_PARAMS_FRAME: u32 = 65u;
const ML_PARAMS_POOL_CAPACITY: u32 = 66u;
const ML_PARAMS_CELL_LIGHTS: u32 = 67u;
const ML_PARAMS_GRID_LIGHTS: u32 = 68u;
const ML_PARAMS_LIST_LIGHTS: u32 = 69u;
const ML_PARAMS_SAMPLES: u32 = 70u;
const ML_PARAMS_SAMPLE_STRIDE: u32 = 71u;
const ML_PARAMS_SCREEN_STEPS: u32 = 72u;
const ML_PARAMS_DEPTH_LEVELS: u32 = 73u;
const ML_PARAMS_FLAGS: u32 = 74u;
const ML_PARAMS_LIST_TILES_X: u32 = 75u;
const ML_PARAMS_SAMPLE_WIDTH: u32 = 76u;
const ML_PARAMS_SAMPLE_HEIGHT: u32 = 77u;
const ML_PARAMS_PREVIOUS_SIZE: u32 = 78u;
const ML_PARAMS_ORIGIN: u32 = 80u;
const ML_PARAMS_GONE: u32 = 82u;
const ML_PARAMS_CAME: u32 = 83u;
struct MlCounters {
  gridIndices: u32,
  cappedCells: u32,
  poolOverflowCells: u32,
  skippedCells: u32,
  samples: u32,
  raysScreenBlocked: u32,
  raysScreenClear: u32,
  raysVirtualMap: u32,
  raysDistanceField: u32,
  raysUnknown: u32,
  raysDuplicate: u32,
  pagesRequested: u32,
  listEntries: u32,
  listTiles: u32,
  historyResets: u32,
  energy: u32,
}
struct MlCountersAtomic {
  gridIndices: atomic<u32>,
  cappedCells: atomic<u32>,
  poolOverflowCells: atomic<u32>,
  skippedCells: atomic<u32>,
  samples: atomic<u32>,
  raysScreenBlocked: atomic<u32>,
  raysScreenClear: atomic<u32>,
  raysVirtualMap: atomic<u32>,
  raysDistanceField: atomic<u32>,
  raysUnknown: atomic<u32>,
  raysDuplicate: atomic<u32>,
  pagesRequested: atomic<u32>,
  listEntries: atomic<u32>,
  listTiles: atomic<u32>,
  historyResets: atomic<u32>,
  energy: atomic<u32>,
}
const ML_COUNTERS_WORDS: u32 = 16u;
const ML_COUNTERS_GRID_INDICES: u32 = 0u;
const ML_COUNTERS_CAPPED_CELLS: u32 = 1u;
const ML_COUNTERS_POOL_OVERFLOW_CELLS: u32 = 2u;
const ML_COUNTERS_SKIPPED_CELLS: u32 = 3u;
const ML_COUNTERS_SAMPLES: u32 = 4u;
const ML_COUNTERS_RAYS_SCREEN_BLOCKED: u32 = 5u;
const ML_COUNTERS_RAYS_SCREEN_CLEAR: u32 = 6u;
const ML_COUNTERS_RAYS_VIRTUAL_MAP: u32 = 7u;
const ML_COUNTERS_RAYS_DISTANCE_FIELD: u32 = 8u;
const ML_COUNTERS_RAYS_UNKNOWN: u32 = 9u;
const ML_COUNTERS_RAYS_DUPLICATE: u32 = 10u;
const ML_COUNTERS_PAGES_REQUESTED: u32 = 11u;
const ML_COUNTERS_LIST_ENTRIES: u32 = 12u;
const ML_COUNTERS_LIST_TILES: u32 = 13u;
const ML_COUNTERS_HISTORY_RESETS: u32 = 14u;
const ML_COUNTERS_ENERGY: u32 = 15u;
const ML_NONE: u32 = 0xffffffffu;
const ML_LIGHT_POINT: u32 = 0x0u;
const ML_LIGHT_SPOT: u32 = 0x1u;
const ML_LIGHT_AREA: u32 = 0x2u;
const ML_LIGHT_FLAG_CASTS_SHADOWS: u32 = 0x1u;
const ML_LIGHT_FLAG_VIRTUAL_MAP: u32 = 0x2u;
const ML_LIGHT_FLAG_SHAPE_SHIFT: u32 = 0x8u;
const ML_LIGHT_FLAG_SHAPE_MASK: u32 = 0x3u;
const ML_GRID_TILE: u32 = 0x20u;
const ML_GRID_SLICES: u32 = 0x20u;
const ML_GRID_COARSE: u32 = 0x8u;
const ML_COARSE_CAPACITY: u32 = 0x1000u;
const ML_SAMPLE_INDEX_MASK: u32 = 0xfffffu;
const ML_SAMPLE_CELL_SHIFT: u32 = 0x14u;
const ML_SAMPLE_CELL_MASK: u32 = 0x3u;
const ML_SAMPLE_LISTED: u32 = 0x400000u;
const ML_SAMPLE_SOURCE_SHIFT: u32 = 0x18u;
const ML_SAMPLE_SOURCE_MASK: u32 = 0x7u;
const ML_SAMPLE_BLOCKED: u32 = 0x8000000u;
const ML_SOURCE_UNTRACED: u32 = 0x0u;
const ML_SOURCE_SCREEN: u32 = 0x1u;
const ML_SOURCE_VIRTUAL_MAP: u32 = 0x2u;
const ML_SOURCE_DISTANCE_FIELD: u32 = 0x3u;
const ML_SOURCE_UNKNOWN: u32 = 0x4u;
const ML_LIST_TILE: u32 = 0x8u;
const ML_LIST_CAPACITY: u32 = 0x10u;
const ML_LIST_INDEX_MASK: u32 = 0xfffffu;
const ML_LIST_AREA_SHIFT: u32 = 0x14u;
const ML_LIST_AREA_MASK: u32 = 0xfu;
const ML_VIEW_CUT: u32 = 0x1u;
const ML_VIEW_DEPTH_SKIP: u32 = 0x2u;
const ML_UNLIMITED_RANGE: f32 = 1.6384e+4;
const ML_SLICES: f32 = 32.0;
fn mlSliceDepth(k: f32, near: f32, far: f32) -> f32 {
  return near * pow(far / near, k / ML_SLICES);
}
fn mlDepthSlice(z: f32, near: f32, far: f32) -> u32 {
  if (z <= near) {
    return 0u;
  }
  var s: f32 = floor(log(z / near) / log(far / near) * ML_SLICES);
  return u32(clamp(s, 0.0, ML_SLICES - 1.0));
}
fn mlViewRay(px: f32, py: f32, size: vec2f, projectX: f32, projectY: f32) -> vec3f {
  return vec3f((px / size.x * 2.0 - 1.0) * projectX, (py / size.y * 2.0 - 1.0) * projectY, 1.0);
}
fn mlPixelPosition(pixel: vec2f, jitter: vec2f, depth: f32, size: vec2f, projectX: f32, projectY: f32) -> vec3f {
  return mlViewRay(pixel.x + 0.5 - jitter.x, pixel.y + 0.5 - jitter.y, size, projectX, projectY) * depth;
}
fn mlViewPixel(p: vec3f, jitter: vec2f, size: vec2f, projectX: f32, projectY: f32) -> vec2f {
  var z: f32 = max(p.z, 1e-6);
  return vec2f((p.x / (z * projectX) * 0.5 + 0.5) * size.x + jitter.x, (p.y / (z * projectY) * 0.5 + 0.5) * size.y + jitter.y);
}
fn mlCellBoxMin(p0: vec2f, p1: vec2f, z0: f32, z1: f32, size: vec2f, projectX: f32, projectY: f32) -> vec3f {
  var a: vec3f = mlViewRay(p0.x, p1.y, size, projectX, projectY);
  var b: vec3f = mlViewRay(p1.x, p0.y, size, projectX, projectY);
  var x: f32 = min(min(a.x * z0, a.x * z1), min(b.x * z0, b.x * z1));
  var y: f32 = min(min(a.y * z0, a.y * z1), min(b.y * z0, b.y * z1));
  return vec3f(x, y, z0);
}
fn mlCellBoxMax(p0: vec2f, p1: vec2f, z0: f32, z1: f32, size: vec2f, projectX: f32, projectY: f32) -> vec3f {
  var a: vec3f = mlViewRay(p0.x, p1.y, size, projectX, projectY);
  var b: vec3f = mlViewRay(p1.x, p0.y, size, projectX, projectY);
  var x: f32 = max(max(a.x * z0, a.x * z1), max(b.x * z0, b.x * z1));
  var y: f32 = max(max(a.y * z0, a.y * z1), max(b.y * z0, b.y * z1));
  return vec3f(x, y, z1);
}
fn mlSphereHitsBox(center: vec3f, radius: f32, boxMin: vec3f, boxMax: vec3f) -> bool {
  var d: vec3f = center - clamp(center, boxMin, boxMax);
  return dot(d, d) <= radius * radius;
}
fn mlConeHitsBox(apex: vec3f, axis: vec3f, cosHalf: f32, sinHalf: f32, range: f32, boxMin: vec3f, boxMax: vec3f) -> bool {
  var c: vec3f = (boxMin + boxMax) * 0.5;
  var r: f32 = length(boxMax - boxMin) * 0.5;
  var v: vec3f = c - apex;
  var along: f32 = dot(v, axis);
  var across: f32 = sqrt(max(dot(v, v) - along * along, 0.0));
  var closest: f32 = cosHalf * across - along * sinHalf;
  if (closest > r) {
    return false;
  }
  if (along > r + range) {
    return false;
  }
  if (along < 0.0 - r) {
    return false;
  }
  return true;
}
fn mlFrontHitsBox(center: vec3f, normal: vec3f, boxMin: vec3f, boxMax: vec3f) -> bool {
  var c: vec3f = (boxMin + boxMax) * 0.5;
  var e: vec3f = (boxMax - boxMin) * 0.5;
  return dot(c - center, normal) + dot(e, abs(normal)) >= 0.0;
}
fn mlCellHidden(cellNear: f32, cellFar: f32, tileNearest: f32, tileFarthest: f32) -> bool {
  if (cellNear > tileFarthest) {
    return true;
  }
  return cellFar < tileNearest;
}
fn mlCellKeep(found: u32, cellLights: u32) -> u32 {
  return min(found, cellLights);
}
fn mlPoolKeep(offset: u32, count: u32, capacity: u32) -> u32 {
  if (offset >= capacity) {
    return 0u;
  }
  return min(count, capacity - offset);
}
const ML_UNLISTED_SHARE: f32 = 0.20;
const ML_UNLISTED_SHARE_CUT: f32 = 0.50;
fn mlImportance(luminance: f32, threshold: f32) -> f32 {
  if (luminance <= 0.0) {
    return 0.0;
  }
  if (luminance < threshold) {
    return 0.0;
  }
  return log2(luminance + 1.0);
}
fn mlCandidateWeight(importance: f32, stride: u32) -> f32 {
  return importance * f32(max(stride, 1u));
}
fn mlReservoirStart(u: f32) -> vec4f {
  return vec4f(0.0, u, -1.0, 0.0);
}
fn mlReservoirStep(state: vec4f, index: f32, weight: f32) -> vec4f {
  if (weight <= 0.0) {
    return state;
  }
  var total: f32 = state.x + weight;
  var p: f32 = weight / total;
  if (state.y < p) {
    return vec4f(total, min(state.y / p, 0.99999994), index, weight);
  }
  return vec4f(total, min((state.y - p) / (1.0 - p), 0.99999994), state.z, state.w);
}
fn mlUnlistedScale(listedSum: f32, unlistedSum: f32, cut: f32) -> f32 {
  if (listedSum <= 0.0) {
    return 1.0;
  }
  if (unlistedSum <= 0.0) {
    return 1.0;
  }
  var share: f32 = ML_UNLISTED_SHARE;
  if (cut > 0.5) {
    share = ML_UNLISTED_SHARE_CUT;
  }
  var most: f32 = listedSum * share / (1.0 - share);
  if (unlistedSum > most) {
    return most / unlistedSum;
  }
  return 1.0;
}
fn mlPickListed(listedSum: f32, scaledUnlistedSum: f32, u: f32) -> bool {
  var total: f32 = listedSum + scaledUnlistedSum;
  if (total <= 0.0) {
    return false;
  }
  return u * total < listedSum;
}
fn mlProbability(importance: f32, listed: f32, unlistedScale: f32, total: f32) -> f32 {
  if (total <= 0.0) {
    return 0.0;
  }
  var w: f32 = importance;
  if (listed < 0.5) {
    w = importance * unlistedScale;
  }
  return w / total;
}
fn mlSampleWeight(probability: f32, samples: u32) -> f32 {
  if (probability <= 0.0) {
    return 0.0;
  }
  return 1.0 / (probability * f32(max(samples, 1u)));
}
fn mlSampleNumber(noise: f32, k: u32, n: u32) -> f32 {
  return fract(noise + f32(k) / f32(max(n, 1u)));
}
fn mlGridStride(count: u32, gridLights: u32, cut: f32) -> u32 {
  var weighed: u32 = max(gridLights, 1u);
  if (cut > 0.5) {
    weighed = weighed * 2u;
  }
  return max(1u, (count + weighed - 1u) / weighed);
}
fn mlSamplePixel(cellX: u32, cellY: u32, frame: u32) -> u32 {
  var h: u32 = (cellX * 1973u) ^ (cellY * 9277u);
  h = (h ^ (h >> 7u)) * 739982445u;
  return (frame + (h >> 13u)) % 4u;
}
fn mlSampleIndex(x: u32, y: u32, k: u32, width: u32, height: u32) -> u32 {
  return (k * height + y) * width + x;
}
@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> lights: array<MlLight>;
@group(0) @binding(2) var<storage, read_write> coarseCounts: array<u32>;
@group(0) @binding(3) var<storage, read_write> coarseLists: array<u32>;
@group(0) @binding(4) var<storage, read_write> cells: array<MlCell>;
@group(0) @binding(5) var<storage, read_write> pool: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(7) var<storage, read> chain: array<vec2f>;
@group(0) @binding(8) var<storage, read> samples: array<MlSample>;
@group(0) @binding(9) var<storage, read_write> visibleLists: array<MlList>;
const ML_MAX_CELL_LIGHTS = 128u;
const ML_AREA_TUBE = 2u;
var<workgroup> scan: array<u32, 64>;
var<workgroup> kept: array<u32, 128>;
var<workgroup> shared0: u32;
var<workgroup> shared1: u32;
var<workgroup> best: atomic<u32>;
var<workgroup> areaMask: atomic<u32>;
fn prefix(l: u32, v: u32) -> u32 {
  workgroupBarrier();
  scan[l] = v;
  workgroupBarrier();
  for (var o = 1u; o < 64u; o = o << 1u) {
    var add = 0u;
    if (l >= o) {
      add = scan[l - o];
    }
    workgroupBarrier();
    scan[l] = scan[l] + add;
    workgroupBarrier();
  }
  return scan[l] - v;
}
fn lightHitsBox(light: MlLight, boxMin: vec3f, boxMax: vec3f) -> bool {
  let center = (params.view * vec4f(light.position, 1.0)).xyz;
  if (!mlSphereHitsBox(center, light.range, boxMin, boxMax)) {
    return false;
  }
  let dir = normalize((params.view * vec4f(light.direction, 0.0)).xyz);
  if (light.kind == ML_LIGHT_SPOT && light.ies == ML_NONE) {
    let cosHalf = clamp(-light.coneOffset / max(light.coneScale, 1e-6), -1.0, 1.0);
    return mlConeHitsBox(center, dir, cosHalf, sqrt(max(1.0 - cosHalf * cosHalf, 0.0)), light.range, boxMin, boxMax);
  }
  if (light.kind == ML_LIGHT_AREA) {
    let shape = (light.flags >> ML_LIGHT_FLAG_SHAPE_SHIFT) & ML_LIGHT_FLAG_SHAPE_MASK;
    if (shape != ML_AREA_TUBE) {
      return mlFrontHitsBox(center, dir, boxMin, boxMax);
    }
  }
  return true;
}
fn sliceDepth(k: u32) -> f32 {
  return mlSliceDepth(f32(k), params.near, params.far);
}
fn tilePixels(t: vec2u) -> vec2f {
  return min(vec2f(t * ML_GRID_TILE), params.size);
}
@compute @workgroup_size(64)
fn coarse(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  let cell = wid.x + wid.y * groups.x;
  let cx = params.coarseX;
  let cy = params.coarseY;
  if (cell >= cx * cy * 4u) {
    return;
  }
  let c = vec3u(cell % cx, (cell / cx) % cy, cell / (cx * cy));
  let t0 = c.xy * ML_GRID_COARSE;
  let t1 = min(t0 + vec2u(ML_GRID_COARSE), vec2u(params.tilesX, params.tilesY));
  let p0 = tilePixels(t0);
  let p1 = tilePixels(t1);
  let z0 = sliceDepth(c.z * ML_GRID_COARSE);
  let z1 = sliceDepth(c.z * ML_GRID_COARSE + ML_GRID_COARSE);
  let boxMin = mlCellBoxMin(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let boxMax = mlCellBoxMax(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let first = cell * ML_COARSE_CAPACITY;
  var found = 0u;
  for (var base = 0u; base < params.lightCount; base = base + 64u) {
    let i = base + l;
    var hit = 0u;
    if (i < params.lightCount) {
      if (lightHitsBox(lights[i], boxMin, boxMax)) {
        hit = 1u;
      }
    }
    let at = found + prefix(l, hit);
    if (hit == 1u && at < ML_COARSE_CAPACITY) {
      coarseLists[first + at] = i;
    }
    found = found + scan[63u];
  }
  if (l == 0u) {
    coarseCounts[cell] = min(found, ML_COARSE_CAPACITY);
  }
}
fn gridCell(slab: u32, wid: vec3u, groups: vec3u, l: u32) {
  let tx = params.tilesX;
  let tiles = tx * params.tilesY;
  let index = wid.x + wid.y * groups.x;
  if (index >= tiles * ML_GRID_COARSE) {
    return;
  }
  let slice = slab * ML_GRID_COARSE + index / tiles;
  let t = vec2u(index % tx, (index % tiles) / tx);
  let cell = slice * tiles + t.y * tx + t.x;
  let z0 = sliceDepth(slice);
  let z1 = sliceDepth(slice + 1u);
  if (l == 0u) {
    shared0 = 0u;
    if ((params.flags & ML_VIEW_DEPTH_SKIP) != 0u) {
      let w0 = tx * ML_GRID_TILE;
      let h0 = params.tilesY * ML_GRID_TILE;
      let shown = chain[mlChainOffset(5u, w0, h0) + t.y * tx + t.x];
      if (mlCellHidden(z0, z1, shown.x, shown.y)) {
        shared0 = 1u;
        cells[cell] = MlCell(0u, 0u);
        atomicAdd(&counters.skippedCells, 1u);
      }
    }
  }
  if (workgroupUniformLoad(&shared0) == 1u) {
    return;
  }
  let p0 = tilePixels(t);
  let p1 = tilePixels(t + vec2u(1u));
  let boxMin = mlCellBoxMin(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let boxMax = mlCellBoxMax(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let coarseCell = (slab * params.coarseY + t.y / ML_GRID_COARSE) * params.coarseX + t.x / ML_GRID_COARSE;
  if (l == 0u) {
    shared1 = coarseCounts[coarseCell];
  }
  let n = workgroupUniformLoad(&shared1);
  let first = coarseCell * ML_COARSE_CAPACITY;
  let most = min(params.cellLights, ML_MAX_CELL_LIGHTS);
  var found = 0u;
  for (var base = 0u; base < n; base = base + 64u) {
    let k = base + l;
    var hit = 0u;
    var light = 0u;
    if (k < n) {
      light = coarseLists[first + k];
      if (lightHitsBox(lights[light], boxMin, boxMax)) {
        hit = 1u;
      }
    }
    let at = found + prefix(l, hit);
    if (hit == 1u && at < most) {
      kept[at] = light;
    }
    found = found + scan[63u];
  }
  workgroupBarrier();
  if (l == 0u) {
    let keep = mlCellKeep(found, most);
    let offset = atomicAdd(&counters.gridIndices, keep);
    let stored = mlPoolKeep(offset, keep, params.poolCapacity);
    if (found > most) {
      atomicAdd(&counters.cappedCells, 1u);
    }
    if (stored < keep) {
      atomicAdd(&counters.poolOverflowCells, 1u);
    }
    cells[cell] = MlCell(offset, stored);
    shared0 = offset;
    shared1 = stored;
  }
  let offset = workgroupUniformLoad(&shared0);
  let stored = workgroupUniformLoad(&shared1);
  for (var k = l; k < stored; k = k + 64u) {
    pool[offset + k] = kept[k];
  }
}
@compute @workgroup_size(64)
fn grid0(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  gridCell(0u, wid, groups, l);
}
@compute @workgroup_size(64)
fn grid1(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  gridCell(1u, wid, groups, l);
}
@compute @workgroup_size(64)
fn grid2(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  gridCell(2u, wid, groups, l);
}
@compute @workgroup_size(64)
fn grid3(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  gridCell(3u, wid, groups, l);
}
@compute @workgroup_size(64)
fn lists(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  let tile = wid.x + wid.y * groups.x;
  let ltx = params.listTilesX;
  let lty = (u32(params.size.y) + ML_LIST_TILE - 1u) / ML_LIST_TILE;
  if (tile >= ltx * lty) {
    return;
  }
  var count = 0u;
  if ((params.flags & ML_VIEW_CUT) == 0u) {
    let stride = max(params.sampleStride, 1u);
    let px = vec2u(tile % ltx, tile / ltx) * ML_LIST_TILE + vec2u(l % ML_LIST_TILE, l / ML_LIST_TILE);
    let owner = px.x % stride == 0u && px.y % stride == 0u && px.x < u32(params.size.x) && px.y < u32(params.size.y);
    let sp = px / stride;
    let most = min(params.listLights, ML_LIST_CAPACITY);
    var lowest = 0u;
    for (var r = 0u; r < most; r = r + 1u) {
      if (l == 0u) {
        atomicStore(&best, ML_NONE);
        atomicStore(&areaMask, 0u);
      }
      workgroupBarrier();
      for (var k = 0u; k < params.samples; k = k + 1u) {
        if (owner) {
          let s = samples[mlSampleIndex(sp.x, sp.y, k, params.sampleWidth, params.sampleHeight)].light;
          let index = s & ML_SAMPLE_INDEX_MASK;
          if (s != ML_NONE && (s & ML_SAMPLE_BLOCKED) == 0u && index >= lowest) {
            atomicMin(&best, index);
          }
        }
      }
      workgroupBarrier();
      if (l == 0u) {
        shared0 = atomicLoad(&best);
      }
      let b = workgroupUniformLoad(&shared0);
      if (b == ML_NONE) {
        break;
      }
      for (var k = 0u; k < params.samples; k = k + 1u) {
        if (owner) {
          let s = samples[mlSampleIndex(sp.x, sp.y, k, params.sampleWidth, params.sampleHeight)].light;
          if (s != ML_NONE && (s & ML_SAMPLE_BLOCKED) == 0u && (s & ML_SAMPLE_INDEX_MASK) == b) {
            atomicOr(&areaMask, 1u << ((s >> ML_SAMPLE_CELL_SHIFT) & ML_SAMPLE_CELL_MASK));
          }
        }
      }
      workgroupBarrier();
      if (l == 0u) {
        visibleLists[tile].entries[r] = b | ((atomicLoad(&areaMask) & ML_LIST_AREA_MASK) << ML_LIST_AREA_SHIFT);
      }
      lowest = b + 1u;
      count = r + 1u;
    }
  }
  if (l == 0u) {
    visibleLists[tile].count = count;
    atomicAdd(&counters.listEntries, count);
    atomicAdd(&counters.listTiles, 1u);
  }
}
const ML_LIST_TILE_F: f32 = 8.0;
fn mlPcg(v: u32) -> u32 {
  var state: u32 = v * 747796405u + 2891336453u;
  var word: u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn mlHashNumber(x: u32, y: u32, k: u32, frame: u32) -> f32 {
  var h: u32 = mlPcg(x + mlPcg(y + mlPcg(k + mlPcg(frame))));
  return f32(h >> 8u) / 16777216.0;
}
fn mlPreviousPixel(clip: vec4f, previousSize: vec2f) -> vec3f {
  if (clip.w <= 1e-6) {
    return vec3f(0.0, 0.0, 0.0);
  }
  var x: f32 = (clip.x / clip.w * 0.5 + 0.5) * previousSize.x;
  var y: f32 = (clip.y / clip.w * 0.5 + 0.5) * previousSize.y;
  if (x < 0.0 || y < 0.0 || x >= previousSize.x || y >= previousSize.y) {
    return vec3f(x, y, 0.0);
  }
  return vec3f(x, y, 1.0);
}
fn mlListTile(pixel: vec2f, u: f32, tilesX: u32, tilesY: u32) -> u32 {
  var fx: f32 = pixel.x / ML_LIST_TILE_F - 0.5;
  var fy: f32 = pixel.y / ML_LIST_TILE_F - 0.5;
  var bx: f32 = floor(fx);
  var by: f32 = floor(fy);
  var wx: f32 = fx - bx;
  var wy: f32 = fy - by;
  var v: f32 = u;
  var tx: f32 = bx;
  if (v < wx) {
    tx = bx + 1.0;
    v = v / max(wx, 1e-6);
  } else {
    v = (v - wx) / max(1.0 - wx, 1e-6);
  }
  var ty: f32 = by;
  if (v < wy) {
    ty = by + 1.0;
  }
  var cx: u32 = u32(clamp(tx, 0.0, f32(tilesX) - 1.0));
  var cy: u32 = u32(clamp(ty, 0.0, f32(tilesY) - 1.0));
  return cy * tilesX + cx;
}
fn mlGuideCut(viewCut: bool, previous: vec3f) -> f32 {
  if (viewCut) {
    return 1.0;
  }
  if (previous.z < 0.5) {
    return 1.0;
  }
  return 0.0;
}
fn mlSampleOrigin(cx: u32, cy: u32, frame: u32, stride: u32) -> vec2f {
  if (stride <= 1u) {
    return vec2f(f32(cx), f32(cy));
  }
  var i: u32 = mlSamplePixel(cx, cy, frame);
  return vec2f(f32(cx * 2u + (i % 2u)), f32(cy * 2u + (i / 2u)));
}
fn mlRoughness(glossiness: f32) -> f32 {
  return clamp(1.0 - glossiness, 0.0, 1.0);
}
fn mlReflectance90(f0: vec3f) -> f32 {
  return clamp(max(f0.x, max(f0.y, f0.z)) * 25.0, 0.0, 1.0);
}
const ML_NOISE_SIZE: u32 = 64u;
const ML_NOISE_RANKS: f32 = 4096.0;
const ML_GOLDEN: f32 = 0.6180339887;
fn mlNoiseIndex(x: u32, y: u32) -> u32 {
  return (y % ML_NOISE_SIZE) * ML_NOISE_SIZE + x % ML_NOISE_SIZE;
}
fn mlNoiseNumber(rank: u32, frame: u32) -> f32 {
  return fract((f32(rank) + 0.5) / ML_NOISE_RANKS + f32(frame % 1024u) * ML_GOLDEN);
}
const MYCO_AREA_PI: f32 = 3.14159265;
fn mycoSphereFormFactor(f: vec3f) -> f32 {
  var len: f32 = length(f);
  if (len < 0.000001) {
    return 0.0;
  }
  var cosT: f32 = clamp(f.z / len, -1.0, 1.0);
  var s2: f32 = min(len, 0.9999);
  if (cosT * cosT > s2) {
    return s2 * max(cosT, 0.0);
  }
  var sinT: f32 = sqrt(1.0 - cosT * cosT);
  var x: f32 = sqrt(1.0 / s2 - 1.0);
  var y: f32 = clamp(-x * cosT / sinT, -1.0, 1.0);
  var sy: f32 = sinT * sqrt(1.0 - y * y);
  return max(((cosT * acos(y) - x * sy) * s2 + atan(sy / x)) / MYCO_AREA_PI, 0.0);
}
fn mycoLtcEdge(a: vec3f, b: vec3f) -> vec3f {
  var c: vec3f = cross(a, b);
  var s: f32 = length(c);
  if (s < 0.0000001) {
    return c;
  }
  return c * (atan2(s, dot(a, b)) / s);
}
fn mycoLtcRect(minv: mat3x3f, center: vec3f, axisX: vec3f, axisY: vec3f) -> f32 {
  if (dot(cross(axisX, axisY), center) >= 0.0) {
    return 0.0;
  }
  var q0: vec3f = normalize(minv * (center - axisX - axisY));
  var q1: vec3f = normalize(minv * (center + axisX - axisY));
  var q2: vec3f = normalize(minv * (center + axisX + axisY));
  var q3: vec3f = normalize(minv * (center - axisX + axisY));
  var f: vec3f = mycoLtcEdge(q0, q1) + mycoLtcEdge(q1, q2) + mycoLtcEdge(q2, q3) + mycoLtcEdge(q3, q0);
  return mycoSphereFormFactor(f * (-0.5 / MYCO_AREA_PI));
}
fn mycoLtcDisc(minv: mat3x3f, center: vec3f, axisX: vec3f, axisY: vec3f) -> f32 {
  if (dot(cross(axisX, axisY), center) >= 0.0) {
    return 0.0;
  }
  var c: vec3f = minv * center;
  var v1: vec3f = minv * axisX;
  var v2: vec3f = minv * axisY;
  var n: vec3f = cross(v1, v2);
  var nl: f32 = length(n);
  if (nl < 1e-12) {
    return 0.0;
  }
  n = n / nl;
  var l: f32 = dot(n, c);
  if (l < 0.0) {
    n = -n;
    l = -l;
  }
  if (l < 1e-9) {
    return 0.0;
  }
  var u1: vec3f = normalize(v1);
  var u2: vec3f = cross(n, u1);
  var k0: f32 = dot(c, u1) / l;
  var k1: f32 = dot(c, u2) / l;
  var a1: f32 = dot(v1, u1);
  var b1: f32 = dot(v2, u1);
  var b2: f32 = dot(v2, u2);
  var s00: f32 = a1 * a1 + b1 * b1;
  var s01: f32 = b1 * b2;
  var s11: f32 = b2 * b2;
  var det: f32 = s00 * s11 - s01 * s01;
  if (det <= 0.0) {
    return 0.0;
  }
  var e00: f32 = s11 / det;
  var e01: f32 = -s01 / det;
  var e11: f32 = s00 / det;
  var ek0: f32 = e00 * k0 + e01 * k1;
  var ek1: f32 = e01 * k0 + e11 * k1;
  var q00: f32 = e00;
  var q01: f32 = e01;
  var q02: f32 = -ek0;
  var q11: f32 = e11;
  var q12: f32 = -ek1;
  var q22: f32 = k0 * ek0 + k1 * ek1 - 1.0 / (l * l);
  var sc: f32 = max(max(max(abs(q00), abs(q11)), max(abs(q22), abs(q01))), max(abs(q02), abs(q12)));
  q00 = q00 / sc;
  q01 = q01 / sc;
  q02 = q02 / sc;
  q11 = q11 / sc;
  q12 = q12 / sc;
  q22 = q22 / sc;
  var q: f32 = (q00 + q11 + q22) / 3.0;
  var p2: f32 = (q00 - q) * (q00 - q) + (q11 - q) * (q11 - q) + (q22 - q) * (q22 - q) + 2.0 * (q01 * q01 + q02 * q02 + q12 * q12);
  var p: f32 = sqrt(p2 / 6.0);
  if (p < 1e-12) {
    return 0.0;
  }
  var b00: f32 = (q00 - q) / p;
  var b11: f32 = (q11 - q) / p;
  var b22: f32 = (q22 - q) / p;
  var b01: f32 = q01 / p;
  var b02: f32 = q02 / p;
  var b12: f32 = q12 / p;
  var r: f32 = clamp(0.5 * (b00 * (b11 * b22 - b12 * b12) - b01 * (b01 * b22 - b12 * b02) + b02 * (b01 * b12 - b11 * b02)), -1.0, 1.0);
  var phi: f32 = acos(r) / 3.0;
  var eMax: f32 = q + 2.0 * p * cos(phi);
  var eMin: f32 = q + 2.0 * p * cos(phi + 2.0943951);
  var eMid: f32 = 3.0 * q - eMax - eMin;
  if (eMin >= 0.0 || eMid <= 0.0) {
    return 0.0;
  }
  var t1: f32 = -eMin / eMax;
  var t2: f32 = -eMin / eMid;
  var ff: f32 = sqrt(t1 * t2 / ((1.0 + t1) * (1.0 + t2)));
  var r0: vec3f = vec3f(q00 - eMin, q01, q02);
  var r1: vec3f = vec3f(q01, q11 - eMin, q12);
  var r2: vec3f = vec3f(q02, q12, q22 - eMin);
  var w: vec3f = cross(r0, r1);
  var w1: vec3f = cross(r0, r2);
  var w2: vec3f = cross(r1, r2);
  if (dot(w1, w1) > dot(w, w)) {
    w = w1;
  }
  if (dot(w2, w2) > dot(w, w)) {
    w = w2;
  }
  var dir: vec3f = normalize(u1 * w.x + u2 * w.y + n * w.z);
  if (dot(dir, c) < 0.0) {
    dir = -dir;
  }
  return mycoSphereFormFactor(dir * ff);
}
fn mycoLtcLine(minv: mat3x3f, p0: vec3f, p1: vec3f) -> f32 {
  var o: vec3f = cross(p0, p1);
  var ol: f32 = length(o);
  if (ol < 1e-12) {
    return 0.0;
  }
  o = o / ol;
  var c0: vec3f = minv[0];
  var c1: vec3f = minv[1];
  var c2: vec3f = minv[2];
  var it: vec3f = cross(c1, c2) * o.x + cross(c2, c0) * o.y + cross(c0, c1) * o.z;
  var wf: f32 = abs(dot(c0, cross(c1, c2))) / length(it);
  var a0: vec3f = minv * p0;
  var b0: vec3f = minv * p1;
  if (a0.z <= 0.0 && b0.z <= 0.0) {
    return 0.0;
  }
  var a: vec3f = a0;
  var b: vec3f = b0;
  if (a0.z < 0.0) {
    a = a0 + (b0 - a0) * (a0.z / (a0.z - b0.z));
  }
  if (b0.z < 0.0) {
    b = b0 + (a0 - b0) * (b0.z / (b0.z - a0.z));
  }
  var ab: vec3f = b - a;
  var abl: f32 = length(ab);
  if (abl < 1e-12) {
    return 0.0;
  }
  var t: vec3f = ab / abl;
  var l1: f32 = dot(a, t);
  var l2: f32 = dot(b, t);
  var po: vec3f = a - t * l1;
  var d: f32 = length(po);
  if (d < 1e-9) {
    return 0.0;
  }
  var d2: f32 = d * d;
  var g: f32 = l2 / (d2 + l2 * l2) + atan(l2 / d) / d - l1 / (d2 + l1 * l1) - atan(l1 / d) / d;
  var h: f32 = 1.0 / (d2 + l2 * l2) - 1.0 / (d2 + l1 * l1);
  return max(wf * (0.5 * (po.z / d) * g - 0.5 * d * t.z * h) / MYCO_AREA_PI, 0.0);
}
fn mycoLtcTube(minv: mat3x3f, p0: vec3f, p1: vec3f, radius: f32) -> f32 {
  var f: f32 = 2.0 * radius * mycoLtcLine(minv, p0, p1);
  var axis: vec3f = p1 - p0;
  var len: f32 = length(axis);
  if (2.0 * radius > 0.1 * len) {
    var t: vec3f = vec3f(1.0, 0.0, 0.0);
    if (len > 1e-9) {
      t = axis / len;
    }
    var s: f32 = select(-1.0, 1.0, t.z >= 0.0);
    var ka: f32 = -1.0 / (s + t.z);
    var kb: f32 = t.x * t.y * ka;
    var e1: vec3f = vec3f(1.0 + s * t.x * t.x * ka, s * kb, -s * t.x) * radius;
    var e2: vec3f = vec3f(kb, s + t.y * t.y * ka, -t.y) * radius;
    f = f + mycoLtcDisc(minv, p1, e1, e2) + mycoLtcDisc(minv, p0, e2, e1);
  }
  return f;
}
fn mycoAreaShapeLight(shape: f32, minv: mat3x3f, center: vec3f, halfX: vec3f, halfY: vec3f) -> vec2f {
  var id: mat3x3f = mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0);
  var r: vec2f = vec2f(0.0);
  if (shape < 0.5) {
    r = vec2f(mycoLtcRect(id, center, halfX, halfY), mycoLtcRect(minv, center, halfX, halfY));
  } else {
    if (shape < 1.5) {
      r = vec2f(mycoLtcDisc(id, center, halfX, halfY), mycoLtcDisc(minv, center, halfX, halfY));
    } else {
      var radius: f32 = length(halfY);
      r = vec2f(mycoLtcTube(id, center - halfX, center + halfX, radius), mycoLtcTube(minv, center - halfX, center + halfX, radius));
    }
  }
  return clamp(r, vec2f(0.0), vec2f(1.0));
}
const ML_PI: f32 = 3.14159265358979;
const ML_EPSILON: f32 = 1e-7;
const ML_MINIMUM_VARIANCE: f32 = 0.0005;
const ML_AREA_HIDDEN_SHARE: f32 = 0.25;
fn mlRangeWindow(distanceSquared: f32, inverseSquaredRange: f32) -> f32 {
  var factor: f32 = distanceSquared * inverseSquaredRange;
  var attenuation: f32 = clamp(1.0 - factor * factor, 0.0, 1.0);
  return attenuation * attenuation;
}
fn mlDistanceFalloff(distanceSquared: f32, inverseSquaredRange: f32) -> f32 {
  return mlRangeWindow(distanceSquared, inverseSquaredRange) / max(distanceSquared, ML_EPSILON);
}
fn mlConeFalloff(direction: vec3f, toLight: vec3f, scale: f32, offset: f32) -> f32 {
  var f: f32 = clamp(dot(direction * -1.0, toLight) * scale + offset, 0.0, 1.0);
  return f * f;
}
fn mlIesTexels(direction: vec3f, toLight: vec3f, samples: f32) -> vec2f {
  var c: f32 = clamp(dot(direction * -1.0, toLight), -1.0, 1.0);
  var x: f32 = clamp(acos(c) / ML_PI * samples - 0.5, 0.0, samples - 1.0);
  var first: f32 = floor(x);
  return vec2f(first, x - first);
}
fn mlIesLerp(a: f32, b: f32, t: f32) -> f32 {
  return a + (b - a) * t;
}
fn mlGgxDistribution(NdotH: f32, alphaG: f32) -> f32 {
  var a2: f32 = alphaG * alphaG;
  var d: f32 = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / (ML_PI * d * d);
}
fn mlGgxVisibility(NdotL: f32, NdotV: f32, alphaG: f32) -> f32 {
  var a2: f32 = alphaG * alphaG;
  var gv: f32 = NdotL * sqrt(NdotV * (NdotV - a2 * NdotV) + a2);
  var gl: f32 = NdotV * sqrt(NdotL * (NdotL - a2 * NdotL) + a2);
  return 0.5 / (gv + gl);
}
fn mlFresnel(VdotH: f32, f0: f32, f90: f32) -> f32 {
  var m: f32 = 1.0 - VdotH;
  var m2: f32 = m * m;
  return f0 + (f90 - f0) * m2 * m2 * m;
}
fn mlPunctualTerms(surface: vec3f, N: vec3f, V: vec3f, roughness: f32, lightPosition: vec3f, inverseSquaredRange: f32, direction: vec3f, coneScale: f32, coneOffset: f32, ies: f32) -> vec4f {
  var offset: vec3f = lightPosition - surface;
  var distanceSquared: f32 = dot(offset, offset);
  var L: vec3f = normalize(offset);
  var H: vec3f = normalize(V + L);
  var attenuation: f32 = mlDistanceFalloff(distanceSquared, inverseSquaredRange);
  if (ies >= 0.0) {
    attenuation = attenuation * ies;
  } else {
    attenuation = attenuation * mlConeFalloff(direction, L, coneScale, coneOffset);
  }
  var NdotL: f32 = clamp(dot(N, L), ML_EPSILON, 1.0);
  var NdotV: f32 = abs(dot(N, V)) + ML_EPSILON;
  var NdotH: f32 = clamp(dot(N, H), ML_EPSILON, 1.0);
  var VdotH: f32 = clamp(dot(V, H), 0.0, 1.0);
  var alphaG: f32 = roughness * roughness + ML_MINIMUM_VARIANCE;
  var diffuse: f32 = attenuation * NdotL / ML_PI;
  var specular: f32 = mlGgxDistribution(NdotH, alphaG) * mlGgxVisibility(NdotL, NdotV, alphaG) * attenuation * NdotL;
  return vec4f(diffuse, specular, VdotH, attenuation);
}
fn mlToShadingFrame(p: vec3f, N: vec3f, V: vec3f) -> vec3f {
  var t1: vec3f = V - N * dot(V, N);
  var len: f32 = length(t1);
  if (len < 1e-6) {
    var other: vec3f = vec3f(1.0, 0.0, 0.0);
    if (abs(N.x) > 0.9) {
      other = vec3f(0.0, 1.0, 0.0);
    }
    t1 = normalize(other - N * dot(other, N));
  } else {
    t1 = t1 / len;
  }
  var t2: vec3f = cross(N, t1);
  return vec3f(dot(t1, p), dot(t2, p), dot(N, p));
}
fn mlAreaTerms(shape: f32, minv: mat3x3f, surface: vec3f, N: vec3f, V: vec3f, center: vec3f, halfX: vec3f, halfY: vec3f) -> vec2f {
  var c: vec3f = mlToShadingFrame(center - surface, N, V);
  var hx: vec3f = mlToShadingFrame(halfX, N, V);
  var hy: vec3f = mlToShadingFrame(halfY, N, V);
  return mycoAreaShapeLight(shape, minv, c, hx, hy);
}
fn mlAreaSpecularChannel(lightColor: f32, f0: f32, f90: f32, fresnel: vec2f, formFactor: f32) -> f32 {
  return lightColor * (f0 * fresnel.x + (f90 - f0) * fresnel.y) * formFactor;
}
fn mlLuminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
fn mlAreaCellPick(mask: u32, u: f32) -> vec2f {
  var w0: f32 = 1.0;
  var w1: f32 = 1.0;
  var w2: f32 = 1.0;
  var w3: f32 = 1.0;
  if (mask != 0u) {
    w0 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 1u) != 0u);
    w1 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 2u) != 0u);
    w2 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 4u) != 0u);
    w3 = select(ML_AREA_HIDDEN_SHARE, 1.0, (mask & 8u) != 0u);
  }
  var total: f32 = w0 + w1 + w2 + w3;
  var x: f32 = u * total;
  if (x < w0) {
    return vec2f(0.0, w0 / total);
  }
  if (x < w0 + w1) {
    return vec2f(1.0, w1 / total);
  }
  if (x < w0 + w1 + w2) {
    return vec2f(2.0, w2 / total);
  }
  return vec2f(3.0, w3 / total);
}
fn mlAreaCellUv(shape: f32, cell: f32, u1: f32, u2: f32) -> vec2f {
  if (shape > 1.5) {
    return vec2f((cell + u1) * 0.25, u2);
  }
  var c: u32 = u32(cell);
  return vec2f((f32(c % 2u) + u1) * 0.5, (f32(c / 2u) + u2) * 0.5);
}
fn mlAreaPoint(shape: f32, center: vec3f, halfX: vec3f, halfY: vec3f, uv: vec2f) -> vec3f {
  var hw: f32 = length(halfX);
  var hh: f32 = length(halfY);
  var x: vec3f = halfX * (1.0 / max(hw, 1e-9));
  var y: vec3f = halfY * (1.0 / max(hh, 1e-9));
  var z: vec3f = cross(x, y);
  var a: f32 = (2.0 * uv.x - 1.0) * hw;
  var b: f32 = (2.0 * uv.y - 1.0) * hh;
  var along: f32 = 0.0;
  if (shape > 1.5) {
    var r: f32 = hh;
    var cap: f32 = r * 0.5;
    var s: f32 = uv.x * (2.0 * cap + 2.0 * hw);
    var angle: f32 = 2.0 * ML_PI * uv.y;
    var ca: f32 = cos(angle);
    var sa: f32 = sin(angle);
    if (s < cap || s >= cap + 2.0 * hw) {
      var rr: f32 = r * sqrt(min(s / max(cap, 1e-9), 1.0));
      a = -hw;
      if (s >= cap) {
        rr = r * sqrt(clamp((s - cap - 2.0 * hw) / max(cap, 1e-9), 0.0, 1.0));
        a = hw;
      }
      b = rr * ca;
      along = rr * sa;
    } else {
      a = s - cap - hw;
      b = r * ca;
      along = r * sa;
    }
  } else {
    if (shape > 0.5) {
      var sx: f32 = 2.0 * uv.x - 1.0;
      var sy: f32 = 2.0 * uv.y - 1.0;
      var rr: f32 = 0.0;
      var phi: f32 = 0.0;
      if (abs(sx) > abs(sy)) {
        rr = sx;
        phi = ML_PI * 0.25 * (sy / sx);
      } else {
        if (abs(sy) > 0.0) {
          rr = sy;
          phi = ML_PI * 0.5 - ML_PI * 0.25 * (sx / sy);
        }
      }
      a = rr * cos(phi) * hw;
      b = rr * sin(phi) * hh;
    }
  }
  return center + x * a + y * b + z * along;
}
fn mlTiled(item: u32, side: u32) -> vec2u {
  let across = (side + 7u) / 8u;
  let tile = item / 64u;
  return vec2u(tile % across, tile / across) * 8u + vec2u(item % 8u, item % 64u / 8u);
}
fn mycoCookieSpotUv(local: vec3f, tanHalfAngle: f32) -> vec2f {
  if (local.z <= 0.0) {
    return vec2f(-1.0);
  }
  return vec2f(0.5) + vec2f(local.x, local.y) * (0.5 / (local.z * tanHalfAngle));
}
fn mycoCookiePointUv(local: vec3f) -> vec2f {
  var l1: f32 = abs(local.x) + abs(local.y) + abs(local.z);
  if (l1 <= 0.0) {
    return vec2f(0.5);
  }
  var p: vec2f = vec2f(local.x, local.y) / l1;
  if (local.z < 0.0) {
    p = vec2f((1.0 - abs(p.y)) * select(-1.0, 1.0, p.x >= 0.0), (1.0 - abs(p.x)) * select(-1.0, 1.0, p.y >= 0.0));
  }
  return p * 0.5 + vec2f(0.5);
}
fn mycoCookieDirectionalUv(world: vec3f, right: vec3f, up: vec3f, size: vec2f, offset: vec2f) -> vec2f {
  return vec2f(dot(world, right), dot(world, up)) / size + offset;
}
fn mycoCookieAtlasUv(uv: vec2f, rect: vec4f) -> vec2f {
  return vec2f(rect.x, rect.y) + fract(uv) * vec2f(rect.z, rect.w);
}
fn mycoCookieValue(texel: vec4f) -> vec3f {
  return vec3f(texel.x, texel.y, texel.z) * texel.w;
}
fn mycoCookieLocalUv(r1: vec4f, r2: vec4f, r3: vec4f, r4: vec4f, p: vec3f) -> vec2f {
  if (r1.w > 2.5) {
    return mycoCookieDirectionalUv(p, vec3f(r2.x, r2.y, r2.z), vec3f(r3.x, r3.y, r3.z), vec2f(r1.x, r1.y), vec2f(r4.x, r4.y));
  }
  var d: vec3f = p - vec3f(r1.x, r1.y, r1.z);
  var local: vec3f = vec3f(dot(d, vec3f(r2.x, r2.y, r2.z)), dot(d, vec3f(r3.x, r3.y, r3.z)), dot(d, vec3f(r4.x, r4.y, r4.z)));
  if (r1.w > 1.5) {
    return mycoCookiePointUv(local);
  }
  return mycoCookieSpotUv(local, r4.w);
}
fn mycoCookieLookup(r0: vec4f, r1: vec4f, r2: vec4f, r3: vec4f, r4: vec4f, p: vec3f, dpx: vec3f, dpy: vec3f) -> vec4f {
  if (r1.w > 3.5) {
    var mean: vec2f = mycoCookieAtlasUv(vec2f(0.5), r0);
    return vec4f(mean.x, mean.y, r3.w, 1.0);
  }
  var uv: vec2f = mycoCookieLocalUv(r1, r2, r3, r4, p);
  var inside: f32 = 1.0;
  var foot: f32 = 0.0;
  if (r1.w > 1.5 && r1.w < 2.5) {
    var dist: f32 = max(length(p - vec3f(r1.x, r1.y, r1.z)), 0.0001);
    foot = max(length(dpx), length(dpy)) / dist * 0.45;
    uv = clamp(uv, vec2f(0.0), vec2f(0.99999));
  } else {
    var ux: vec2f = mycoCookieLocalUv(r1, r2, r3, r4, p + dpx) - uv;
    var uy: vec2f = mycoCookieLocalUv(r1, r2, r3, r4, p + dpy) - uv;
    foot = max(length(ux), length(uy));
    if (r1.w < 1.5) {
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        inside = 0.0;
      }
      uv = clamp(uv, vec2f(0.0), vec2f(0.99999));
    }
  }
  var lod: f32 = clamp(log2(max(foot * r2.w, 0.000001)), 0.0, r3.w);
  var a: vec2f = mycoCookieAtlasUv(uv, r0);
  return vec4f(a.x, a.y, lod, inside);
}
fn mycoAreaCookieUv(minv: mat3x3f, c: vec3f, w: vec3f, h: vec3f) -> vec3f {
  var p0: vec3f = minv * (c - w - h);
  var pu: vec3f = minv * (w * 2.0);
  var pv: vec3f = minv * (h * 2.0);
  var nrm: vec3f = cross(pu, pv);
  var nn: f32 = max(dot(nrm, nrm), 0.000000000001);
  var planeDist: f32 = dot(p0, nrm);
  var d: vec3f = nrm * (planeDist / nn) - p0;
  var g11: f32 = dot(pu, pu);
  var g12: f32 = dot(pu, pv);
  var g22: f32 = dot(pv, pv);
  var det: f32 = max(g11 * g22 - g12 * g12, 0.000000000001);
  var b1: f32 = dot(d, pu);
  var b2: f32 = dot(d, pv);
  var area: f32 = sqrt(nn);
  return vec3f((b1 * g22 - b2 * g12) / det, (b2 * g11 - b1 * g12) / det, abs(planeDist) / area / sqrt(area));
}
fn mycoAreaCookieLookup(toLight: vec3f, w: vec3f, h: vec3f, n: vec3f, v: vec3f, t1: vec4f, specular: f32, r0: vec4f, r2: vec4f, r3: vec4f) -> vec3f {
  var minv: mat3x3f = mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0);
  if (specular > 0.5) {
    minv = mat3x3f(t1.x, 0.0, t1.y, 0.0, 1.0, 0.0, t1.z, 0.0, t1.w);
  }
  var t: vec3f = v - n * dot(v, n);
  if (dot(t, t) < 0.00000001) {
    t = cross(n, vec3f(0.0, 1.0, 0.0));
    if (dot(t, t) < 0.00000001) {
      t = cross(n, vec3f(1.0, 0.0, 0.0));
    }
  }
  var e1: vec3f = normalize(t);
  var e2: vec3f = cross(n, e1);
  var c: vec3f = vec3f(dot(e1, toLight), dot(e2, toLight), dot(n, toLight));
  var lw: vec3f = vec3f(dot(e1, w), dot(e2, w), dot(n, w));
  var lh: vec3f = vec3f(dot(e1, h), dot(e2, h), dot(n, h));
  var f: vec3f = mycoAreaCookieUv(minv, c, lw, lh);
  var uv: vec2f = clamp(vec2f(f.x, f.y), vec2f(0.0), vec2f(0.99999));
  var lod: f32 = clamp(log2(max(f.z * r2.w, 0.000001)), 0.0, r3.w);
  var a: vec2f = mycoCookieAtlasUv(uv, r0);
  return vec3f(a.x, a.y, lod);
}
fn mlCookieRect(word: u32, atlasSize: vec2f) -> vec4f {
  var x: f32 = f32(word & 8191u);
  var y: f32 = f32((word >> 13u) & 8191u);
  var w: f32 = exp2(f32(((word >> 26u) & 7u) + 2u));
  var h: f32 = exp2(f32(((word >> 29u) & 7u) + 2u));
  return vec4f(x / atlasSize.x, y / atlasSize.y, w / atlasSize.x, h / atlasSize.y);
}
fn mlCookieLevels(word: u32) -> vec2f {
  var lw: u32 = (word >> 26u) & 7u;
  var lh: u32 = (word >> 29u) & 7u;
  return vec2f(exp2(f32(max(lw, lh) + 2u)), f32(min(lw, lh)));
}
fn mlCookieWhole(l: vec4f, word: u32, atlasSize: vec2f) -> vec2f {
  var rect: vec4f = mlCookieRect(word, atlasSize);
  var corner: vec2f = vec2f(rect.x, rect.y) * atlasSize;
  var past: vec2f = corner + vec2f(rect.z, rect.w) * atlasSize;
  var texel: f32 = exp2(ceil(l.z));
  var first: vec2f = (ceil((corner - vec2f(4.0)) / texel) + vec2f(0.5)) * texel;
  var last: vec2f = (floor((past + vec2f(4.0)) / texel) - vec2f(0.5)) * texel;
  return clamp(vec2f(l.x, l.y) * atlasSize, first, last) / atlasSize;
}
fn mlSpotTanHalf(coneScale: f32, coneOffset: f32) -> f32 {
  var c: f32 = clamp(0.0 - coneOffset / max(coneScale, 0.000001), 0.0001, 1.0);
  return sqrt(max(1.0 - c * c, 0.0)) / c;
}
fn mlCookieLookupAt(word: u32, atlasSize: vec2f, kind: f32, origin: vec3f, right: vec3f, up: vec3f, forward: vec3f, tanHalf: f32, p: vec3f, dpx: vec3f, dpy: vec3f) -> vec4f {
  var lv: vec2f = mlCookieLevels(word);
  var r1: vec4f = vec4f(origin.x, origin.y, origin.z, kind);
  var r2: vec4f = vec4f(right.x, right.y, right.z, lv.x);
  var r3: vec4f = vec4f(up.x, up.y, up.z, lv.y);
  var r4: vec4f = vec4f(forward.x, forward.y, forward.z, tanHalf);
  return mycoCookieLookup(mlCookieRect(word, atlasSize), r1, r2, r3, r4, p, dpx, dpy);
}
fn mlCookieCoarse(l: vec4f, word: u32) -> vec4f {
  return vec4f(l.x, l.y, mlCookieLevels(word).y, l.w);
}
fn mlAreaCookieAt(word: u32, atlasSize: vec2f, toLight: vec3f, w: vec3f, h: vec3f, n: vec3f, v: vec3f, t1: vec4f, specular: f32) -> vec3f {
  var lv: vec2f = mlCookieLevels(word);
  var r2: vec4f = vec4f(0.0, 0.0, 0.0, lv.x);
  var r3: vec4f = vec4f(0.0, 0.0, 0.0, lv.y);
  return mycoAreaCookieLookup(toLight, w, h, n, v, t1, specular, mlCookieRect(word, atlasSize), r2, r3);
}
fn mlSurfaceStep(p: vec3f, N: vec3f, ray: vec3f) -> vec3f {
  var ahead: f32 = p.z / max(ray.z, 0.000001);
  var d: f32 = dot(N, ray);
  var t: f32 = ahead;
  if (abs(d) > 0.000001) {
    t = dot(N, p) / d;
  }
  t = clamp(t, ahead * 0.125, ahead * 8.0);
  return ray * t - p;
}
@group(0) @binding(2) var<storage, read> cells: array<MlCell>;
@group(0) @binding(3) var<storage, read> pool: array<u32>;
@group(0) @binding(4) var<storage, read> visibleLists: array<MlList>;
@group(0) @binding(5) var<storage, read> noiseRanks: array<u32>;
@group(0) @binding(6) var<storage, read_write> samples: array<MlSample>;
@group(0) @binding(7) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(8) var depthTex: texture_2d<f32>;
@group(0) @binding(9) var normalTex: texture_2d<f32>;
@group(0) @binding(10) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(11) var cookieAtlas: texture_2d<f32>;
@group(0) @binding(12) var cookieSampler: sampler;
const ML_MAX_SAMPLES = 4u;
struct MlSurface {
  position: vec3f,
  normal: vec3f,
  view: vec3f,
  f0: vec3f,
  roughness: f32,
  f90: f32,
  depth: f32,
  sky: bool,
}
fn mlSurfaceAt(px: vec2u) -> MlSurface {
  var s: MlSurface;
  let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
  s.depth = d;
  s.sky = mlIsSky(d, params.far) || px.x >= u32(params.size.x) || px.y >= u32(params.size.y);
  if (s.sky) {
    return s;
  }
  s.position = mlPixelPosition(vec2f(px), params.jitter, d, params.size, params.projectX, params.projectY);
  let n = textureLoad(normalTex, vec2i(px) + params.origin, 0).xyz;
  s.normal = n / max(length(n), 1e-6);
  s.view = -normalize(s.position);
  let r = textureLoad(reflectivityTex, vec2i(px) + params.origin, 0);
  s.f0 = r.rgb;
  s.roughness = mlRoughness(r.a);
  s.f90 = mlReflectance90(r.rgb);
  return s;
}
fn mlLightPosition(light: MlLight) -> vec3f {
  return (params.view * vec4f(light.position, 1.0)).xyz;
}
fn mlLightDirection(light: MlLight) -> vec3f {
  return normalize((params.view * vec4f(light.direction, 0.0)).xyz);
}
fn mlLightTerms(light: MlLight, s: MlSurface) -> vec4f {
  let range = max(light.range, 1e-4);
  return mlPunctualTerms(s.position, s.normal, s.view, s.roughness, mlLightPosition(light), 1.0 / (range * range), mlLightDirection(light), light.coneScale, light.coneOffset, -1.0);
}
fn mlShadable(light: MlLight) -> bool {
  return light.ies == ML_NONE;
}
fn mlAreaShapeOf(light: MlLight) -> f32 {
  return f32((light.flags >> ML_LIGHT_FLAG_SHAPE_SHIFT) & ML_LIGHT_FLAG_SHAPE_MASK);
}
fn mlAreaLightTerms(light: MlLight, s: MlSurface, minv: mat3x3f) -> vec2f {
  let hx = (params.view * vec4f(light.axisX, 0.0)).xyz;
  let hy = (params.view * vec4f(light.axisY, 0.0)).xyz;
  let centre = mlLightPosition(light);
  let way = centre - s.position;
  let window = mlRangeWindow(dot(way, way), 1.0 / (light.range * light.range));
  return window * mlAreaTerms(mlAreaShapeOf(light), minv, s.position, s.normal, s.view, centre, hx, hy);
}
fn mlCookieAtlasSize() -> vec2f {
  return vec2f(textureDimensions(cookieAtlas));
}
fn mlCookieRead(l: vec4f, word: u32) -> vec3f {
  return mycoCookieValue(textureSampleLevel(cookieAtlas, cookieSampler, mlCookieWhole(l, word, mlCookieAtlasSize()), l.z)) * l.w;
}
fn mlLightCookie(light: MlLight, origin: vec3f, right: vec3f, up: vec3f, forward: vec3f, p: vec3f, dpx: vec3f, dpy: vec3f, coarse: bool) -> vec3f {
  if (light.cookie == ML_NONE) {
    return vec3f(1.0);
  }
  var kind = 4.0;
  var tanHalf = 1.0;
  if (light.kind == ML_LIGHT_POINT) {
    kind = 2.0;
  }
  if (light.kind == ML_LIGHT_SPOT) {
    kind = 1.0;
    tanHalf = mlSpotTanHalf(light.coneScale, light.coneOffset);
  }
  var l = mlCookieLookupAt(light.cookie, mlCookieAtlasSize(), kind, origin, right, up, forward, tanHalf, p, dpx, dpy);
  if (coarse) {
    l = mlCookieCoarse(l, light.cookie);
  }
  return mlCookieRead(l, light.cookie);
}
fn cookieWeight(light: MlLight, s: MlSurface) -> f32 {
  if (light.cookie == ML_NONE) {
    return 1.0;
  }
  let right = (params.view * vec4f(light.axisX, 0.0)).xyz;
  let up = (params.view * vec4f(light.axisY, 0.0)).xyz;
  return mlLuminance(mlLightCookie(light, mlLightPosition(light), right, up, mlLightDirection(light), s.position, vec3f(0.0), vec3f(0.0), true));
}
fn importanceOf(light: MlLight, s: MlSurface) -> f32 {
  if (!mlShadable(light)) {
    return 0.0;
  }
  if (light.kind == ML_LIGHT_AREA) {
    let ff = mlAreaLightTerms(light, s, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)).x;
    return mlImportance(mlLuminance(light.color) * ff * (1.0 + max(s.f0.x, max(s.f0.y, s.f0.z))) * cookieWeight(light, s) * params.exposure, params.threshold);
  }
  let t = mlLightTerms(light, s);
  let f = mlFresnel(t.z, max(s.f0.x, max(s.f0.y, s.f0.z)), s.f90);
  return mlImportance(mlLuminance(light.color) * (t.x + t.y * f) * cookieWeight(light, s) * params.exposure, params.threshold);
}
fn areaCell(index: u32, listTile: u32, listCount: u32, px: vec2u, k: u32) -> vec2f {
  var mask = 0u;
  for (var e = 0u; e < listCount; e = e + 1u) {
    let entry = visibleLists[listTile].entries[e];
    if ((entry & ML_LIST_INDEX_MASK) == index) {
      mask = (entry >> ML_LIST_AREA_SHIFT) & ML_LIST_AREA_MASK;
    }
  }
  return mlAreaCellPick(mask, mlHashNumber(px.x, px.y, k + 48u, params.frame));
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * 64u;
  let sw = params.sampleWidth;
  let sh = params.sampleHeight;
  let cell = mlTiled(i, sw);
  if (cell.x >= sw || cell.y >= sh) {
    return;
  }
  let n = min(params.samples, ML_MAX_SAMPLES);
  let px = vec2u(mlSampleOrigin(cell.x, cell.y, params.frame, params.sampleStride));
  let s = mlSurfaceAt(px);
  if (s.sky) {
    for (var k = 0u; k < n; k = k + 1u) {
      samples[mlSampleIndex(cell.x, cell.y, k, sw, sh)] = MlSample(ML_NONE, 0.0);
    }
    return;
  }
  let world = params.inverseView * vec4f(s.position, 1.0);
  let previous = mlPreviousPixel(params.previousClip * world, params.previousSize);
  let cut = mlGuideCut((params.flags & ML_VIEW_CUT) != 0u, previous);
  var listCount = 0u;
  var listTile = 0u;
  if (cut < 0.5) {
    let ltx = params.listTilesX;
    let lty = (u32(params.previousSize.y) + ML_LIST_TILE - 1u) / ML_LIST_TILE;
    listTile = mlListTile(previous.xy, mlHashNumber(px.x, px.y, 7u, params.frame), ltx, lty);
    listCount = min(visibleLists[listTile].count, min(params.listLights, ML_LIST_CAPACITY));
  }
  let noise = mlNoiseNumber(noiseRanks[mlNoiseIndex(px.x, px.y)], params.frame);
  var listed: array<vec4f, 4>;
  var unlisted: array<vec4f, 4>;
  for (var k = 0u; k < n; k = k + 1u) {
    listed[k] = mlReservoirStart(mlSampleNumber(noise, k, n));
    unlisted[k] = mlReservoirStart(mlSampleNumber(mlHashNumber(px.x, px.y, k, params.frame), k, n));
  }
  for (var e = 0u; e < listCount; e = e + 1u) {
    let index = visibleLists[listTile].entries[e] & ML_LIST_INDEX_MASK;
    if (index < params.lightCount) {
      let w = importanceOf(lights[index], s);
      for (var k = 0u; k < n; k = k + 1u) {
        listed[k] = mlReservoirStep(listed[k], f32(index), w);
      }
    }
  }
  let tileXY = px / ML_GRID_TILE;
  let slice = mlDepthSlice(s.depth, params.near, params.far);
  let c = cells[(slice * params.tilesY + tileXY.y) * params.tilesX + tileXY.x];
  let stride = mlGridStride(c.count, params.gridLights, cut);
  var m = 0u;
  for (var j = min(u32(mlHashNumber(px.x, px.y, 5u, params.frame) * f32(stride)), stride - 1u); j < c.count; j = j + stride) {
    let index = pool[c.offset + j];
    loop {
      if (m >= listCount) {
        break;
      }
      if ((visibleLists[listTile].entries[m] & ML_LIST_INDEX_MASK) >= index) {
        break;
      }
      m = m + 1u;
    }
    if (m < listCount && (visibleLists[listTile].entries[m] & ML_LIST_INDEX_MASK) == index) {
      continue;
    }
    let w = mlCandidateWeight(importanceOf(lights[index], s), stride);
    for (var k = 0u; k < n; k = k + 1u) {
      unlisted[k] = mlReservoirStep(unlisted[k], f32(index), w);
    }
  }
  var picked = 0u;
  for (var k = 0u; k < n; k = k + 1u) {
    let l = listed[k];
    let u = unlisted[k];
    let scale = mlUnlistedScale(l.x, u.x, cut);
    let total = l.x + scale * u.x;
    var out = MlSample(ML_NONE, 0.0);
    if (total > 0.0) {
      if (mlPickListed(l.x, scale * u.x, l.y)) {
        out = MlSample(u32(l.z) | ML_SAMPLE_LISTED, mlSampleWeight(mlProbability(l.w, 1.0, scale, total), n));
      } else {
        out = MlSample(u32(u.z), mlSampleWeight(mlProbability(u.w / f32(stride), 0.0, scale, total), n));
      }
      let index = out.light & ML_SAMPLE_INDEX_MASK;
      if (lights[index].kind == ML_LIGHT_AREA) {
        let a = areaCell(index, listTile, listCount, px, k);
        out = MlSample(out.light | (u32(a.x) << ML_SAMPLE_CELL_SHIFT), out.weight * (0.25 / a.y));
      }
      picked = picked + 1u;
    }
    samples[mlSampleIndex(cell.x, cell.y, k, sw, sh)] = out;
  }
  if (picked > 0u) {
    atomicAdd(&counters.samples, picked);
  }
}
@group(0) @binding(2) var<storage, read_write> samples: array<MlSample>;
@group(0) @binding(3) var<storage, read_write> counters: MlCountersAtomic;
@group(0) @binding(4) var depthTex: texture_2d<f32>;
@group(0) @binding(5) var normalTex: texture_2d<f32>;
struct MlTrace {
  blocked: f32,
  known: bool,
}
@group(0) @binding(6) var<storage, read> screenChain: array<vec2f>;
const ML_MARCH_BEHIND: f32 = -1.0;
const ML_MARCH_MARCHING: f32 = 0.0;
const ML_MARCH_BLOCKED: f32 = 1.0;
const ML_MARCH_CLEAR: f32 = 2.0;
const ML_MARCH_UNKNOWN: f32 = 3.0;
const ML_THICKNESS_NEAR: f32 = 0.05;
const ML_THICKNESS_FAR: f32 = 0.25;
fn mlMarchDepth(s: f32, invZ0: f32, invZ1: f32) -> f32 {
  return 1.0 / max(invZ0 + (invZ1 - invZ0) * s, 1e-12);
}
fn mlMarchTexel(P0: vec2f, d: vec2f, s: f32, level: f32) -> vec2f {
  var c: f32 = exp2(level);
  return floor((P0 + d * s) * (1.0 / c));
}
fn mlMarchExit(P0: vec2f, d: vec2f, s: f32, level: f32) -> f32 {
  var c: f32 = exp2(level);
  var cell: vec2f = mlMarchTexel(P0, d, s, level);
  var sx: f32 = 1e30;
  if (d.x > 1e-6) {
    sx = ((cell.x + 1.0) * c - P0.x) / d.x;
  }
  if (d.x < -1e-6) {
    sx = (cell.x * c - P0.x) / d.x;
  }
  var sy: f32 = 1e30;
  if (d.y > 1e-6) {
    sy = ((cell.y + 1.0) * c - P0.y) / d.y;
  }
  if (d.y < -1e-6) {
    sy = (cell.y * c - P0.y) / d.y;
  }
  return max(min(sx, sy), s) + 0.01 / max(length(d), 1e-6);
}
fn mlMarchGoing(status: f32) -> bool {
  return status < 0.5;
}
fn mlMarchStart(d: vec2f) -> vec4f {
  return vec4f(min(1.0, 1.0 / max(length(d), 1e-6)), 0.0, ML_MARCH_MARCHING, 0.0);
}
fn mlMarchArrived(status: f32) -> f32 {
  return select(ML_MARCH_UNKNOWN, ML_MARCH_CLEAR, status == ML_MARCH_MARCHING);
}
fn mlMarchStep(state: vec4f, texel: vec2f, P0: vec2f, d: vec2f, invZ0: f32, invZ1: f32, size: vec2f, maxLevel: f32, thicknessFar: f32) -> vec4f {
  var s: f32 = state.x;
  var level: f32 = state.y;
  var steps: f32 = state.w + 1.0;
  var p: vec2f = P0 + d * s;
  if (p.x < 0.0 || p.y < 0.0 || p.x >= size.x || p.y >= size.y) {
    return vec4f(s, level, ML_MARCH_UNKNOWN, steps);
  }
  var exitAt: f32 = min(mlMarchExit(P0, d, s, level), 1.0);
  var zA: f32 = mlMarchDepth(s, invZ0, invZ1);
  var zB: f32 = mlMarchDepth(exitAt, invZ0, invZ1);
  var zNear: f32 = min(zA, zB);
  var zFar: f32 = max(zA, zB);
  var inFront: bool = zFar < texel.x;
  if (inFront || zNear > texel.y + thicknessFar) {
    var on: f32 = select(ML_MARCH_BEHIND, state.z, inFront);
    if (exitAt >= 1.0) {
      return vec4f(1.0, level, mlMarchArrived(on), steps);
    }
    return vec4f(exitAt, min(level + 1.0, maxLevel), on, steps);
  }
  if (level > 0.5) {
    return vec4f(s, level - 1.0, state.z, steps);
  }
  var thickness: f32 = ML_THICKNESS_NEAR + (thicknessFar - ML_THICKNESS_NEAR) * s;
  if (zNear < texel.x + thickness) {
    return vec4f(s, 0.0, ML_MARCH_BLOCKED, steps);
  }
  if (exitAt >= 1.0) {
    return vec4f(1.0, 0.0, ML_MARCH_UNKNOWN, steps);
  }
  return vec4f(exitAt, 0.0, ML_MARCH_BEHIND, steps);
}
fn mlSpherePoint(u1: f32, u2: f32) -> vec3f {
  var z: f32 = 1.0 - 2.0 * u1;
  var r: f32 = sqrt(max(1.0 - z * z, 0.0));
  var phi: f32 = 6.28318530718 * u2;
  return vec3f(r * cos(phi), r * sin(phi), z);
}
fn mlShortenGoal(origin: vec3f, goal: vec3f, by: f32) -> vec3f {
  var d: vec3f = goal - origin;
  var len: f32 = length(d);
  if (len <= by * 2.0) {
    return origin + d * 0.5;
  }
  return origin + d * ((len - by) / len);
}
fn traceScreen(origin: vec3f, goal: vec3f) -> MlTrace {
  let near = max(params.near, 1e-3);
  let o = (params.view * vec4f(origin, 1.0)).xyz;
  var g = (params.view * vec4f(goal, 1.0)).xyz;
  if (o.z < near) {
    return MlTrace(0.0, false);
  }
  var clipped = false;
  if (g.z < near) {
    g = o + (g - o) * ((near - o.z) / (g.z - o.z));
    clipped = true;
  }
  let P0 = mlViewPixel(o, params.jitter, params.size, params.projectX, params.projectY);
  let P1 = mlViewPixel(g, params.jitter, params.size, params.projectX, params.projectY);
  let d = P1 - P0;
  let w0 = params.tilesX * ML_GRID_TILE;
  let h0 = params.tilesY * ML_GRID_TILE;
  let thicknessFar = select(ML_THICKNESS_FAR, ML_THICKNESS_NEAR, distanceFieldVoxel(origin) > 0.0);
  var state = mlMarchStart(d);
  for (var i = 0u; i < params.screenSteps; i = i + 1u) {
    let level = u32(state.y);
    let t = vec2u(mlMarchTexel(P0, d, state.x, state.y));
    var texel = vec2f(3.0e38, 0.0);
    if (t.x < (w0 >> level) && t.y < (h0 >> level)) {
      texel = screenChain[mlChainOffset(level, w0, h0) + t.y * (w0 >> level) + t.x];
    }
    state = mlMarchStep(state, texel, P0, d, 1.0 / o.z, 1.0 / g.z, params.size, 5.0, thicknessFar);
    if (!mlMarchGoing(state.z)) {
      break;
    }
  }
  if (state.z == ML_MARCH_BLOCKED) {
    return MlTrace(1.0, true);
  }
  if (state.z == ML_MARCH_CLEAR && !clipped) {
    return MlTrace(0.0, true);
  }
  return MlTrace(0.0, false);
}
fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {
  return MlTrace(0.0, false);
}
fn traceDistanceField(origin: vec3f, goal: vec3f, coneTan: f32) -> MlTrace {
  return MlTrace(0.0, false);
}
fn distanceFieldVoxel(position: vec3f) -> f32 {
  return 0.0;
}
fn mlScreenReach(len: f32, voxel: f32) -> f32 {
  if (voxel <= 0.0) {
    return len;
  }
  return min(len, max(0.2, 2.0 * voxel));
}
fn mlVisibility(screenKnown: f32, screenBlocked: f32, mapKnown: f32, mapBlocked: f32, fieldKnown: f32, fieldBlocked: f32) -> vec2f {
  if (screenKnown > 0.5) {
    return vec2f(1.0 - clamp(screenBlocked, 0.0, 1.0), 1.0);
  }
  if (mapKnown > 0.5) {
    return vec2f(1.0 - clamp(mapBlocked, 0.0, 1.0), 2.0);
  }
  if (fieldKnown > 0.5) {
    return vec2f(1.0 - clamp(fieldBlocked, 0.0, 1.0), 3.0);
  }
  return vec2f(1.0, 4.0);
}
fn traceVisibility(light: u32, hasMap: bool, origin: vec3f, goal: vec3f, coneTan: f32) -> vec2f {
  let len = distance(origin, goal);
  let reach = mlScreenReach(len, distanceFieldVoxel(origin));
  let shortened = reach < len;
  var screenGoal = goal;
  var fieldFrom = origin;
  if (shortened) {
    screenGoal = origin + (goal - origin) * (reach / max(len, 1e-6));
    fieldFrom = screenGoal;
  }
  var screen = traceScreen(origin, screenGoal);
  if (shortened && screen.known && screen.blocked < 0.5) {
    screen.known = false;
  }
  var map = MlTrace(0.0, false);
  if (!screen.known && hasMap) {
    map = traceVirtualShadow(light, origin, goal);
  }
  var field = MlTrace(0.0, false);
  if (!screen.known && !map.known) {
    field = traceDistanceField(fieldFrom, goal, coneTan);
  }
  return mlVisibility(select(0.0, 1.0, screen.known), screen.blocked, select(0.0, 1.0, map.known), map.blocked, select(0.0, 1.0, field.known), field.blocked);
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * 64u;
  let sw = params.sampleWidth;
  let sh = params.sampleHeight;
  let cell = mlTiled(i, sw);
  if (cell.x >= sw || cell.y >= sh) {
    return;
  }
  let px = vec2u(mlSampleOrigin(cell.x, cell.y, params.frame, params.sampleStride));
  let n = min(params.samples, 4u);
  let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
  if (mlIsSky(d, params.far)) {
    return;
  }
  let position = mlPixelPosition(vec2f(px), params.jitter, d, params.size, params.projectX, params.projectY);
  let nv = textureLoad(normalTex, vec2i(px) + params.origin, 0).xyz;
  let normal = nv / max(length(nv), 1e-6);
  let footprint = d * 2.0 * abs(params.projectY) / params.size.y;
  let origin = (params.inverseView * vec4f(position + normal * (1.5 * footprint), 1.0)).xyz;
  var traced: array<u32, 4>;
  for (var k = 0u; k < n; k = k + 1u) {
    let at = mlSampleIndex(cell.x, cell.y, k, sw, sh);
    var s = samples[at];
    traced[k] = ML_NONE;
    if (s.light == ML_NONE) {
      continue;
    }
    let index = s.light & ML_SAMPLE_INDEX_MASK;
    let light = lights[index];
    s.light = s.light & ~((ML_SAMPLE_SOURCE_MASK << ML_SAMPLE_SOURCE_SHIFT) | ML_SAMPLE_BLOCKED);
    if ((light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) == 0u) {
      samples[at] = s;
      continue;
    }
    var answer = ML_NONE;
    let area = light.kind == ML_LIGHT_AREA;
    if (light.sourceRadius <= 0.0 && !area) {
      for (var j = 0u; j < k; j = j + 1u) {
        if (traced[j] != ML_NONE && (traced[j] & ML_SAMPLE_INDEX_MASK) == index) {
          answer = traced[j];
        }
      }
    }
    if (answer != ML_NONE) {
      atomicAdd(&counters.raysDuplicate, 1u);
    } else {
      var goal = light.position;
      let u1 = mlHashNumber(px.x, px.y, k + 16u, params.frame);
      let u2 = mlHashNumber(px.x, px.y, k + 32u, params.frame);
      if (area) {
        let shape = f32((light.flags >> ML_LIGHT_FLAG_SHAPE_SHIFT) & ML_LIGHT_FLAG_SHAPE_MASK);
        let cellOf = f32((s.light >> ML_SAMPLE_CELL_SHIFT) & ML_SAMPLE_CELL_MASK);
        goal = mlAreaPoint(shape, light.position, light.axisX, light.axisY, mlAreaCellUv(shape, cellOf, u1, u2));
      } else if (light.sourceRadius > 0.0) {
        goal = goal + mlSpherePoint(u1, u2) * light.sourceRadius;
      }
      let v = traceVisibility(index, (light.flags & ML_LIGHT_FLAG_VIRTUAL_MAP) != 0u, origin, mlShortenGoal(origin, goal, 0.05), 0.0);
      let source = u32(v.y);
      answer = index | (source << ML_SAMPLE_SOURCE_SHIFT);
      if (v.x < 0.5) {
        answer = answer | ML_SAMPLE_BLOCKED;
      }
      if (source == ML_SOURCE_SCREEN) {
        if (v.x < 0.5) {
          atomicAdd(&counters.raysScreenBlocked, 1u);
        } else {
          atomicAdd(&counters.raysScreenClear, 1u);
        }
      } else if (source == ML_SOURCE_VIRTUAL_MAP) {
        atomicAdd(&counters.raysVirtualMap, 1u);
      } else if (source == ML_SOURCE_DISTANCE_FIELD) {
        atomicAdd(&counters.raysDistanceField, 1u);
      } else {
        atomicAdd(&counters.raysUnknown, 1u);
      }
    }
    traced[k] = answer;
    s.light = s.light | (answer & ((ML_SAMPLE_SOURCE_MASK << ML_SAMPLE_SOURCE_SHIFT) | ML_SAMPLE_BLOCKED));
    samples[at] = s;
  }
}
fn mlUpsampleCells(pixel: vec2f) -> vec4f {
  var fx: f32 = (pixel.x + 0.5) * 0.5 - 0.5;
  var fy: f32 = (pixel.y + 0.5) * 0.5 - 0.5;
  var bx: f32 = floor(fx);
  var by: f32 = floor(fy);
  return vec4f(bx, by, fx - bx, fy - by);
}
fn mlAgreement(depth: f32, otherDepth: f32, normal: vec3f, otherNormal: vec3f) -> f32 {
  if (otherDepth <= 0.0) {
    return 0.0;
  }
  var r: f32 = abs(otherDepth - depth) / (depth * 0.05 + 1e-4);
  var n: f32 = max(dot(normal, otherNormal), 0.0);
  var n2: f32 = n * n;
  var n4: f32 = n2 * n2;
  return max(1.0 - r, 0.0) * n4 * n4;
}
fn mlUpsamplePick(weights: vec4f, u: f32) -> f32 {
  var total: f32 = weights.x + weights.y + weights.z + weights.w;
  if (total < 1e-4) {
    return -1.0;
  }
  var x: f32 = u * total;
  if (x < weights.x) {
    return 0.0;
  }
  if (x < weights.x + weights.y) {
    return 1.0;
  }
  if (x < weights.x + weights.y + weights.z) {
    return 2.0;
  }
  return 3.0;
}
fn mlShadowRatio(shadowed: f32, unshadowed: f32) -> f32 {
  if (unshadowed <= 0.0) {
    return 1.0;
  }
  return clamp(shadowed / unshadowed, 0.0, 1.0);
}
struct MlRaw {
  diffuse: vec3f,
  specular: vec3f,
  ratio: f32,
  confidence: f32,
  distance: f32,
}
struct MlKept {
  diffuse: vec3f,
  specular: vec3f,
  ratio: f32,
  frames: f32,
  specularFrames: f32,
}
fn mlPackColours(diffuse: vec3f, specular: vec3f, last: u32) -> vec4u {
  let d = min(diffuse, vec3f(65000.0));
  let s = min(specular, vec3f(65000.0));
  return vec4u(pack2x16float(d.xy), pack2x16float(vec2f(d.z, s.x)), pack2x16float(s.yz), last);
}
fn mlDiffuseOf(v: vec4u) -> vec3f {
  return vec3f(unpack2x16float(v.x), unpack2x16float(v.y).x);
}
fn mlSpecularOf(v: vec4u) -> vec3f {
  return vec3f(unpack2x16float(v.y).y, unpack2x16float(v.z));
}
fn mlPackRaw(r: MlRaw) -> vec4u {
  let ratio = u32(round(clamp(r.ratio, 0.0, 1.0) * 255.0));
  var confidence = 255u;
  if (r.confidence >= 0.0) {
    confidence = u32(round(min(r.confidence, 1.0) * 240.0));
  }
  let distance = pack2x16float(vec2f(min(r.distance, 65000.0), 0.0)) & 0xffffu;
  return mlPackColours(r.diffuse, r.specular, distance | (ratio << 16u) | (confidence << 24u));
}
fn mlUnpackRaw(v: vec4u) -> MlRaw {
  let held = v.w >> 24u;
  let confidence = select(f32(held) / 240.0, -1.0, held == 255u);
  return MlRaw(mlDiffuseOf(v), mlSpecularOf(v), f32((v.w >> 16u) & 0xffu) / 255.0, confidence, unpack2x16float(v.w & 0xffffu).x);
}
fn mlPackKept(k: MlKept) -> vec4u {
  let frames = u32(round(clamp(k.frames, 0.0, 36.0) * 7.0));
  let specularFrames = u32(round(clamp(k.specularFrames, 0.0, 36.0) * 7.0));
  return mlPackColours(k.diffuse, k.specular, (pack2x16float(vec2f(k.ratio, 0.0)) & 0xffffu) | (frames << 16u) | (specularFrames << 24u));
}
fn mlUnpackKept(v: vec4u) -> MlKept {
  return MlKept(mlDiffuseOf(v), mlSpecularOf(v), unpack2x16float(v.w & 0xffffu).x, f32((v.w >> 16u) & 0xffu) / 7.0, f32(v.w >> 24u) / 7.0);
}
@group(0) @binding(2) var<storage, read> samples: array<MlSample>;
@group(0) @binding(3) var<storage, read_write> raw: array<vec4u>;
@group(0) @binding(6) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(7) var<storage, read> ltc: array<vec4f>;
@group(0) @binding(8) var cookieAtlas: texture_2d<f32>;
@group(0) @binding(9) var cookieSampler: sampler;
fn ltcTexel(base: u32, s: MlSurface) -> vec4f {
  let uv = vec2f(s.roughness, sqrt(1.0 - clamp(dot(s.normal, s.view), 0.0, 1.0)));
  let p = clamp(uv * 63.0, vec2f(0.0), vec2f(63.0));
  let i = vec2u(floor(p));
  let j = min(i + vec2u(1u), vec2u(63u));
  let f = p - floor(p);
  let a = mix(ltc[base + i.y * 64u + i.x], ltc[base + i.y * 64u + j.x], f.x);
  let b = mix(ltc[base + j.y * 64u + i.x], ltc[base + j.y * 64u + j.x], f.x);
  return mix(a, b, f.y);
}
fn half3(v: vec3f) -> vec3f {
  return min(max(v, vec3f(0.0)), vec3f(65000.0));
}
fn cellAgreement(c: vec2i, s: MlSurface) -> f32 {
  if (c.x < 0 || c.y < 0 || u32(c.x) >= params.sampleWidth || u32(c.y) >= params.sampleHeight) {
    return 0.0;
  }
  let q = vec2u(mlSampleOrigin(u32(c.x), u32(c.y), params.frame, 2u));
  if (q.x >= u32(params.size.x) || q.y >= u32(params.size.y)) {
    return 0.0;
  }
  let d = textureLoad(depthTex, vec2i(q) + params.origin, 0).r;
  if (mlIsSky(d, params.far)) {
    return 0.0;
  }
  let n = textureLoad(normalTex, vec2i(q) + params.origin, 0).xyz;
  return mlAgreement(s.depth, d, s.normal, n / max(length(n), 1e-6));
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * 64u;
  let w = u32(params.size.x);
  if (i >= w * u32(params.size.y)) {
    return;
  }
  let px = vec2u(i % w, i / w);
  let s = mlSurfaceAt(px);
  if (s.sky) {
    raw[i] = mlPackRaw(MlRaw(vec3f(0.0), vec3f(0.0), 1.0, 1.0, 0.0));
    return;
  }
  var cell = vec2i(px);
  var found = true;
  if (params.sampleStride > 1u) {
    let b = mlUpsampleCells(vec2f(px));
    let base = vec2i(b.xy);
    let a = vec4f(
      (1.0 - b.z) * (1.0 - b.w) * cellAgreement(base, s),
      b.z * (1.0 - b.w) * cellAgreement(base + vec2i(1, 0), s),
      (1.0 - b.z) * b.w * cellAgreement(base + vec2i(0, 1), s),
      b.z * b.w * cellAgreement(base + vec2i(1, 1), s),
    );
    let k = mlUpsamplePick(a, mlHashNumber(px.x, px.y, 9u, params.frame));
    found = k >= 0.0;
    let o = u32(max(k, 0.0));
    cell = base + vec2i(i32(o % 2u), i32(o / 2u));
  }
  if (!found) {
    raw[i] = mlPackRaw(MlRaw(vec3f(0.0), vec3f(0.0), 1.0, -1.0, 0.0));
    return;
  }
  let n = min(params.samples, 4u);
  let pc = vec2f(px) + vec2f(0.5) - params.jitter;
  let steps = array<vec3f, 2>(
    mlSurfaceStep(s.position, s.normal, mlViewRay(pc.x + 1.0, pc.y, params.size, params.projectX, params.projectY)),
    mlSurfaceStep(s.position, s.normal, mlViewRay(pc.x, pc.y + 1.0, params.size, params.projectX, params.projectY)),
  );
  var diffuse = vec3f(0.0);
  var specular = vec3f(0.0);
  var shadowed = 0.0;
  var unshadowed = 0.0;
  var shine = 0.0;
  var reach = 0.0;
  var picked = 0u;
  var listed = 0u;
  for (var k = 0u; k < n; k = k + 1u) {
    let smp = samples[mlSampleIndex(u32(cell.x), u32(cell.y), k, params.sampleWidth, params.sampleHeight)];
    if (smp.light == ML_NONE) {
      continue;
    }
    let light = lights[smp.light & ML_SAMPLE_INDEX_MASK];
    if (!mlShadable(light)) {
      continue;
    }
    picked = picked + 1u;
    if ((smp.light & ML_SAMPLE_LISTED) != 0u) {
      listed = listed + 1u;
    }
    var d = vec3f(0.0);
    var sp = vec3f(0.0);
    if (light.kind == ML_LIGHT_AREA) {
      var minv = mat3x3f(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
      var fresnel = vec2f(0.0);
      var t1 = vec4f(1.0, 0.0, 0.0, 1.0);
      if (ltc[8192u].x > 0.5) {
        t1 = ltcTexel(0u, s);
        fresnel = ltcTexel(4096u, s).xy;
        minv = mat3x3f(t1.x, 0.0, t1.y, 0.0, 1.0, 0.0, t1.z, 0.0, t1.w);
      }
      let ff = mlAreaLightTerms(light, s, minv);
      d = light.color * (ff.x * smp.weight);
      let c = light.color;
      sp = vec3f(mlAreaSpecularChannel(c.x, s.f0.x, s.f90, fresnel, ff.y), mlAreaSpecularChannel(c.y, s.f0.y, s.f90, fresnel, ff.y), mlAreaSpecularChannel(c.z, s.f0.z, s.f90, fresnel, ff.y)) * smp.weight;
      if (light.cookie != ML_NONE) {
        let toLight = mlLightPosition(light) - s.position;
        let we = (params.view * vec4f(light.axisX, 0.0)).xyz * -1.0;
        let he = (params.view * vec4f(light.axisY, 0.0)).xyz;
        let size = mlCookieAtlasSize();
        d = d * mlCookieRead(vec4f(mlAreaCookieAt(light.cookie, size, toLight, we, he, s.normal, s.view, t1, 0.0), 1.0), light.cookie);
        sp = sp * mlCookieRead(vec4f(mlAreaCookieAt(light.cookie, size, toLight, we, he, s.normal, s.view, t1, 1.0), 1.0), light.cookie);
      }
    } else {
      let t = mlLightTerms(light, s);
      let f = vec3f(mlFresnel(t.z, s.f0.x, s.f90), mlFresnel(t.z, s.f0.y, s.f90), mlFresnel(t.z, s.f0.z, s.f90));
      d = light.color * (t.x * smp.weight);
      sp = light.color * f * (t.y * smp.weight);
      if (light.cookie != ML_NONE) {
        let right = (params.view * vec4f(light.axisX, 0.0)).xyz;
        let up = (params.view * vec4f(light.axisY, 0.0)).xyz;
        let ck = mlLightCookie(light, mlLightPosition(light), right, up, mlLightDirection(light), s.position, steps[0], steps[1], false);
        d = d * ck;
        sp = sp * ck;
      }
    }
    let lum = mlLuminance(d + sp);
    unshadowed = unshadowed + lum;
    if ((smp.light & ML_SAMPLE_BLOCKED) == 0u) {
      diffuse = diffuse + d;
      specular = specular + sp;
      shadowed = shadowed + lum;
      let part = mlLuminance(sp);
      shine = shine + part;
      reach = reach + part * length(mlLightPosition(light) - s.position);
    }
  }
  var confidence = 1.0;
  if (picked > 0u) {
    confidence = f32(listed) / f32(picked);
  }
  var distance = 0.0;
  if (shine > 0.0) {
    distance = reach / shine;
  }
  raw[i] = mlPackRaw(MlRaw(half3(diffuse), half3(specular), mlShadowRatio(shadowed, unshadowed), confidence, distance));
}
fn mirrorCurvature(normalStep: vec3f, positionStep: vec3f) -> f32 {
  return dot(normalStep, positionStep) / max(dot(positionStep, positionStep), 1e-12);
}
fn mirrorImageDistance(distance: f32, curvature: f32, cosine: f32) -> f32 {
  return distance / (1.0 + 2.0 * distance * max(curvature, 0.0) / max(cosine, 0.1));
}
fn mirrorDepthRatio(here: f32, there: f32) -> f32 {
  if (here * there <= 0.0) {
    return 1.0;
  }
  return clamp(here / there, 0.5, 2.0);
}
const ML_MAX_HISTORY: f32 = 32.0;
const ML_MIN_HISTORY: f32 = 8.0;
const ML_CHANGED_HISTORY: f32 = 4.0;
const ML_NOISE_REACH: f32 = 5.4;
const ML_SHARE_VARIANCE: f32 = 0.2;
const ML_HALF_ROUNDING: f32 = 0.002;
const ML_FARTHEST: f32 = 65000.0;
const ML_STILL: f32 = 0.01;
fn mlToYCoCg(c: vec3f) -> vec3f {
  return vec3f(c.x * 0.25 + c.y * 0.5 + c.z * 0.25, c.x * 0.5 - c.z * 0.5, c.x * -0.25 + c.y * 0.5 - c.z * 0.25);
}
fn mlFromYCoCg(c: vec3f) -> vec3f {
  return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
fn mlClampExtent(mean: vec3f, sigma: vec3f, gamma: f32, noise: f32, taps: f32) -> vec3f {
  var chance: f32 = noise * ML_NOISE_REACH / sqrt(max(taps, 1.0));
  return sigma * gamma + vec3f(chance + mean.x * ML_HALF_ROUNDING + 1e-6);
}
fn mlClampReach(history: vec3f, mean: vec3f, extent: vec3f) -> f32 {
  var d: vec3f = abs(mlToYCoCg(history) - mean) / extent;
  return max(d.x, max(d.y, d.z));
}
fn mlClampDistance(history: vec3f, mean: vec3f, extent: vec3f) -> f32 {
  return max(mlClampReach(history, mean, extent) - 1.0, 0.0);
}
fn mlClampHistory(history: vec3f, mean: vec3f, extent: vec3f) -> vec3f {
  var reach: f32 = mlClampReach(history, mean, extent);
  if (reach <= 1.0) {
    return history;
  }
  var kept: f32 = max(2.0 - reach, 0.0) / reach;
  return max(mlFromYCoCg(mean + (mlToYCoCg(history) - mean) * kept), vec3f(0.0));
}
fn mlUnsureShare(missing: vec3f, unsure: vec3f, usual: f32, noise: f32) -> f32 {
  var doubt: f32 = noise * noise + 1e-12;
  return clamp((dot(missing, unsure) + usual * doubt) / (dot(unsure, unsure) + doubt), 0.0, 1.0);
}
fn mlRelight(history: vec3f, sure: vec3f, unsure: vec3f, share: f32) -> vec3f {
  return max(history + sure + unsure * share, vec3f(0.0));
}
fn mlRelitNoise(noise: f32, sigma: vec3f, before: f32, after: f32) -> f32 {
  if (after <= before) {
    return noise * after / max(before, 1e-9);
  }
  return max(noise, length(sigma) * (after - before) / after);
}
fn mlRelitLength(previous: f32, noise: f32, relit: f32, sigma: vec3f, unsure: vec3f) -> f32 {
  var frame: f32 = max(relit * relit, dot(sigma, sigma)) + 1e-14;
  var change: f32 = dot(unsure, unsure);
  var kept: f32 = (noise * noise + 1e-14) / max(previous, 1.0) + ML_SHARE_VARIANCE * change * frame / (change + frame);
  return clamp(frame / kept, 1.0, max(previous, 1.0));
}
fn mlHistoryLength(previous: f32, confidence: f32, valid: bool, distance: f32) -> f32 {
  if (!valid) {
    return 1.0;
  }
  var most: f32 = ML_MIN_HISTORY + (ML_MAX_HISTORY - ML_MIN_HISTORY) * clamp(confidence, 0.0, 1.0);
  var unchanged: f32 = ML_CHANGED_HISTORY + (ML_MAX_HISTORY - ML_CHANGED_HISTORY) * (1.0 - clamp(distance, 0.0, 1.0));
  return clamp(previous + 1.0, 1.0, min(most, unchanged));
}
fn mlImageShare(roughness: f32) -> f32 {
  var alpha: f32 = roughness * roughness;
  var gloss: f32 = clamp(1.0 - alpha, 0.0, 1.0);
  return gloss * (sqrt(gloss) + alpha);
}
fn mlHighlightOffset(apart: vec2f, moved: vec2f, ride: f32, share: f32) -> vec2f {
  var offset: vec2f = (apart - moved * (1.0 - ride)) * share;
  if (length(offset) < ML_STILL) {
    return vec2f(0.0, 0.0);
  }
  return offset;
}
fn mlHighlightRadius(roughness: f32, image: f32, away: f32, pixel: f32) -> f32 {
  var alpha: f32 = roughness * roughness + 0.0005;
  return 2.0 * alpha * image / ((image + away) * pixel);
}
fn mlReadBlur(at: vec2f) -> f32 {
  var f: vec2f = at - floor(at);
  return f.x * (1.0 - f.x) + f.y * (1.0 - f.y);
}
fn mlSharpFrames(blur: f32, radius: f32) -> f32 {
  return min(1.0 + radius * radius * 0.25 / max(blur, 1e-6), ML_MAX_HISTORY);
}
fn mlNoiseStep(noise: f32, sigma: vec3f, history: vec3f, current: vec3f, alpha: f32) -> f32 {
  if (alpha >= 1.0) {
    return length(sigma);
  }
  var d: vec3f = mlToYCoCg(current) - mlToYCoCg(history);
  return sqrt((1.0 - alpha) * (noise * noise + alpha * dot(d, d)));
}
fn mlHistoryTapValid(expectedDepth: f32, storedDepth: f32, normal: vec3f, storedNormal: vec3f) -> bool {
  if (storedDepth <= 0.0) {
    return false;
  }
  if (abs(storedDepth - expectedDepth) > expectedDepth * 0.05) {
    return false;
  }
  return dot(normal, storedNormal) > 0.9;
}
fn mlOctEncode(n: vec3f) -> vec2f {
  var v: vec3f = n * (1.0 / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6));
  if (v.z >= 0.0) {
    return vec2f(v.x, v.y);
  }
  var sx: f32 = 1.0;
  if (v.x < 0.0) {
    sx = -1.0;
  }
  var sy: f32 = 1.0;
  if (v.y < 0.0) {
    sy = -1.0;
  }
  return vec2f((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy);
}
fn mlOctDecode(e: vec2f) -> vec3f {
  var v: vec3f = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    var sx: f32 = 1.0;
    if (v.x < 0.0) {
      sx = -1.0;
    }
    var sy: f32 = 1.0;
    if (v.y < 0.0) {
      sy = -1.0;
    }
    v = vec3f((1.0 - abs(e.y)) * sx, (1.0 - abs(e.x)) * sy, v.z);
  }
  return normalize(v);
}
fn mlEnvBrdf(f0: vec3f, f90: f32, NdotV: f32, roughness: f32) -> vec3f {
  var r: vec4f = vec4f(-1.0, -0.0275, -0.572, 0.022) * roughness + vec4f(1.0, 0.0425, 1.04, -0.04);
  var a004: f32 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  var a: f32 = -1.04 * a004 + r.z;
  var b: f32 = 1.04 * a004 + r.w;
  return max(f0 * a + vec3f(b * f90), vec3f(0.001));
}
fn mlSpatialNeeded(historyLength: f32, relativeVariance: f32) -> bool {
  if (historyLength < 4.0) {
    return true;
  }
  return relativeVariance > 0.25;
}
fn mlTapOffset(i: u32, taps: u32, angle: f32, radius: f32) -> vec2f {
  var r: f32 = sqrt((f32(i) + 0.5) / f32(max(taps, 1u))) * radius;
  var a: f32 = f32(i) * 2.39996323 + angle;
  return vec2f(cos(a) * r, sin(a) * r);
}
fn mlSpatialWeight(depth: f32, otherDepth: f32, normal: vec3f, otherNormal: vec3f, luminance: f32, otherLuminance: f32, sigma: f32) -> f32 {
  if (otherDepth <= 0.0) {
    return 0.0;
  }
  var wz: f32 = exp(-abs(otherDepth - depth) / (depth * 0.02 + 1e-4));
  var n: f32 = max(dot(normal, otherNormal), 0.0);
  var n2: f32 = n * n;
  var n4: f32 = n2 * n2;
  var n8: f32 = n4 * n4;
  var wl: f32 = exp(-abs(otherLuminance - luminance) / (sigma * 4.0 + 1e-4));
  return wz * n8 * n8 * n8 * n8 * wl;
}
@group(0) @binding(1) var<storage, read> raw: array<vec4u>;
@group(0) @binding(2) var<storage, read> historyIn: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> historyOut: array<vec4u>;
@group(0) @binding(4) var<storage, read> geometryIn: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> geometryOut: array<vec2u>;
@group(0) @binding(7) var depthTex: texture_2d<f32>;
@group(0) @binding(8) var normalTex: texture_2d<f32>;
@group(0) @binding(9) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(10) var velocityTex: texture_2d<f32>;
@group(0) @binding(11) var diffuseOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(12) var specularOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(13) var<storage, read> changes: array<MlLight>;
const ML_TAPS = 8u;
struct MlGeometry {
  depth: f32,
  diffuseNoise: f32,
  specularNoise: f32,
  normal: vec3f,
}
fn packGeometry(g: MlGeometry) -> vec2u {
  let v = min(vec3f(g.depth, g.diffuseNoise, g.specularNoise), vec3f(ML_FARTHEST));
  return vec2u(pack2x16float(v.xy), pack2x16float(vec2f(v.z, 0.0)) | pack4x8snorm(vec4f(0.0, 0.0, mlOctEncode(g.normal))));
}
fn unpackGeometry(v: vec2u) -> MlGeometry {
  let a = unpack2x16float(v.x);
  return MlGeometry(a.x, a.y, unpack2x16float(v.y & 0xffffu).x, mlOctDecode(unpack4x8snorm(v.y).zw));
}
fn sameSurface(q: vec2i, s: MlSurface) -> bool {
  let n = textureLoad(normalTex, q + params.origin, 0).xyz;
  return mlHistoryTapValid(s.depth, textureLoad(depthTex, q + params.origin, 0).r, s.normal, n / max(length(n), 1e-6));
}
fn envOf(s: MlSurface) -> vec3f {
  return mlEnvBrdf(s.f0, s.f90, clamp(dot(s.normal, s.view), 0.0, 1.0), s.roughness);
}
fn worldNormal(n: vec3f) -> vec3f {
  return normalize((params.inverseView * vec4f(n, 0.0)).xyz);
}
struct MlChange {
  sureDiffuse: vec3f,
  sureSpecular: vec3f,
  unsureDiffuse: vec3f,
  unsureSpecular: vec3f,
}
var<workgroup> changesNear: array<atomic<u32>, 16>;
var<workgroup> groupFarthest: atomic<u32>;
var<workgroup> groupNearest: atomic<u32>;
fn mlChangeRow(i: u32) -> u32 {
  return select(i, i - params.gone + 256u, i >= params.gone);
}
fn mlGroupBall(first: vec2u, nearest: f32, farthest: f32) -> vec4f {
  var corners: array<vec3f, 8>;
  var middle = vec3f(0.0);
  for (var k = 0u; k < 8u; k = k + 1u) {
    let px = vec2f(first) + vec2f(f32(k & 1u), f32((k >> 1u) & 1u)) * 7.0;
    corners[k] = mlPixelPosition(px, params.jitter, select(nearest, farthest, k >= 4u), params.size, params.projectX, params.projectY);
    middle = middle + corners[k] * 0.125;
  }
  var radius = 0.0;
  for (var k = 0u; k < 8u; k = k + 1u) {
    radius = max(radius, distance(middle, corners[k]));
  }
  return vec4f(middle, radius * 1.001 + 0.01);
}
fn mlMarkChange(i: u32, ball: vec4f) {
  let light = changes[mlChangeRow(i)];
  if (distance(mlLightPosition(light), ball.xyz) < light.range + ball.w) {
    atomicOr(&changesNear[i / 32u], 1u << (i % 32u));
  }
}
fn changeAt(s: MlSurface, env: vec3f) -> MlChange {
  var c = MlChange(vec3f(0.0), vec3f(0.0), vec3f(0.0), vec3f(0.0));
  let count = params.gone + params.came;
  for (var word = 0u; word * 32u < count; word = word + 1u) {
   for (var left = atomicLoad(&changesNear[word]); left != 0u; left = left & (left - 1u)) {
    let i = word * 32u + firstTrailingBit(left);
    let came = i >= params.gone;
    let light = changes[mlChangeRow(i)];
    if (!mlShadable(light)) {
      continue;
    }
    var d = vec3f(0.0);
    var sp = vec3f(0.0);
    let area = light.kind == ML_LIGHT_AREA;
    if (area) {
      d = light.color * mlAreaLightTerms(light, s, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)).x;
      sp = d;
    } else {
      let toLight = mlLightPosition(light) - s.position;
      if (dot(toLight, toLight) >= light.range * light.range) {
        continue;
      }
      let t = mlLightTerms(light, s);
      let f = vec3f(mlFresnel(t.z, s.f0.x, s.f90), mlFresnel(t.z, s.f0.y, s.f90), mlFresnel(t.z, s.f0.z, s.f90));
      if (mlImportance(mlLuminance(light.color) * (t.x + t.y * max(f.x, max(f.y, f.z))) * params.exposure, params.threshold) <= 0.0) {
        continue;
      }
      d = light.color * t.x;
      sp = light.color * f * t.y / env;
    }
    let way = select(-1.0, 1.0, came);
    if (area || light.cookie != ML_NONE || (light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) != 0u) {
      c.unsureDiffuse = c.unsureDiffuse + d * way;
      c.unsureSpecular = c.unsureSpecular + sp * way;
    } else {
      c.sureDiffuse = c.sureDiffuse + d * way;
      c.sureSpecular = c.sureSpecular + sp * way;
    }
   }
  }
  return c;
}
struct MlBefore {
  light: MlKept,
  diffuseNoise: f32,
  specularNoise: f32,
  valid: bool,
}
fn historyAt(at: vec2f, expected: f32, nw: vec3f) -> MlBefore {
  let base = floor(at);
  let fr = at - base;
  let pw = u32(params.previousSize.x);
  let ph = u32(params.previousSize.y);
  var h = MlBefore(MlKept(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0), 0.0, 0.0, false);
  var total = 0.0;
  for (var t = 0u; t < 4u; t = t + 1u) {
    let q = vec2i(base) + vec2i(i32(t % 2u), i32(t / 2u));
    if (q.x < 0 || q.y < 0 || q.x >= i32(pw) || q.y >= i32(ph)) {
      continue;
    }
    let k = u32(q.y) * pw + u32(q.x);
    let g = unpackGeometry(geometryIn[k]);
    if (!mlHistoryTapValid(expected, g.depth, nw, g.normal)) {
      continue;
    }
    var b = fr.x;
    if (t % 2u == 0u) {
      b = 1.0 - fr.x;
    }
    if (t / 2u == 0u) {
      b = b * (1.0 - fr.y);
    } else {
      b = b * fr.y;
    }
    let l = mlUnpackKept(historyIn[k]);
    h.light.diffuse = h.light.diffuse + l.diffuse * b;
    h.light.specular = h.light.specular + l.specular * b;
    h.light.ratio = h.light.ratio + l.ratio * b;
    h.light.frames = h.light.frames + l.frames * b;
    h.light.specularFrames = h.light.specularFrames + l.specularFrames * b;
    h.diffuseNoise = h.diffuseNoise + g.diffuseNoise * b;
    h.specularNoise = h.specularNoise + g.specularNoise * b;
    total = total + b;
  }
  h.valid = total > 0.01;
  if (h.valid) {
    let inverse = 1.0 / total;
    h.light.diffuse = h.light.diffuse * inverse;
    h.light.specular = h.light.specular * inverse;
    h.light.ratio = h.light.ratio * inverse;
    h.light.frames = h.light.frames * inverse;
    h.light.specularFrames = h.light.specularFrames * inverse;
    h.diffuseNoise = h.diffuseNoise * inverse;
    h.specularNoise = h.specularNoise * inverse;
  }
  return h;
}
fn clipBefore(p: vec3f) -> vec4f {
  return params.previousClip * (params.inverseView * vec4f(p, 1.0));
}
fn bulgeAt(px: vec2u, s: MlSurface, way: vec2f) -> f32 {
  var along = vec2i(2, 0);
  if (length(way) >= ML_STILL) {
    along = vec2i(round(normalize(way) * 2.0));
  }
  var points = array<vec3f, 2>(s.position, s.position);
  var normals = array<vec3f, 2>(s.normal, s.normal);
  for (var k = 0; k < 2; k = k + 1) {
    let q = vec2i(px) + along * (k * 2 - 1);
    if (q.x < 0 || q.y < 0 || q.x >= i32(params.size.x) || q.y >= i32(params.size.y)) {
      continue;
    }
    if (!sameSurface(q, s)) {
      continue;
    }
    let o = mlSurfaceAt(vec2u(q));
    points[k] = o.position;
    normals[k] = o.normal;
  }
  return mirrorCurvature(normals[1] - normals[0], points[1] - points[0]);
}
struct MlHighlight {
  at: vec2f,
  depth: f32,
  most: f32,
}
fn highlightBefore(px: vec2u, s: MlSurface, at: vec2f, clip: vec4f, distance: f32) -> MlHighlight {
  var out = MlHighlight(at, clip.w, ML_MAX_HISTORY);
  let middle = vec2f(0.5) - params.jitter;
  let flat = clipBefore(s.position - s.view * distance);
  if (clip.w <= 1e-6 || flat.w <= 1e-6) {
    return out;
  }
  let way = mlPreviousPixel(flat, params.size).xy - at - middle;
  if (length(way) < ML_STILL && mlReadBlur(at) < ML_STILL * ML_STILL) {
    return out;
  }
  let image = mirrorImageDistance(distance, bulgeAt(px, s, way), dot(s.normal, s.view));
  let there = clipBefore(s.position - s.view * image);
  if (there.w <= 1e-6) {
    return out;
  }
  let own = mlPreviousPixel(clip, params.size).xy;
  let ride = (1.0 - image / distance) * clip.w / there.w;
  let offset = mlHighlightOffset(mlPreviousPixel(there, params.size).xy - own, at + middle - own, ride, mlImageShare(s.roughness));
  let ray = vec2f(px) + middle;
  let here = dot(s.normal, mlViewRay(ray.x, ray.y, params.size, params.projectX, params.projectY));
  let beside = dot(s.normal, mlViewRay(ray.x + offset.x, ray.y + offset.y, params.size, params.projectX, params.projectY));
  out.at = at + offset;
  out.depth = min(clip.w * mirrorDepthRatio(here, beside), ML_FARTHEST);
  out.most = mlSharpFrames(mlReadBlur(out.at), mlHighlightRadius(s.roughness, image, length(s.position), 2.0 * abs(params.projectY) / params.size.y));
  return out;
}
var<workgroup> nearDiffuse: array<vec4f, 144>;
var<workgroup> nearSpecular: array<vec4f, 144>;
var<workgroup> nearSurface: array<vec4f, 144>;
fn mlLoadNear(corner: vec2i, k: u32) {
  let q = corner + vec2i(vec2u(k % 12u, k / 12u));
  nearDiffuse[k] = vec4f(0.0, 0.0, 0.0, -1.0);
  if (q.x < 0 || q.y < 0 || q.x >= i32(params.size.x) || q.y >= i32(params.size.y)) {
    return;
  }
  let l = mlUnpackRaw(raw[u32(q.y) * u32(params.size.x) + u32(q.x)]);
  if (l.confidence < 0.0) {
    return;
  }
  let n = textureLoad(normalTex, q + params.origin, 0).xyz;
  nearDiffuse[k] = vec4f(mlToYCoCg(l.diffuse), l.confidence);
  nearSpecular[k] = vec4f(l.specular, l.distance);
  nearSurface[k] = vec4f(n / max(length(n), 1e-6), textureLoad(depthTex, q + params.origin, 0).r);
}
@compute @workgroup_size(64)
fn temporal(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) lid: u32) {
  let w = u32(params.size.x);
  let item = gid.x + gid.y * groups.x * 64u;
  let px = mlTiled(item, w);
  let corner = vec2i(mlTiled(item - lid, w)) - vec2i(2);
  for (var k = lid; k < 144u; k = k + 64u) {
    mlLoadNear(corner, k);
  }
  let inside = px.x < w && px.y < u32(params.size.y);
  let changed = params.gone + params.came;
  if (changed > 0u) {
    if (inside) {
      let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
      if (!mlIsSky(d, params.far)) {
        atomicMax(&groupFarthest, bitcast<u32>(d));
        atomicMax(&groupNearest, bitcast<u32>(max(ML_FARTHEST - d, 0.0)));
      }
    }
    workgroupBarrier();
    let farthest = bitcast<f32>(atomicLoad(&groupFarthest));
    if (farthest > 0.0) {
      let ball = mlGroupBall(mlTiled(item - lid, w), ML_FARTHEST - bitcast<f32>(atomicLoad(&groupNearest)), farthest);
      for (var i = lid; i < changed; i = i + 64u) {
        mlMarkChange(i, ball);
      }
    }
  }
  workgroupBarrier();
  if (inside) {
    temporalAt(px, corner);
  }
}
fn temporalAt(px: vec2u, corner: vec2i) {
  let w = u32(params.size.x);
  let i = px.x + px.y * w;
  let s = mlSurfaceAt(px);
  if (s.sky) {
    historyOut[i] = vec4u(0u);
    geometryOut[i] = vec2u(0u);
    return;
  }
  let env = envOf(s);
  var current = mlUnpackRaw(raw[i]);
  current.specular = current.specular / env;
  var m1d = vec3f(0.0);
  var m2d = vec3f(0.0);
  var m1s = vec3f(0.0);
  var m2s = vec3f(0.0);
  var count = 0.0;
  var shine = 0.0;
  var reach = 0.0;
  for (var dy = -2; dy <= 2; dy = dy + 1) {
    for (var dx = (dy & 1) - 2; dx <= 2; dx = dx + 2) {
      let q = vec2i(px) + vec2i(dx, dy) - corner;
      let k = q.x + q.y * 12;
      let d = nearDiffuse[k];
      if (d.a < 0.0 || !mlHistoryTapValid(s.depth, nearSurface[k].w, s.normal, nearSurface[k].xyz)) {
        continue;
      }
      let l = nearSpecular[k];
      let sp = mlToYCoCg(l.rgb / env);
      m1d = m1d + d.rgb;
      m2d = m2d + d.rgb * d.rgb;
      m1s = m1s + sp;
      m2s = m2s + sp * sp;
      count = count + 1.0;
      let part = mlLuminance(l.rgb);
      shine = shine + part;
      reach = reach + part * l.a;
    }
  }
  let inv = 1.0 / max(count, 1.0);
  let meanD = m1d * inv;
  let meanS = m1s * inv;
  let sigmaD = sqrt(max(m2d * inv - meanD * meanD, vec3f(0.0)));
  let sigmaS = sqrt(max(m2s * inv - meanS * meanS, vec3f(0.0)));
  let nw = worldNormal(s.normal);
  let clip = clipBefore(s.position);
  let expected = min(clip.w, ML_FARTHEST);
  let velocity = textureLoad(velocityTex, vec2i(px) + params.origin, 0).xy;
  let at = vec2f(px) + velocity * vec2f(1.0, sign(params.projectY)) * params.size;
  var before = MlBefore(MlKept(vec3f(0.0), vec3f(0.0), 0.0, 0.0, 0.0), 0.0, 0.0, false);
  if ((params.flags & ML_VIEW_CUT) == 0u) {
    before = historyAt(at, expected, nw);
  }
  let valid = before.valid;
  if (!valid) {
    atomicAdd(&counters.historyResets, 1u);
  }
  var history = before.light;
  var diffuseNoise = before.diffuseNoise;
  var specularNoise = before.specularNoise;
  let shorter = history.specularFrames < history.frames;
  var most = ML_MAX_HISTORY;
  if (valid && shine > 0.0) {
    let was = highlightBefore(px, s, at, clip, reach / shine);
    most = was.most;
    if (was.at.x != at.x || was.at.y != at.y) {
      let there = historyAt(was.at, was.depth, nw);
      if (there.valid) {
        history.specular = there.light.specular;
        history.specularFrames = there.light.specularFrames;
        specularNoise = there.specularNoise;
      }
    }
  }
  var heldD = history.frames;
  var heldS = history.specularFrames;
  var unseenD = 0.0;
  var unseenS = 0.0;
  if (valid && params.gone + params.came > 0u) {
    let c = changeAt(s, env);
    var shareD = history.ratio;
    var shareS = history.ratio;
    if (count > 0.0) {
      shareD = mlUnsureShare(mlFromYCoCg(meanD) - history.diffuse - c.sureDiffuse, c.unsureDiffuse, history.ratio, max(diffuseNoise, length(sigmaD)));
      shareS = mlUnsureShare(mlFromYCoCg(meanS) - history.specular - c.sureSpecular, c.unsureSpecular, history.ratio, max(specularNoise, length(sigmaS)));
    }
    let d = mlRelight(history.diffuse, c.sureDiffuse, c.unsureDiffuse, shareD);
    let sp = mlRelight(history.specular, c.sureSpecular, c.unsureSpecular, shareS);
    let noiseD = mlRelitNoise(diffuseNoise, sigmaD, mlLuminance(history.diffuse), mlLuminance(d));
    let noiseS = mlRelitNoise(specularNoise, sigmaS, mlLuminance(history.specular), mlLuminance(sp));
    heldD = mlRelitLength(heldD, diffuseNoise, noiseD, sigmaD, c.unsureDiffuse);
    heldS = mlRelitLength(heldS, specularNoise, noiseS, sigmaS, c.unsureSpecular);
    diffuseNoise = noiseD;
    specularNoise = noiseS;
    unseenD = max(mlLuminance(d) - mlLuminance(history.diffuse), 0.0);
    unseenS = max(mlLuminance(sp) - mlLuminance(history.specular), 0.0);
    history.diffuse = d;
    history.specular = sp;
    history.frames = max(heldD, heldS);
    history.specularFrames = select(history.frames, heldS, shorter);
  }
  var out = MlKept(vec3f(0.0), vec3f(0.0), 1.0, 0.0, 0.0);
  if (current.confidence < 0.0) {
    if (valid) {
      out = history;
    }
  } else {
    let gamma = 1.0 + current.confidence;
    let extentD = mlClampExtent(meanD, sigmaD, gamma, diffuseNoise + unseenD, count);
    let extentS = mlClampExtent(meanS, sigmaS, gamma, specularNoise + unseenS, count);
    let hd = mlClampHistory(history.diffuse, meanD, extentD);
    let hs = mlClampHistory(history.specular, meanS, extentS);
    let lengthD = mlHistoryLength(heldD, current.confidence, valid, mlClampDistance(history.diffuse, meanD, extentD));
    let lengthS = min(mlHistoryLength(heldS, current.confidence, valid, mlClampDistance(history.specular, meanS, extentS)), most);
    let alphaD = 1.0 / lengthD;
    let alphaS = 1.0 / lengthS;
    diffuseNoise = mlNoiseStep(diffuseNoise, sigmaD, hd, current.diffuse, alphaD);
    specularNoise = mlNoiseStep(specularNoise, sigmaS, hs, current.specular, alphaS);
    let longer = max(lengthD, lengthS);
    out = MlKept(mix(hd, current.diffuse, alphaD), mix(hs, current.specular, alphaS), mix(history.ratio, current.ratio, alphaD), longer, longer);
    if (shorter || most < longer) {
      out.specularFrames = lengthS;
    }
  }
  historyOut[i] = mlPackKept(out);
  geometryOut[i] = packGeometry(MlGeometry(s.depth, diffuseNoise, specularNoise, nw));
}
var<workgroup> nearLuminance: array<f32, 100>;
@compute @workgroup_size(64)
fn spatial(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) lid: u32) {
  let w = u32(params.size.x);
  let h = u32(params.size.y);
  let item = gid.x + gid.y * groups.x * 64u;
  let px = mlTiled(item, w);
  let corner = vec2i(mlTiled(item - lid, w)) - vec2i(1);
  for (var k = lid; k < 100u; k = k + 64u) {
    let q = corner + vec2i(vec2u(k % 10u, k / 10u));
    var y = -1.0;
    if (q.x >= 0 && q.y >= 0 && q.x < i32(w) && q.y < i32(h)) {
      let l = mlUnpackKept(historyOut[u32(q.y) * w + u32(q.x)]);
      y = mlLuminance(l.diffuse + l.specular);
    }
    nearLuminance[k] = y;
  }
  workgroupBarrier();
  if (px.x >= w || px.y >= h) {
    return;
  }
  let i = px.x + px.y * w;
  let s = mlSurfaceAt(px);
  if (s.sky) {
    textureStore(diffuseOut, vec2i(px), vec4f(0.0, 0.0, 0.0, 1.0));
    textureStore(specularOut, vec2i(px), vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let centre = mlUnpackKept(historyOut[i]);
  let nw = worldNormal(s.normal);
  let lum = mlLuminance(centre.diffuse + centre.specular);
  var m1 = 0.0;
  var m2 = 0.0;
  var n = 0.0;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let q = vec2i(px) + vec2i(dx, dy) - corner;
      let y = nearLuminance[q.x + q.y * 10];
      if (y < 0.0) {
        continue;
      }
      m1 = m1 + y;
      m2 = m2 + y * y;
      n = n + 1.0;
    }
  }
  m1 = m1 / max(n, 1.0);
  let variance = max(m2 / max(n, 1.0) - m1 * m1, 0.0);
  var result = centre;
  if (mlSpatialNeeded(centre.frames, variance / max(m1 * m1, 1e-8))) {
    let sigma = sqrt(variance);
    let angle = mlHashNumber(px.x, px.y, 11u, params.frame) * 6.28318530718;
    let radius = mix(4.0, 1.5, clamp(centre.frames / 4.0, 0.0, 1.0)) * f32(max(params.sampleStride, 1u));
    var sum = centre;
    var weight = 1.0;
    for (var t = 0u; t < ML_TAPS; t = t + 1u) {
      let q = vec2i(round(vec2f(px) + mlTapOffset(t, ML_TAPS, angle, radius)));
      if (q.x < 0 || q.y < 0 || q.x >= i32(w) || q.y >= i32(h)) {
        continue;
      }
      let k = u32(q.y) * w + u32(q.x);
      let g = unpackGeometry(geometryOut[k]);
      let l = mlUnpackKept(historyOut[k]);
      let wt = mlSpatialWeight(s.depth, g.depth, nw, g.normal, lum, mlLuminance(l.diffuse + l.specular), sigma);
      sum.diffuse = sum.diffuse + l.diffuse * wt;
      sum.specular = sum.specular + l.specular * wt;
      sum.ratio = sum.ratio + l.ratio * wt;
      weight = weight + wt;
    }
    result.diffuse = sum.diffuse / weight;
    result.specular = sum.specular / weight;
    result.ratio = sum.ratio / weight;
  }
  textureStore(diffuseOut, vec2i(px), vec4f(result.diffuse, clamp(result.ratio, 0.0, 1.0)));
  textureStore(specularOut, vec2i(px), vec4f(min(result.specular * envOf(s), vec3f(65000.0)), 1.0));
}
struct FieldInstance {
  worldToLocal: array<vec4f, 3>,
  boxMin: vec3f,
  scaleMin: f32,
  boxMax: vec3f,
  scaleMax: f32,
  source: u32,
  coverage: f32,
  flags: u32,
  material: u32,
}
const FIELD_INSTANCE_WORDS: u32 = 24u;
const FIELD_INSTANCE_WORLD_TO_LOCAL: u32 = 0u;
const FIELD_INSTANCE_BOX_MIN: u32 = 12u;
const FIELD_INSTANCE_SCALE_MIN: u32 = 15u;
const FIELD_INSTANCE_BOX_MAX: u32 = 16u;
const FIELD_INSTANCE_SCALE_MAX: u32 = 19u;
const FIELD_INSTANCE_SOURCE: u32 = 20u;
const FIELD_INSTANCE_COVERAGE: u32 = 21u;
const FIELD_INSTANCE_FLAGS: u32 = 22u;
const FIELD_INSTANCE_MATERIAL: u32 = 23u;
struct FieldEntry {
  localMin: vec3f,
  voxel: f32,
  texel: vec3u,
  page: u32,
  dims: vec3u,
  flags: u32,
  mipTexel: vec3u,
  mipPage: u32,
}
const FIELD_ENTRY_WORDS: u32 = 16u;
const FIELD_ENTRY_LOCAL_MIN: u32 = 0u;
const FIELD_ENTRY_VOXEL: u32 = 3u;
const FIELD_ENTRY_TEXEL: u32 = 4u;
const FIELD_ENTRY_PAGE: u32 = 7u;
const FIELD_ENTRY_DIMS: u32 = 8u;
const FIELD_ENTRY_FLAGS: u32 = 11u;
const FIELD_ENTRY_MIP_TEXEL: u32 = 12u;
const FIELD_ENTRY_MIP_PAGE: u32 = 15u;
struct FieldBrick {
  coord: u32,
  firstPair: u32,
  pairs: u32,
  stash: u32,
}
const FIELD_BRICK_WORDS: u32 = 4u;
const FIELD_BRICK_COORD: u32 = 0u;
const FIELD_BRICK_FIRST_PAIR: u32 = 1u;
const FIELD_BRICK_PAIRS: u32 = 2u;
const FIELD_BRICK_STASH: u32 = 3u;
struct FieldHeightmap {
  first: u32,
  columns: u32,
  rows: u32,
  cell: f32,
}
const FIELD_HEIGHTMAP_WORDS: u32 = 4u;
const FIELD_HEIGHTMAP_FIRST: u32 = 0u;
const FIELD_HEIGHTMAP_COLUMNS: u32 = 1u;
const FIELD_HEIGHTMAP_ROWS: u32 = 2u;
const FIELD_HEIGHTMAP_CELL: u32 = 3u;
struct FieldStash {
  coord: u32,
  slot: u32,
  movers: u32,
  idleFrames: u32,
}
const FIELD_STASH_WORDS: u32 = 4u;
const FIELD_STASH_COORD: u32 = 0u;
const FIELD_STASH_SLOT: u32 = 1u;
const FIELD_STASH_MOVERS: u32 = 2u;
const FIELD_STASH_IDLE_FRAMES: u32 = 3u;
struct FieldCounters {
  bricksMerged: u32,
  bricksStashed: u32,
  bricksRestored: u32,
  bricksPending: u32,
  pairsTested: u32,
  pairsKept: u32,
  voxelsWritten: u32,
  raysShadow: u32,
  raysRadiance: u32,
  raySteps: u32,
  raysUnknown: u32,
  raysMissed: u32,
}
struct FieldCountersAtomic {
  bricksMerged: atomic<u32>,
  bricksStashed: atomic<u32>,
  bricksRestored: atomic<u32>,
  bricksPending: atomic<u32>,
  pairsTested: atomic<u32>,
  pairsKept: atomic<u32>,
  voxelsWritten: atomic<u32>,
  raysShadow: atomic<u32>,
  raysRadiance: atomic<u32>,
  raySteps: atomic<u32>,
  raysUnknown: atomic<u32>,
  raysMissed: atomic<u32>,
}
const FIELD_COUNTERS_WORDS: u32 = 12u;
const FIELD_COUNTERS_BRICKS_MERGED: u32 = 0u;
const FIELD_COUNTERS_BRICKS_STASHED: u32 = 1u;
const FIELD_COUNTERS_BRICKS_RESTORED: u32 = 2u;
const FIELD_COUNTERS_BRICKS_PENDING: u32 = 3u;
const FIELD_COUNTERS_PAIRS_TESTED: u32 = 4u;
const FIELD_COUNTERS_PAIRS_KEPT: u32 = 5u;
const FIELD_COUNTERS_VOXELS_WRITTEN: u32 = 6u;
const FIELD_COUNTERS_RAYS_SHADOW: u32 = 7u;
const FIELD_COUNTERS_RAYS_RADIANCE: u32 = 8u;
const FIELD_COUNTERS_RAY_STEPS: u32 = 9u;
const FIELD_COUNTERS_RAYS_UNKNOWN: u32 = 10u;
const FIELD_COUNTERS_RAYS_MISSED: u32 = 11u;
struct FieldClipmap {
  origin: vec3f,
  voxel: f32,
  originVoxel: vec3i,
  size: u32,
  validMin: vec3f,
  invVoxel: f32,
  validMax: vec3f,
  flags: u32,
}
struct FieldGlobals {
  clipmapCount: u32,
  steps: u32,
  coarseDistance: f32,
  frame: u32,
  countRays: u32,
  spare0: u32,
  spare1: u32,
  spare2: u32,
}
struct FieldUniforms {
  clipmaps: array<FieldClipmap, 4>,
  globals: FieldGlobals,
}
const FIELD_CLIPMAPS: u32 = 0x4u;
const FIELD_BRICK_VOXELS: u32 = 0x8u;
const FIELD_BAND_VOXELS: f32 = 4e+0;
const FIELD_CLIPMAP0_EXTENT: f32 = 5.12e+1;
const FIELD_MAX_ATLAS_PAGES: u32 = 0x8u;
const FIELD_NONE: u32 = 0xffffffffu;
const FIELD_STASH_BRICK_WORDS: u32 = 0x92u;
const FIELD_STASH_MIP1: u32 = 0x80u;
const FIELD_STASH_MIP2: u32 = 0x90u;
const FIELD_ATLAS_PAGE_SIZE: u32 = 0x100u;
const FIELD_SOURCE_KIND_SHIFT: u32 = 0x1cu;
const FIELD_SOURCE_INDEX_MASK: u32 = 0xfffffffu;
const FIELD_SOURCE_NONE: u32 = 0x0u;
const FIELD_SOURCE_MESH: u32 = 0x1u;
const FIELD_SOURCE_BOX: u32 = 0x2u;
const FIELD_SOURCE_SPHERE: u32 = 0x3u;
const FIELD_SOURCE_CAPSULE: u32 = 0x4u;
const FIELD_SOURCE_CYLINDER: u32 = 0x5u;
const FIELD_SOURCE_PLANE: u32 = 0x6u;
const FIELD_SOURCE_QUAD: u32 = 0x7u;
const FIELD_SOURCE_HEIGHTMAP: u32 = 0x8u;
const FIELD_INSTANCE_FLAG_MOVING: u32 = 0x1u;
const FIELD_INSTANCE_FLAG_TWO_SIDED: u32 = 0x2u;
const FIELD_INSTANCE_FLAG_CUTOUT: u32 = 0x4u;
const FIELD_INSTANCE_FLAG_SAMPLED_EMITTER: u32 = 0x8u;
const FIELD_INSTANCE_FLAG_EMISSIVE: u32 = 0x10u;
const FIELD_ENTRY_FLAG_RESIDENT: u32 = 0x1u;
const FIELD_ENTRY_FLAG_MIP_ONLY: u32 = 0x2u;
const FIELD_CLIPMAP_VALID: u32 = 0x1u;
const FIELD_BRICK_AXIS_BITS: u32 = 0x8u;
const FIELD_BRICK_AXIS_MASK: u32 = 0xffu;
const FIELD_BRICK_CLIPMAP_SHIFT: u32 = 0x18u;
const FIELD_BRICK_CLIPMAP_MASK: u32 = 0x3u;
const FIELD_BRICK_STASH_STILL: u32 = 0x4000000u;
const FIELD_BRICK_FROM_STASH: u32 = 0x8000000u;
const FIELD_BRICK_RESTORE: u32 = 0x10000000u;
@group(0) @binding(7) var fieldClipmap0: texture_3d<f32>;
@group(0) @binding(8) var fieldClipmap1: texture_3d<f32>;
@group(0) @binding(9) var fieldClipmap2: texture_3d<f32>;
@group(0) @binding(10) var fieldClipmap3: texture_3d<f32>;
@group(0) @binding(11) var<uniform> fieldUniforms: FieldUniforms;
@group(0) @binding(12) var<storage, read_write> fieldCounters: FieldCountersAtomic;
fn fieldCount() -> u32 {
  return min(fieldUniforms.globals.clipmapCount, FIELD_CLIPMAPS);
}
fn fieldStepCap() -> u32 {
  return fieldUniforms.globals.steps;
}
fn fieldCoarseFrom() -> f32 {
  return fieldUniforms.globals.coarseDistance;
}
fn fieldVoxelOf(k: u32) -> f32 {
  return fieldUniforms.clipmaps[k].voxel;
}
fn fieldHolds(k: u32, p: vec3f, margin: f32) -> bool {
  let c = fieldUniforms.clipmaps[k];
  let m = vec3f(margin * c.voxel);
  return (c.flags & FIELD_CLIPMAP_VALID) != 0u && all(p >= c.validMin + m) && all(p <= c.validMax - m);
}
fn fieldMetres(value: f32, voxel: f32) -> f32 {
  return (value * 2.0 - 1.0) * FIELD_BAND_VOXELS * voxel;
}
fn fieldCountShadow(r: vec4f) {
  if (fieldUniforms.globals.countRays == 0u) {
    return;
  }
  atomicAdd(&fieldCounters.raysShadow, 1u);
  atomicAdd(&fieldCounters.raySteps, u32(r.z));
  if (r.y < 0.5) {
    atomicAdd(&fieldCounters.raysUnknown, 1u);
  }
}
fn fieldCountHit(r: vec4f) {
  if (fieldUniforms.globals.countRays == 0u) {
    return;
  }
  atomicAdd(&fieldCounters.raysRadiance, 1u);
  atomicAdd(&fieldCounters.raySteps, u32(r.z));
  if (r.w > 0.5 && r.w < 1.5) {
    atomicAdd(&fieldCounters.raysUnknown, 1u);
  }
  if (r.y < 0.5) {
    atomicAdd(&fieldCounters.raysMissed, 1u);
  }
}
fn fieldTexel(k: u32, level: u32, texel: vec3i) -> f32 {
  let n = vec3i(i32(fieldUniforms.clipmaps[k].size >> level));
  let at = ((texel % n) + n) % n;
  let lod = i32(level);
  var v = 0.0;
  switch k {
    case 0u: { v = textureLoad(fieldClipmap0, at, lod).x; }
    case 1u: { v = textureLoad(fieldClipmap1, at, lod).x; }
    case 2u: { v = textureLoad(fieldClipmap2, at, lod).x; }
    default: { v = textureLoad(fieldClipmap3, at, lod).x; }
  }
  return v;
}
fn fieldSampleOf(k: u32, level: u32, p: vec3f) -> f32 {
  let voxel = fieldUniforms.clipmaps[k].voxel * f32(1u << level);
  let f = p / voxel - vec3f(0.5);
  let base = floor(f);
  let w = f - base;
  let i = vec3i(base);
  let x00 = mix(fieldTexel(k, level, i), fieldTexel(k, level, i + vec3i(1, 0, 0)), w.x);
  let x10 = mix(fieldTexel(k, level, i + vec3i(0, 1, 0)), fieldTexel(k, level, i + vec3i(1, 1, 0)), w.x);
  let x01 = mix(fieldTexel(k, level, i + vec3i(0, 0, 1)), fieldTexel(k, level, i + vec3i(1, 0, 1)), w.x);
  let x11 = mix(fieldTexel(k, level, i + vec3i(0, 1, 1)), fieldTexel(k, level, i + vec3i(1, 1, 1)), w.x);
  return fieldMetres(mix(mix(x00, x10, w.y), mix(x01, x11, w.y), w.z), voxel);
}
const FIELD_MIN_STEP: f32 = 0.5;
const FIELD_FINE_MARGIN: f32 = 1.0;
const FIELD_COARSE_MARGIN: f32 = 2.0;
const FIELD_COARSE_SKIP: f32 = 5.0;
const FIELD_COARSE_SAFETY: f32 = 1.0;
const FIELD_FAR_DISTANCE: f32 = 1.0e9;
fn fieldClipmapFor(p: vec3f, margin: f32) -> u32 {
  for (var k: u32 = 0u; k < fieldCount(); k++) {
    if (fieldHolds(k, p, margin)) {
      return k;
    }
  }
  return fieldCount();
}
fn fieldStepDistance(k: u32, p: vec3f, t: f32, voxel: f32) -> f32 {
  if (t > fieldCoarseFrom()) {
    return fieldSampleOf(k, 2u, p);
  }
  if (fieldHolds(k, p, FIELD_COARSE_MARGIN)) {
    var coarse: f32 = fieldSampleOf(k, 1u, p);
    if (coarse > FIELD_COARSE_SKIP * voxel) {
      return coarse - FIELD_COARSE_SAFETY * voxel;
    }
  }
  return fieldSampleOf(k, 0u, p);
}
fn fieldExpandAt(expand: f32, voxel: f32, t: f32, len: f32, fade: bool) -> f32 {
  var grow: f32 = min(expand * voxel, t);
  if (fade) {
    grow = min(grow, max(len - t, 0.0));
  }
  return max(grow, 0.0);
}
fn fieldConeOpen(surface: f32, t: f32, coneTan: f32) -> f32 {
  if (coneTan <= 0.0) {
    return 1.0;
  }
  return clamp(surface / max(coneTan * t, 1.0e-4), 0.0, 1.0);
}
fn fieldDistanceAt(p: vec3f) -> f32 {
  var k: u32 = fieldClipmapFor(p, FIELD_FINE_MARGIN);
  if (k >= fieldCount()) {
    return FIELD_FAR_DISTANCE;
  }
  return fieldSampleOf(k, 0u, p);
}
fn fieldVoxelAt(p: vec3f) -> f32 {
  var k: u32 = fieldClipmapFor(p, FIELD_FINE_MARGIN);
  if (k >= fieldCount()) {
    return 0.0;
  }
  return fieldVoxelOf(k);
}
fn fieldNormalAt(p: vec3f) -> vec3f {
  var k: u32 = fieldClipmapFor(p, FIELD_FINE_MARGIN + 1.0);
  if (k >= fieldCount()) {
    return vec3f(0.0, 1.0, 0.0);
  }
  var e: f32 = fieldVoxelOf(k);
  var n: vec3f = vec3f(
    fieldSampleOf(k, 0u, p + vec3f(e, 0.0, 0.0)) - fieldSampleOf(k, 0u, p - vec3f(e, 0.0, 0.0)),
    fieldSampleOf(k, 0u, p + vec3f(0.0, e, 0.0)) - fieldSampleOf(k, 0u, p - vec3f(0.0, e, 0.0)),
    fieldSampleOf(k, 0u, p + vec3f(0.0, 0.0, e)) - fieldSampleOf(k, 0u, p - vec3f(0.0, 0.0, e)));
  var len: f32 = length(n);
  if (len <= 1.0e-6) {
    return vec3f(0.0, 1.0, 0.0);
  }
  return n / len;
}
fn fieldMarchHit(origin: vec3f, dir: vec3f, maxT: f32, expand: f32) -> vec4f {
  var t: f32 = 0.0;
  var steps: u32 = 0u;
  var cap: u32 = fieldStepCap();
  for (var i: u32 = 0u; i < cap; i++) {
    if (t >= maxT) {
      return vec4f(maxT, 0.0, f32(steps), 2.0);
    }
    var p: vec3f = origin + dir * t;
    var k: u32 = fieldClipmapFor(p, FIELD_FINE_MARGIN);
    if (k >= fieldCount()) {
      return vec4f(t, 0.0, f32(steps), 1.0);
    }
    steps = steps + 1u;
    var voxel: f32 = fieldVoxelOf(k);
    var surface: f32 = fieldStepDistance(k, p, t, voxel) - fieldExpandAt(expand, voxel, t, maxT, false);
    if (surface <= 0.0) {
      return vec4f(max(t + surface, 0.0), 1.0, f32(steps), 0.0);
    }
    t = t + max(surface, FIELD_MIN_STEP * voxel);
  }
  return vec4f(min(t, maxT), 0.0, f32(steps), 2.0);
}
fn fieldMarchShadow(origin: vec3f, goal: vec3f, coneTan: f32, expand: f32) -> vec4f {
  var delta: vec3f = goal - origin;
  var len: f32 = length(delta);
  if (len <= 0.0) {
    return vec4f(0.0, 1.0, 0.0, 0.0);
  }
  var dir: vec3f = delta / len;
  var t: f32 = 0.0;
  var open: f32 = 1.0;
  var steps: u32 = 0u;
  var cap: u32 = fieldStepCap();
  for (var i: u32 = 0u; i < cap; i++) {
    if (t >= len) {
      return vec4f(1.0 - open, 1.0, f32(steps), 0.0);
    }
    var p: vec3f = origin + dir * t;
    var k: u32 = fieldClipmapFor(p, FIELD_FINE_MARGIN);
    if (k >= fieldCount()) {
      return vec4f(1.0 - open, 0.0, f32(steps), 1.0);
    }
    steps = steps + 1u;
    var voxel: f32 = fieldVoxelOf(k);
    var surface: f32 = fieldStepDistance(k, p, t, voxel) - fieldExpandAt(expand, voxel, t, len, true);
    if (surface <= 0.0) {
      return vec4f(1.0, 1.0, f32(steps), 0.0);
    }
    open = min(open, fieldConeOpen(surface, t, coneTan));
    t = t + max(surface, FIELD_MIN_STEP * voxel);
  }
  return vec4f(1.0 - open, 1.0, f32(steps), 2.0);
}
const FIELD_SHADOW_EXPAND: f32 = 0.50;
const FIELD_RAY_EXPAND: f32 = 0.50;
fn fieldDistance(p: vec3f) -> f32 {
  return fieldDistanceAt(p);
}
fn fieldVoxelSize(p: vec3f) -> f32 {
  return fieldVoxelAt(p);
}
fn fieldNormal(p: vec3f) -> vec3f {
  return fieldNormalAt(p);
}
fn traceDistanceField(origin: vec3f, goal: vec3f, coneTan: f32) -> MlTrace {
  let r = fieldMarchShadow(origin, goal, coneTan, FIELD_SHADOW_EXPAND);
  fieldCountShadow(r);
  return MlTrace(r.x, r.y > 0.5);
}
fn distanceFieldVoxel(position: vec3f) -> f32 {
  return fieldVoxelAt(position);
}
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
fn mlVsmInMap(clip: vec4f) -> bool {
  if (clip.w <= 0.0) {
    return false;
  }
  var ndc: vec3f = vec3f(clip.x, clip.y, clip.z) / clip.w;
  return abs(ndc.x) <= 1.0 && abs(ndc.y) <= 1.0 && ndc.z >= 0.0 && ndc.z <= 1.0;
}
fn mlVsmReach(distance: f32, texel: f32) -> vec2f {
  return vec2f(2.0 * texel, distance);
}
fn mlVsmJitter(goal: vec3f) -> f32 {
  return fract(sin(dot(goal, vec3f(12.9898, 78.233, 37.719))) * 43758.5453);
}
fn mlVsmKind(mlKind: u32) -> i32 {
  return select(1, 2, mlKind == 0u);
}
struct MlVsmParams {
  staticColumns: u32,
  compositeColumns: u32,
  localBias: f32,
  steps: u32,
}
@group(0) @binding(6) var<storage, read> vsmMaps: array<VsmMap>;
@group(0) @binding(7) var<storage, read_write> requests: array<atomic<u32>>;
@group(0) @binding(8) var<uniform> vsmTrace: MlVsmParams;
var<private> mlVsmFootprintScale: f32 = 1.0;
fn mlVsmFootprint(p: vec3f) -> f32 {
  let z = max((params.view * vec4f(p, 1.0)).z, 0.0);
  return z * 2.0 * abs(params.projectY) / max(params.size.y, 1.0) * mlVsmFootprintScale;
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * 64u;
  let sw = params.sampleWidth;
  let sh = params.sampleHeight;
  let cell = mlTiled(i, sw);
  if (cell.x >= sw || cell.y >= sh) {
    return;
  }
  let px = vec2u(mlSampleOrigin(cell.x, cell.y, params.frame, params.sampleStride));
  let d = textureLoad(depthTex, vec2i(px) + params.origin, 0).r;
  if (mlIsSky(d, params.far)) {
    return;
  }
  let position = mlPixelPosition(vec2f(px), params.jitter, d, params.size, params.projectX, params.projectY);
  let nv = textureLoad(normalTex, vec2i(px) + params.origin, 0).xyz;
  let normal = nv / max(length(nv), 1e-6);
  let footprint = d * 2.0 * abs(params.projectY) / params.size.y;
  let origin = (params.inverseView * vec4f(position + normal * (1.5 * footprint), 1.0)).xyz;
  let n = min(params.samples, 4u);
  for (var k = 0u; k < n; k = k + 1u) {
    let s = samples[mlSampleIndex(cell.x, cell.y, k, sw, sh)];
    if (s.light == ML_NONE) {
      continue;
    }
    let row = lights[s.light & ML_SAMPLE_INDEX_MASK];
    if ((row.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) == 0u || row.virtualMap == ML_NONE) {
      continue;
    }
    let m = u32(vsmLocalMap(i32(row.virtualMap), mlVsmKind(row.kind), origin - row.position));
    let clip = vsmMaps[m].toLight * vec4f(origin, 1.0);
    if (!mlVsmInMap(clip)) {
      continue;
    }
    let mip = vsmLocalMip(mlVsmFootprint(origin), clip.w, vsmMaps[m].texel, vsmTrace.localBias);
    let pages = vsmMipPages(mip);
    let ndc = clip.xy / clip.w;
    let e = vsmMaps[m].table + u32(vsmLocalEntry(mip, vsmNdcPage(ndc.x, pages), vsmNdcPage(ndc.y, pages)));
    atomicOr(&requests[e >> 5u], 1u << (e & 31u));
    atomicAdd(&counters.pagesRequested, 1u);
  }
}
@group(0) @binding(7) var<storage, read> vsmMaps: array<VsmMap>;
@group(0) @binding(8) var<storage, read> vsmPageTable: array<VsmPageEntry>;
@group(0) @binding(9) var<storage, read> vsmLists: array<VsmList>;
@group(0) @binding(10) var<storage, read> vsmItems: array<VsmItem>;
@group(0) @binding(11) var vsmStaticPool: texture_depth_2d;
@group(0) @binding(12) var vsmCompositePool: texture_depth_2d;
@group(0) @binding(13) var<uniform> vsmTrace: MlVsmParams;
const ML_VSM_NOTHING: f32 = 2.0;
fn mlVsmStored(m: u32, mip: i32, clip: vec4f) -> f32 {
  let ndc = clip.xy / clip.w;
  var stored = ML_VSM_NOTHING;
  for (var k = mip; k < 8; k = k + 1) {
    let pages = vsmMipPages(k);
    let x = vsmNdcPage(ndc.x, pages);
    let y = vsmNdcPage(ndc.y, pages);
    let entry = vsmMaps[m].table + u32(vsmLocalEntry(k, x, y));
    let word = vsmPageTable[entry].staticPage;
    if ((word & (VSM_ALLOCATED | VSM_VALID)) == (VSM_ALLOCATED | VSM_VALID)) {
      let uv = (ndc * 0.5 + 0.5) * f32(pages) - vec2f(f32(x), f32(y));
      let texel = clamp(vec2i(floor(vec2f(uv.x, 1.0 - uv.y) * 128.0)), vec2i(0), vec2i(127));
      let c = vsmPageTable[entry].composite;
      let composite = c != VSM_NO_PAGE && c < vsmLists[VSM_LIST_COMPOSE].count && vsmItems[vsmLists[VSM_LIST_COMPOSE].first + c].entry == entry;
      if (composite) {
        let origin = vec2i(i32(c % vsmTrace.compositeColumns), i32(c / vsmTrace.compositeColumns)) * 128;
        stored = textureLoad(vsmCompositePool, origin + texel, 0);
      } else {
        let page = word & VSM_PAGE_MASK;
        let origin = vec2i(i32(page % vsmTrace.staticColumns), i32(page / vsmTrace.staticColumns)) * 128;
        stored = textureLoad(vsmStaticPool, origin + texel, 0);
      }
      break;
    }
  }
  return stored;
}
fn traceVirtualShadow(light: u32, origin: vec3f, goal: vec3f) -> MlTrace {
  let row = lights[light];
  if (row.virtualMap == ML_NONE) {
    return MlTrace(0.0, false);
  }
  let kind = mlVsmKind(row.kind);
  let first = i32(row.virtualMap);
  let m0 = u32(vsmLocalMap(first, kind, origin - row.position));
  let clip0 = vsmMaps[m0].toLight * vec4f(origin, 1.0);
  if (!mlVsmInMap(clip0)) {
    return MlTrace(0.0, false);
  }
  let mip = vsmLocalMip(mlVsmFootprint(origin), clip0.w, vsmMaps[m0].texel, vsmTrace.localBias);
  if (mlVsmStored(m0, mip, clip0) >= ML_VSM_NOTHING) {
    return MlTrace(0.0, false);
  }
  let toGoal = goal - origin;
  let distance = length(toGoal);
  let reach = mlVsmReach(distance, vsmLocalTexel(vsmMaps[m0].texel, clip0.w, mip));
  if (reach.x >= reach.y) {
    return MlTrace(0.0, true);
  }
  let dir = toGoal / distance;
  let jitter = mlVsmJitter(goal);
  let steps = max(vsmTrace.steps, 1u);
  var blocked = 0.0;
  for (var s = 0u; s < steps; s = s + 1u) {
    let w = origin + dir * vsmRayStep(s, steps, jitter, reach.x, reach.y);
    let m = u32(vsmLocalMap(first, kind, w - row.position));
    let clip = vsmMaps[m].toLight * vec4f(w, 1.0);
    if (mlVsmInMap(clip)) {
      blocked = max(blocked, select(0.0, 1.0, vsmRayBlocked(clip.z / clip.w, mlVsmStored(m, mip, clip))));
    }
  }
  return MlTrace(blocked, true);
}
@group(0) @binding(14) var fieldClipmap0: texture_3d<f32>;
@group(0) @binding(15) var fieldClipmap1: texture_3d<f32>;
@group(0) @binding(16) var fieldClipmap2: texture_3d<f32>;
@group(0) @binding(17) var fieldClipmap3: texture_3d<f32>;
@group(0) @binding(18) var<uniform> fieldUniforms: FieldUniforms;
@group(0) @binding(19) var<storage, read_write> fieldCounters: FieldCountersAtomic;
fn mlVolumeDepth(w: f32, slices: f32, start: f32, end: f32) -> f32 {
  var s: f32 = max(start, 1e-4);
  var e: f32 = max(end, s * 1.0001);
  var scale: f32 = (exp2(slices / 32.0) - 1.0) / (e - s);
  return s + (exp2(w / 32.0) - 1.0) / scale;
}
fn mlVolumePoint(cell: vec3f, jitter: vec3f, extent: vec3f, slices: f32) -> vec3f {
  return vec3f((cell.x + jitter.x) / extent.x, (cell.y + jitter.y) / extent.y, (cell.z + jitter.z) * slices / extent.z);
}
fn mlVolumeTexel(i: f32, j: f32, k: f32, halfX: f32, halfY: f32, tilesAcross: f32) -> vec2f {
  var ty: f32 = floor((k + 0.5) / tilesAcross);
  var tx: f32 = k - ty * tilesAcross;
  return vec2f(tx * halfX + i, ty * halfY + j);
}
fn mlVolumeStride(count: u32, candidates: u32) -> u32 {
  var c: u32 = max(candidates, 1u);
  return max(1u, (count + c - 1u) / c);
}
fn mlHenyeyGreenstein(cosTheta: f32, g: f32) -> f32 {
  var g2: f32 = g * g;
  var d: f32 = max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g2) / (12.566370614359172 * d * sqrt(d));
}
fn mlVolumeRatio(blocked: f32, all: f32) -> f32 {
  if (all <= 0.0) {
    return 1.0;
  }
  return clamp(1.0 - blocked / all, 0.0, 1.0);
}
fn mycoFroxelFalloff(offset: vec3f, ray: vec3f, slice: vec3f) -> f32 {
  var along: f32 = dot(offset, ray);
  var off: vec3f = offset - ray * along;
  var width: f32 = max(slice.z * slice.z, 1e-6);
  var q: f32 = dot(off, off) + width;
  var a: f32 = -slice.x - along;
  var b: f32 = slice.y - along;
  var angle: f32 = max(b - a, 1e-4) * sqrt(q);
  var share: f32 = width / q;
  return atan2(angle, q + a * b) / angle * (1.0 + share) + share * (q - a * b) / ((q + a * a) * (q + b * b));
}
fn mycoFroxelBeam(height: f32, squared: f32, tan2: f32, width: f32, cone: vec2f) -> f32 {
  var radius2: f32 = height * height * tan2 + width * width;
  var cosine2: f32 = 1.0 / (1.0 + tan2 * max(squared - height * height, 0.0) / radius2);
  var falls: f32 = clamp(sqrt(cosine2) * cone.x + cone.y, 0.0, 1.0);
  return falls * falls * cosine2 * tan2 / radius2 * clamp(0.5 + 0.5 * height / width, 0.0, 1.0);
}
fn mycoFroxelSpot(offset: vec3f, ray: vec3f, slice: vec3f, direction: vec3f, cone: vec2f) -> vec4f {
  var outer: f32 = 0.0;
  if (cone.x > 1e-4) {
    outer = -cone.y / cone.x;
  }
  var down: f32 = -dot(offset, direction);
  var squared: f32 = dot(offset, offset);
  if (outer < 0.02) {
    var wide: f32 = clamp(down / sqrt(max(squared, 1e-12)) * cone.x + cone.y, 0.0, 1.0);
    return vec4f(offset * -1.0, wide * wide * mycoFroxelFalloff(offset, ray, slice));
  }
  var whole: f32 = max(slice.x + slice.y, 1e-6);
  var width: f32 = max(slice.z, 1e-4);
  var k: f32 = outer * outer;
  var tan2: f32 = max(1.0 / k - 1.0, 1e-6);
  var turn: f32 = dot(ray, direction);
  var along: f32 = -dot(offset, ray);
  var a: f32 = turn * turn - k;
  if (abs(a) < 1e-6) {
    a = -1e-6;
  }
  var b: f32 = down * turn - k * along;
  var c: f32 = down * down - k * (squared - width * width);
  var d: f32 = b * b - a * c;
  var begins: f32 = -slice.x;
  var ends: f32 = slice.y;
  if (d > 0.0) {
    var q: f32 = -b - select(-1.0, 1.0, b >= 0.0) * sqrt(d);
    if (abs(q) < 1e-12) {
      q = 1e-12;
    }
    var first: f32 = min(q / a, c / q);
    var last: f32 = max(q / a, c / q);
    if (a < 0.0) {
      begins = max(begins, first);
      ends = min(ends, last);
    } else {
      if (turn > 0.0 && down + turn * first <= 0.0) {
        begins = max(begins, last);
      }
      if (turn <= 0.0 && down + turn * last <= 0.0) {
        ends = min(ends, first);
      }
    }
  } else {
    if (a < 0.0) {
      return vec4f(0.0, 0.0, 0.0, 0.0);
    }
  }
  if (turn > 1e-6) {
    begins = max(begins, (-width - down) / turn);
  } else {
    if (turn < -1e-6) {
      ends = min(ends, (-width - down) / turn);
    } else {
      if (down < -width) {
        return vec4f(0.0, 0.0, 0.0, 0.0);
      }
    }
  }
  if (ends <= begins) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }
  var mid: f32 = (begins + ends) * 0.5;
  var step: f32 = (ends - begins) * 0.38729833462;
  var near: f32 = mid - step;
  var away: f32 = mid + step;
  var light: f32 = mycoFroxelBeam(down + turn * mid, squared + (2.0 * along + mid) * mid, tan2, width, cone) * 8.0;
  light = light + mycoFroxelBeam(down + turn * near, squared + (2.0 * along + near) * near, tan2, width, cone) * 5.0;
  light = light + mycoFroxelBeam(down + turn * away, squared + (2.0 * along + away) * away, tan2, width, cone) * 5.0;
  var on: f32 = begins + (ends - begins) * slice.x / whole;
  var height: f32 = down + turn * on;
  var side: vec3f = ray * on - offset - direction * height;
  var under: f32 = max(height, width * 0.25);
  var pull: f32 = min(1.0, 0.95 * under * sqrt(tan2) / max(length(side), 1e-6));
  return vec4f(direction * under + side * pull, light * (ends - begins) / (18.0 * whole));
}
struct MlVolumeParams {
  columns: f32,
  rows: f32,
  slices: f32,
  start: f32,
  end: f32,
  anisotropy: f32,
  samples: f32,
  candidates: f32,
  extent: vec3f,
  tilesAcross: f32,
  jitter: vec3f,
  frame: f32,
}
@group(0) @binding(2) var<storage, read> vparams: MlVolumeParams;
@group(0) @binding(3) var volumeOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(66) var<storage, read_write> volumeCells: array<u32>;
@group(0) @binding(64) var cookieAtlas: texture_2d<f32>;
@group(0) @binding(65) var cookieSampler: sampler;
@group(0) @binding(4) var<storage, read> screenChain: array<vec2f>;
var<private> froxelStep: array<vec3f, 2>;
var<private> froxelSlice: vec3f;
var<private> froxelAsked: vec3f;
fn mlVolumeInScatter(light: MlLight, place: vec3f, vdir: vec3f) -> vec4f {
  if (light.kind == ML_LIGHT_AREA || light.ies != ML_NONE) {
    return vec4f(0.0);
  }
  let offset = light.position - place;
  var lit = vec4f(-offset, 0.0);
  if (light.kind == ML_LIGHT_SPOT) {
    lit = mycoFroxelSpot(offset, vdir, froxelSlice, light.direction, vec2f(light.coneScale, light.coneOffset));
  } else {
    lit.w = mycoFroxelFalloff(offset, vdir, froxelSlice);
  }
  let p = light.position + lit.xyz;
  let d2 = dot(lit.xyz, lit.xyz);
  let range = max(light.range, 1e-4);
  let att = lit.w * mlRangeWindow(d2, 1.0 / (range * range));
  if (att <= 0.0) {
    return vec4f(0.0);
  }
  froxelAsked = p;
  let l = -lit.xyz / max(sqrt(d2), 1e-4);
  var f = light.color * (att * mlHenyeyGreenstein(dot(vdir, l), vparams.anisotropy));
  if (light.cookie != ML_NONE) {
    f = f * mlLightCookie(light, light.position, light.axisX, light.axisY, light.direction, p, froxelStep[0], froxelStep[1], false);
  }
  return vec4f(f, mlLuminance(f));
}
fn volumeLightHitsBox(light: MlLight, boxMin: vec3f, boxMax: vec3f) -> bool {
  if (light.kind == ML_LIGHT_AREA || light.ies != ML_NONE) {
    return false;
  }
  let center = (params.view * vec4f(light.position, 1.0)).xyz;
  if (!mlSphereHitsBox(center, light.range, boxMin, boxMax)) {
    return false;
  }
  if (light.kind == ML_LIGHT_SPOT) {
    let dir = normalize((params.view * vec4f(light.direction, 0.0)).xyz);
    let cosHalf = clamp(-light.coneOffset / max(light.coneScale, 1e-6), -1.0, 1.0);
    return mlConeHitsBox(center, dir, cosHalf, sqrt(max(1.0 - cosHalf * cosHalf, 0.0)), light.range, boxMin, boxMax);
  }
  return true;
}
fn volumeSliceDepth(s: u32) -> f32 {
  return mlVolumeDepth(f32(s) * vparams.slices / max(vparams.extent.z, 1.0), vparams.slices, vparams.start, vparams.end);
}
@compute @workgroup_size(64)
fn grid(@builtin(workgroup_id) wid: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) l: u32) {
  let hx = u32(vparams.extent.x);
  let hy = u32(vparams.extent.y);
  let hz = u32(vparams.extent.z);
  let gx = (hx + 7u) / 8u;
  let gy = (hy + 7u) / 8u;
  let gz = (hz + 7u) / 8u;
  let cell = wid.x + wid.y * groups.x;
  if (cell >= gx * gy * gz) {
    return;
  }
  let c = vec3u(cell % gx, (cell / gx) % gy, cell / (gx * gy));
  let p0 = (vec2f(c.xy * 8u) - 1.0) / vparams.extent.xy * params.size;
  let p1 = (vec2f((c.xy + 1u) * 8u) + 1.0) / vparams.extent.xy * params.size;
  let ends = volumeSliceDepth((c.z + 1u) * 8u);
  let wide = ends * 2.0 * abs(params.projectX) / max(vparams.extent.x, 1.0);
  let z0 = max(volumeSliceDepth(c.z * 8u) - wide, 0.0);
  let z1 = ends + wide;
  let boxMin = mlCellBoxMin(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let boxMax = mlCellBoxMax(p0, p1, z0, z1, params.size, params.projectX, params.projectY);
  let first = cell * 512u;
  var found = 0u;
  for (var base = 0u; base < params.lightCount; base = base + 64u) {
    let i = base + l;
    var hit = 0u;
    if (i < params.lightCount && volumeLightHitsBox(lights[i], boxMin, boxMax)) {
      hit = 1u;
    }
    let at = found + prefix(l, hit);
    if (hit == 1u && at < 511u) {
      volumeCells[first + 1u + at] = i;
    }
    found = found + scan[63u];
  }
  if (l == 0u) {
    volumeCells[first] = min(found, 511u);
  }
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * 64u;
  let hx = u32(vparams.extent.x);
  let hy = u32(vparams.extent.y);
  let hz = u32(vparams.extent.z);
  if (i >= hx * hy * hz) {
    return;
  }
  let frame = u32(vparams.frame);
  let cell = vec3f(f32(i % hx), f32((i / hx) % hy), f32(i / (hx * hy)));
  let uvw = mlVolumePoint(cell, vparams.jitter, vparams.extent, vparams.slices);
  let z = mlVolumeDepth(uvw.z, vparams.slices, vparams.start, vparams.end);
  let pv = mlViewRay(uvw.x * params.size.x, uvw.y * params.size.y, params.size, params.projectX, params.projectY) * z;
  let p = (params.inverseView * vec4f(pv, 1.0)).xyz;
  let vdir = normalize(p - params.inverseView[3].xyz);
  froxelStep[0] = params.inverseView[0].xyz * (z * 2.0 * params.projectX / max(vparams.extent.x, 1.0));
  froxelStep[1] = params.inverseView[1].xyz * (z * 2.0 * params.projectY / max(vparams.extent.y, 1.0));
  let steep = length(pv) / max(z, 1e-4);
  froxelSlice = vec3f((z - volumeSliceDepth(u32(cell.z))) * steep, (volumeSliceDepth(u32(cell.z) + 1u) - z) * steep, length(froxelStep[0]) * 0.75);
  let n = min(u32(vparams.samples), 4u);
  let gx = (hx + 7u) / 8u;
  let gy = (hy + 7u) / 8u;
  let cv = vec3u(cell) / 8u;
  let first = (cv.x + gx * (cv.y + gy * cv.z)) * 512u;
  let count = volumeCells[first];
  let stride = mlVolumeStride(count, u32(vparams.candidates));
  var picks: array<vec4f, 4>;
  for (var k = 0u; k < n; k = k + 1u) {
    picks[k] = mlReservoirStart(mlSampleNumber(mlHashNumber(i, 1u, 0u, frame), k, n));
  }
  var open = vec3f(0.0);
  var weight = 0.0;
  for (var j = min(u32(mlHashNumber(i, 2u, 0u, frame) * f32(stride)), stride - 1u); j < count; j = j + stride) {
    let index = volumeCells[first + 1u + j];
    let light = lights[index];
    let f = mlVolumeInScatter(light, p, vdir);
    open = open + f.xyz * unpack2x16float(light.flags).y;
    weight = weight + f.w;
    if ((light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) != 0u) {
      for (var k = 0u; k < n; k = k + 1u) {
        picks[k] = mlReservoirStep(picks[k], f32(index), f.w);
      }
    }
  }
  var blocked = vec3f(0.0);
  var blockedWeight = 0.0;
  for (var k = 0u; k < n; k = k + 1u) {
    let r = picks[k];
    if (r.x <= 0.0 || r.z < 0.0) {
      continue;
    }
    let index = u32(r.z);
    let light = lights[index];
    let f = mlVolumeInScatter(light, p, vdir);
    let asked = froxelAsked;
    var goal = light.position;
    if (light.sourceRadius > 0.0) {
      goal = goal + mlSpherePoint(mlHashNumber(i, 3u, k, frame), mlHashNumber(i, 4u, k, frame)) * light.sourceRadius;
    }
    let visible = traceVisibility(index, (light.flags & ML_LIGHT_FLAG_VIRTUAL_MAP) != 0u, asked, mlShortenGoal(asked, goal, 0.05), 0.0).x;
    let part = (1.0 - visible) * r.x / f32(n);
    blocked = blocked + f.xyz * (unpack2x16float(light.flags).y * part / max(f.w, 1e-20));
    blockedWeight = blockedWeight + part;
  }
  let shadowed = (open - blocked) * f32(stride);
  let texel = mlVolumeTexel(cell.x, cell.y, cell.z, vparams.extent.x, vparams.extent.y, vparams.tilesAcross);
  textureStore(volumeOut, vec2i(texel), vec4f(shadowed, mlVolumeRatio(blockedWeight, weight)));
}
@group(0) @binding(5) var fieldClipmap0: texture_3d<f32>;
@group(0) @binding(6) var fieldClipmap1: texture_3d<f32>;
@group(0) @binding(7) var fieldClipmap2: texture_3d<f32>;
@group(0) @binding(8) var fieldClipmap3: texture_3d<f32>;
@group(0) @binding(9) var<uniform> fieldUniforms: FieldUniforms;
@group(0) @binding(10) var<storage, read_write> fieldCounters: FieldCountersAtomic;
@group(0) @binding(5) var<storage, read> vsmMaps: array<VsmMap>;
@group(0) @binding(6) var<storage, read> vsmPageTable: array<VsmPageEntry>;
@group(0) @binding(7) var<storage, read> vsmLists: array<VsmList>;
@group(0) @binding(8) var<storage, read> vsmItems: array<VsmItem>;
@group(0) @binding(9) var vsmStaticPool: texture_depth_2d;
@group(0) @binding(10) var vsmCompositePool: texture_depth_2d;
@group(0) @binding(11) var<uniform> vsmTrace: MlVsmParams;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * 64u;
  let hx = u32(vparams.extent.x);
  let hy = u32(vparams.extent.y);
  let hz = u32(vparams.extent.z);
  if (i >= hx * hy * hz) {
    return;
  }
  let frame = u32(vparams.frame);
  let cell = vec3f(f32(i % hx), f32((i / hx) % hy), f32(i / (hx * hy)));
  let uvw = mlVolumePoint(cell, vparams.jitter, vparams.extent, vparams.slices);
  let z = mlVolumeDepth(uvw.z, vparams.slices, vparams.start, vparams.end);
  let pv = mlViewRay(uvw.x * params.size.x, uvw.y * params.size.y, params.size, params.projectX, params.projectY) * z;
  let p = (params.inverseView * vec4f(pv, 1.0)).xyz;
  let vdir = normalize(p - params.inverseView[3].xyz);
  froxelStep[0] = params.inverseView[0].xyz * (z * 2.0 * params.projectX / max(vparams.extent.x, 1.0));
  froxelStep[1] = params.inverseView[1].xyz * (z * 2.0 * params.projectY / max(vparams.extent.y, 1.0));
  let steep = length(pv) / max(z, 1e-4);
  froxelSlice = vec3f((z - volumeSliceDepth(u32(cell.z))) * steep, (volumeSliceDepth(u32(cell.z) + 1u) - z) * steep, length(froxelStep[0]) * 0.75);
  mlVsmFootprintScale = params.size.y / max(vparams.extent.y, 1.0);
  let n = min(u32(vparams.samples), 4u);
  let gx = (hx + 7u) / 8u;
  let gy = (hy + 7u) / 8u;
  let cv = vec3u(cell) / 8u;
  let first = (cv.x + gx * (cv.y + gy * cv.z)) * 512u;
  let count = volumeCells[first];
  let stride = mlVolumeStride(count, u32(vparams.candidates));
  var picks: array<vec4f, 4>;
  for (var k = 0u; k < n; k = k + 1u) {
    picks[k] = mlReservoirStart(mlSampleNumber(mlHashNumber(i, 1u, 0u, frame), k, n));
  }
  var open = vec3f(0.0);
  var weight = 0.0;
  for (var j = min(u32(mlHashNumber(i, 2u, 0u, frame) * f32(stride)), stride - 1u); j < count; j = j + stride) {
    let index = volumeCells[first + 1u + j];
    let light = lights[index];
    let f = mlVolumeInScatter(light, p, vdir);
    open = open + f.xyz * unpack2x16float(light.flags).y;
    weight = weight + f.w;
    if ((light.flags & ML_LIGHT_FLAG_CASTS_SHADOWS) != 0u) {
      for (var k = 0u; k < n; k = k + 1u) {
        picks[k] = mlReservoirStep(picks[k], f32(index), f.w);
      }
    }
  }
  var blocked = vec3f(0.0);
  var blockedWeight = 0.0;
  for (var k = 0u; k < n; k = k + 1u) {
    let r = picks[k];
    if (r.x <= 0.0 || r.z < 0.0) {
      continue;
    }
    let index = u32(r.z);
    let light = lights[index];
    let f = mlVolumeInScatter(light, p, vdir);
    let asked = froxelAsked;
    var goal = light.position;
    if (light.sourceRadius > 0.0) {
      goal = goal + mlSpherePoint(mlHashNumber(i, 3u, k, frame), mlHashNumber(i, 4u, k, frame)) * light.sourceRadius;
    }
    let visible = traceVisibility(index, (light.flags & ML_LIGHT_FLAG_VIRTUAL_MAP) != 0u, asked, mlShortenGoal(asked, goal, 0.05), 0.0).x;
    let part = (1.0 - visible) * r.x / f32(n);
    blocked = blocked + f.xyz * (unpack2x16float(light.flags).y * part / max(f.w, 1e-20));
    blockedWeight = blockedWeight + part;
  }
  let shadowed = (open - blocked) * f32(stride);
  let texel = mlVolumeTexel(cell.x, cell.y, cell.z, vparams.extent.x, vparams.extent.y, vparams.tilesAcross);
  textureStore(volumeOut, vec2i(texel), vec4f(shadowed, mlVolumeRatio(blockedWeight, weight)));
}
@group(0) @binding(12) var fieldClipmap0: texture_3d<f32>;
@group(0) @binding(13) var fieldClipmap1: texture_3d<f32>;
@group(0) @binding(14) var fieldClipmap2: texture_3d<f32>;
@group(0) @binding(15) var fieldClipmap3: texture_3d<f32>;
@group(0) @binding(16) var<uniform> fieldUniforms: FieldUniforms;
@group(0) @binding(17) var<storage, read_write> fieldCounters: FieldCountersAtomic;
const ML_TAPS = 12u;
