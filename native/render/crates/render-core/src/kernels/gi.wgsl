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
@group(0) @binding(18) var<storage, read> instances: array<FieldInstance>;
@group(0) @binding(19) var<storage, read> entries: array<FieldEntry>;
@group(0) @binding(20) var<storage, read> heightmaps: array<FieldHeightmap>;
@group(0) @binding(21) var<storage, read> heights: array<f32>;
@group(0) @binding(22) var atlasSampler: sampler;
@group(0) @binding(23) var atlasPage0: texture_3d<f32>;
@group(0) @binding(24) var atlasPage1: texture_3d<f32>;
@group(0) @binding(25) var atlasPage2: texture_3d<f32>;
@group(0) @binding(26) var atlasPage3: texture_3d<f32>;
@group(0) @binding(27) var atlasPage4: texture_3d<f32>;
@group(0) @binding(28) var atlasPage5: texture_3d<f32>;
@group(0) @binding(29) var atlasPage6: texture_3d<f32>;
@group(0) @binding(30) var atlasPage7: texture_3d<f32>;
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
@group(0) @binding(100) var fieldClipmap0: texture_3d<f32>;
@group(0) @binding(101) var fieldClipmap1: texture_3d<f32>;
@group(0) @binding(102) var fieldClipmap2: texture_3d<f32>;
@group(0) @binding(103) var fieldClipmap3: texture_3d<f32>;
@group(0) @binding(104) var fieldSampler: sampler;
@group(0) @binding(105) var<uniform> fieldUniforms: FieldUniforms;
@group(0) @binding(106) var<storage, read_write> fieldCounters: FieldCountersAtomic;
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
fn fieldSampleOf(k: u32, level: u32, p: vec3f) -> f32 {
  let c = fieldUniforms.clipmaps[k];
  let uvw = p * (c.invVoxel / f32(c.size));
  let lod = f32(level);
  var v = 0.0;
  switch k {
    case 0u: { v = textureSampleLevel(fieldClipmap0, fieldSampler, uvw, lod).x; }
    case 1u: { v = textureSampleLevel(fieldClipmap1, fieldSampler, uvw, lod).x; }
    case 2u: { v = textureSampleLevel(fieldClipmap2, fieldSampler, uvw, lod).x; }
    default: { v = textureSampleLevel(fieldClipmap3, fieldSampler, uvw, lod).x; }
  }
  return fieldMetres(v, c.voxel * f32(1u << level));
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
struct FieldVisibility {
  blocked: f32,
  known: bool,
}
struct FieldHit {
  t: f32,
  hit: bool,
  steps: u32,
}
const FIELD_FAR: f32 = 1.0e9;
fn traceDistanceField(origin: vec3f, toPoint: vec3f, coneTan: f32) -> FieldVisibility {
  let r = fieldMarchShadow(origin, toPoint, coneTan, FIELD_SHADOW_EXPAND);
  fieldCountShadow(r);
  return FieldVisibility(r.x, r.y > 0.5);
}
fn traceFieldHit(origin: vec3f, dir: vec3f, maxT: f32, expand: f32) -> FieldHit {
  let r = fieldMarchHit(origin, dir, maxT, expand);
  fieldCountHit(r);
  return FieldHit(r.x, r.y > 0.5, u32(r.z));
}
struct GiMaterial {
  albedo: vec3f,
  opacity: f32,
  emissive: vec3f,
  flags: u32,
}
const GI_MATERIAL_WORDS: u32 = 8u;
const GI_MATERIAL_ALBEDO: u32 = 0u;
const GI_MATERIAL_OPACITY: u32 = 3u;
const GI_MATERIAL_EMISSIVE: u32 = 4u;
const GI_MATERIAL_FLAGS: u32 = 7u;
struct GiWorldProbe {
  offset: vec3f,
  flags: u32,
  lastFrame: u32,
  priority: f32,
  hysteresis: f32,
  pad: u32,
}
const GI_WORLD_PROBE_WORDS: u32 = 8u;
const GI_WORLD_PROBE_OFFSET: u32 = 0u;
const GI_WORLD_PROBE_FLAGS: u32 = 3u;
const GI_WORLD_PROBE_LAST_FRAME: u32 = 4u;
const GI_WORLD_PROBE_PRIORITY: u32 = 5u;
const GI_WORLD_PROBE_HYSTERESIS: u32 = 6u;
const GI_WORLD_PROBE_PAD: u32 = 7u;
struct GiScreenProbe {
  pixel: u32,
  depth: f32,
  normal: u32,
  flags: u32,
}
const GI_SCREEN_PROBE_WORDS: u32 = 4u;
const GI_SCREEN_PROBE_PIXEL: u32 = 0u;
const GI_SCREEN_PROBE_DEPTH: u32 = 1u;
const GI_SCREEN_PROBE_NORMAL: u32 = 2u;
const GI_SCREEN_PROBE_FLAGS: u32 = 3u;
struct GiCounters {
  facesLit: u32,
  probesTraced: u32,
  probesMoved: u32,
  probesInvalid: u32,
  raysScreen: u32,
  raysField: u32,
  raysWorldProbe: u32,
  raysSky: u32,
  reflectionRays: u32,
  historyResets: u32,
  screenProbes: u32,
  adaptiveProbes: u32,
  facesSkipped: u32,
  probesSkipped: u32,
}
struct GiCountersAtomic {
  facesLit: atomic<u32>,
  probesTraced: atomic<u32>,
  probesMoved: atomic<u32>,
  probesInvalid: atomic<u32>,
  raysScreen: atomic<u32>,
  raysField: atomic<u32>,
  raysWorldProbe: atomic<u32>,
  raysSky: atomic<u32>,
  reflectionRays: atomic<u32>,
  historyResets: atomic<u32>,
  screenProbes: atomic<u32>,
  adaptiveProbes: atomic<u32>,
  facesSkipped: atomic<u32>,
  probesSkipped: atomic<u32>,
}
const GI_COUNTERS_WORDS: u32 = 14u;
const GI_COUNTERS_FACES_LIT: u32 = 0u;
const GI_COUNTERS_PROBES_TRACED: u32 = 1u;
const GI_COUNTERS_PROBES_MOVED: u32 = 2u;
const GI_COUNTERS_PROBES_INVALID: u32 = 3u;
const GI_COUNTERS_RAYS_SCREEN: u32 = 4u;
const GI_COUNTERS_RAYS_FIELD: u32 = 5u;
const GI_COUNTERS_RAYS_WORLD_PROBE: u32 = 6u;
const GI_COUNTERS_RAYS_SKY: u32 = 7u;
const GI_COUNTERS_REFLECTION_RAYS: u32 = 8u;
const GI_COUNTERS_HISTORY_RESETS: u32 = 9u;
const GI_COUNTERS_SCREEN_PROBES: u32 = 10u;
const GI_COUNTERS_ADAPTIVE_PROBES: u32 = 11u;
const GI_COUNTERS_FACES_SKIPPED: u32 = 12u;
const GI_COUNTERS_PROBES_SKIPPED: u32 = 13u;
struct GiVoxelClipmap {
  origin: vec3f,
  voxel: f32,
  originVoxel: vec3i,
  size: u32,
  period: u32,
  phase: u32,
  flags: u32,
  pad: u32,
}
struct GiProbeClipmap {
  origin: vec3f,
  spacing: f32,
  originProbe: vec3i,
  probes: u32,
  grid: vec3u,
  flags: u32,
}
const GI_VOXEL_FACES: u32 = 0x6u;
const GI_PROBE_OCT_SIZE: u32 = 0x8u;
const GI_PROBE_OCT_BORDERED: u32 = 0xau;
const GI_PROBE_SPACING_VOXELS: u32 = 0x8u;
const GI_SCREEN_PROBE_PIXELS: u32 = 0x10u;
const GI_NONE: u32 = 0xffffffffu;
const GI_MATERIAL_FLAG_EMISSIVE: u32 = 0x1u;
const GI_MATERIAL_FLAG_CHANGED: u32 = 0x2u;
const GI_SURFACE_INSTANCE_MASK: u32 = 0xfffffu;
const GI_SURFACE_DEPTH_SHIFT: u32 = 0x14u;
const GI_SURFACE_DEPTH_MASK: u32 = 0x3fu;
const GI_SURFACE_SHARE_SHIFT: u32 = 0x1au;
const GI_SURFACE_SHARE_MASK: u32 = 0x3fu;
const GI_SURFACE_EMPTY: u32 = 0xffffffffu;
const GI_CLIPMAP_VALID: u32 = 0x1u;
const GI_CLIPMAP_SCROLLED: u32 = 0x2u;
const GI_PROBE_VALID: u32 = 0x1u;
const GI_PROBE_MOVED: u32 = 0x2u;
const GI_PROBE_INVALID: u32 = 0x4u;
const GI_PROBE_FAR: u32 = 0x8u;
const GI_PROBE_NEW: u32 = 0x10u;
const GI_SCREEN_PROBE_FLAG_EMPTY: u32 = 0x1u;
const GI_SCREEN_PROBE_FLAG_ADAPTIVE: u32 = 0x2u;
struct GiLight {
  position: vec3f,
  range: f32,
  direction: vec3f,
  kind: u32,
  color: vec3f,
  cosOuter: f32,
  cosInner: f32,
  flags: u32,
  source: f32,
  pad0: u32,
  cookie: array<vec4f, 5>,
}
const GI_LIGHT_WORDS: u32 = 36u;
const GI_LIGHT_POSITION: u32 = 0u;
const GI_LIGHT_RANGE: u32 = 3u;
const GI_LIGHT_DIRECTION: u32 = 4u;
const GI_LIGHT_KIND: u32 = 7u;
const GI_LIGHT_COLOR: u32 = 8u;
const GI_LIGHT_COS_OUTER: u32 = 11u;
const GI_LIGHT_COS_INNER: u32 = 12u;
const GI_LIGHT_FLAGS: u32 = 13u;
const GI_LIGHT_SOURCE: u32 = 14u;
const GI_LIGHT_PAD0: u32 = 15u;
const GI_LIGHT_COOKIE: u32 = 16u;
const GI_LIGHT_KIND_SPOT: u32 = 1u;
const GI_LIGHT_FLAG_SHADOWS: u32 = 1u;
const GI_RADIANCE_LOW: f32 = -16.0;
const GI_RADIANCE_STOPS: f32 = 32.0;
fn giRadianceCode(c: f32, m: f32) -> u32 {
  if (c <= exp2(GI_RADIANCE_LOW)) {
    return 0u;
  }
  var code: f32 = floor((log2(c) - GI_RADIANCE_LOW) / GI_RADIANCE_STOPS * (m - 1.0) + 1.5);
  return u32(clamp(code, 1.0, m));
}
fn giRadianceValue(code: u32, m: f32) -> f32 {
  if (code == 0u) {
    return 0.0;
  }
  return exp2((f32(code) - 1.0) / (m - 1.0) * GI_RADIANCE_STOPS + GI_RADIANCE_LOW);
}
fn giPackRadiance(c: vec3f) -> u32 {
  var r: u32 = giRadianceCode(c.x, 2047.0);
  var g: u32 = giRadianceCode(c.y, 2047.0);
  var b: u32 = giRadianceCode(c.z, 1023.0);
  return r | (g << 11u) | (b << 22u);
}
fn giUnpackRadiance(w: u32) -> vec3f {
  return vec3f(giRadianceValue(w & 2047u, 2047.0), giRadianceValue((w >> 11u) & 2047u, 2047.0), giRadianceValue(w >> 22u, 1023.0));
}
fn giLightFalloff(d: f32, range: f32) -> f32 {
  var inverseSquare: f32 = 1.0 / max(d * d, 0.0001);
  if (range <= 0.0) {
    return inverseSquare;
  }
  var x: f32 = d / range;
  var w: f32 = clamp(1.0 - x * x * x * x, 0.0, 1.0);
  return inverseSquare * w * w;
}
fn giFaceRadiance(albedo: vec3f, direct: vec3f, bounced: vec3f) -> vec3f {
  return albedo * (direct * 0.3183098861837907 + bounced);
}
fn giSpotCone(cosAngle: f32, cosOuter: f32, cosInner: f32) -> f32 {
  return smoothstep(cosOuter, max(cosInner, cosOuter + 0.0001), cosAngle);
}
fn giProbeSeesPoint(reach: f32, dist: f32, spacing: f32) -> bool {
  return reach >= dist - spacing * 0.2;
}
fn giProbeFrontWeight(height: f32, spacing: f32) -> f32 {
  return clamp(height / (0.5 * spacing), 0.0, 1.0);
}
fn giProbeReachesSurface(reach: f32, dist: f32, above: f32, height: f32, spacing: f32) -> f32 {
  var byDistance: f32 = clamp((reach - (dist - spacing * 0.2)) / (spacing * 0.1), 0.0, 1.0);
  var skin: f32 = max(spacing * 0.0625 * min(height / (0.25 * spacing), 1.0), 1.0e-5);
  var byPlane: f32 = 1.0 - clamp((above - skin) / (skin * 0.6), 0.0, 1.0);
  return max(byDistance, byPlane);
}
fn giProbeSurfaceWeight(front: f32, seen: f32) -> f32 {
  return max(front * seen * seen, 0.001);
}
fn giSphereExit(o: vec3f, dir: vec3f, r: f32) -> f32 {
  var b: f32 = dot(o, dir);
  var disc: f32 = b * b - (dot(o, o) - r * r);
  if (disc < 0.0) {
    return -1.0;
  }
  var t: f32 = -b + sqrt(disc);
  if (t <= 0.0) {
    return -1.0;
  }
  return t;
}
fn giSphereTouchesBox(centre: vec3f, radius: f32, lo: vec3f, hi: vec3f) -> bool {
  var gap: vec3f = max(max(lo - centre, centre - hi), vec3f(0.0));
  return dot(gap, gap) <= radius * radius;
}
fn giWrap(v: i32, n: i32) -> i32 {
  return ((v % n) + n) % n;
}
fn giFaceNormal(f: u32) -> vec3f {
  var axis: u32 = f / 2u;
  var s: f32 = 1.0 - 2.0 * f32(f % 2u);
  if (axis == 0u) {
    return vec3f(s, 0.0, 0.0);
  }
  if (axis == 1u) {
    return vec3f(0.0, s, 0.0);
  }
  return vec3f(0.0, 0.0, s);
}
fn giFaceFacing(d: vec3f, axis: u32) -> u32 {
  var c: f32 = d.x;
  if (axis == 1u) {
    c = d.y;
  }
  if (axis == 2u) {
    c = d.z;
  }
  return axis * 2u + select(0u, 1u, c > 0.0);
}
fn giHash(x: u32) -> f32 {
  var state: u32 = x * 747796405u + 2891336453u;
  var word: u32 = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return f32((word >> 22u) ^ word) / 4294967296.0;
}
fn giReservoirTake(weightSum: f32, w: f32, u: f32) -> bool {
  return w > 0.0 && u * weightSum < w;
}
fn giInPhase(i: u32, period: u32, phase: u32) -> bool {
  return (i % max(period, 1u)) == phase;
}
fn giStampRecent(frame: u32, stamp: u32, window: u32) -> bool {
  return frame + 1u - stamp < window;
}
fn giUnreadTurn(frame: u32, period: u32, block: u32, every: u32) -> bool {
  return ((frame / max(period, 1u) + block) % max(every, 1u)) == 0u;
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
fn giCookieVoxelLookup(r0: vec4f, r1: vec4f, r2: vec4f, r3: vec4f, r4: vec4f, p: vec3f, voxel: f32) -> vec4f {
  return mycoCookieLookup(r0, r1, r2, r3, r4, p, vec3f(r2.x, r2.y, r2.z) * voxel, vec3f(r3.x, r3.y, r3.z) * voxel);
}
fn giSignNotZero(v: vec2f) -> vec2f {
  return select(vec2f(-1.0), vec2f(1.0), v >= vec2f(0.0));
}
fn giOctEncode(d: vec3f) -> vec2f {
  let p = d.xy / (abs(d.x) + abs(d.y) + abs(d.z));
  if (d.z < 0.0) {
    return (vec2f(1.0) - abs(p.yx)) * giSignNotZero(p);
  }
  return p;
}
fn giOctDecode(e: vec2f) -> vec3f {
  var n = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  return normalize(n);
}
fn giOctTexelDirection(texel: vec2u, n: u32) -> vec3f {
  return giOctDecode((vec2f(texel) + vec2f(0.5)) / f32(n) * 2.0 - vec2f(1.0));
}
fn giOctDirectionTexel(d: vec3f, n: u32) -> vec2u {
  return min(vec2u((giOctEncode(d) * 0.5 + vec2f(0.5)) * f32(n)), vec2u(n - 1u));
}
fn giOctBorderSource(texel: vec2u, n: u32) -> vec2u {
  let last = n + 1u;
  let edgeI = texel.x == 0u || texel.x == last;
  let edgeJ = texel.y == 0u || texel.y == last;
  if (edgeI && edgeJ) {
    return vec2u(select(1u, n, texel.x == 0u), select(1u, n, texel.y == 0u));
  }
  if (edgeJ) {
    return vec2u(last - texel.x, select(n, 1u, texel.y == 0u));
  }
  if (edgeI) {
    return vec2u(select(n, 1u, texel.x == 0u), last - texel.y);
  }
  return texel;
}
fn giShL1Evaluate(c: vec4f, n: vec3f) -> f32 {
  return max(0.0, c.x + dot(c.yzw, n));
}
struct GiWorldParams {
  voxelClipmaps: array<GiVoxelClipmap, 4>,
  probeClipmaps: array<GiProbeClipmap, 4>,
  sunDirection: vec3f,
  sunConeTan: f32,
  sunColor: vec3f,
  preExposure: f32,
  gridOrigin: vec3f,
  gridCell: f32,
  gridSize: vec3u,
  cellLights: u32,
  lightCount: u32,
  voxelLights: u32,
  frame: u32,
  faceTotal: u32,
  faceFirst: vec4u,
  scheduled: u32,
  probesPerClipmap: u32,
  skyIntensity: f32,
  hysteresis: f32,
  bricks: u32,
  voxelsPerBrick: u32,
  skyMips: f32,
  skyRgbd: u32,
  sunCookie: array<vec4f, 5>,
  readerViews: u32,
  skyTurn: vec2f,
  readerPlanes: array<vec4f, 32>,
}
const GI_PROBE_WORDS: u32 = 116u;
const GI_PROBE_SH: u32 = 64u;
const GI_PROBE_STATE: u32 = 76u;
const GI_PROBE_DISTANCE: u32 = 84u;
const GI_SKY_FAR: f32 = 1.0e4;
const GI_PROBE_FAR_DISTANCE: f32 = 1.0e4;
const GI_SCHEDULE_ENTERED: u32 = 0x80000000u;
const GI_SCHEDULE_SLOT_MASK: u32 = 0x7fffffffu;
@group(0) @binding(0) var<uniform> params: GiWorldParams;
@group(0) @binding(1) var<storage, read> materials: array<GiMaterial>;
@group(0) @binding(2) var<storage, read> lights: array<GiLight>;
@group(0) @binding(3) var<storage, read_write> cells: array<u32>;
@group(0) @binding(4) var<storage, read_write> surfaceWords: array<u32>;
@group(0) @binding(5) var<storage, read_write> radianceWords: array<u32>;
@group(0) @binding(6) var<storage, read_write> probeData: array<u32>;
@group(0) @binding(7) var<storage, read> schedule: array<u32>;
@group(0) @binding(8) var<storage, read_write> giCounters: GiCountersAtomic;
@group(0) @binding(33) var<storage, read_write> stamps: array<u32>;
@group(0) @binding(9) var skyTexture: texture_cube<f32>;
@group(0) @binding(10) var skySampler: sampler;
@group(0) @binding(11) var<storage, read> bricks: array<FieldBrick>;
@group(0) @binding(12) var<storage, read> pairs: array<u32>;
@group(0) @binding(13) var<storage, read> solidAngles: array<f32>;
@group(0) @binding(14) var volume0: texture_storage_3d<rgba16float, write>;
@group(0) @binding(15) var volume1: texture_storage_3d<rgba16float, write>;
@group(0) @binding(16) var volume2: texture_storage_3d<rgba16float, write>;
@group(0) @binding(17) var volume3: texture_storage_3d<rgba16float, write>;
@group(0) @binding(31) var cookieAtlas: texture_2d<f32>;
@group(0) @binding(32) var cookieSampler: sampler;
fn giVoxelCount(k: u32) -> u32 {
  let n = params.voxelClipmaps[k].size;
  return n * n * n;
}
fn giClipmapBase(k: u32) -> u32 {
  var base = 0u;
  for (var c = 0u; c < k; c++) {
    base += GI_VOXEL_FACES * giVoxelCount(c);
  }
  return base;
}
fn giFaceWord(k: u32, w: vec3i, f: u32) -> u32 {
  let n = i32(params.voxelClipmaps[k].size);
  let t = vec3u(u32(giWrap(w.x, n)), u32(giWrap(w.y, n)), u32(giWrap(w.z, n)));
  let un = u32(n);
  return giClipmapBase(k) + f * un * un * un + t.x + un * (t.y + un * t.z);
}
fn giStamp(at: u32) {
  if (stamps[at] != params.frame + 1u) {
    stamps[at] = params.frame + 1u;
  }
}
fn giWasRead(at: u32) -> bool {
  return giStampRecent(params.frame, stamps[at], 64u);
}
fn giSeenByReader(p: vec3f, reach: f32) -> bool {
  if (params.readerViews == 4294967295u) {
    return true;
  }
  for (var v = 0u; v < min(params.readerViews, 8u); v++) {
    var inside = true;
    for (var j = 0u; j < 4u; j++) {
      let plane = params.readerPlanes[v * 4u + j];
      if (dot(plane.xyz, p) + plane.w < -reach) {
        inside = false;
      }
    }
    if (inside) {
      return true;
    }
  }
  return false;
}
fn giSurfaceWord(row: u32, depth: f32, share: f32) -> u32 {
  return (row & GI_SURFACE_INSTANCE_MASK) |
    (u32(round(clamp(depth, 0.0, 1.0) * f32(GI_SURFACE_DEPTH_MASK))) << GI_SURFACE_DEPTH_SHIFT) |
    (u32(round(clamp(share, 0.0, 1.0) * f32(GI_SURFACE_SHARE_MASK))) << GI_SURFACE_SHARE_SHIFT);
}
fn giSurfaceDepth(surface: u32) -> f32 {
  return f32((surface >> GI_SURFACE_DEPTH_SHIFT) & GI_SURFACE_DEPTH_MASK) / f32(GI_SURFACE_DEPTH_MASK);
}
fn giSurfaceShare(surface: u32) -> f32 {
  return f32((surface >> GI_SURFACE_SHARE_SHIFT) & GI_SURFACE_SHARE_MASK) / f32(GI_SURFACE_SHARE_MASK);
}
fn giVoxelStamp(k: u32, t: vec3u) -> u32 {
  let n = params.voxelClipmaps[k].size;
  return 4u * params.probesPerClipmap + k * n * n * n + t.x + n * (t.y + n * t.z);
}
fn giVoxelStampWorld(k: u32, w: vec3i) -> u32 {
  let n = i32(params.voxelClipmaps[k].size);
  return giVoxelStamp(k, vec3u(u32(giWrap(w.x, n)), u32(giWrap(w.y, n)), u32(giWrap(w.z, n))));
}
fn giHoldsVoxel(k: u32, w: vec3i) -> bool {
  let c = params.voxelClipmaps[k];
  let rel = w - c.originVoxel;
  let n = i32(c.size);
  return (c.flags & GI_CLIPMAP_VALID) != 0u && all(rel >= vec3i(0)) && all(rel < vec3i(n));
}
fn giClipmapAt(p: vec3f) -> u32 {
  for (var k = 0u; k < 4u; k++) {
    let c = params.voxelClipmaps[k];
    let q = p / c.voxel - vec3f(c.originVoxel);
    let n = f32(c.size);
    if ((c.flags & GI_CLIPMAP_VALID) != 0u && all(q >= vec3f(1.0)) && all(q < vec3f(n - 1.0))) {
      return k;
    }
  }
  return 4u;
}
fn giHitLighting(p: vec3f, dir: vec3f, mark: bool) -> vec3f {
  let k = giClipmapAt(p);
  if (k == 4u) {
    return vec3f(0.0);
  }
  let voxel = params.voxelClipmaps[k].voxel;
  let q = p / voxel - vec3f(0.5);
  let base = vec3i(floor(q));
  let frac = q - floor(q);
  let axisWeight = dir * dir;
  var sum = vec3f(0.0);
  var weight = 0.0;
  for (var corner = 0u; corner < 8u; corner++) {
    let o = vec3i(i32(corner & 1u), i32((corner >> 1u) & 1u), i32((corner >> 2u) & 1u));
    let wt = select(1.0 - frac.x, frac.x, o.x == 1) * select(1.0 - frac.y, frac.y, o.y == 1) * select(1.0 - frac.z, frac.z, o.z == 1);
    let w = base + o;
    if (mark) {
      giStamp(giVoxelStampWorld(k, w));
    }
    for (var a = 0u; a < 3u; a++) {
      let f = giFaceFacing(dir, a);
      let word = giFaceWord(k, w, f);
      let surface = surfaceWords[word];
      if (surface == GI_SURFACE_EMPTY) {
        continue;
      }
      let ww = wt * axisWeight[a];
      let row = surface & GI_SURFACE_INSTANCE_MASK;
      var emitted = vec3f(0.0);
      if (row < arrayLength(&materials)) {
        emitted = materials[row].emissive * (params.preExposure * giSurfaceShare(surface));
      }
      sum += (giUnpackRadiance(radianceWords[word]) + emitted) * ww;
      weight += ww;
    }
  }
  if (weight <= 0.0) {
    return vec3f(0.0);
  }
  return sum / weight;
}
fn giProbeSpacing(k: u32) -> vec3f {
  let s = params.probeClipmaps[k].spacing;
  return vec3f(s, s, s);
}
fn giWorldProbe(k: u32, t: vec3u) -> vec3i {
  let c = params.probeClipmaps[k];
  let g = vec3i(c.grid);
  let rel = vec3i(giWrap(i32(t.x) - c.originProbe.x, g.x), giWrap(i32(t.y) - c.originProbe.y, g.y), giWrap(i32(t.z) - c.originProbe.z, g.z));
  return c.originProbe + rel;
}
fn giProbeSlot(k: u32, w: vec3i) -> u32 {
  let g = vec3i(params.probeClipmaps[k].grid);
  let t = vec3u(u32(giWrap(w.x, g.x)), u32(giWrap(w.y, g.y)), u32(giWrap(w.z, g.z)));
  return k * params.probesPerClipmap + t.x + u32(g.x) * (t.y + u32(g.y) * t.z);
}
fn giProbePosition(k: u32, w: vec3i) -> vec3f {
  let c = params.probeClipmaps[k];
  return c.origin + vec3f(w - c.originProbe) * c.spacing;
}
fn giWorldProbeAt(k: u32, w: vec3i, slot: u32) -> vec3f {
  let at = slot * GI_PROBE_WORDS + GI_PROBE_STATE + 0u;
  return giProbePosition(k, w) + vec3f(bitcast<f32>(probeData[at]), bitcast<f32>(probeData[at + 1u]), bitcast<f32>(probeData[at + 2u]));
}
fn giProbeHitDistance(slot: u32, texel: vec2u) -> f32 {
  let i = texel.x + texel.y * 8u;
  let pair = unpack2x16float(probeData[slot * GI_PROBE_WORDS + GI_PROBE_DISTANCE + i / 2u]);
  return select(pair.x, pair.y, (i & 1u) == 1u);
}
fn giProbeSh(slot: u32, c: u32) -> vec4f {
  let at = slot * GI_PROBE_WORDS + GI_PROBE_SH + c * 4u;
  return vec4f(bitcast<f32>(probeData[at]), bitcast<f32>(probeData[at + 1u]), bitcast<f32>(probeData[at + 2u]), bitcast<f32>(probeData[at + 3u]));
}
fn giWorldProbeSurfaceWeight(slot: u32, probe: vec3f, p: vec3f, n: vec3f, spacing: f32) -> f32 {
  let height = dot(probe - p, n);
  let front = giProbeFrontWeight(height, spacing);
  var seen = 0.0;
  if (front > 0.0) {
    let d = length(p - probe);
    let at = (giOctEncode((p - probe) / d) * 0.5 + vec2f(0.5)) * 8.0 + vec2f(0.5);
    let base = floor(at);
    let f = at - base;
    for (var c = 0u; c < 4u; c++) {
      let o = vec2u(c & 1u, c >> 1u);
      let texel = giOctBorderSource(vec2u(base) + o, 8u) - vec2u(1u);
      let reach = giProbeHitDistance(slot, texel);
      let above = height + reach * dot(giOctTexelDirection(texel, 8u), n);
      seen += select(1.0 - f.x, f.x, o.x == 1u) * select(1.0 - f.y, f.y, o.y == 1u) * giProbeReachesSurface(reach, d, above, height, spacing);
    }
  }
  return giProbeSurfaceWeight(front, seen);
}
fn giProbeIrradiance(p: vec3f, n: vec3f, at: vec3f, dir: vec3f, mark: bool) -> vec3f {
  for (var k = 0u; k < 4u; k++) {
    let c = params.probeClipmaps[k];
    if ((c.flags & GI_CLIPMAP_VALID) == 0u) {
      continue;
    }
    let q = (at - c.origin) / c.spacing;
    let rel = vec3i(floor(q));
    let base = c.originProbe + rel;
    if (any(rel < vec3i(0)) || any(rel >= vec3i(c.grid) - vec3i(1))) {
      continue;
    }
    let frac = q - floor(q);
    var sum = vec3f(0.0);
    var weight = 0.0;
    for (var corner = 0u; corner < 8u; corner++) {
      let o = vec3i(i32(corner & 1u), i32((corner >> 1u) & 1u), i32((corner >> 2u) & 1u));
      let slot = giProbeSlot(k, base + o);
      if (mark) {
        giStamp(slot);
      }
      let state = probeData[slot * GI_PROBE_WORDS + GI_PROBE_STATE + 3u];
      if ((state & GI_PROBE_VALID) == 0u || (state & GI_PROBE_INVALID) != 0u) {
        continue;
      }
      let wt = select(1.0 - frac.x, frac.x, o.x == 1) * select(1.0 - frac.y, frac.y, o.y == 1) * select(1.0 - frac.z, frac.z, o.z == 1)
        * giWorldProbeSurfaceWeight(slot, giWorldProbeAt(k, base + o, slot), p, n, c.spacing);
      sum += vec3f(giShL1Evaluate(giProbeSh(slot, 0u), dir), giShL1Evaluate(giProbeSh(slot, 1u), dir), giShL1Evaluate(giProbeSh(slot, 2u), dir)) * wt;
      weight += wt;
    }
    if (weight > 0.0) {
      return sum / weight;
    }
    return vec3f(0.0);
  }
  return vec3f(0.0);
}
fn giSkyDirection(dir: vec3f) -> vec3f {
  let c = params.skyTurn.x;
  let s = params.skyTurn.y;
  return vec3f(dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c);
}
fn giSky(dir: vec3f) -> vec3f {
  let s = textureSampleLevel(skyTexture, skySampler, giSkyDirection(dir), params.skyMips);
  var rgb = s.rgb;
  if (params.skyRgbd != 0u) {
    rgb = pow(s.rgb, vec3f(2.2)) / max(s.a, 1.0 / 255.0);
  }
  return rgb * params.skyIntensity * params.preExposure;
}
var<workgroup> gridScan: array<u32, 64>;
var<workgroup> blockLights: array<u32, 256>;
fn gridPrefix(l: u32, v: u32) -> u32 {
  workgroupBarrier();
  gridScan[l] = v;
  workgroupBarrier();
  for (var o = 1u; o < 64u; o = o << 1u) {
    var add = 0u;
    if (l >= o) {
      add = gridScan[l - o];
    }
    workgroupBarrier();
    gridScan[l] = gridScan[l] + add;
    workgroupBarrier();
  }
  return gridScan[l] - v;
}
fn lightTouches(i: u32, lo: vec3f, hi: vec3f) -> bool {
  let l = lights[i];
  return l.range <= 0.0 || giSphereTouchesBox(l.position, l.range, lo, hi);
}
@compute @workgroup_size(64)
fn lightGrid(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let g = params.gridSize;
  let blocks = (g + vec3u(3u)) / 4u;
  let block = wg.y * 65535u + wg.x;
  if (block >= blocks.x * blocks.y * blocks.z) {
    return;
  }
  let b = vec3u(block % blocks.x, (block / blocks.x) % blocks.y, block / (blocks.x * blocks.y));
  let blockLo = params.gridOrigin + vec3f(b * 4u) * params.gridCell;
  let blockHi = blockLo + vec3f(params.gridCell * 4.0);
  var found = 0u;
  for (var base = 0u; base < params.lightCount; base = base + 64u) {
    let i = base + lid;
    var hit = 0u;
    if (i < params.lightCount && lightTouches(i, blockLo, blockHi)) {
      hit = 1u;
    }
    let at = found + gridPrefix(lid, hit);
    if (hit == 1u && at < 256u) {
      blockLights[at] = i;
    }
    found = found + gridScan[63u];
  }
  workgroupBarrier();
  let c = b * 4u + vec3u(lid % 4u, (lid / 4u) % 4u, lid / 16u);
  if (any(c >= g)) {
    return;
  }
  let cell = c.x + g.x * (c.y + g.y * c.z);
  let lo = params.gridOrigin + vec3f(c) * params.gridCell;
  let hi = lo + vec3f(params.gridCell);
  let first = cell * (params.cellLights + 1u);
  var count = 0u;
  if (found <= 256u) {
    for (var k = 0u; k < found && count < params.cellLights; k++) {
      let i = blockLights[k];
      if (lightTouches(i, lo, hi)) {
        cells[first + 1u + count] = i;
        count++;
      }
    }
  } else {
    for (var i = 0u; i < params.lightCount && count < params.cellLights; i++) {
      if (lightTouches(i, lo, hi)) {
        cells[first + 1u + count] = i;
        count++;
      }
    }
  }
  cells[first] = count;
}
const GI_SEE_ALL: u32 = 0u;
const GI_SEE_STILL: u32 = 1u;
const GI_SEE_MOVING: u32 = 2u;
struct GiSeen {
  word: u32,
  covered: f32,
}
fn giIsSeen(row: u32, which: u32) -> bool {
  return which == GI_SEE_ALL || ((instances[row].flags & FIELD_INSTANCE_FLAG_MOVING) != 0u) == (which == GI_SEE_MOVING);
}
fn giIsEmitter(row: u32) -> bool {
  return (instances[row].flags & FIELD_INSTANCE_FLAG_EMISSIVE) != 0u;
}
fn giNearestInstance(first: u32, count: u32, k: u32, p: vec3f, fieldVoxel: f32, cap: f32, which: u32) -> vec2u {
  var nearest = cap;
  var row = GI_NONE;
  for (var i = 0u; i < count; i++) {
    let r = pairs[first + i];
    if (!giIsSeen(r, which)) {
      continue;
    }
    let d = fieldInstanceDistance(r, p, fieldVoxel, cap, k);
    if (d < nearest) {
      nearest = d;
      row = r;
    }
  }
  return vec2u(row, bitcast<u32>(nearest));
}
const GI_SHARE_RAYS: u32 = 8u;
const GI_SHARE_STEPS: u32 = 24u;
fn giFaceSurface(first: u32, count: u32, k: u32, entry: vec3f, f: u32, fieldVoxel: f32, voxel: f32, which: u32) -> GiSeen {
  let normal = giFaceNormal(f);
  let cap = voxel * 2.0;
  var found = GI_SURFACE_EMPTY;
  var t = 0.0;
  for (var step = 0u; step < 8u && t <= voxel; step++) {
    let at = giNearestInstance(first, count, k, entry - normal * t, fieldVoxel, cap, which);
    let nearest = bitcast<f32>(at.y);
    if (at.x != GI_NONE && nearest < fieldVoxel * 0.5) {
      found = giSurfaceWord(at.x, t / voxel, 1.0);
      break;
    }
    t += max(nearest, voxel * 0.125);
  }
  let middle = entry - normal * (voxel * 0.5);
  let reach = vec3f(voxel * 0.5 + fieldVoxel * 0.5);
  var glows = false;
  for (var i = 0u; i < count; i++) {
    let r = pairs[first + i];
    if (giIsEmitter(r) && giIsSeen(r, which)) {
      glows = glows || (all(instances[r].boxMin <= middle + reach) && all(instances[r].boxMax >= middle - reach));
    }
  }
  if (!glows) {
    return GiSeen(found, select(1.0, 0.0, found == GI_SURFACE_EMPTY));
  }
  let across = abs(normal.yzx);
  let up = abs(normal.zxy);
  var seen = 0.0;
  var lit = 0.0;
  var depths = 0.0;
  var emitter = GI_NONE;
  var votes = 0u;
  for (var ray = 0u; ray < GI_SHARE_RAYS * GI_SHARE_RAYS; ray++) {
    let cell = (vec2f(f32(ray % GI_SHARE_RAYS), f32(ray / GI_SHARE_RAYS)) + vec2f(0.5)) / f32(GI_SHARE_RAYS) - vec2f(0.5);
    let start = entry + (across * cell.x + up * cell.y) * voxel;
    var s = 0.0;
    var at = vec2u(GI_NONE, 0u);
    for (var step = 0u; step < GI_SHARE_STEPS; step++) {
      at = giNearestInstance(first, count, k, start - normal * s, fieldVoxel, cap, which);
      if (bitcast<f32>(at.y) < fieldVoxel * 0.1 || s >= voxel) {
        break;
      }
      s = min(s + max(bitcast<f32>(at.y), voxel / 32.0), voxel);
    }
    if (at.x == GI_NONE || bitcast<f32>(at.y) >= fieldVoxel * 0.5) {
      continue;
    }
    seen += 1.0;
    if (!giIsEmitter(at.x)) {
      continue;
    }
    lit += 1.0;
    depths += s;
    if (votes == 0u) {
      emitter = at.x;
    }
    if (emitter == at.x) {
      votes += 1u;
    } else {
      votes -= 1u;
    }
  }
  let covered = seen / f32(GI_SHARE_RAYS * GI_SHARE_RAYS);
  if (lit == 0.0) {
    if (found != GI_SURFACE_EMPTY && giIsEmitter(found & GI_SURFACE_INSTANCE_MASK)) {
      return GiSeen(giSurfaceWord(found, giSurfaceDepth(found), 0.0), covered);
    }
    return GiSeen(found, covered);
  }
  return GiSeen(giSurfaceWord(emitter, depths / (lit * voxel), lit / seen), covered);
}
fn giSurfaceOver(still: u32, moving: GiSeen) -> u32 {
  if (moving.word == GI_SURFACE_EMPTY) {
    return still;
  }
  if (still == GI_SURFACE_EMPTY) {
    return moving.word;
  }
  let depth = giSurfaceDepth(moving.word);
  if (giIsEmitter(moving.word & GI_SURFACE_INSTANCE_MASK)) {
    let share = giSurfaceShare(moving.word) * moving.covered;
    if (giIsEmitter(still & GI_SURFACE_INSTANCE_MASK) && giSurfaceShare(still) > share) {
      return still;
    }
    return giSurfaceWord(moving.word, depth, share);
  }
  return select(still, moving.word, depth <= giSurfaceDepth(still));
}
@compute @workgroup_size(64)
fn voxelSurface(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let wid = vec3u(wg.y * 65535u + wg.x, 0u, 0u);
  if (wid.x >= params.bricks) {
    return;
  }
  let brick = bricks[wid.x];
  let fromStash = (brick.coord & FIELD_BRICK_FROM_STASH) != 0u;
  let stashStill = (brick.coord & FIELD_BRICK_STASH_STILL) != 0u;
  let restore = (brick.coord & FIELD_BRICK_RESTORE) != 0u;
  let coord = fieldUnpackBrickCoord(brick.coord);
  let k = coord.w;
  let c = params.voxelClipmaps[k];
  let m = params.voxelsPerBrick;
  let n = i32(c.size);
  let bricksPerAxis = n / i32(m);
  let originBrick = c.originVoxel / i32(m);
  let worldBrick = vec3i(
    fieldWorldBrick(i32(coord.x), originBrick.x, bricksPerAxis),
    fieldWorldBrick(i32(coord.y), originBrick.y, bricksPerAxis),
    fieldWorldBrick(i32(coord.z), originBrick.z, bricksPerAxis));
  let fieldVoxel = c.voxel / (8.0 / f32(m));
  let tasks = m * m * m * GI_VOXEL_FACES;
  for (var task = lid; task < tasks; task += 64u) {
    let f = task % GI_VOXEL_FACES;
    let v = task / GI_VOXEL_FACES;
    let local = vec3i(i32(v % m), i32((v / m) % m), i32(v / (m * m)));
    let w = worldBrick * i32(m) + local;
    let normal = giFaceNormal(f);
    let entry = (vec3f(w) + vec3f(0.5) + normal * 0.5) * c.voxel;
    let word = giFaceWord(k, w, f);
    if (!(fromStash || stashStill || restore)) {
      surfaceWords[word] = giFaceSurface(brick.firstPair, brick.pairs, k, entry, f, fieldVoxel, c.voxel, GI_SEE_ALL).word;
      continue;
    }
    let kept = giClipmapBase(4u) + brick.stash * tasks + task;
    if (stashStill) {
      surfaceWords[kept] = giFaceSurface(brick.firstPair, brick.pairs, k, entry, f, fieldVoxel, c.voxel, GI_SEE_STILL).word;
    }
    let still = surfaceWords[kept];
    if (restore) {
      surfaceWords[word] = still;
    } else {
      surfaceWords[word] = giSurfaceOver(still, giFaceSurface(brick.firstPair, brick.pairs, k, entry, f, fieldVoxel, c.voxel, GI_SEE_MOVING));
    }
  }
}
const GI_VOXEL_LIGHTS_MAX: u32 = 4u;
fn giVisible(p: vec3f, goal: vec3f, coneTan: f32) -> f32 {
  let v = traceDistanceField(p, goal, coneTan);
  if (!v.known) {
    return 1.0;
  }
  return 1.0 - v.blocked;
}
fn giCookieAt(c: array<vec4f, 5>, p: vec3f, voxel: f32) -> vec3f {
  if (c[1].w < 0.5) {
    return vec3f(1.0);
  }
  let l = giCookieVoxelLookup(c[0], c[1], c[2], c[3], c[4], p, voxel);
  return mycoCookieValue(textureSampleLevel(cookieAtlas, cookieSampler, l.xy, l.z)) * l.w;
}
fn giLightAt(l: GiLight, p: vec3f, n: vec3f, voxel: f32) -> vec3f {
  let toLight = l.position - p;
  let d = length(toLight);
  let dir = toLight / max(d, 1.0e-4);
  let ndl = max(dot(n, dir), 0.0);
  var cone = 1.0;
  if (l.kind == GI_LIGHT_KIND_SPOT) {
    cone = giSpotCone(dot(-dir, l.direction), l.cosOuter, l.cosInner);
  }
  if (ndl <= 0.0 || cone <= 0.0) {
    return vec3f(0.0);
  }
  let near = select(1.0, d * d / (d * d + l.source), l.source > 0.0);
  return l.color * giCookieAt(l.cookie, p, voxel) * (giLightFalloff(d, l.range) * near * cone * ndl);
}
const GI_LIGHT_POINTS: f32 = 8.0;
fn giLightOnFace(l: GiLight, p: vec3f, n: vec3f, voxel: f32) -> vec3f {
  let toLight = l.position - p;
  let height = dot(toLight, n);
  if (height <= 0.0) {
    return vec3f(0.0);
  }
  let beside = max(abs(toLight - n * height) - (vec3f(1.0) - abs(n)) * (voxel * 0.5), vec3f(0.0));
  let near = sqrt(height * height + dot(beside, beside));
  if (l.range > 0.0 && near >= l.range) {
    return vec3f(0.0);
  }
  var scale = near;
  if (l.range > 0.0) {
    scale = min(scale, l.range * 0.25);
  }
  if (l.kind == GI_LIGHT_KIND_SPOT) {
    scale = min(scale, near * 0.5 * sqrt(max(1.0 - l.cosOuter * l.cosOuter, 0.0)));
  }
  let points = clamp(ceil(voxel / max(scale, 1.0e-4)), 1.0, GI_LIGHT_POINTS);
  let across = abs(n.yzx);
  let up = abs(n.zxy);
  var sum = vec3f(0.0);
  for (var i = 0u; i < u32(points * points); i++) {
    let cell = (vec2f(f32(i % u32(points)), f32(i / u32(points))) + vec2f(0.5)) / points - vec2f(0.5);
    sum += giLightAt(l, p + (across * cell.x + up * cell.y) * voxel, n, voxel / points);
  }
  return sum / (points * points);
}
fn giInstanceAlbedo(surface: u32) -> vec3f {
  let row = surface & GI_SURFACE_INSTANCE_MASK;
  if (row < arrayLength(&materials)) {
    return materials[row].albedo;
  }
  return vec3f(1.0);
}
fn giFaceAlbedo(k: u32, w: vec3i, f: u32, surface: u32) -> vec3f {
  let own = giInstanceAlbedo(surface);
  let share = giSurfaceShare(surface);
  if (share >= 1.0) {
    return own;
  }
  let axis = vec3i(abs(giFaceNormal(f)));
  var sum = vec3f(0.0);
  var beside = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let way = select(axis.yzx, axis.zxy, i >= 2u) * select(-1, 1, (i & 1u) == 0u);
    if (!giHoldsVoxel(k, w + way)) {
      continue;
    }
    let other = surfaceWords[giFaceWord(k, w + way, f)];
    if (other != GI_SURFACE_EMPTY && giSurfaceShare(other) >= 1.0 && (other & GI_SURFACE_INSTANCE_MASK) != (surface & GI_SURFACE_INSTANCE_MASK)) {
      sum += giInstanceAlbedo(other);
      beside += 1.0;
    }
  }
  if (beside == 0.0) {
    return own;
  }
  return mix(sum / beside, own, share);
}
@compute @workgroup_size(64)
fn voxelLight(@builtin(global_invocation_id) gid: vec3u) {
  let id = vec3u(gid.y * 4194240u + gid.x, 0u, 0u);
  let g = id.x;
  if (g >= params.faceTotal) {
    return;
  }
  var k = 0u;
  for (var c = 1u; c < 4u; c++) {
    if (g >= params.faceFirst[c]) {
      k = c;
    }
  }
  let clip = params.voxelClipmaps[k];
  let local = g - params.faceFirst[k];
  let i = ((local / 4096u) * max(clip.period, 1u) + clip.phase) * 4096u + local % 4096u;
  let count = giVoxelCount(k);
  if (i >= GI_VOXEL_FACES * count) {
    return;
  }
  let word = giClipmapBase(k) + i;
  let surface = surfaceWords[word];
  if (surface == GI_SURFACE_EMPTY) {
    radianceWords[word] = 0u;
    return;
  }
  let f = i / count;
  let linear = i % count;
  let un = clip.size;
  let t = vec3i(i32(linear % un), i32((linear / un) % un), i32(linear / (un * un)));
  let n = i32(un);
  let used = giWasRead(giVoxelStamp(k, vec3u(t)));
  if (!used && !giUnreadTurn(params.frame, clip.period, i / 4096u, 8u)) {
    atomicAdd(&giCounters.facesSkipped, 1u);
    return;
  }
  let w = clip.originVoxel + vec3i(giWrap(t.x - clip.originVoxel.x, n), giWrap(t.y - clip.originVoxel.y, n), giWrap(t.z - clip.originVoxel.z, n));
  let normal = giFaceNormal(f);
  let depth = giSurfaceDepth(surface);
  let p = (vec3f(w) + vec3f(0.5) + normal * (0.5 - depth)) * clip.voxel;
  let origin = p + normal * (clip.voxel * 0.5);
  var direct = vec3f(0.0);
  let ndl = dot(normal, params.sunDirection);
  if (ndl > 0.0 && any(params.sunColor > vec3f(0.0))) {
    direct += params.sunColor * giCookieAt(params.sunCookie, p, clip.voxel) * (ndl * giVisible(origin, origin + params.sunDirection * GI_SKY_FAR, params.sunConeTan));
  }
  let cellPos = (p - params.gridOrigin) / params.gridCell;
  if (params.lightCount > 0u && all(cellPos >= vec3f(0.0)) && all(cellPos < vec3f(params.gridSize))) {
    let cell = vec3u(cellPos);
    let first = (cell.x + params.gridSize.x * (cell.y + params.gridSize.y * cell.z)) * (params.cellLights + 1u);
    let listed = cells[first];
    let picks = min(params.voxelLights, GI_VOXEL_LIGHTS_MAX);
    var pick = array<u32, GI_VOXEL_LIGHTS_MAX>(GI_NONE, GI_NONE, GI_NONE, GI_NONE);
    var pickLight: array<vec3f, GI_VOXEL_LIGHTS_MAX>;
    var pickWeight = array<f32, GI_VOXEL_LIGHTS_MAX>(0.0, 0.0, 0.0, 0.0);
    var sum = 0.0;
    for (var j = 0u; j < listed; j++) {
      let index = cells[first + 1u + j];
      let e = giLightOnFace(lights[index], p, normal, clip.voxel);
      let wj = dot(e, vec3f(0.2126, 0.7152, 0.0722));
      if (wj <= 0.0) {
        continue;
      }
      sum += wj;
      for (var s = 0u; s < picks; s++) {
        if (giReservoirTake(sum, wj, giHash(word * 7919u + params.frame * 131u + s * 31u + j))) {
          pick[s] = index;
          pickLight[s] = e;
          pickWeight[s] = wj;
        }
      }
    }
    for (var s = 0u; s < picks; s++) {
      if (pick[s] != GI_NONE && pickWeight[s] > 0.0) {
        let l = lights[pick[s]];
        var vis = 1.0;
        if ((l.flags & GI_LIGHT_FLAG_SHADOWS) != 0u) {
          vis = giVisible(origin, l.position, 0.0);
        }
        direct += pickLight[s] * (vis * sum / pickWeight[s] / f32(picks));
      }
    }
  }
  let bounced = giProbeIrradiance(p, normal, origin, normal, used);
  let albedo = giFaceAlbedo(k, w, f, surface);
  radianceWords[word] = giPackRadiance(giFaceRadiance(albedo, direct, bounced));
  atomicAdd(&giCounters.facesLit, 1u);
}
var<workgroup> probeOrigin: vec3f;
var<workgroup> probeSkip: u32;
var<workgroup> probeMarks: u32;
var<workgroup> probeBlend: f32;
var<workgroup> shR: array<vec4f, 64>;
var<workgroup> probeDistance: array<f32, 64>;
var<workgroup> shG: array<vec4f, 64>;
var<workgroup> shB: array<vec4f, 64>;
@compute @workgroup_size(64)
fn probeTrace(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let wid = vec3u(wg.y * 65535u + wg.x, 0u, 0u);
  if (wid.x >= params.scheduled) { return; }
  let scheduled = schedule[min(wid.x, params.scheduled - 1u)];
  let slot = scheduled & GI_SCHEDULE_SLOT_MASK;
  let entered = (scheduled & GI_SCHEDULE_ENTERED) != 0u;
  let k = slot / params.probesPerClipmap;
  let local = slot % params.probesPerClipmap;
  let grid = params.probeClipmaps[k].grid;
  let t = vec3u(local % grid.x, (local / grid.x) % grid.y, local / (grid.x * grid.y));
  let spacing = params.probeClipmaps[k].spacing;
  let stateAt = slot * GI_PROBE_WORDS + GI_PROBE_STATE;
  if (lid == 0u) {
    let home = giProbePosition(k, giWorldProbe(k, t));
    var flags = select(probeData[stateAt + 3u], 0u, entered);
    var best = home;
    var bestDistance = fieldDistance(home);
    if (bestDistance < spacing * 0.25) {
      for (var a = 0u; a < 6u; a++) {
        let candidate = home + giFaceNormal(a) * (spacing * 0.45);
        let d = fieldDistance(candidate);
        if (d > bestDistance) {
          bestDistance = d;
          best = candidate;
        }
      }
    }
    flags &= ~(GI_PROBE_MOVED | GI_PROBE_INVALID | GI_PROBE_FAR);
    if (any(best != home)) {
      flags |= GI_PROBE_MOVED;
      atomicAdd(&giCounters.probesMoved, 1u);
    }
    if (bestDistance < spacing * 0.05) {
      flags |= GI_PROBE_INVALID;
      atomicAdd(&giCounters.probesInvalid, 1u);
    }
    if (bestDistance > spacing * 2.0) {
      flags |= GI_PROBE_FAR;
    }
    let farSkip = (flags & GI_PROBE_FAR) != 0u && (flags & GI_PROBE_VALID) != 0u && ((params.frame + slot) % 4u) != 0u;
    let fresh = entered || (flags & GI_PROBE_VALID) == 0u || (flags & GI_PROBE_NEW) != 0u;
    let read = giWasRead(slot) || giSeenByReader(home, spacing * 1.7320508);
    let idle = !read && !fresh && params.frame - probeData[stateAt + 4u] < 128u;
    let skip = farSkip || (flags & GI_PROBE_INVALID) != 0u || idle;
    if (idle && !farSkip && (flags & GI_PROBE_INVALID) == 0u) {
      atomicAdd(&giCounters.probesSkipped, 1u);
    }
    probeMarks = select(0u, 1u, read);
    probeBlend = select(params.hysteresis, 0.0, fresh);
    probeOrigin = best;
    probeSkip = select(0u, 1u, skip);
    if (!skip) {
      flags = (flags | GI_PROBE_VALID) & ~GI_PROBE_NEW;
      probeData[stateAt + 4u] = params.frame;
      atomicAdd(&giCounters.probesTraced, 1u);
    }
    let offset = best - home;
    probeData[stateAt + 0u] = bitcast<u32>(offset.x);
    probeData[stateAt + 1u] = bitcast<u32>(offset.y);
    probeData[stateAt + 2u] = bitcast<u32>(offset.z);
    probeData[stateAt + 3u] = flags;
    probeData[stateAt + 6u] = bitcast<u32>(probeBlend);
  }
  if (workgroupUniformLoad(&probeSkip) != 0u || wid.x >= params.scheduled) {
    return;
  }
  let texel = vec2u(lid % 8u, lid / 8u);
  let dir = giOctTexelDirection(texel, 8u);
  let origin = probeOrigin;
  let hit = traceFieldHit(origin, dir, GI_SKY_FAR, FIELD_RAY_EXPAND);
  var radiance = vec3f(0.0);
  if (hit.hit) {
    radiance = giHitLighting(origin + dir * hit.t, dir, probeMarks != 0u);
  } else {
    radiance = giSky(dir);
  }
  let at = slot * GI_PROBE_WORDS + lid;
  let blended = mix(radiance, giUnpackRadiance(probeData[at]), probeBlend);
  probeData[at] = giPackRadiance(max(blended, vec3f(0.0)));
  let traced = select(GI_PROBE_FAR_DISTANCE, min(hit.t, GI_PROBE_FAR_DISTANCE), hit.hit);
  probeDistance[lid] = mix(traced, giProbeHitDistance(slot, texel), probeBlend);
  let w = solidAngles[lid];
  shR[lid] = vec4f(1.0, dir) * (blended.x * w);
  shG[lid] = vec4f(1.0, dir) * (blended.y * w);
  shB[lid] = vec4f(1.0, dir) * (blended.z * w);
  workgroupBarrier();
  if ((lid & 1u) == 0u) {
    probeData[slot * GI_PROBE_WORDS + GI_PROBE_DISTANCE + lid / 2u] = pack2x16float(vec2f(probeDistance[lid], probeDistance[lid + 1u]));
  }
  if (lid == 0u) {
    var r = vec4f(0.0);
    var gg = vec4f(0.0);
    var b = vec4f(0.0);
    for (var j = 0u; j < 64u; j++) {
      r += shR[j];
      gg += shG[j];
      b += shB[j];
    }
    let scale = vec4f(0.07957747154594767, 0.15915494309189535, 0.15915494309189535, 0.15915494309189535);
    let sh = array<vec4f, 3>(r * scale, gg * scale, b * scale);
    let shAt = slot * GI_PROBE_WORDS + GI_PROBE_SH;
    for (var c = 0u; c < 3u; c++) {
      for (var s = 0u; s < 4u; s++) {
        probeData[shAt + c * 4u + s] = bitcast<u32>(sh[c][s]);
      }
    }
  }
}
fn giWriteVolume(k: u32, texel: vec3u, value: vec4f) {
  switch k {
    case 0u: { textureStore(volume0, texel, value); }
    case 1u: { textureStore(volume1, texel, value); }
    case 2u: { textureStore(volume2, texel, value); }
    default: { textureStore(volume3, texel, value); }
  }
}
fn giProbeStands(slot: u32) -> bool {
  let state = probeData[slot * GI_PROBE_WORDS + GI_PROBE_STATE + 3u];
  return (state & GI_PROBE_VALID) != 0u && (state & GI_PROBE_INVALID) == 0u;
}
fn giVolumeSh(k: u32, b: vec3i) -> array<vec4f, 3> {
  let c = params.probeClipmaps[k];
  let own = giProbeSlot(k, c.originProbe + b);
  if (giProbeStands(own)) {
    return array<vec4f, 3>(giProbeSh(own, 0u), giProbeSh(own, 1u), giProbeSh(own, 2u));
  }
  var sum = array<vec4f, 3>();
  var count = 0.0;
  let lo = max(b - vec3i(1), vec3i(0));
  let hi = min(b + vec3i(1), vec3i(c.grid) - vec3i(1));
  for (var z = lo.z; z <= hi.z; z++) {
    for (var y = lo.y; y <= hi.y; y++) {
      for (var x = lo.x; x <= hi.x; x++) {
        let slot = giProbeSlot(k, c.originProbe + vec3i(x, y, z));
        if (giProbeStands(slot)) {
          for (var ch = 0u; ch < 3u; ch++) {
            sum[ch] += giProbeSh(slot, ch);
          }
          count += 1.0;
        }
      }
    }
  }
  for (var ch = 0u; ch < 3u; ch++) {
    sum[ch] /= max(count, 1.0);
  }
  return sum;
}
@compute @workgroup_size(64)
fn probePublish(@builtin(global_invocation_id) gid: vec3u) {
  let id = vec3u(gid.y * 4194240u + gid.x, 0u, 0u);
  let k = id.x / params.probesPerClipmap;
  if (k >= 4u) {
    return;
  }
  let c = params.probeClipmaps[k];
  let i = id.x % params.probesPerClipmap;
  let b = vec3u(i % c.grid.x, (i / c.grid.x) % c.grid.y, i / (c.grid.x * c.grid.y));
  let light = giVolumeSh(k, vec3i(b));
  giWriteVolume(k, b, light[0]);
  giWriteVolume(k, vec3u(c.grid.x + b.x, b.y, b.z), light[1]);
  giWriteVolume(k, vec3u(2u * c.grid.x + b.x, b.y, b.z), light[2]);
}
struct ColorLevel {
  size: vec2u,
  sourceSize: vec2u,
  origin: vec2i,
}
@group(0) @binding(0) var colorSource: texture_2d<f32>;
@group(0) @binding(1) var colorLevel: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> level: ColorLevel;
@compute @workgroup_size(8, 8)
fn colorCopy(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= level.size.x || id.y >= level.size.y) {
    return;
  }
  let c = textureLoad(colorSource, vec2i(id.xy) + level.origin, 0);
  let finite = select(vec3f(0.0), c.rgb, (c.rgb == c.rgb) & (abs(c.rgb) < vec3f(65504.0)));
  textureStore(colorLevel, vec2i(id.xy), vec4f(max(finite, vec3f(0.0)), 1.0));
}
@compute @workgroup_size(8, 8)
fn colorDown(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= level.size.x || id.y >= level.size.y) {
    return;
  }
  let last = vec2i(level.sourceSize) - 1;
  let p = vec2i(id.xy) * 2;
  let sum = textureLoad(colorSource, min(p, last), 0) + textureLoad(colorSource, min(p + vec2i(1, 0), last), 0)
    + textureLoad(colorSource, min(p + vec2i(0, 1), last), 0) + textureLoad(colorSource, min(p + vec2i(1, 1), last), 0);
  textureStore(colorLevel, vec2i(id.xy), vec4f(sum.rgb * 0.25, 1.0));
}
struct GiViewParams {
  clip: mat4x4f,
  previousClip: mat4x4f,
  inverseView: mat4x4f,
  view: mat4x4f,
  size: vec2f,
  jitter: vec2f,
  projectX: f32,
  projectY: f32,
  near: f32,
  far: f32,
  eye: vec3f,
  frame: u32,
  grid: vec2u,
  adaptiveCapacity: u32,
  flags: u32,
  probeRays: u32,
  screenSteps: u32,
  probeTraceDistance: f32,
  maxRoughness: f32,
  reflectionDistance: f32,
  debugMode: u32,
  parity: u32,
  guide: f32,
  exposureRatio: f32,
  historyFrames: f32,
  colorMips: f32,
  pad0: u32,
  origin: vec2i,
  pad1: vec2u,
  pad2: vec4u,
  pad3: vec4u,
  pad4: vec4u,
  pad5: vec4u,
}
const GI_SCREEN_TEXELS: u32 = 64u;
const GI_RAW_WORDS: u32 = 128u;
const GI_IRRADIANCE_SIZE: u32 = 8u;
const GI_IRRADIANCE_WORDS: u32 = 100u;
const GI_ADAPTIVE_PIXELS: u32 = 8u;
const GI_SOURCE_NONE: u32 = 0u;
const GI_SOURCE_SCREEN: u32 = 1u;
const GI_SOURCE_FIELD: u32 = 2u;
const GI_SOURCE_WORLD_PROBE: u32 = 3u;
const GI_SOURCE_SKY: u32 = 4u;
const GI_STATE_NOW: u32 = 4u;
const GI_STATE_MEMORY: u32 = 5u;
const GI_STATE_SMOOTH_NOW: u32 = 6u;
const GI_STATE_SMOOTH_MEMORY: u32 = 7u;
const GI_STATE_LIGHT: u32 = 10u;
const GI_STATE_SHOWN: u32 = 11u;
const GI_STATE_CHANGE: u32 = 8u;
const GI_STATE_KNOWN: u32 = 9u;
const GI_VIEW_RESET: u32 = 1u;
const GI_VIEW_ADAPTIVE: u32 = 2u;
const GI_VIEW_REFLECTIONS: u32 = 4u;
const GI_VIEW_REFLECTIONS_FULL: u32 = 8u;
const GI_VIEW_REFERENCE: u32 = 16u;
fn giImageTexel(px: vec2i) -> vec2i {
  return px + view.origin;
}
fn giProbeCount() -> u32 {
  return view.grid.x * view.grid.y + view.adaptiveCapacity;
}
fn giRecordAt(half: u32, probe: u32) -> u32 {
  return (half * giProbeCount() + probe) * 4u;
}
fn giRawAt(half: u32, probe: u32) -> u32 {
  return (half * giProbeCount() + probe) * GI_RAW_WORDS;
}
fn giFilteredAt(probe: u32) -> u32 {
  return 2u * giProbeCount() * GI_RAW_WORDS + probe * GI_SCREEN_TEXELS;
}
fn giIrradianceAt(probe: u32) -> u32 {
  return 2u * giProbeCount() * GI_RAW_WORDS + giProbeCount() * GI_SCREEN_TEXELS + probe * GI_IRRADIANCE_WORDS;
}
fn giPositionAt(half: u32, probe: u32) -> u32 {
  return 2u * giProbeCount() * GI_RAW_WORDS + giProbeCount() * (GI_SCREEN_TEXELS + GI_IRRADIANCE_WORDS) + (half * giProbeCount() + probe) * 12u;
}
fn giThisHalf() -> u32 {
  return view.parity & 1u;
}
fn giLastHalf() -> u32 {
  return 1u - (view.parity & 1u);
}
fn giIsSkyDepth(d: f32) -> bool {
  return d <= 0.0 || (view.far > 0.0 && d >= view.far * 0.9999);
}
fn giPixelPosition(px: vec2f, depth: f32) -> vec3f {
  let ndc = (px + vec2f(0.5) - view.jitter) / view.size * 2.0 - vec2f(1.0);
  return vec3f(ndc.x * view.projectX, ndc.y * view.projectY, 1.0) * depth;
}
fn giViewPixel(p: vec3f) -> vec2f {
  let z = max(p.z, 1e-6);
  return vec2f((p.x / (z * view.projectX) * 0.5 + 0.5) * view.size.x + view.jitter.x, (p.y / (z * view.projectY) * 0.5 + 0.5) * view.size.y + view.jitter.y);
}
fn giToWorld(p: vec3f) -> vec3f {
  return (view.inverseView * vec4f(p, 1.0)).xyz;
}
fn giToView(p: vec3f) -> vec3f {
  return (view.view * vec4f(p, 1.0)).xyz;
}
fn giNormalToWorld(n: vec3f) -> vec3f {
  return normalize((view.inverseView * vec4f(n, 0.0)).xyz);
}
fn giPreviousPixel(p: vec3f) -> vec3f {
  let c = view.previousClip * vec4f(p, 1.0);
  if (c.w <= 1e-6) {
    return vec3f(0.0);
  }
  let x = (c.x / c.w * 0.5 + 0.5) * view.size.x;
  let y = (c.y / c.w * 0.5 + 0.5) * view.size.y;
  let inside = x >= 0.0 && y >= 0.0 && x < view.size.x && y < view.size.y;
  return vec3f(x, y, select(0.0, 1.0, inside));
}
fn giPackNormal(n: vec3f) -> u32 {
  return pack2x16snorm(giOctEncode(n));
}
fn giUnpackNormal(w: u32) -> vec3f {
  return giOctDecode(unpack2x16snorm(w));
}
@group(0) @binding(200) var<uniform> view: GiViewParams;
@group(0) @binding(201) var<storage, read_write> records: array<u32>;
@group(0) @binding(202) var<storage, read_write> probeMaps: array<u32>;
@group(0) @binding(203) var<storage, read_write> adaptiveCount: array<atomic<u32>>;
@group(0) @binding(204) var<storage, read> adaptiveRead: array<u32>;
@group(0) @binding(205) var depthTex: texture_2d<f32>;
@group(0) @binding(206) var normalTex: texture_2d<f32>;
@group(0) @binding(207) var velocityTex: texture_2d<f32>;
@group(0) @binding(208) var reflectivityTex: texture_2d<f32>;
@group(0) @binding(209) var sceneColorTex: texture_2d<f32>;
@group(0) @binding(210) var gatherDiffuseOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(211) var gatherSpecularOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(212) var gatherDiffuseTex: texture_2d<f32>;
@group(0) @binding(213) var gatherSpecularTex: texture_2d<f32>;
@group(0) @binding(214) var historyDiffuseTex: texture_2d<f32>;
@group(0) @binding(215) var historySpecularTex: texture_2d<f32>;
@group(0) @binding(216) var diffuseOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(217) var specularOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(218) var reflectionOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(219) var reflectionTex: texture_2d<f32>;
@group(0) @binding(220) var resolvedOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(221) var resolvedTex: texture_2d<f32>;
@group(0) @binding(222) var debugOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(223) var reflectionRayOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(224) var reflectionRayTex: texture_2d<f32>;
@group(0) @binding(225) var specularCurrentTex: texture_2d<f32>;
@group(0) @binding(226) var filteredOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(227) var diffuseCurrentTex: texture_2d<f32>;
@group(0) @binding(228) var diffuseFilteredOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(229) var historyStateTex: texture_2d<f32>;
@group(0) @binding(230) var stateOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(231) var stateCurrentTex: texture_2d<f32>;
const GI_PLANE_TOLERANCE: f32 = 0.05;
const GI_ADAPTIVE_THRESHOLD: f32 = 0.3;
fn giProbeJitter(cell: u32, frame: u32, cellPixels: f32) -> vec2f {
  var a: f32 = giHash(cell * 1973u + frame * 9277u);
  var b: f32 = giHash(cell * 7919u + frame * 6007u + 1u);
  return vec2f(min(floor(a * cellPixels), cellPixels - 1.0), min(floor(b * cellPixels), cellPixels - 1.0));
}
fn giPlaneWeight(p: vec3f, n: vec3f, q: vec3f, depth: f32) -> f32 {
  var off: f32 = abs(dot(n, q - p)) / max(depth * GI_PLANE_TOLERANCE, 1e-4);
  return clamp(1.0 - off, 0.0, 1.0);
}
fn giNeedsAdaptive(weightSum: f32) -> bool {
  return weightSum < GI_ADAPTIVE_THRESHOLD;
}
fn giAdaptiveShare(offset: vec2f, cellPixels: f32) -> f32 {
  var reach: f32 = cellPixels + 1.0;
  return max(1.0 - abs(offset.x) / reach, 0.0) * max(1.0 - abs(offset.y) / reach, 0.0);
}
fn giRayImportance(cosine: f32, luminance: f32, solidAngle: f32) -> f32 {
  return max(cosine, 0.0) * max(luminance, 0.0) * solidAngle;
}
fn giRayFacing(cosine: f32) -> bool {
  return cosine > -0.2;
}
fn giRayPdf(importance: f32, importanceSum: f32, facing: bool, facingCount: f32, guide: f32) -> f32 {
  if (!facing) {
    return 0.0;
  }
  var even: f32 = 1.0 / max(facingCount, 1.0);
  if (importanceSum <= 0.0) {
    return even;
  }
  return mix(even, importance / importanceSum, guide);
}
fn giRayStratum(r: u32, n: u32, u: f32) -> f32 {
  return (f32(r) + u) / f32(max(n, 1u));
}
fn giRayPick(cdf: array<f32, 64>, x: f32) -> u32 {
  var pick: u32 = 63u;
  var found: bool = false;
  for (var i: i32 = 0; i < 64; i++) {
    if (!found && x < cdf[i]) {
      pick = u32(i);
      found = true;
    }
  }
  return pick;
}
const GI_TEXEL_MEMORY: f32 = 16.0;
const GI_BORROWED_MEMORY: f32 = 4.0;
const GI_KNOWN_RAYS: f32 = 8.0;
const GI_GUIDE_AROUND: f32 = 0.25;
const GI_CHANGE_SMOOTHING: f32 = 0.125;
const GI_PROBE_NOISE: f32 = 0.3;
const GI_CHANGE_ERRORS: f32 = 3.0;
const GI_SLOW_ERRORS: f32 = 2.0;
const GI_DRIFT_NOISE: f32 = 0.05;
const GI_DRIFT_MEAN: f32 = 20.0;
const GI_DRIFT_FRAMES: f32 = 10.0;
const GI_FADE_FRAMES: f32 = 2.0;
fn giGuideLuminance(own: f32, brightestAround: f32) -> f32 {
  return max(own, brightestAround * GI_GUIDE_AROUND);
}
fn giTexelMemory(rays: f32, change: f32, borrowed: bool) -> f32 {
  var most: f32 = GI_TEXEL_MEMORY;
  if (borrowed) {
    most = GI_BORROWED_MEMORY;
  }
  return min(rays, most) * (1.0 - change);
}
fn giTexelShare(memory: f32, rays: f32) -> f32 {
  return rays / (memory + rays);
}
fn giDitherRadiance(c: vec3f, u: f32) -> vec3f {
  var fine: f32 = exp2((u - 0.5) * 0.015640274);
  var coarse: f32 = exp2((u - 0.5) * 0.031311155);
  return vec3f(c.x * fine, c.y * fine, c.z * coarse);
}
fn giKnownShare(rays: f32) -> f32 {
  return min(rays / GI_KNOWN_RAYS, 1.0);
}
fn giSumShare(change: f32) -> f32 {
  return 1.0 - (1.0 - GI_CHANGE_SMOOTHING) * (1.0 - change);
}
fn giShownLight(shown: f32, light: f32, change: f32, maxFrames: f32) -> f32 {
  if (shown < 0.0) {
    return light;
  }
  return shown + (light - shown) / max(maxFrames * (1.0 - change), 1.0);
}
fn giProbeSpread(gap: f32, memory: f32, squares: vec3f) -> f32 {
  var part: f32 = gap / max(memory, 1e-6);
  return max(squares.x - 2.0 * part * squares.y + part * part * squares.z, 0.0);
}
fn giLightChange(now: f32, memory: f32, squares: vec3f, probes: f32, smoothed: bool) -> f32 {
  if (now + memory <= 0.0) {
    return 0.0;
  }
  var gap: f32 = now - memory;
  var single: f32 = GI_PROBE_NOISE * memory;
  var least: f32 = 0.1;
  var whole: f32 = 0.4;
  var errors: f32 = GI_CHANGE_ERRORS;
  if (smoothed) {
    single = single * sqrt(GI_CHANGE_SMOOTHING / (2.0 - GI_CHANGE_SMOOTHING));
    least = 0.05;
    whole = 0.2;
    errors = GI_SLOW_ERRORS;
  }
  var variance: f32 = (giProbeSpread(gap, memory, squares) * probes + single * single) / probes;
  var chance: f32 = errors * sqrt(variance / probes);
  if (gap < 0.0) {
    chance = min(chance, memory * 0.5);
  }
  var beyond: f32 = max(abs(gap) - chance, 0.0);
  if (gap < 0.0) {
    beyond = -beyond;
  }
  var ratio: f32 = abs(log2((memory + beyond + 1e-5) / (memory + 1e-5))) * 0.6931471805599453;
  return clamp((ratio - least) / (whole - least), 0.0, 1.0);
}
fn giLightDrift(now: f32, shown: f32, squares: vec3f, probes: f32, maxFrames: f32) -> f32 {
  var gap: f32 = now - shown;
  var single: f32 = GI_DRIFT_NOISE * shown;
  var spread: f32 = giProbeSpread(gap, shown, squares);
  var variance: f32 = (spread * probes + single * single) / probes;
  var beyond: f32 = abs(gap) - GI_SLOW_ERRORS * sqrt(variance / probes);
  if (beyond <= 1e-6) {
    return 0.0;
  }
  var frames: f32 = 1.0 + GI_DRIFT_MEAN * (spread + single * single) / (beyond * beyond);
  return clamp(1.0 - max(frames, GI_DRIFT_FRAMES) / max(maxFrames, 1.0), 0.0, 1.0);
}
fn giPictureChange(change: f32, drift: f32, maxFrames: f32) -> f32 {
  return clamp(max(change, drift), 0.0, max(1.0 - GI_FADE_FRAMES / max(maxFrames, 1.0), 0.0));
}
fn giScreenHit(rayDepth: f32, sceneDepth: f32, thickness: f32) -> u32 {
  if (rayDepth <= sceneDepth) {
    return 0u;
  }
  if (rayDepth - sceneDepth <= thickness) {
    return 1u;
  }
  return 2u;
}
fn giScreenThickness(stepLength: f32, depth: f32) -> f32 {
  return max(stepLength * 1.5, depth * 0.015);
}
fn giFieldStartLift(voxel: f32, cosine: f32, resume: f32) -> f32 {
  return max(0.5 * voxel - max(cosine, 0.0) * resume, 0.0);
}
const GI_FILTER_COS: f32 = 0.9659258262890683;
fn giFilterAngleWeight(cosError: f32) -> f32 {
  return clamp((cosError - GI_FILTER_COS) / (1.0 - GI_FILTER_COS), 0.0, 1.0);
}
fn giFilterOwnWeight(facing: bool) -> f32 {
  if (facing) {
    return 1.0;
  }
  return 1e-3;
}
fn giRoughSpecularBlend(roughness: f32, maxRoughness: f32) -> f32 {
  return clamp((roughness - maxRoughness) / max(1.0 - maxRoughness, 1e-4), 0.0, 1.0);
}
fn giIrradianceLookup(oct: vec2f, size: f32) -> vec4f {
  var f: vec2f = clamp(oct * 0.5 + vec2f(0.5, 0.5), vec2f(0.0, 0.0), vec2f(1.0, 1.0)) * size + vec2f(0.5, 0.5);
  var base: vec2f = min(floor(f), vec2f(size, size));
  return vec4f(base.x, base.y, f.x - base.x, f.y - base.y);
}
fn giGatherJitter(pixel: u32, frame: u32, cellPixels: f32) -> vec2f {
  return (vec2f(giHash(pixel * 2654435761u + frame), giHash(pixel * 2246822519u + frame + 7u)) - vec2f(0.5, 0.5)) * (cellPixels * 0.5);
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
const GI_HISTORY_DEPTH_TOLERANCE: f32 = 0.05;
const GI_WORLD_PROBE_SAMPLE: f32 = 0.1;
fn giHistoryStands(expected: f32, kept: f32) -> bool {
  return kept > 0.0 && abs(expected - kept) <= max(expected, 1e-4) * GI_HISTORY_DEPTH_TOLERANCE;
}
fn giHistoryFrames(frames: f32, maxFrames: f32, change: f32) -> f32 {
  return min(frames, maxFrames * (1.0 - change));
}
fn giHistoryWeight(frames: f32, maxFrames: f32, counts: f32) -> f32 {
  var n: f32 = clamp(frames, 0.0, max(maxFrames - 1.0, 0.0));
  return n / (n + max(counts, 1e-4));
}
fn giToYCoCg(c: vec3f) -> vec3f {
  return vec3f(c.x * 0.25 + c.y * 0.5 + c.z * 0.25, c.x * 0.5 - c.z * 0.5, c.x * -0.25 + c.y * 0.5 - c.z * 0.25);
}
fn giFromYCoCg(c: vec3f) -> vec3f {
  return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z);
}
fn giReflectionReach(mean: vec3f, sigma: vec3f, noise: f32) -> vec3f {
  return sigma * 3.0 + vec3f(noise + mean.x * 0.002 + 1e-6);
}
fn giReflectionClamp(history: vec3f, mean: vec3f, reach: vec3f, coverage: f32) -> vec3f {
  var clamped: vec3f = max(giFromYCoCg(clamp(giToYCoCg(history), mean - reach, mean + reach)), vec3f(0.0));
  return mix(history, clamped, coverage);
}
fn giClampDistance(history: vec3f, clamped: vec3f, reach: vec3f) -> f32 {
  var d: vec3f = abs(giToYCoCg(history) - giToYCoCg(clamped)) / reach;
  return max(d.x, max(d.y, d.z));
}
fn giReflectionFrames(frames: f32, maxFrames: f32, coverage: f32, distance: f32) -> f32 {
  var most: f32 = 1.0 + (maxFrames - 1.0) * (1.0 - clamp(distance, 0.0, 1.0));
  return max(min(frames + coverage, most), max(coverage, 1e-3));
}
fn giNoiseStep(noise: f32, mean: vec3f, history: vec3f, share: f32) -> f32 {
  var d: vec3f = mean - giToYCoCg(history);
  return sqrt((1.0 - share) * (noise * noise + share * dot(d, d)));
}
fn mycoPlanarReceiverPixel(flags: f32) -> bool {
  return (u32(max(flags, 0.0) + 0.5) & 2u) != 0u;
}
fn giReflectionTraces(roughness: f32, maxRoughness: f32, sky: bool, planar: bool) -> bool {
  return !sky && !planar && roughness <= maxRoughness;
}
fn giQuarterTraces(x: u32, y: u32, frame: u32) -> bool {
  var k: u32 = frame % 4u;
  var ox: u32 = k & 1u;
  var oy: u32 = (k >> 1u) ^ (k & 1u);
  return (x & 1u) == ox && (y & 1u) == oy;
}
fn giReflectionAlpha(roughness: f32) -> f32 {
  return max(roughness * roughness, 0.002);
}
fn giGgxD(alpha: f32, nh: f32) -> f32 {
  var a2: f32 = max(alpha * alpha, 1e-8);
  var d: f32 = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265358979 * d * d);
}
fn giSmithG1(alpha: f32, nv: f32) -> f32 {
  var a2: f32 = alpha * alpha;
  return 2.0 * nv / max(nv + sqrt(a2 + (1.0 - a2) * nv * nv), 1e-8);
}
fn giSampleVndf(ve: vec3f, alpha: f32, u1: f32, u2: f32) -> vec3f {
  var vh: vec3f = normalize(vec3f(alpha * ve.x, alpha * ve.y, ve.z));
  var lensq: f32 = vh.x * vh.x + vh.y * vh.y;
  var t1: vec3f = vec3f(1.0, 0.0, 0.0);
  if (lensq > 0.0) {
    t1 = vec3f(-vh.y, vh.x, 0.0) * inverseSqrt(lensq);
  }
  var t2: vec3f = cross(vh, t1);
  var r: f32 = sqrt(u1);
  var phi: f32 = 6.28318530717959 * u2;
  var p1: f32 = r * cos(phi);
  var p2: f32 = r * sin(phi);
  var s: f32 = 0.5 * (1.0 + vh.z);
  p2 = (1.0 - s) * sqrt(max(1.0 - p1 * p1, 0.0)) + s * p2;
  var nh: vec3f = t1 * p1 + t2 * p2 + vh * sqrt(max(0.0, 1.0 - p1 * p1 - p2 * p2));
  return normalize(vec3f(alpha * nh.x, alpha * nh.y, max(nh.z, 0.0)));
}
fn giLobePdf(alpha: f32, nv: f32, nh: f32) -> f32 {
  var v: f32 = max(nv, 1e-6);
  return giSmithG1(alpha, v) * giGgxD(alpha, max(nh, 0.0)) / (4.0 * v);
}
fn giBasis(n: vec3f) -> mat3x3f {
  var sgn: f32 = 1.0;
  if (n.z < 0.0) {
    sgn = -1.0;
  }
  var a: f32 = -1.0 / (sgn + n.z);
  var b: f32 = n.x * n.y * a;
  return mat3x3f(vec3f(1.0 + sgn * n.x * n.x * a, sgn * b, -sgn * n.x), vec3f(b, sgn + n.y * n.y * a, -n.y), n);
}
fn giLikeness(depthGap: f32, normalCos: f32) -> f32 {
  return clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
}
fn giReuseShare(ownPdf: f32, likeness: f32, allPdfs: f32) -> f32 {
  return ownPdf * likeness / max(allPdfs, 1e-12);
}
fn giHitCode(distance: f32, coverage: f32, u: f32) -> u32 {
  var level: f32 = min(floor(clamp(coverage, 0.0, 1.0) * 14.0 + u), 14.0);
  var code: f32 = 0.0;
  if (distance > 0.0) {
    code = clamp(floor((log2(distance) + 10.0) / 20.0 * 2046.0 + 1.5), 1.0, 2047.0);
  }
  return u32(level) * 2048u + u32(code);
}
fn giHitCodeDistance(code: u32) -> f32 {
  var stops: u32 = code & 2047u;
  if (stops == 0u) {
    return 0.0;
  }
  return exp2((f32(stops) - 1.0) / 2046.0 * 20.0 - 10.0);
}
fn giHitCodeCoverage(code: u32) -> f32 {
  return f32(code >> 11u) / 14.0;
}
const GI_BILATERAL_FRAMES: f32 = 4.0;
const GI_BILATERAL_DEVIATION: f32 = 0.5;
fn giFreshAmount(frames: f32) -> f32 {
  return clamp((GI_BILATERAL_FRAMES - frames) / (GI_BILATERAL_FRAMES - 1.0), 0.0, 1.0);
}
fn giBilateralAmount(frames: f32, deviation: f32) -> f32 {
  var noisy: f32 = clamp((deviation - GI_BILATERAL_DEVIATION) / GI_BILATERAL_DEVIATION, 0.0, 1.0);
  return max(giFreshAmount(frames), noisy);
}
fn giBilateralWeight(distance2: f32, depthGap: f32, normalCos: f32, lumaGap: f32) -> f32 {
  var likeness: f32 = clamp(1.0 - depthGap / 0.05, 0.0, 1.0) * clamp((normalCos - 0.9) / 0.1, 0.0, 1.0);
  return exp(-distance2 / 4.5) * likeness / (1.0 + 4.0 * lumaGap);
}
fn giWriteRecord(half: u32, probe: u32, px: vec2u, depth: f32, normal: vec3f, flags: u32) {
  let at = giRecordAt(half, probe);
  records[at] = px.x | (px.y << 16u);
  records[at + 1u] = bitcast<u32>(depth);
  records[at + 2u] = giPackNormal(normal);
  records[at + 3u] = flags;
}
fn giRecordPixel(half: u32, probe: u32) -> vec2u {
  let w = records[giRecordAt(half, probe)];
  return vec2u(w & 0xffffu, w >> 16u);
}
fn giRecordDepth(half: u32, probe: u32) -> f32 {
  return bitcast<f32>(records[giRecordAt(half, probe) + 1u]);
}
fn giRecordNormal(half: u32, probe: u32) -> vec3f {
  return giUnpackNormal(records[giRecordAt(half, probe) + 2u]);
}
fn giRecordFlags(half: u32, probe: u32) -> u32 {
  return records[giRecordAt(half, probe) + 3u];
}
fn giRecordPosition(half: u32, probe: u32) -> vec3f {
  return giPixelPosition(vec2f(giRecordPixel(half, probe)), giRecordDepth(half, probe));
}
fn giViewNormalAt(px: vec2u) -> vec3f {
  let n = textureLoad(normalTex, giImageTexel(vec2i(px)), 0).xyz;
  return n / max(length(n), 1e-6);
}
@compute @workgroup_size(8, 8)
fn screenProbePlace(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= view.grid.x || id.y >= view.grid.y) {
    return;
  }
  let cell = id.x + id.y * view.grid.x;
  let half = giThisHalf();
  let jitter = giProbeJitter(cell, view.frame, f32(GI_SCREEN_PROBE_PIXELS));
  let size = vec2u(view.size);
  let px = min(id.xy * GI_SCREEN_PROBE_PIXELS + vec2u(jitter), max(size, vec2u(1u)) - vec2u(1u));
  let depth = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
  if (giIsSkyDepth(depth)) {
    giWriteRecord(half, cell, px, 0.0, vec3f(0.0, 0.0, -1.0), GI_SCREEN_PROBE_FLAG_EMPTY);
  } else {
    giWriteRecord(half, cell, px, depth, giViewNormalAt(px), 0u);
  }
  let ax = view.grid.x * 2u;
  for (var k = 0u; k < 4u; k++) {
    let a = (id.x * 2u + (k & 1u)) + (id.y * 2u + (k >> 1u)) * ax;
    atomicStore(&adaptiveCount[1u + a], GI_NONE);
  }
  if (cell == 0u) {
    atomicStore(&adaptiveCount[0], 0u);
  }
  if (cell < view.adaptiveCapacity) {
    giWriteRecord(half, view.grid.x * view.grid.y + cell, vec2u(0u), 0.0, vec3f(0.0, 0.0, -1.0), GI_SCREEN_PROBE_FLAG_EMPTY | GI_SCREEN_PROBE_FLAG_ADAPTIVE);
  }
}
struct GiGridCorners {
  probes: vec4u,
  weights: vec4f,
  sum: f32,
}
fn giGridCorners(half: u32, px: vec2f, p: vec3f, n: vec3f, depth: f32) -> GiGridCorners {
  var out: GiGridCorners;
  let g = (px - vec2f(f32(GI_SCREEN_PROBE_PIXELS) * 0.5)) / f32(GI_SCREEN_PROBE_PIXELS);
  let base = vec2i(floor(g));
  let f = g - floor(g);
  out.sum = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let c = clamp(base + vec2i(i32(k & 1u), i32(k >> 1u)), vec2i(0), vec2i(view.grid) - vec2i(1));
    let probe = u32(c.x) + u32(c.y) * view.grid.x;
    out.probes[k] = probe;
    let bx = select(1.0 - f.x, f.x, (k & 1u) == 1u);
    let by = select(1.0 - f.y, f.y, (k >> 1u) == 1u);
    var w = 0.0;
    if ((giRecordFlags(half, probe) & GI_SCREEN_PROBE_FLAG_EMPTY) == 0u) {
      w = bx * by * giPlaneWeight(p, n, giRecordPosition(half, probe), depth);
    }
    out.weights[k] = w;
    out.sum += w;
  }
  return out;
}
@compute @workgroup_size(8, 8)
fn screenProbeAdaptive(@builtin(global_invocation_id) id: vec3u) {
  let ax = view.grid.x * 2u;
  if (id.x >= ax || id.y >= view.grid.y * 2u || view.adaptiveCapacity == 0u) {
    return;
  }
  let half = giThisHalf();
  let a = id.x + id.y * ax;
  let jitter = giProbeJitter(a + 65536u, view.frame, f32(GI_ADAPTIVE_PIXELS));
  let size = vec2u(view.size);
  let px = min(id.xy * GI_ADAPTIVE_PIXELS + vec2u(jitter), max(size, vec2u(1u)) - vec2u(1u));
  let depth = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
  if (giIsSkyDepth(depth)) {
    return;
  }
  let n = giViewNormalAt(px);
  let p = giPixelPosition(vec2f(px), depth);
  let corners = giGridCorners(half, vec2f(px), p, n, depth);
  if (!giNeedsAdaptive(corners.sum)) {
    return;
  }
  let slot = atomicAdd(&adaptiveCount[0], 1u);
  if (slot >= view.adaptiveCapacity) {
    return;
  }
  giWriteRecord(half, view.grid.x * view.grid.y + slot, px, depth, n, GI_SCREEN_PROBE_FLAG_ADAPTIVE);
  atomicStore(&adaptiveCount[1u + a], slot);
}
fn giWorldProbeRadiance(p: vec3f, dir: vec3f, n: vec3f) -> vec4f {
  let onSurface = any(n != vec3f(0.0));
  let texel = giOctDirectionTexel(dir, GI_PROBE_OCT_SIZE);
  let word = texel.x + texel.y * GI_PROBE_OCT_SIZE;
  for (var k = 0u; k < 4u; k++) {
    let c = params.probeClipmaps[k];
    if ((c.flags & GI_CLIPMAP_VALID) == 0u) {
      continue;
    }
    let spacing = giProbeSpacing(k);
    let q = (p - c.origin) / spacing;
    let rel = vec3i(floor(q));
    let base = c.originProbe + rel;
    if (any(rel < vec3i(0)) || any(rel >= vec3i(c.grid) - vec3i(1))) {
      continue;
    }
    let frac = q - floor(q);
    var sum = vec3f(0.0);
    var weight = 0.0;
    var allSum = vec3f(0.0);
    var allWeight = 0.0;
    for (var corner = 0u; corner < 8u; corner++) {
      let o = vec3i(i32(corner & 1u), i32((corner >> 1u) & 1u), i32((corner >> 2u) & 1u));
      let slot = giProbeSlot(k, base + o);
      giStamp(slot);
      let state = probeData[slot * GI_PROBE_WORDS + GI_PROBE_STATE + 3u];
      if ((state & GI_PROBE_VALID) == 0u || (state & GI_PROBE_INVALID) != 0u) {
        continue;
      }
      let wt = select(1.0 - frac.x, frac.x, o.x == 1) * select(1.0 - frac.y, frac.y, o.y == 1) * select(1.0 - frac.z, frac.z, o.z == 1);
      let probe = giWorldProbeAt(k, base + o, slot);
      let along = giWorldProbeParallax(slot, probe, p, dir);
      let radiance = giUnpackRadiance(probeData[slot * GI_PROBE_WORDS + along.x + along.y * GI_PROBE_OCT_SIZE]);
      allSum += giUnpackRadiance(probeData[slot * GI_PROBE_WORDS + word]) * wt;
      allWeight += wt;
      if (onSurface) {
        let ws = wt * giWorldProbeSurfaceWeight(slot, probe, p, n, spacing.x);
        sum += radiance * ws;
        weight += ws;
      } else if (giWorldProbeSees(slot, probe, p, spacing.x)) {
        sum += radiance * wt;
        weight += wt;
      }
    }
    if (weight > 0.0) {
      return vec4f(sum / weight, weight);
    }
    if (allWeight > 0.0) {
      return vec4f(allSum / allWeight, allWeight);
    }
    return vec4f(0.0);
  }
  return vec4f(0.0);
}
fn giWorldProbeSees(slot: u32, probe: vec3f, p: vec3f, spacing: f32) -> bool {
  let toward = p - probe;
  let d = length(toward);
  if (d <= 1.0e-4) {
    return true;
  }
  return giProbeSeesPoint(giProbeHitDistance(slot, giOctDirectionTexel(toward / d, GI_PROBE_OCT_SIZE)), d, spacing);
}
fn giWorldProbeParallax(slot: u32, probe: vec3f, p: vec3f, dir: vec3f) -> vec2u {
  let texel = giOctDirectionTexel(dir, GI_PROBE_OCT_SIZE);
  let radius = giProbeHitDistance(slot, texel);
  if (radius >= GI_PROBE_FAR_DISTANCE * 0.5) {
    return texel;
  }
  let o = p - probe;
  let t = giSphereExit(o, dir, radius);
  if (t < 0.0) {
    return texel;
  }
  let seen = o + dir * t;
  return giOctDirectionTexel(normalize(seen), GI_PROBE_OCT_SIZE);
}
fn giBeyondField(p: vec3f, dir: vec3f, n: vec3f) -> vec4f {
  let probe = giWorldProbeRadiance(p, dir, n);
  if (probe.w > 0.0) {
    return vec4f(probe.rgb, f32(GI_SOURCE_WORLD_PROBE));
  }
  return vec4f(giSky(dir), f32(GI_SOURCE_SKY));
}
struct GiRayResult {
  radiance: vec3f,
  distance: f32,
  source: u32,
}
fn giSceneColorAt(p: vec3f, mip: f32) -> vec4f {
  let prev = giPreviousPixel(p);
  if (prev.z < 0.5) {
    return vec4f(0.0);
  }
  let level = min(mip, view.colorMips);
  let rim = min(vec2f(0.5 * exp2(ceil(level))), view.size * 0.5);
  let at = clamp(prev.xy, rim, view.size - rim) / vec2f(textureDimensions(sceneColorTex, 0));
  let c = textureSampleLevel(sceneColorTex, skySampler, at, level);
  return vec4f(max(c.rgb, vec3f(0.0)) * view.exposureRatio * params.preExposure, 1.0);
}
fn giTraceRay(origin: vec3f, n: vec3f, dir: vec3f, screenLength: f32, fieldLength: f32, jitter: f32, coneMip: f32) -> GiRayResult {
  var out: GiRayResult;
  var resume = 0.0;
  let steps = max(view.screenSteps, 1u);
  let stepLength = screenLength / f32(steps);
  if (screenLength > 0.0 && view.screenSteps > 0u) {
    for (var i = 0u; i < steps; i++) {
      let t = (f32(i) + jitter) * stepLength;
      let q = origin + dir * t;
      let v = giToView(q);
      if (v.z <= view.near) {
        break;
      }
      let px = giViewPixel(v);
      if (px.x < 0.0 || px.y < 0.0 || px.x >= view.size.x || px.y >= view.size.y) {
        break;
      }
      let sceneDepth = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
      if (giIsSkyDepth(sceneDepth)) {
        resume = t;
        continue;
      }
      let verdict = giScreenHit(v.z, sceneDepth, giScreenThickness(stepLength, v.z));
      if (verdict == 0u) {
        resume = t;
        continue;
      }
      if (verdict == 1u) {
        let c = giSceneColorAt(q, log2(1.0 + t * coneMip));
        if (c.w > 0.5) {
          out.radiance = c.rgb;
          out.distance = t;
          out.source = GI_SOURCE_SCREEN;
          return out;
        }
      }
      break;
    }
  }
  let start = origin + dir * resume + n * giFieldStartLift(fieldVoxelSize(origin), dot(dir, n), resume);
  let reach = max(fieldLength - resume, 0.0);
  let hit = traceFieldHit(start, dir, reach, FIELD_RAY_EXPAND);
  if (hit.hit) {
    out.radiance = giHitLighting(start + dir * hit.t, dir, true);
    out.distance = resume + hit.t;
    out.source = GI_SOURCE_FIELD;
    return out;
  }
  let beyond = giBeyondField(start + dir * hit.t, dir, vec3f(0.0));
  out.radiance = beyond.rgb;
  out.distance = GI_SKY_FAR;
  out.source = u32(beyond.w);
  return out;
}
var<workgroup> rayImportance: array<f32, 64>;
var<workgroup> rayFacing: array<u32, 64>;
var<workgroup> rayCdf: array<f32, 64>;
var<workgroup> rayTexel: array<u32, 64>;
fn giChooseRays(lid: u32, importance: f32, facing: bool, n: u32, guide: f32, seed: u32) {
  rayImportance[lid] = importance;
  rayFacing[lid] = select(0u, 1u, facing);
  workgroupBarrier();
  if (lid == 0u) {
    var sum = 0.0;
    var count = 0.0;
    for (var i = 0u; i < 64u; i++) {
      sum += rayImportance[i];
      count += f32(rayFacing[i]);
    }
    var running = 0.0;
    for (var i = 0u; i < 64u; i++) {
      running += giRayPdf(rayImportance[i], sum, rayFacing[i] != 0u, count, guide);
      rayCdf[i] = running;
    }
    for (var i = 63u; i > 0u; i--) {
      if (rayCdf[i] > rayCdf[i - 1u]) {
        rayCdf[i] = 2.0;
        break;
      }
    }
  }
  workgroupBarrier();
  if (lid < n) {
    let x = giRayStratum(lid, n, giHash(seed * 64u + lid));
    var pick = 63u;
    for (var i = 64u; i > 0u; i--) {
      if (x < rayCdf[i - 1u]) {
        pick = i - 1u;
      }
    }
    rayTexel[lid] = pick;
  }
  workgroupBarrier();
}
var<workgroup> traceProbe: u32;
var<workgroup> traceHistory: u32;
var<workgroup> traceBorrowed: u32;
var<workgroup> traceSkip: u32;
var<workgroup> guideGlow: array<f32, 64>;
var<workgroup> texelSums: array<vec3f, 64>;
var<workgroup> rayRadiance: array<vec4f, 64>;
var<workgroup> raySource: array<u32, 64>;
var<workgroup> sourceCounts: array<atomic<u32>, 5>;
fn giTexelSolidAngle(texel: vec2u) -> f32 {
  let n = f32(GI_PROBE_OCT_SIZE);
  let a = giOctDecode(vec2f(texel) / n * 2.0 - vec2f(1.0));
  let b = giOctDecode((vec2f(texel) + vec2f(1.0, 0.0)) / n * 2.0 - vec2f(1.0));
  let c = giOctDecode((vec2f(texel) + vec2f(0.0, 1.0)) / n * 2.0 - vec2f(1.0));
  let d = giOctDecode((vec2f(texel) + vec2f(1.0)) / n * 2.0 - vec2f(1.0));
  return 0.5 * (length(cross(b - a, c - a)) + length(cross(b - d, c - d)));
}
fn giLuminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
fn giProbeWorldPosition(half: u32, probe: u32) -> vec3f {
  let at = giPositionAt(half, probe);
  return vec3f(bitcast<f32>(probeMaps[at]), bitcast<f32>(probeMaps[at + 1u]), bitcast<f32>(probeMaps[at + 2u]));
}
fn giLastProbeStands(probe: u32, p: vec3f, n: vec3f, depth: f32) -> bool {
  let last = giLastHalf();
  if ((records[giRecordAt(last, probe) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u) {
    return false;
  }
  return giPlaneWeight(p, n, giProbeWorldPosition(last, probe), depth) > 0.0;
}
fn giReprojectProbe(p: vec3f, n: vec3f, depth: f32) -> vec2u {
  if ((view.flags & GI_VIEW_RESET) != 0u) {
    return vec2u(GI_NONE, 0u);
  }
  let prev = giPreviousPixel(p);
  if (prev.z < 0.5) {
    return vec2u(GI_NONE, 0u);
  }
  let cell = min(vec2u(prev.xy) / GI_SCREEN_PROBE_PIXELS, view.grid - vec2u(1u));
  let own = cell.x + cell.y * view.grid.x;
  if (giLastProbeStands(own, p, n, depth)) {
    return vec2u(own, 0u);
  }
  var nearest = GI_NONE;
  var best = 1e30;
  for (var k = 0; k < 9; k++) {
    let c = vec2i(cell) + vec2i(k % 3 - 1, k / 3 - 1);
    if (k == 4 || any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
      continue;
    }
    let probe = u32(c.x) + u32(c.y) * view.grid.x;
    if (!giLastProbeStands(probe, p, n, depth)) {
      continue;
    }
    let off = giProbeWorldPosition(giLastHalf(), probe) - p;
    if (dot(off, off) < best) {
      best = dot(off, off);
      nearest = probe;
    }
  }
  return vec2u(nearest, 1u);
}
@compute @workgroup_size(64)
fn screenProbeTrace(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let probe = wid.x + wid.y * 32768u;
  let half = giThisHalf();
  if (lid == 0u) {
    var skip = 1u;
    var history = vec2u(GI_NONE, 0u);
    if (probe < giProbeCount()) {
      let flags = records[giRecordAt(half, probe) + 3u];
      skip = select(0u, 1u, (flags & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u);
      if (skip == 0u) {
        let depth = giRecordDepth(half, probe);
        let p = giToWorld(giRecordPosition(half, probe));
        let n = giNormalToWorld(giRecordNormal(half, probe));
        let at = giPositionAt(half, probe);
        probeMaps[at] = bitcast<u32>(p.x);
        probeMaps[at + 1u] = bitcast<u32>(p.y);
        probeMaps[at + 2u] = bitcast<u32>(p.z);
        probeMaps[at + 3u] = bitcast<u32>(depth);
        history = giReprojectProbe(p, n, depth);
        if ((flags & GI_SCREEN_PROBE_FLAG_ADAPTIVE) != 0u) {
          atomicAdd(&giCounters.adaptiveProbes, 1u);
        } else {
          atomicAdd(&giCounters.screenProbes, 1u);
        }
      }
    }
    traceSkip = skip;
    traceHistory = history.x;
    traceBorrowed = history.y;
    for (var s = 0u; s < 5u; s++) {
      atomicStore(&sourceCounts[s], 0u);
    }
  }
  if (workgroupUniformLoad(&traceSkip) != 0u) {
    return;
  }
  let history = workgroupUniformLoad(&traceHistory);
  let borrowed = workgroupUniformLoad(&traceBorrowed) != 0u;
  let depth = giRecordDepth(half, probe);
  let pView = giRecordPosition(half, probe);
  let p = giToWorld(pView);
  let n = giNormalToWorld(giRecordNormal(half, probe));
  let texel = vec2u(lid % GI_PROBE_OCT_SIZE, lid / GI_PROBE_OCT_SIZE);
  let texelDir = giOctTexelDirection(texel, GI_PROBE_OCT_SIZE);
  let cosine = dot(texelDir, n);
  let solidAngle = giTexelSolidAngle(texel);
  var importance = 0.0;
  var guide = 0.0;
  let reference = (view.flags & GI_VIEW_REFERENCE) != 0u;
  var remembered = vec3f(0.0);
  var rememberedRays = 0.0;
  var rememberedHit = 0u;
  var change = vec2f(0.0);
  if (history != GI_NONE) {
    let at = giRawAt(giLastHalf(), history) + lid * 2u;
    remembered = giUnpackRadiance(probeMaps[at]);
    rememberedHit = probeMaps[at + 1u];
    rememberedRays = f32(u32(unpack2x16float(rememberedHit).y) >> 3u);
    change = unpack2x16unorm(probeMaps[giPositionAt(giLastHalf(), history) + GI_STATE_CHANGE]);
  } else {
    remembered = max(giBeyondField(p, texelDir, n).rgb, vec3f(0.0));
  }
  if (!reference) {
    if (history != GI_NONE) {
      guideGlow[lid] = giLuminance(giUnpackRadiance(probeMaps[giFilteredAt(history) + lid]));
    } else {
      guideGlow[lid] = giLuminance(remembered);
    }
  }
  workgroupBarrier();
  if (!reference) {
    var brightest = 0.0;
    for (var k = 0u; k < 9u; k++) {
      let around = giOctBorderSource(texel + vec2u(k % 3u, k / 3u), GI_PROBE_OCT_SIZE) - vec2u(1u);
      brightest = max(brightest, guideGlow[around.x + around.y * GI_PROBE_OCT_SIZE]);
    }
    importance = giRayImportance(cosine, giGuideLuminance(guideGlow[lid], brightest), solidAngle);
    guide = view.guide;
  }
  let rays = select(min(view.probeRays, 64u), 64u, reference);
  let seed = probe * 7919u + view.frame * 104729u;
  giChooseRays(lid, importance, giRayFacing(cosine), rays, guide, seed);
  if (lid < rays) {
    let t = rayTexel[lid];
    let cell = vec2f(f32(t % GI_PROBE_OCT_SIZE), f32(t / GI_PROBE_OCT_SIZE));
    let u = vec2f(giHash(seed + lid * 3u + 1u), giHash(seed + lid * 3u + 2u));
    let dir = giOctDecode((cell + u) / f32(GI_PROBE_OCT_SIZE) * 2.0 - vec2f(1.0));
    let bias = max(0.02, depth * 0.004);
    let origin = p + n * bias + dir * bias;
    let screenLength = min(view.probeTraceDistance, depth * 0.5);
    let r = giTraceRay(origin, n, dir, screenLength, view.probeTraceDistance, giHash(seed + lid * 3u), 0.0);
    rayRadiance[lid] = vec4f(r.radiance, r.distance);
    raySource[lid] = r.source;
    atomicAdd(&sourceCounts[r.source], 1u);
  }
  workgroupBarrier();
  var sum = vec3f(0.0);
  var count = 0.0;
  var distance = GI_SKY_FAR;
  var source = GI_SOURCE_NONE;
  for (var r = 0u; r < rays; r++) {
    if (rayTexel[r] == lid) {
      sum += rayRadiance[r].rgb;
      distance = min(distance, rayRadiance[r].w);
      source = raySource[r];
      count += 1.0;
    }
  }
  let out = giRawAt(half, probe) + lid * 2u;
  var found = vec2f(0.0);
  if (count > 0.0) {
    let now = max(sum / count, vec3f(0.0));
    var kept = 0.0;
    if (!reference && rememberedRays > 0.0) {
      kept = giTexelMemory(rememberedRays, change.x, borrowed);
      if (!borrowed) {
        found = vec2f(giLuminance(now), giLuminance(remembered)) * giRayImportance(cosine, 1.0, solidAngle);
      }
    }
    let light = mix(remembered, now, giTexelShare(kept, count));
    let held = min(round(kept + count), GI_TEXEL_MEMORY);
    probeMaps[out] = giPackRadiance(giDitherRadiance(light, giHash((seed ^ 0x5bd1e995u) + lid)));
    probeMaps[out + 1u] = pack2x16float(vec2f(min(distance, 60000.0), f32(source) + held * 8.0));
  } else if (rememberedRays > 0.0 || (history != GI_NONE && !giRayFacing(cosine))) {
    let held = select(rememberedRays, min(rememberedRays, GI_BORROWED_MEMORY), borrowed);
    probeMaps[out] = probeMaps[giRawAt(giLastHalf(), history) + lid * 2u];
    probeMaps[out + 1u] = pack2x16float(vec2f(unpack2x16float(rememberedHit).x, f32(GI_SOURCE_NONE) + held * 8.0));
  } else {
    if (history != GI_NONE) {
      remembered = max(giBeyondField(p, texelDir, n).rgb, vec3f(0.0));
    }
    probeMaps[out] = giPackRadiance(remembered);
    probeMaps[out + 1u] = pack2x16float(vec2f(GI_SKY_FAR, f32(GI_SOURCE_NONE)));
  }
  texelSums[lid] = vec3f(found, giLuminance(giUnpackRadiance(probeMaps[out])) * max(cosine, 0.0) * solidAngle);
  workgroupBarrier();
  if (lid == 0u) {
    var sums = vec3f(0.0);
    for (var k = 0u; k < 64u; k++) {
      sums += texelSums[k];
    }
    var slow = sums.xy;
    var shown = -1.0;
    if (history != GI_NONE) {
      let last = giPositionAt(giLastHalf(), history);
      slow = mix(vec2f(bitcast<f32>(probeMaps[last + GI_STATE_SMOOTH_NOW]), bitcast<f32>(probeMaps[last + GI_STATE_SMOOTH_MEMORY])), slow, giSumShare(change.x));
      if (!borrowed) {
        shown = giShownLight(bitcast<f32>(probeMaps[last + GI_STATE_SHOWN]), bitcast<f32>(probeMaps[last + GI_STATE_LIGHT]), change.y, view.historyFrames);
      }
    }
    let state = giPositionAt(half, probe);
    probeMaps[state + GI_STATE_NOW] = bitcast<u32>(sums.x);
    probeMaps[state + GI_STATE_MEMORY] = bitcast<u32>(sums.y);
    probeMaps[state + GI_STATE_SMOOTH_NOW] = bitcast<u32>(slow.x);
    probeMaps[state + GI_STATE_SMOOTH_MEMORY] = bitcast<u32>(slow.y);
    probeMaps[state + GI_STATE_LIGHT] = bitcast<u32>(sums.z);
    probeMaps[state + GI_STATE_SHOWN] = bitcast<u32>(shown);
    atomicAdd(&giCounters.raysScreen, atomicLoad(&sourceCounts[GI_SOURCE_SCREEN]));
    atomicAdd(&giCounters.raysField, atomicLoad(&sourceCounts[GI_SOURCE_FIELD]));
    atomicAdd(&giCounters.raysWorldProbe, atomicLoad(&sourceCounts[GI_SOURCE_WORLD_PROBE]));
    atomicAdd(&giCounters.raysSky, atomicLoad(&sourceCounts[GI_SOURCE_SKY]));
  }
}
var<workgroup> filterSkip: u32;
var<workgroup> filterRadiance: array<vec3f, 64>;
var<workgroup> filterKnown: array<vec2f, 64>;
fn giRawRadiance(half: u32, probe: u32, texel: u32) -> vec3f {
  return giUnpackRadiance(probeMaps[giRawAt(half, probe) + texel * 2u]);
}
fn giRawDistance(half: u32, probe: u32, texel: u32) -> f32 {
  return unpack2x16float(probeMaps[giRawAt(half, probe) + texel * 2u + 1u]).x;
}
fn giProbeStateAt(half: u32, probe: u32, word: u32) -> f32 {
  return bitcast<f32>(probeMaps[giPositionAt(half, probe) + word]);
}
fn giChangeAround(half: u32, probe: u32, cell: vec2i, p: vec3f, n: vec3f, depth: f32, word: u32) -> f32 {
  var sums = vec2f(0.0);
  var squares = vec3f(0.0);
  var weights = vec2f(0.0);
  for (var k = 0; k < 10; k++) {
    var other = probe;
    var w = 1.0;
    if (k < 9) {
      let c = cell + vec2i(k % 3 - 1, k / 3 - 1);
      if (any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
        continue;
      }
      other = u32(c.x) + u32(c.y) * view.grid.x;
      if (other == probe || (records[giRecordAt(half, other) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u) {
        continue;
      }
      w = giPlaneWeight(p, n, vec3f(giProbeStateAt(half, other, 0u), giProbeStateAt(half, other, 1u), giProbeStateAt(half, other, 2u)), depth);
    }
    let now = giProbeStateAt(half, other, word);
    let memory = giProbeStateAt(half, other, word + 1u);
    if (w <= 0.0 || memory < 0.0 || now + memory <= 0.0) {
      continue;
    }
    let gap = now - memory;
    sums += vec2f(now, memory) * w;
    squares += vec3f(gap * gap, gap * memory, memory * memory) * w;
    weights += vec2f(w, w * w);
  }
  if (weights.x <= 0.0) {
    return 0.0;
  }
  let mean = sums / weights.x;
  let count = weights.x * weights.x / weights.y;
  if (word == GI_STATE_LIGHT) {
    return giLightDrift(mean.x, mean.y, squares / weights.x, count, view.historyFrames);
  }
  return giLightChange(mean.x, mean.y, squares / weights.x, count, word == GI_STATE_SMOOTH_NOW);
}
@compute @workgroup_size(64)
fn screenProbeFilter(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let probe = wid.x + wid.y * 32768u;
  let half = giThisHalf();
  if (lid == 0u) {
    var skip = 1u;
    if (probe < giProbeCount()) {
      skip = select(0u, 1u, (records[giRecordAt(half, probe) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u);
    }
    filterSkip = skip;
  }
  if (workgroupUniformLoad(&filterSkip) != 0u) {
    return;
  }
  let gridCount = view.grid.x * view.grid.y;
  let texel = vec2u(lid % GI_PROBE_OCT_SIZE, lid / GI_PROBE_OCT_SIZE);
  let dir = giOctTexelDirection(texel, GI_PROBE_OCT_SIZE);
  let at = giPositionAt(half, probe);
  let p = vec3f(bitcast<f32>(probeMaps[at]), bitcast<f32>(probeMaps[at + 1u]), bitcast<f32>(probeMaps[at + 2u]));
  let depth = bitcast<f32>(probeMaps[at + 3u]);
  let n = giNormalToWorld(giRecordNormal(half, probe));
  let cosine = dot(dir, n);
  let known = max(cosine, 0.0) * solidAngles[lid];
  let rays = f32(u32(unpack2x16float(probeMaps[giRawAt(half, probe) + lid * 2u + 1u]).y) >> 3u);
  filterKnown[lid] = vec2f(giKnownShare(rays), 1.0) * known;
  if (lid == 0u) {
    let own = vec2i(giRecordPixel(half, probe) / GI_SCREEN_PROBE_PIXELS);
    let change = max(giChangeAround(half, probe, own, p, n, depth, GI_STATE_NOW), giChangeAround(half, probe, own, p, n, depth, GI_STATE_SMOOTH_NOW));
    let drift = giChangeAround(half, probe, own, p, n, depth, GI_STATE_LIGHT);
    probeMaps[at + GI_STATE_CHANGE] = pack2x16unorm(vec2f(change, giPictureChange(change, drift, view.historyFrames)));
  }
  var weight = giFilterOwnWeight(giRayFacing(cosine));
  var sum = giRawRadiance(half, probe, lid) * weight;
  if (probe < gridCount && (view.flags & GI_VIEW_REFERENCE) == 0u) {
    let cell = vec2i(i32(probe % view.grid.x), i32(probe / view.grid.x));
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let c = cell + vec2i(i, j);
        if ((i == 0 && j == 0) || any(c < vec2i(0)) || any(c >= vec2i(view.grid))) {
          continue;
        }
        let other = u32(c.x) + u32(c.y) * view.grid.x;
        if ((records[giRecordAt(half, other) + 3u] & GI_SCREEN_PROBE_FLAG_EMPTY) != 0u || !giRayFacing(dot(dir, giNormalToWorld(giRecordNormal(half, other))))) {
          continue;
        }
        let oat = giPositionAt(half, other);
        let q = vec3f(bitcast<f32>(probeMaps[oat]), bitcast<f32>(probeMaps[oat + 1u]), bitcast<f32>(probeMaps[oat + 2u]));
        let plane = giPlaneWeight(p, n, q, depth);
        if (plane <= 0.0) {
          continue;
        }
        let hit = q + dir * giRawDistance(half, other, lid);
        let seen = normalize(hit - p);
        let w = plane * giFilterAngleWeight(dot(seen, dir));
        sum += giRawRadiance(half, other, lid) * w;
        weight += w;
      }
    }
  }
  let filtered = max(sum / weight, vec3f(0.0));
  probeMaps[giFilteredAt(probe) + lid] = giPackRadiance(filtered);
  filterRadiance[lid] = filtered * (solidAngles[lid] / 3.141592653589793);
  workgroupBarrier();
  if (lid == 0u) {
    var told = vec2f(0.0);
    for (var k = 0u; k < 64u; k++) {
      told += filterKnown[k];
    }
    probeMaps[at + GI_STATE_KNOWN] = bitcast<u32>(told.x / max(told.y, 1e-6));
  }
  let bordered = GI_IRRADIANCE_SIZE + 2u;
  for (var t = lid; t < GI_IRRADIANCE_WORDS; t += 64u) {
    let source = giOctBorderSource(vec2u(t % bordered, t / bordered), GI_IRRADIANCE_SIZE) - vec2u(1u);
    let normal = giOctTexelDirection(source, GI_IRRADIANCE_SIZE);
    var irradiance = vec3f(0.0);
    for (var k = 0u; k < 64u; k++) {
      let d = giOctTexelDirection(vec2u(k % GI_PROBE_OCT_SIZE, k / GI_PROBE_OCT_SIZE), GI_PROBE_OCT_SIZE);
      irradiance += filterRadiance[k] * max(dot(normal, d), 0.0);
    }
    probeMaps[giIrradianceAt(probe) + t] = giPackRadiance(irradiance);
  }
}
fn giScreenProbeIrradiance(probe: u32, n: vec3f) -> vec3f {
  let l = giIrradianceLookup(giOctEncode(n), f32(GI_IRRADIANCE_SIZE));
  let at = giIrradianceAt(probe) + u32(l.x) + u32(l.y) * (GI_IRRADIANCE_SIZE + 2u);
  let row = GI_IRRADIANCE_SIZE + 2u;
  let bottom = mix(giUnpackRadiance(probeMaps[at]), giUnpackRadiance(probeMaps[at + 1u]), l.z);
  let top = mix(giUnpackRadiance(probeMaps[at + row]), giUnpackRadiance(probeMaps[at + row + 1u]), l.z);
  return mix(bottom, top, l.w);
}
fn giProbeLobeRadiance(probe: u32, dir: vec3f) -> vec3f {
  let l = giIrradianceLookup(giOctEncode(dir), f32(GI_PROBE_OCT_SIZE));
  let first = giFilteredAt(probe);
  var sum = vec3f(0.0);
  for (var c = 0u; c < 4u; c++) {
    let o = vec2u(c & 1u, c >> 1u);
    let t = giOctBorderSource(vec2u(l.xy) + o, GI_PROBE_OCT_SIZE) - vec2u(1u);
    let share = select(1.0 - l.z, l.z, o.x == 1u) * select(1.0 - l.w, l.w, o.y == 1u);
    sum += giUnpackRadiance(probeMaps[first + t.x + t.y * GI_PROBE_OCT_SIZE]) * share;
  }
  return sum;
}
fn giScreenProbeState(half: u32, probe: u32) -> vec2f {
  let at = giPositionAt(half, probe);
  return vec2f(bitcast<f32>(probeMaps[at + GI_STATE_KNOWN]), unpack2x16unorm(probeMaps[at + GI_STATE_CHANGE]).y);
}
struct GiPixel {
  sky: bool,
  depth: f32,
  view: vec3f,
  world: vec3f,
  normal: vec3f,
  viewNormal: vec3f,
  toEye: vec3f,
  roughness: f32,
  f0: vec3f,
  planar: bool,
}
fn giPixelAt(px: vec2u) -> GiPixel {
  var s: GiPixel;
  let d = textureLoad(depthTex, giImageTexel(vec2i(px)), 0).r;
  s.depth = d;
  s.sky = giIsSkyDepth(d);
  if (s.sky) {
    return s;
  }
  s.view = giPixelPosition(vec2f(px), d);
  s.world = giToWorld(s.view);
  let nt = textureLoad(normalTex, giImageTexel(vec2i(px)), 0);
  let n = nt.xyz;
  s.viewNormal = n / max(length(n), 1e-6);
  s.planar = mycoPlanarReceiverPixel(nt.a);
  s.normal = giNormalToWorld(s.viewNormal);
  s.toEye = normalize(view.eye - s.world);
  let r = textureLoad(reflectivityTex, giImageTexel(vec2i(px)), 0);
  s.f0 = r.rgb;
  s.roughness = clamp(1.0 - r.a, 0.0, 1.0);
  return s;
}
struct GiGathered {
  diffuse: vec3f,
  specular: vec3f,
  probed: bool,
  known: f32,
  change: f32,
}
fn giGatherPixel(px: vec2u, s: GiPixel) -> GiGathered {
  let half = giThisHalf();
  var jitter = vec2f(0.0);
  if ((view.flags & GI_VIEW_REFERENCE) == 0u) {
    jitter = giGatherJitter(px.x + px.y * u32(view.size.x), view.frame, f32(GI_SCREEN_PROBE_PIXELS));
  }
  let corners = giGridCorners(half, vec2f(px) + jitter, s.view, s.viewNormal, s.depth);
  let r = reflect(-s.toEye, s.normal);
  var diffuse = vec3f(0.0);
  var lobe = vec3f(0.0);
  var cosineLobe = vec3f(0.0);
  var weight = 0.0;
  var state = vec2f(0.0);
  for (var k = 0u; k < 4u; k++) {
    let w = corners.weights[k];
    if (w <= 0.0) {
      continue;
    }
    let probe = corners.probes[k];
    diffuse += giScreenProbeIrradiance(probe, s.normal) * w;
    lobe += giProbeLobeRadiance(probe, r) * w;
    cosineLobe += giScreenProbeIrradiance(probe, r) * w;
    state += giScreenProbeState(half, probe) * w;
    weight += w;
  }
  if (giNeedsAdaptive(corners.sum) && (view.flags & GI_VIEW_ADAPTIVE) != 0u) {
    let cells = vec2i(view.grid * 2u);
    let own = vec2i(px / GI_ADAPTIVE_PIXELS);
    for (var c = 0; c < 9; c++) {
      let cell = own + vec2i(c % 3 - 1, c / 3 - 1);
      if (any(cell < vec2i(0)) || any(cell >= cells)) {
        continue;
      }
      let slot = adaptiveRead[1u + u32(cell.x) + u32(cell.y) * view.grid.x * 2u];
      if (slot == GI_NONE || slot >= view.adaptiveCapacity) {
        continue;
      }
      let probe = view.grid.x * view.grid.y + slot;
      let share = giAdaptiveShare(vec2f(giRecordPixel(half, probe)) - vec2f(px), f32(GI_ADAPTIVE_PIXELS));
      if (share <= 0.0) {
        continue;
      }
      let w = share * giPlaneWeight(s.view, s.viewNormal, giRecordPosition(half, probe), s.depth);
      if (w <= 0.0) {
        continue;
      }
      diffuse += giScreenProbeIrradiance(probe, s.normal) * w;
      lobe += giProbeLobeRadiance(probe, r) * w;
      cosineLobe += giScreenProbeIrradiance(probe, r) * w;
      state += giScreenProbeState(half, probe) * w;
      weight += w;
    }
  }
  if (weight > 0.0) {
    diffuse /= weight;
    lobe /= weight;
    cosineLobe /= weight;
    state /= weight;
  } else {
    diffuse = giProbeIrradiance(s.world, s.normal, s.world, s.normal, true);
    lobe = giWorldProbeRadiance(s.world, r, s.normal).rgb;
    cosineLobe = giProbeIrradiance(s.world, s.normal, s.world, r, true);
  }
  let blend = giRoughSpecularBlend(s.roughness, view.maxRoughness);
  return GiGathered(max(diffuse, vec3f(0.0)), max(mix(lobe, cosineLobe, blend), vec3f(0.0)), weight > 0.0, max(state.x, GI_WORLD_PROBE_SAMPLE), state.y);
}
@compute @workgroup_size(8, 8)
fn gatherIntegrate(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let s = giPixelAt(id.xy);
  if (s.sky) {
    textureStore(gatherDiffuseOut, vec2i(id.xy), vec4f(0.0));
    textureStore(gatherSpecularOut, vec2i(id.xy), vec4f(0.0));
    return;
  }
  let g = giGatherPixel(id.xy, s);
  textureStore(gatherDiffuseOut, vec2i(id.xy), vec4f(g.diffuse, g.known));
  textureStore(gatherSpecularOut, vec2i(id.xy), vec4f(g.specular, g.change));
}
var<workgroup> tileTraces: atomic<u32>;
var<workgroup> tileRays: atomic<u32>;
fn giPixelTraces(px: vec2u, s: GiPixel) -> bool {
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    return false;
  }
  return (view.flags & GI_VIEW_REFLECTIONS_FULL) != 0u || giQuarterTraces(px.x, px.y, view.frame);
}
@compute @workgroup_size(8, 8)
fn reflectionTrace(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid == 0u) {
    atomicStore(&tileTraces, 0u);
    atomicStore(&tileRays, 0u);
  }
  workgroupBarrier();
  let size = vec2u(view.size);
  let inside = id.x < size.x && id.y < size.y;
  var s: GiPixel;
  s.sky = true;
  var traces = false;
  if (inside) {
    s = giPixelAt(id.xy);
    traces = giPixelTraces(id.xy, s);
    if (traces) {
      atomicAdd(&tileTraces, 1u);
    }
  }
  let tileHasRays = workgroupUniformLoad(&tileTraces) != 0u;
  if (inside) {
    if (!tileHasRays || !traces) {
      textureStore(reflectionOut, vec2i(id.xy), vec4f(0.0, 0.0, 0.0, -1.0));
    } else {
      let alpha = giReflectionAlpha(s.roughness);
      let basis = giBasis(s.normal);
      let ve = normalize(s.toEye * basis);
      let seed = (id.x + id.y * size.x) * 9781u + view.frame * 6271u;
      let h = giSampleVndf(ve, alpha, giHash(seed), giHash(seed + 1u));
      var l = reflect(-s.toEye, basis * h);
      if (dot(l, s.normal) <= 0.0) {
        l = reflect(-s.toEye, s.normal);
      }
      let bias = max(0.02, s.depth * 0.003);
      let origin = s.world + s.normal * bias;
      let r = giTraceRay(origin, s.normal, l, min(view.reflectionDistance, s.depth), view.reflectionDistance, giHash(seed + 2u), s.roughness * 4.0);
      textureStore(reflectionOut, vec2i(id.xy), vec4f(r.radiance, r.distance));
      textureStore(reflectionRayOut, vec2i(id.xy), vec4f(giOctEncode(l), 0.0, 0.0));
      atomicAdd(&tileRays, 1u);
    }
  }
  workgroupBarrier();
  if (lid == 0u) {
    atomicAdd(&giCounters.reflectionRays, atomicLoad(&tileRays));
  }
}
fn giPackHit(distance: f32, coverage: f32, u: f32) -> f32 {
  return unpack2x16float(1024u + giHitCode(distance, coverage, u)).x;
}
fn giUnpackHit(alpha: f32) -> vec2f {
  let code = (pack2x16float(vec2f(alpha, 0.0)) & 0xffffu) - 1024u;
  return vec2f(giHitCodeDistance(code), giHitCodeCoverage(code));
}
struct GiResolved {
  radiance: vec3f,
  distance: f32,
  coverage: f32,
}
fn giResolveReflection(px: vec2i, s: GiPixel) -> GiResolved {
  let radius = select(2, 1, (view.flags & GI_VIEW_REFLECTIONS_FULL) != 0u);
  var hits: array<vec4f, 9>;
  var directions: array<vec3f, 9>;
  var normals: array<vec3f, 9>;
  var eyes: array<vec3f, 9>;
  var lobes: array<vec2f, 9>;
  var count = 0u;
  for (var j = -radius; j <= radius; j++) {
    for (var i = -radius; i <= radius; i++) {
      let q = px + vec2i(i, j);
      if (any(q < vec2i(0)) || any(q >= vec2i(view.size)) || count >= 9u) {
        continue;
      }
      let hit = textureLoad(reflectionTex, q, 0);
      if (hit.a < 0.0) {
        continue;
      }
      let o = giPixelAt(vec2u(q));
      let likeness = giLikeness(abs(o.depth - s.depth) / max(s.depth, 1e-4), dot(o.normal, s.normal));
      if (o.sky || likeness <= 0.0) {
        continue;
      }
      hits[count] = hit;
      directions[count] = giOctDecode(textureLoad(reflectionRayTex, q, 0).xy);
      normals[count] = o.normal;
      eyes[count] = o.toEye;
      lobes[count] = vec2f(giReflectionAlpha(o.roughness), likeness);
      count++;
    }
  }
  let alpha = giReflectionAlpha(s.roughness);
  var sum = vec4f(0.0);
  var coverage = 0.0;
  for (var a = 0u; a < count; a++) {
    let l = directions[a];
    var all = 0.0;
    for (var b = 0u; b < count; b++) {
      all += giLobePdf(lobes[b].x, dot(normals[b], eyes[b]), dot(normals[b], normalize(l + eyes[b]))) * lobes[b].y;
    }
    let own = giLobePdf(alpha, dot(s.normal, s.toEye), dot(s.normal, normalize(l + s.toEye)));
    let share = giReuseShare(own, lobes[a].y, all);
    sum += vec4f(hits[a].rgb, min(hits[a].a, 1000.0)) * share;
    coverage += share;
  }
  if (coverage <= 1e-6) {
    return GiResolved(vec3f(0.0), 0.0, 0.0);
  }
  return GiResolved(max(sum.rgb / coverage, vec3f(0.0)), sum.a / coverage, coverage);
}
@compute @workgroup_size(8, 8)
fn reflectionResolve(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let s = giPixelAt(id.xy);
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    textureStore(resolvedOut, px, vec4f(0.0));
    return;
  }
  var r = giResolveReflection(px, s);
  if (r.coverage <= 0.0) {
    r.radiance = textureLoad(gatherSpecularTex, px, 0).rgb;
  }
  let u = giHash((id.x + id.y * size.x) * 9781u + view.frame * 6271u + 3u);
  textureStore(resolvedOut, px, vec4f(r.radiance, giPackHit(r.distance, r.coverage, u)));
}
var<workgroup> historyResets: atomic<u32>;
struct GiHistory {
  diffuse: vec3f,
  specular: vec4f,
  state: vec3f,
  stands: bool,
}
fn giHistoryAt(prev: vec2f, expected: f32) -> GiHistory {
  let at = prev - vec2f(0.5);
  let f = at - floor(at);
  var diffuse = vec3f(0.0);
  var specular = vec4f(0.0);
  var state = vec3f(0.0);
  var kept = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let o = vec2u(k & 1u, k >> 1u);
    let q = vec2i(floor(at)) + vec2i(o);
    if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
      continue;
    }
    let texel = textureLoad(historyDiffuseTex, q, 0);
    if (!giHistoryStands(expected, texel.a)) {
      continue;
    }
    let share = select(1.0 - f.x, f.x, o.x == 1u) * select(1.0 - f.y, f.y, o.y == 1u);
    diffuse += texel.rgb * share;
    specular += textureLoad(historySpecularTex, q, 0) * share;
    state += textureLoad(historyStateTex, q, 0).xyz * share;
    kept += share;
  }
  if (kept < 0.01) {
    return GiHistory(vec3f(0.0), vec4f(0.0), vec3f(0.0), false);
  }
  return GiHistory(diffuse / kept, specular / kept, state / kept, true);
}
fn giBulge(px: vec2i, depth: f32, world: vec3f, normal: vec3f, way: vec2f) -> f32 {
  let along = vec2i(round(way / max(length(way), 1e-6) * 2.0));
  var points = array<vec3f, 2>(world, world);
  var normals = array<vec3f, 2>(normal, normal);
  for (var k = 0; k < 2; k++) {
    let q = px + along * (k * 2 - 1);
    if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
      continue;
    }
    let d = textureLoad(depthTex, giImageTexel(q), 0).r;
    if (giIsSkyDepth(d) || !giHistoryStands(depth, d)) {
      continue;
    }
    points[k] = giToWorld(giPixelPosition(vec2f(q), d));
    normals[k] = giNormalToWorld(textureLoad(normalTex, giImageTexel(q), 0).xyz);
  }
  return mirrorCurvature(normals[1] - normals[0], points[1] - points[0]);
}
fn giSpecularAt(prev: vec2f, expected: f32, other: vec3f) -> vec3f {
  let at = prev - vec2f(0.5);
  let f = at - floor(at);
  var sum = vec3f(0.0);
  var kept = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let o = vec2u(k & 1u, k >> 1u);
    let q = vec2i(floor(at)) + vec2i(o);
    if (any(q < vec2i(0)) || any(q >= vec2i(view.size)) || !giHistoryStands(expected, textureLoad(historyDiffuseTex, q, 0).a)) {
      continue;
    }
    let share = select(1.0 - f.x, f.x, o.x == 1u) * select(1.0 - f.y, f.y, o.y == 1u);
    sum += textureLoad(historySpecularTex, q, 0).rgb * share;
    kept += share;
  }
  return select(other, sum / max(kept, 1e-6), kept >= 0.01);
}
fn giReflectedBefore(px: vec2i, depth: f32, world: vec3f, prev: vec2f, before: f32, distance: f32, other: vec3f) -> vec3f {
  let ray = normalize(world - view.eye);
  let flat = giPreviousPixel(world + ray * distance);
  if (flat.z <= 0.5) {
    return other;
  }
  let normal = giNormalToWorld(textureLoad(normalTex, giImageTexel(px), 0).xyz);
  let bulge = giBulge(px, depth, world, normal, flat.xy - prev);
  let image = giPreviousPixel(world + ray * mirrorImageDistance(distance, bulge, -dot(ray, normal)));
  if (image.z <= 0.5) {
    return other;
  }
  let viewNormal = textureLoad(normalTex, giImageTexel(px), 0).xyz;
  let here = dot(viewNormal, giPixelPosition(vec2f(px), 1.0));
  let there = dot(viewNormal, giPixelPosition(vec2f(px) + image.xy - prev, 1.0));
  return giSpecularAt(image.xy, before * mirrorDepthRatio(here, there), other);
}
struct GiReflection {
  light: vec3f,
  frames: f32,
  noise: f32,
}
fn giBlendReflection(px: vec2i, depth: f32, current: vec3f, coverage: f32, history: vec3f, before: f32, noise: f32, maxFrames: f32, clamps: bool) -> GiReflection {
  let normal = textureLoad(normalTex, giImageTexel(px), 0).xyz;
  var first = vec3f(0.0);
  var second = vec3f(0.0);
  var weight = 0.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = (j & 1) - 2; i <= 2; i += 2) {
      let q = px + vec2i(i, j);
      if (any(q < vec2i(0)) || any(q >= vec2i(view.size))) {
        continue;
      }
      let r = textureLoad(resolvedTex, q, 0);
      let other = textureLoad(normalTex, giImageTexel(q), 0).xyz;
      if (r.a <= 0.0 || !giHistoryStands(depth, textureLoad(depthTex, giImageTexel(q), 0).r) || dot(normal, other) <= 0.9 * length(normal) * length(other)) {
        continue;
      }
      let c = giToYCoCg(r.rgb);
      let w = giUnpackHit(r.a).y + 1e-4;
      first += c * w;
      second += c * c * w;
      weight += w;
    }
  }
  let mean = first / max(weight, 1e-6);
  let sigma = sqrt(max(second / max(weight, 1e-6) - mean * mean, vec3f(0.0)));
  if (before <= 0.0) {
    return GiReflection(current, max(coverage, 1e-3), length(sigma));
  }
  var kept = history;
  var distance = 0.0;
  if (clamps) {
    let reach = giReflectionReach(mean, sigma, noise);
    kept = giReflectionClamp(history, mean, reach, coverage);
    distance = giClampDistance(history, kept, reach);
  }
  let frames = giReflectionFrames(before, maxFrames, coverage, distance);
  let share = min(coverage / frames, 1.0);
  return GiReflection(mix(kept, current, share), frames, giNoiseStep(noise, mean, kept, share));
}
struct GiKept {
  diffuse: vec4f,
  specular: vec4f,
  noise: f32,
  age: f32,
  stands: bool,
}
fn giKeepLight(px: vec2i, depth: f32) -> GiKept {
  let diffuse = textureLoad(gatherDiffuseTex, px, 0);
  let specular = textureLoad(gatherSpecularTex, px, 0);
  let reference = (view.flags & GI_VIEW_REFERENCE) != 0u;
  let world = giToWorld(giPixelPosition(vec2f(px), depth));
  let c = view.previousClip * vec4f(world, 1.0);
  let velocity = textureLoad(velocityTex, giImageTexel(px), 0).xy * vec2f(1.0, sign(view.projectY));
  let prev = vec2f(px) + vec2f(0.5) + velocity * view.size;
  var history = GiHistory(vec3f(0.0), vec4f(0.0), vec3f(0.0), false);
  if (all(prev >= vec2f(0.0)) && all(prev < view.size) && (view.flags & GI_VIEW_RESET) == 0u) {
    history = giHistoryAt(prev, c.w);
  }
  let maxFrames = select(view.historyFrames, 256.0, reference);
  let change = select(specular.a, 0.0, reference);
  let counts = select(diffuse.a, 1.0, reference && diffuse.a > GI_WORLD_PROBE_SAMPLE);
  let diffuseFrames = giHistoryFrames(history.state.x, maxFrames, change);
  let specularFrames = giHistoryFrames(history.specular.a, maxFrames, change);
  var out: GiKept;
  out.stands = history.stands;
  out.age = min(history.state.z + 1.0, maxFrames);
  out.diffuse = vec4f(mix(diffuse.rgb, history.diffuse, giHistoryWeight(diffuseFrames, maxFrames, counts)), min(diffuseFrames + counts, maxFrames));
  var resolved = vec4f(0.0);
  if ((view.flags & GI_VIEW_REFLECTIONS) != 0u) {
    resolved = textureLoad(resolvedTex, px, 0);
  }
  if (resolved.a <= 0.0) {
    out.specular = vec4f(mix(specular.rgb, history.specular.rgb, giHistoryWeight(specularFrames, maxFrames, counts)), min(specularFrames + counts, maxFrames));
    out.noise = 0.0;
    return out;
  }
  let hit = giUnpackHit(resolved.a);
  var reflected = history.specular.rgb;
  if (history.stands && hit.x > 0.0) {
    reflected = giReflectedBefore(px, depth, world, prev, c.w, hit.x, reflected);
  }
  let r = giBlendReflection(px, depth, resolved.rgb, hit.y, reflected, specularFrames, history.state.y, maxFrames, !reference);
  out.specular = vec4f(r.light, r.frames);
  out.noise = r.noise;
  return out;
}
@compute @workgroup_size(8, 8)
fn gatherHistory(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (lid == 0u) {
    atomicStore(&historyResets, 0u);
  }
  workgroupBarrier();
  let size = vec2u(view.size);
  if (id.x < size.x && id.y < size.y) {
    let px = vec2i(id.xy);
    let depth = textureLoad(depthTex, giImageTexel(px), 0).r;
    if (giIsSkyDepth(depth)) {
      textureStore(diffuseOut, px, vec4f(0.0));
      textureStore(specularOut, px, vec4f(0.0));
      textureStore(stateOut, px, vec4f(0.0));
    } else {
      let kept = giKeepLight(px, depth);
      if (!kept.stands) {
        atomicAdd(&historyResets, 1u);
      }
      textureStore(diffuseOut, px, vec4f(kept.diffuse.rgb, depth));
      textureStore(specularOut, px, kept.specular);
      textureStore(stateOut, px, vec4f(kept.diffuse.a, kept.noise, kept.age, 0.0));
    }
  }
  workgroupBarrier();
  if (lid == 0u) {
    let resets = atomicLoad(&historyResets);
    if (resets > 0u) {
      atomicAdd(&giCounters.historyResets, resets);
    }
  }
}
fn giLuma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
fn giDiffuseBilateralAverage(px: vec2i, size: vec2u, centre: vec3f, depth: f32, normal: vec3f) -> vec3f {
  var sum = centre;
  var weight = 1.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let q = px + vec2i(i, j);
      if ((i == 0 && j == 0) || any(q < vec2i(0)) || any(q >= vec2i(size))) {
        continue;
      }
      let otherDepth = textureLoad(depthTex, giImageTexel(q), 0).r;
      if (giIsSkyDepth(otherDepth)) {
        continue;
      }
      let c = textureLoad(diffuseCurrentTex, q, 0).rgb;
      let otherNormal = giNormalToWorld(textureLoad(normalTex, giImageTexel(q), 0).xyz);
      let gap = abs(otherDepth - depth) / max(depth, 1e-4);
      let lumaGap = 0.0;
      let w = giBilateralWeight(f32(i * i + j * j), gap, dot(otherNormal, normal), lumaGap);
      sum += c * w;
      weight += w;
    }
  }
  return sum / weight;
}
@compute @workgroup_size(8, 8)
fn diffuseBilateral(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let centre = textureLoad(diffuseCurrentTex, px, 0);
  var amount = 0.0;
  if (centre.a > 0.0) {
    amount = giFreshAmount(textureLoad(stateCurrentTex, px, 0).z);
  }
  if (amount <= 0.0) {
    textureStore(diffuseFilteredOut, px, centre);
    return;
  }
  let normal = giNormalToWorld(textureLoad(normalTex, giImageTexel(px), 0).xyz);
  let average = giDiffuseBilateralAverage(px, size, centre.rgb, centre.a, normal);
  textureStore(diffuseFilteredOut, px, vec4f(mix(centre.rgb, average, amount), centre.a));
}
fn giSpecularBilateralAverage(px: vec2i, size: vec2u, centre: vec3f, depth: f32, normal: vec3f) -> vec3f {
  let luma = giLuma(centre);
  var sum = centre;
  var weight = 1.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let q = px + vec2i(i, j);
      if ((i == 0 && j == 0) || any(q < vec2i(0)) || any(q >= vec2i(size))) {
        continue;
      }
      let otherDepth = textureLoad(depthTex, giImageTexel(q), 0).r;
      if (giIsSkyDepth(otherDepth)) {
        continue;
      }
      let c = textureLoad(specularCurrentTex, q, 0).rgb;
      let otherNormal = giNormalToWorld(textureLoad(normalTex, giImageTexel(q), 0).xyz);
      let gap = abs(otherDepth - depth) / max(depth, 1e-4);
      let lumaGap = abs(giLuma(c) - luma) / max(luma, 1e-4);
      let w = giBilateralWeight(f32(i * i + j * j), gap, dot(otherNormal, normal), lumaGap);
      sum += c * w;
      weight += w;
    }
  }
  return sum / weight;
}
@compute @workgroup_size(8, 8)
fn reflectionBilateral(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  let centre = textureLoad(specularCurrentTex, px, 0);
  let s = giPixelAt(id.xy);
  if (!giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
    textureStore(filteredOut, px, centre);
    return;
  }
  var mean = 0.0;
  var square = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let q = clamp(px + vec2i(i, j), vec2i(0), vec2i(size) - vec2i(1));
      let l = giLuma(textureLoad(specularCurrentTex, q, 0).rgb);
      mean += l;
      square += l * l;
    }
  }
  mean /= 9.0;
  let deviation = sqrt(max(square / 9.0 - mean * mean, 0.0)) / max(mean, 1e-4);
  let amount = giBilateralAmount(centre.a, deviation);
  if (amount <= 0.0) {
    textureStore(filteredOut, px, centre);
    return;
  }
  let average = giSpecularBilateralAverage(px, size, centre.rgb, s.depth, s.normal);
  textureStore(filteredOut, px, vec4f(mix(centre.rgb, average, amount), centre.a));
}
const GI_DEBUG_SCENE: u32 = 1u;
const GI_DEBUG_WORLD_PROBES: u32 = 2u;
const GI_DEBUG_SCREEN_PROBES: u32 = 3u;
const GI_DEBUG_TRACE: u32 = 4u;
const GI_DEBUG_DIFFUSE: u32 = 5u;
const GI_DEBUG_SPECULAR: u32 = 6u;
const GI_DEBUG_HISTORY: u32 = 7u;
const GI_DEBUG_REFLECTION_RAYS: u32 = 8u;
fn giEyeRay(px: vec2u) -> vec3f {
  return normalize((view.inverseView * vec4f(giPixelPosition(vec2f(px), 1.0), 0.0)).xyz);
}
fn giHasCoverage(p: vec3f) -> bool {
  let k = giClipmapAt(p);
  if (k == 4u) {
    return false;
  }
  let w = vec3i(floor(p / params.voxelClipmaps[k].voxel));
  for (var f = 0u; f < GI_VOXEL_FACES; f++) {
    if (surfaceWords[giFaceWord(k, w, f)] != GI_SURFACE_EMPTY) {
      return true;
    }
  }
  return false;
}
fn giProbeClipmapAt(p: vec3f) -> u32 {
  for (var k = 0u; k < 4u; k++) {
    let c = params.probeClipmaps[k];
    if ((c.flags & GI_CLIPMAP_VALID) == 0u) {
      continue;
    }
    let rel = vec3i(floor((p - c.origin) / c.spacing + vec3f(0.5)));
    if (all(rel >= vec3i(0)) && all(rel < vec3i(c.grid))) {
      return k;
    }
  }
  return 4u;
}
@compute @workgroup_size(8, 8)
fn giDebugWorld(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let dir = giEyeRay(id.xy);
  let reach = select(1000.0, view.far, view.far > 0.0);
  let hit = traceFieldHit(view.eye, dir, reach, FIELD_RAY_EXPAND);
  var colour = vec3f(0.0);
  if (hit.hit) {
    let p = view.eye + dir * hit.t;
    if (view.debugMode == GI_DEBUG_SCENE) {
      colour = select(vec3f(1.0, 0.0, 1.0), giHitLighting(p, dir, false), giHasCoverage(p));
    } else {
      let n = fieldNormal(p);
      colour = giProbeIrradiance(p, n, p - dir * 0.05, n, false) * 0.5;
    }
  } else if (view.debugMode == GI_DEBUG_SCENE) {
    colour = giSky(dir);
  }
  if (view.debugMode == GI_DEBUG_WORLD_PROBES) {
    let end = select(reach, hit.t, hit.hit);
    var t = 0.0;
    for (var i = 0u; i < 256u && t < end; i++) {
      let q = view.eye + dir * t;
      let k = giProbeClipmapAt(q);
      if (k == 4u) {
        break;
      }
      let spacing = params.probeClipmaps[k].spacing;
      let w = vec3i(floor(q / spacing));
      let slot = giProbeSlot(k, w);
      let state = slot * GI_PROBE_WORDS + GI_PROBE_STATE;
      let offset = vec3f(bitcast<f32>(probeData[state]), bitcast<f32>(probeData[state + 1u]), bitcast<f32>(probeData[state + 2u]));
      let centre = giProbePosition(k, w) + offset;
      let radius = spacing * 0.1;
      let oc = view.eye - centre;
      let b = dot(oc, dir);
      let disc = b * b - (dot(oc, oc) - radius * radius);
      if (disc >= 0.0) {
        let s = -b - sqrt(disc);
        if (s > 0.0 && s < end) {
          let n = normalize(view.eye + dir * s - centre);
          let flags = probeData[state + 3u];
          let texel = giOctDirectionTexel(n, GI_PROBE_OCT_SIZE);
          colour = giUnpackRadiance(probeData[slot * GI_PROBE_WORDS + texel.x + texel.y * GI_PROBE_OCT_SIZE]);
          let rim = 1.0 - abs(dot(n, dir));
          if ((flags & GI_PROBE_INVALID) != 0u) {
            colour = mix(colour, vec3f(1.0, 0.0, 0.0), step(0.5, rim));
          } else if ((flags & GI_PROBE_MOVED) != 0u) {
            colour = mix(colour, vec3f(0.0, 1.0, 0.0), step(0.5, rim));
          }
          break;
        }
      }
      t += spacing * 0.25;
    }
  }
  textureStore(debugOut, vec2i(id.xy), vec4f(colour, 1.0));
}
fn giSourceColour(source: u32) -> vec3f {
  switch source {
    case 1u: { return vec3f(0.1, 0.9, 0.1); }
    case 2u: { return vec3f(0.1, 0.3, 1.0); }
    case 3u: { return vec3f(1.0, 0.9, 0.1); }
    case 4u: { return vec3f(0.2, 0.9, 0.9); }
    default: { return vec3f(0.3); }
  }
}
@compute @workgroup_size(8, 8)
fn giDebugView(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2u(view.size);
  if (id.x >= size.x || id.y >= size.y) {
    return;
  }
  let px = vec2i(id.xy);
  var colour = vec3f(0.0);
  let mode = view.debugMode;
  if (mode == GI_DEBUG_SCREEN_PROBES || mode == GI_DEBUG_TRACE) {
    let half = giThisHalf();
    let cell = min(id.xy / GI_SCREEN_PROBE_PIXELS, view.grid - vec2u(1u));
    let probe = cell.x + cell.y * view.grid.x;
    let inCell = id.xy % GI_SCREEN_PROBE_PIXELS;
    let texel = min(inCell / 2u, vec2u(GI_PROBE_OCT_SIZE - 1u));
    let t = texel.x + texel.y * GI_PROBE_OCT_SIZE;
    if ((giRecordFlags(half, probe) & GI_SCREEN_PROBE_FLAG_EMPTY) == 0u) {
      if (mode == GI_DEBUG_SCREEN_PROBES) {
        colour = giUnpackRadiance(probeMaps[giFilteredAt(probe) + t]);
      } else {
        colour = giSourceColour(u32(unpack2x16float(probeMaps[giRawAt(half, probe) + t * 2u + 1u]).y) & 7u);
      }
      let at = giRecordPixel(half, probe);
      if (mode == GI_DEBUG_SCREEN_PROBES && all(abs(vec2i(at) - px) <= vec2i(1))) {
        colour = vec3f(1.0);
      }
    }
    if (mode == GI_DEBUG_SCREEN_PROBES && (view.flags & GI_VIEW_ADAPTIVE) != 0u) {
      let a = min(id.xy / GI_ADAPTIVE_PIXELS, view.grid * 2u - vec2u(1u));
      let slot = adaptiveRead[1u + a.x + a.y * view.grid.x * 2u];
      if (slot != GI_NONE && slot < view.adaptiveCapacity) {
        let at = giRecordPixel(half, view.grid.x * view.grid.y + slot);
        if (all(abs(vec2i(at) - px) <= vec2i(1))) {
          colour = vec3f(1.0, 1.0, 0.0);
        }
      }
    }
  } else if (mode == GI_DEBUG_DIFFUSE) {
    colour = textureLoad(historyDiffuseTex, px, 0).rgb;
  } else if (mode == GI_DEBUG_SPECULAR) {
    colour = textureLoad(historySpecularTex, px, 0).rgb;
  } else if (mode == GI_DEBUG_HISTORY) {
    colour = vec3f(clamp(textureLoad(historySpecularTex, px, 0).a / max(view.historyFrames, 1.0), 0.0, 1.0));
  } else if (mode == GI_DEBUG_REFLECTION_RAYS) {
    let s = giPixelAt(id.xy);
    if (!s.sky) {
      if (giReflectionTraces(s.roughness, view.maxRoughness, s.sky, s.planar)) {
        colour = select(vec3f(0.0, 0.35, 0.0), vec3f(0.0, 1.0, 0.0), textureLoad(reflectionTex, px, 0).a >= 0.0);
      } else {
        colour = vec3f(0.6, 0.0, 0.0);
      }
    }
  }
  textureStore(debugOut, px, vec4f(colour, 1.0));
}
