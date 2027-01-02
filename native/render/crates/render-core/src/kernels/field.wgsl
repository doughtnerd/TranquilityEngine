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
fn fieldSdBox(p: vec3f) -> f32 {
  let q = abs(p) - vec3f(0.5);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}
fn fieldSdSphere(p: vec3f) -> f32 {
  return length(p) - 0.5;
}
fn fieldSdCapsule(p: vec3f) -> f32 {
  return length(vec3f(p.x, p.y - clamp(p.y, -0.5, 0.5), p.z)) - 0.5;
}
fn fieldSdCylinder(p: vec3f) -> f32 {
  let d = vec2f(length(p.xz) - 0.5, abs(p.y) - 1.0);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
fn fieldSdPlaneSheet(p: vec3f, thickness: f32) -> f32 {
  return length(vec3f(max(abs(p.x) - 5.0, 0.0), p.y, max(abs(p.z) - 5.0, 0.0))) - thickness;
}
fn fieldSdQuadSheet(p: vec3f, thickness: f32) -> f32 {
  return length(vec3f(max(abs(p.x) - 0.5, 0.0), max(abs(p.y) - 0.5, 0.0), p.z)) - thickness;
}
fn fieldShapeHalf(kind: u32) -> vec3f {
  switch kind {
    case FIELD_SOURCE_CAPSULE: { return vec3f(0.5, 1.0, 0.5); }
    case FIELD_SOURCE_CYLINDER: { return vec3f(0.5, 1.0, 0.5); }
    case FIELD_SOURCE_PLANE: { return vec3f(5.0, 0.0, 5.0); }
    case FIELD_SOURCE_QUAD: { return vec3f(0.5, 0.5, 0.0); }
    default: { return vec3f(0.5); }
  }
}
fn fieldSdShape(kind: u32, p: vec3f, thickness: f32) -> f32 {
  switch kind {
    case FIELD_SOURCE_BOX: { return fieldSdBox(p); }
    case FIELD_SOURCE_SPHERE: { return fieldSdSphere(p); }
    case FIELD_SOURCE_CAPSULE: { return fieldSdCapsule(p); }
    case FIELD_SOURCE_CYLINDER: { return fieldSdCylinder(p); }
    case FIELD_SOURCE_PLANE: { return fieldSdPlaneSheet(p, thickness); }
    case FIELD_SOURCE_QUAD: { return fieldSdQuadSheet(p, thickness); }
    default: { return 1e9; }
  }
}
fn fieldHeightfieldDistance(y: f32, height: f32, gradient: vec2f) -> f32 {
  return (y - height) / sqrt(1.0 + dot(gradient, gradient));
}
const FIELD_MERGE_BAND: f32 = 4.0;
const FIELD_MERGE_MARGIN: f32 = 8.0;
fn fieldWorldBrick(texel: i32, origin: i32, count: i32) -> i32 {
  return origin + (((texel - origin) % count) + count) % count;
}
fn fieldEncode(metres: f32, voxel: f32) -> f32 {
  return clamp(metres / (voxel * FIELD_MERGE_BAND), -1.0, 1.0) * 0.5 + 0.5;
}
fn fieldDecode(value: f32, voxel: f32) -> f32 {
  return (value * 2.0 - 1.0) * FIELD_MERGE_BAND * voxel;
}
fn fieldByte(value: f32) -> u32 {
  return u32(clamp(floor(value * 255.0 + 0.5), 0.0, 255.0));
}
fn fieldLevelCap(voxel: f32) -> f32 {
  return FIELD_MERGE_MARGIN * voxel;
}
fn fieldBoxDistance(p: vec3f, lo: vec3f, hi: vec3f) -> f32 {
  return length(max(max(lo - p, p - hi), vec3f(0.0)));
}
fn fieldBoxGap(aLo: vec3f, aHi: vec3f, bLo: vec3f, bHi: vec3f) -> f32 {
  return length(max(max(aLo - bHi, bLo - aHi), vec3f(0.0)));
}
fn fieldInstanceBound(local: f32, scaleMin: f32, boxDistance: f32) -> f32 {
  if (boxDistance <= 0.0) {
    return local * scaleMin;
  }
  return max(local * scaleMin, boxDistance);
}
fn fieldOwnBoxDistance(over: vec3f, x: vec3f, y: vec3f, z: vec3f) -> f32 {
  var lengths: vec3f = vec3f(length(x), length(y), length(z));
  var past: vec3f = over / max(lengths, vec3f(1.0e-9));
  var shear: f32 = max(abs(dot(x, y)) / max(lengths.x * lengths.y, 1.0e-18), max(abs(dot(y, z)) / max(lengths.y * lengths.z, 1.0e-18), abs(dot(z, x)) / max(lengths.z * lengths.x, 1.0e-18)));
  if (shear > 0.001) {
    return max(past.x, max(past.y, past.z));
  }
  return length(past);
}
fn fieldMeshLocal(value: f32, meshVoxel: f32, outside: f32) -> f32 {
  return fieldDecode(value, meshVoxel) - outside;
}
fn fieldUseMeshMip(clipmap: u32, entryFlags: u32) -> bool {
  return clipmap >= 2u || (entryFlags & 1u) == 0u;
}
fn fieldSkipSmall(clipmap: u32, extent: f32, voxel: f32) -> bool {
  return clipmap >= 2u && extent < voxel;
}
fn fieldSheetThickness(voxel: f32, scaleMin: f32) -> f32 {
  return 0.5 * voxel / max(scaleMin, 1.0e-6);
}
fn fieldSheetBoxDistance(boxDistance: f32, voxel: f32) -> f32 {
  return max(boxDistance - 0.5 * voxel, 0.0);
}
fn fieldKeepFine(gap: f32, centre: f32, halfDiag: f32, voxel: f32) -> bool {
  return gap <= FIELD_MERGE_BAND * voxel && centre - halfDiag <= FIELD_MERGE_BAND * voxel;
}
fn fieldKeepAny(gap: f32, centre: f32, halfDiag: f32, voxel: f32) -> bool {
  return gap <= FIELD_MERGE_MARGIN * voxel && centre - halfDiag <= FIELD_MERGE_MARGIN * voxel;
}
struct MergeParams {
  originBrick: vec3i,
  clipmap: u32,
  voxel: f32,
  bricksPerAxis: u32,
  firstBrick: u32,
  pending: u32,
  count: u32,
}
@group(0) @binding(0) var<uniform> params: MergeParams;
@group(0) @binding(1) var<storage, read> instances: array<FieldInstance>;
@group(0) @binding(2) var<storage, read> entries: array<FieldEntry>;
@group(0) @binding(3) var<storage, read> bricks: array<FieldBrick>;
@group(0) @binding(4) var<storage, read> pairs: array<u32>;
@group(0) @binding(5) var<storage, read_write> stash: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: FieldCountersAtomic;
@group(0) @binding(7) var<storage, read> heightmaps: array<FieldHeightmap>;
@group(0) @binding(8) var<storage, read> heights: array<f32>;
@group(0) @binding(9) var atlasSampler: sampler;
@group(0) @binding(10) var atlasPage0: texture_3d<f32>;
@group(0) @binding(11) var atlasPage1: texture_3d<f32>;
@group(0) @binding(12) var atlasPage2: texture_3d<f32>;
@group(0) @binding(13) var atlasPage3: texture_3d<f32>;
@group(0) @binding(14) var atlasPage4: texture_3d<f32>;
@group(0) @binding(15) var atlasPage5: texture_3d<f32>;
@group(0) @binding(16) var atlasPage6: texture_3d<f32>;
@group(0) @binding(17) var atlasPage7: texture_3d<f32>;
@group(0) @binding(18) var fieldOut0: texture_storage_3d<r8unorm, write>;
@group(0) @binding(19) var fieldOut1: texture_storage_3d<r8unorm, write>;
@group(0) @binding(20) var fieldOut2: texture_storage_3d<r8unorm, write>;
const MERGE_LIST: u32 = 256u;
var<workgroup> fineList: array<u32, 256>;
var<workgroup> anyList: array<u32, 256>;
var<workgroup> fineCount: atomic<u32>;
var<workgroup> anyCount: atomic<u32>;
var<workgroup> mip1Bytes: array<u32, 64>;
var<workgroup> mip2Bytes: array<u32, 8>;
fn mergeIsMoving(row: u32) -> bool {
  return (instances[row].flags & FIELD_INSTANCE_FLAG_MOVING) != 0u;
}
fn mergeAt(p: vec3f, voxel: f32, cap: f32, fine: bool, brick: FieldBrick, fromStash: bool) -> vec2f {
  var still = cap;
  var moving = cap;
  let kept = select(atomicLoad(&anyCount), atomicLoad(&fineCount), fine);
  if (kept <= MERGE_LIST) {
    for (var i = 0u; i < kept; i++) {
      let row = select(anyList[i], fineList[i], fine);
      let d = fieldInstanceDistance(row, p, voxel, cap, params.clipmap);
      if (mergeIsMoving(row)) { moving = min(moving, d); } else { still = min(still, d); }
    }
  } else {
    for (var i = 0u; i < brick.pairs; i++) {
      let row = pairs[brick.firstPair + i];
      if (fromStash && !mergeIsMoving(row)) { continue; }
      let d = fieldInstanceDistance(row, p, voxel, cap, params.clipmap);
      if (mergeIsMoving(row)) { moving = min(moving, d); } else { still = min(still, d); }
    }
  }
  return vec2f(still, moving);
}
fn mergeStashByte(slot: u32, word: u32, byteIndex: u32) -> f32 {
  return f32((stash[slot * FIELD_STASH_BRICK_WORDS + word] >> (byteIndex * 8u)) & 0xffu) / 255.0;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let index = wid.y * 65535u + wid.x;
  if (index >= params.count) { return; }
  let brick = bricks[params.firstBrick + index];
  let coord = fieldUnpackBrickCoord(brick.coord);
  let fromStash = (brick.coord & FIELD_BRICK_FROM_STASH) != 0u;
  let stashStill = (brick.coord & FIELD_BRICK_STASH_STILL) != 0u;
  let restore = (brick.coord & FIELD_BRICK_RESTORE) != 0u;
  let B = i32(params.bricksPerAxis);
  let worldBrick = vec3i(
    fieldWorldBrick(i32(coord.x), params.originBrick.x, B),
    fieldWorldBrick(i32(coord.y), params.originBrick.y, B),
    fieldWorldBrick(i32(coord.z), params.originBrick.z, B));
  let voxel = params.voxel;
  let cap = fieldLevelCap(voxel);
  let lo = vec3f(worldBrick * i32(FIELD_BRICK_VOXELS)) * voxel;
  let hi = lo + vec3f(f32(FIELD_BRICK_VOXELS) * voxel);
  let centre = (lo + hi) * 0.5;
  let halfDiagonal = length(hi - lo) * 0.5;
  if (lid == 0u) {
    atomicStore(&fineCount, 0u);
    atomicStore(&anyCount, 0u);
    if (index == 0u) { atomicAdd(&counters.bricksPending, params.pending); }
  }
  workgroupBarrier();
  if (!restore) {
    for (var i = lid; i < brick.pairs; i += 64u) {
      let row = pairs[brick.firstPair + i];
      if (fromStash && !mergeIsMoving(row)) { continue; }
      let inst = instances[row];
      let gap = fieldBoxGap(inst.boxMin, inst.boxMax, lo, hi);
      let atCentre = fieldInstanceDistance(row, centre, voxel, halfDiagonal + cap, params.clipmap);
      if (fieldKeepAny(gap, atCentre, halfDiagonal, voxel)) {
        let a = atomicAdd(&anyCount, 1u);
        if (a < MERGE_LIST) { anyList[a] = row; }
        if (fieldKeepFine(gap, atCentre, halfDiagonal, voxel)) {
          let f = atomicAdd(&fineCount, 1u);
          if (f < MERGE_LIST) { fineList[f] = row; }
        }
      }
    }
  }
  workgroupBarrier();
  let row0 = vec3i(0, i32(lid % 8u), i32(lid / 8u));
  let texel0 = vec3i(coord.xyz) * i32(FIELD_BRICK_VOXELS);
  let base = brick.stash * FIELD_STASH_BRICK_WORDS;
  var packed = vec2u(0u, 0u);
  for (var x = 0u; x < 8u; x++) {
    let local = row0 + vec3i(i32(x), 0, 0);
    var value = 0.0;
    var still = 0.0;
    if (restore) {
      value = mergeStashByte(brick.stash, lid * 2u + x / 4u, x % 4u);
    } else {
      let p = (vec3f(worldBrick * i32(FIELD_BRICK_VOXELS) + local) + vec3f(0.5)) * voxel;
      var d = mergeAt(p, voxel, cap, true, brick, fromStash);
      if (fromStash) { d.x = fieldDecode(mergeStashByte(brick.stash, lid * 2u + x / 4u, x % 4u), voxel); }
      still = fieldEncode(d.x, voxel);
      value = fieldEncode(min(d.x, d.y), voxel);
    }
    textureStore(fieldOut0, texel0 + local, vec4f(value, 0.0, 0.0, 1.0));
    if (x < 4u) { packed.x |= fieldByte(still) << (x * 8u); } else { packed.y |= fieldByte(still) << ((x - 4u) * 8u); }
  }
  if (stashStill) {
    stash[base + lid * 2u] = packed.x;
    stash[base + lid * 2u + 1u] = packed.y;
  }
  let local1 = vec3i(i32(lid % 4u), i32((lid / 4u) % 4u), i32(lid / 16u));
  let voxel1 = voxel * 2.0;
  var value1 = 0.0;
  var still1 = 0.0;
  if (restore) {
    value1 = mergeStashByte(brick.stash, FIELD_STASH_MIP1 + lid / 4u, lid % 4u);
  } else {
    let p = (vec3f(worldBrick * 4 + local1) + vec3f(0.5)) * voxel1;
    var d = mergeAt(p, voxel1, cap, false, brick, fromStash);
    if (fromStash) { d.x = fieldDecode(mergeStashByte(brick.stash, FIELD_STASH_MIP1 + lid / 4u, lid % 4u), voxel1); }
    still1 = fieldEncode(d.x, voxel1);
    value1 = fieldEncode(min(d.x, d.y), voxel1);
  }
  textureStore(fieldOut1, vec3i(coord.xyz) * 4 + local1, vec4f(value1, 0.0, 0.0, 1.0));
  mip1Bytes[lid] = fieldByte(still1);
  if (lid < 8u) {
    let local2 = vec3i(i32(lid % 2u), i32((lid / 2u) % 2u), i32(lid / 4u));
    let voxel2 = voxel * 4.0;
    var value2 = 0.0;
    var still2 = 0.0;
    if (restore) {
      value2 = mergeStashByte(brick.stash, FIELD_STASH_MIP2 + lid / 4u, lid % 4u);
    } else {
      let p = (vec3f(worldBrick * 2 + local2) + vec3f(0.5)) * voxel2;
      var d = mergeAt(p, voxel2, cap, false, brick, fromStash);
      if (fromStash) { d.x = fieldDecode(mergeStashByte(brick.stash, FIELD_STASH_MIP2 + lid / 4u, lid % 4u), voxel2); }
      still2 = fieldEncode(d.x, voxel2);
      value2 = fieldEncode(min(d.x, d.y), voxel2);
    }
    textureStore(fieldOut2, vec3i(coord.xyz) * 2 + local2, vec4f(value2, 0.0, 0.0, 1.0));
    mip2Bytes[lid] = fieldByte(still2);
  }
  workgroupBarrier();
  if (stashStill) {
    if (lid < 16u) {
      let b = lid * 4u;
      stash[base + FIELD_STASH_MIP1 + lid] = mip1Bytes[b] | (mip1Bytes[b + 1u] << 8u) | (mip1Bytes[b + 2u] << 16u) | (mip1Bytes[b + 3u] << 24u);
    } else if (lid < 18u) {
      let b = (lid - 16u) * 4u;
      stash[base + FIELD_STASH_MIP2 + lid - 16u] = mip2Bytes[b] | (mip2Bytes[b + 1u] << 8u) | (mip2Bytes[b + 2u] << 16u) | (mip2Bytes[b + 3u] << 24u);
    }
  }
  if (lid == 0u) {
    if (restore) {
      atomicAdd(&counters.bricksRestored, 1u);
    } else {
      atomicAdd(&counters.bricksMerged, 1u);
      atomicAdd(&counters.pairsTested, brick.pairs);
      atomicAdd(&counters.pairsKept, atomicLoad(&anyCount));
      atomicAdd(&counters.voxelsWritten, 584u);
    }
    if (stashStill) { atomicAdd(&counters.bricksStashed, 1u); }
  }
}
const FIELD_INSTANCE_FAR: f32 = 1e+9;
fn fieldAtlasAt(page: u32, uvw: vec3f) -> f32 {
  switch page {
    case 0u: { return textureSampleLevel(atlasPage0, atlasSampler, uvw, 0.0).x; }
    case 1u: { return textureSampleLevel(atlasPage1, atlasSampler, uvw, 0.0).x; }
    case 2u: { return textureSampleLevel(atlasPage2, atlasSampler, uvw, 0.0).x; }
    case 3u: { return textureSampleLevel(atlasPage3, atlasSampler, uvw, 0.0).x; }
    case 4u: { return textureSampleLevel(atlasPage4, atlasSampler, uvw, 0.0).x; }
    case 5u: { return textureSampleLevel(atlasPage5, atlasSampler, uvw, 0.0).x; }
    case 6u: { return textureSampleLevel(atlasPage6, atlasSampler, uvw, 0.0).x; }
    case 7u: { return textureSampleLevel(atlasPage7, atlasSampler, uvw, 0.0).x; }
    default: { return 1.0; }
  }
}
fn fieldMeshLocalAt(entry: FieldEntry, local: vec3f, useMip: bool) -> f32 {
  var page = entry.page;
  var texel = entry.texel;
  var dims = entry.dims;
  var voxel = entry.voxel;
  if (useMip || page == FIELD_NONE) {
    page = entry.mipPage;
    texel = entry.mipTexel;
    dims = (entry.dims + vec3u(1u)) / 2u;
    voxel = entry.voxel * 2.0;
  }
  if (page == FIELD_NONE) {
    return FIELD_INSTANCE_FAR;
  }
  let c = (local - entry.localMin) / voxel - vec3f(0.5);
  let clamped = clamp(c, vec3f(0.0), vec3f(dims) - vec3f(1.0));
  let outside = length(c - clamped) * voxel;
  let uvw = (vec3f(texel) + clamped + vec3f(0.5)) / f32(FIELD_ATLAS_PAGE_SIZE);
  return fieldMeshLocal(fieldAtlasAt(page, uvw), voxel, outside);
}
fn fieldHeightmapAt(map: FieldHeightmap, local: vec3f) -> f32 {
  let columns = f32(map.columns);
  let rows = f32(map.rows);
  let fx = clamp(local.x / map.cell, 0.0, columns - 1.0);
  let fz = clamp(local.z / map.cell, 0.0, rows - 1.0);
  let x0 = min(u32(floor(fx)), map.columns - 2u);
  let z0 = min(u32(floor(fz)), map.rows - 2u);
  let tx = fx - f32(x0);
  let tz = fz - f32(z0);
  let at = map.first + z0 * map.columns + x0;
  let h00 = heights[at];
  let h10 = heights[at + 1u];
  let h01 = heights[at + map.columns];
  let h11 = heights[at + map.columns + 1u];
  let h = mix(mix(h00, h10, tx), mix(h01, h11, tx), tz);
  let gradient = vec2f(mix(h10 - h00, h11 - h01, tz), mix(h01 - h00, h11 - h10, tx)) / map.cell;
  return fieldHeightfieldDistance(local.y, h, gradient);
}
fn fieldInstanceDistance(row: u32, p: vec3f, voxel: f32, cap: f32, clipmap: u32) -> f32 {
  let inst = instances[row];
  let kind = inst.source >> FIELD_SOURCE_KIND_SHIFT;
  var boxDistance = fieldBoxDistance(p, inst.boxMin, inst.boxMax);
  if (kind == FIELD_SOURCE_PLANE || kind == FIELD_SOURCE_QUAD) {
    boxDistance = fieldSheetBoxDistance(boxDistance, voxel);
  }
  if (boxDistance >= cap) {
    return boxDistance;
  }
  let p1 = vec4f(p, 1.0);
  let local = vec3f(dot(inst.worldToLocal[0], p1), dot(inst.worldToLocal[1], p1), dot(inst.worldToLocal[2], p1));
  let index = inst.source & FIELD_SOURCE_INDEX_MASK;
  var d = FIELD_INSTANCE_FAR;
  var over = vec3f(0.0);
  if (kind == FIELD_SOURCE_MESH) {
    if (index < arrayLength(&entries)) {
      let entry = entries[index];
      d = fieldMeshLocalAt(entry, local, fieldUseMeshMip(clipmap, entry.flags));
      over = max(max(entry.localMin - local, local - entry.localMin - vec3f(entry.dims) * entry.voxel), vec3f(0.0));
    }
  } else if (kind == FIELD_SOURCE_HEIGHTMAP) {
    d = fieldHeightmapAt(heightmaps[index], local);
  } else if (kind != FIELD_SOURCE_NONE) {
    d = fieldSdShape(kind, local, fieldSheetThickness(voxel, inst.scaleMin));
    over = max(abs(local) - fieldShapeHalf(kind), vec3f(0.0));
  }
  if (d >= FIELD_INSTANCE_FAR * 0.5) {
    return FIELD_INSTANCE_FAR;
  }
  var own = fieldOwnBoxDistance(over, inst.worldToLocal[0].xyz, inst.worldToLocal[1].xyz, inst.worldToLocal[2].xyz);
  if (kind == FIELD_SOURCE_PLANE || kind == FIELD_SOURCE_QUAD) {
    own = fieldSheetBoxDistance(own, voxel);
  }
  return fieldInstanceBound(d, inst.scaleMin, max(boxDistance, own));
}
fn fieldUnpackBrickCoord(coord: u32) -> vec4u {
  return vec4u(
    coord & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_AXIS_BITS) & FIELD_BRICK_AXIS_MASK,
    (coord >> (2u * FIELD_BRICK_AXIS_BITS)) & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_CLIPMAP_SHIFT) & FIELD_BRICK_CLIPMAP_MASK);
}
