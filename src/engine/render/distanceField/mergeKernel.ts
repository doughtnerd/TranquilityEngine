/**
 * The merge kernel (ADR 0784 §2): one workgroup a brick writes the brick's distances into a clipmap's three mips with
 * storage writes (D36), from the instances its list holds (`mergeSchedule.ts`' region cull), and keeps or restores
 * its still content in the stash. WGSL; its rules are `mergeRules.ts`' KSL (the tests run them), its shapes
 * `shapes.ts`'. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * **A brick** (Lumen p. 41–43, "Global Distance Field merge"; Godot `sdfgi_integrate.glsl`'s per-cascade writes):
 * 1. The fine cull: the 64 invocations test the brick's list a pair each (box gap, and the instance's distance at the
 *    brick's centre less the brick's half diagonal), keeping two lists in workgroup memory: within the band for
 *    level 0, within the margin for mips 1 and 2. A list that overflows (`MERGE_LIST`) is read from the global list
 *    unculled.
 * 2. Each invocation writes a row of 8 level-0 voxels, one level-1 voxel, and invocations 0–7 one level-2 voxel each:
 *    the smallest instance distance at the voxel's centre, capped at the margin, encoded (`fieldEncode`).
 * 3. Still and moving: `STASH_STILL` keeps the distance of the still instances in the brick's stash slot before
 *    adding the moving ones; `FROM_STASH` starts from the slot (only moving instances are listed); `RESTORE` copies
 *    the slot back and merges nothing.
 *
 * The kernel never reads the clipmap it writes (no sampled-and-storage use of one texture in a dispatch): what a brick
 * keeps between frames is in the stash.
 *
 * **Bindings** (group 0): `params` (uniform, dynamic offset: one `MERGE_PARAMS_BYTES` slot a clipmap), the 8 storage
 * buffers (`MERGE_BUFFERS`: WebGPU's guaranteed 8), the atlas sampler, `MAX_ATLAS_PAGES` atlas pages, and the
 * clipmap's three mips as `r8unorm` write-only storage textures (needs `texture-formats-tier1`). One bind group a
 * clipmap, one dispatch a clipmap of the frame's bricks in it.
 */
import { distanceFieldWgsl, MAX_ATLAS_PAGES } from "./layout";
import { MERGE_RULES } from "./mergeRules";
import { fieldShapesWgsl } from "./shapes";

/** Invocations a workgroup (a brick). */
export const MERGE_WORKGROUP = 64;
/** Pairs a brick keeps in workgroup memory per list. */
export const MERGE_LIST = 256;
/** Bytes of one clipmap's `MergeParams` slot (the dynamic offset's alignment). */
export const MERGE_PARAMS_BYTES = 256;
/** `MergeParams`, in words. */
export const MERGE_PARAMS = { ORIGIN_BRICK: 0, CLIPMAP: 3, VOXEL: 4, BRICKS_PER_AXIS: 5, FIRST_BRICK: 6, PENDING: 7, WORDS: 8 } as const;

/** The storage buffers the kernel binds, in binding order from 1. */
export const MERGE_BUFFERS = ["instances", "entries", "bricks", "pairs", "stash", "counters", "heightmaps", "heights"] as const;
export type MergeBuffer = (typeof MERGE_BUFFERS)[number];

/** Bindings after the buffers. */
export const MERGE_BINDINGS = {
  PARAMS: 0,
  SAMPLER: 1 + MERGE_BUFFERS.length,
  ATLAS: 2 + MERGE_BUFFERS.length,
  /** The clipmap's mips 0, 1, 2 as storage textures. */
  OUT: 2 + MERGE_BUFFERS.length + MAX_ATLAS_PAGES,
  COUNT: 2 + MERGE_BUFFERS.length + MAX_ATLAS_PAGES + 3,
} as const;

/** GPUShaderStage.COMPUTE. */
const COMPUTE = 4;

/** The kernel's bind group layout entries. */
export function mergeLayoutEntries(): unknown[] {
  const entries: unknown[] = [{ binding: MERGE_BINDINGS.PARAMS, visibility: COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true } }];
  MERGE_BUFFERS.forEach((name, i) => entries.push({ binding: 1 + i, visibility: COMPUTE, buffer: { type: name === "stash" || name === "counters" ? "storage" : "read-only-storage" } }));
  entries.push({ binding: MERGE_BINDINGS.SAMPLER, visibility: COMPUTE, sampler: { type: "filtering" } });
  for (let p = 0; p < MAX_ATLAS_PAGES; p++) entries.push({ binding: MERGE_BINDINGS.ATLAS + p, visibility: COMPUTE, texture: { sampleType: "float", viewDimension: "3d" } });
  for (let m = 0; m < 3; m++) entries.push({ binding: MERGE_BINDINGS.OUT + m, visibility: COMPUTE, storageTexture: { access: "write-only", format: "r8unorm", viewDimension: "3d" } });
  return entries;
}

const atlasSwitch = (): string =>
  `switch page {\n${Array.from({ length: MAX_ATLAS_PAGES }, (_, p) => `    case ${p}u: { return textureSampleLevel(atlasPage${p}, atlasSampler, uvw, 0.0).x; }`).join("\n")}\n    default: { return 1.0; }\n  }`;

const BODY = /* wgsl */ `
struct MergeParams {
  originBrick: vec3i,
  clipmap: u32,
  voxel: f32,
  bricksPerAxis: u32,
  firstBrick: u32,
  pending: u32,
}

@group(0) @binding(${MERGE_BINDINGS.PARAMS}) var<uniform> params: MergeParams;
@group(0) @binding(1) var<storage, read> instances: array<FieldInstance>;
@group(0) @binding(2) var<storage, read> entries: array<FieldEntry>;
@group(0) @binding(3) var<storage, read> bricks: array<FieldBrick>;
@group(0) @binding(4) var<storage, read> pairs: array<u32>;
@group(0) @binding(5) var<storage, read_write> stash: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: FieldCountersAtomic;
@group(0) @binding(7) var<storage, read> heightmaps: array<FieldHeightmap>;
@group(0) @binding(8) var<storage, read> heights: array<f32>;
@group(0) @binding(${MERGE_BINDINGS.SAMPLER}) var atlasSampler: sampler;
${Array.from({ length: MAX_ATLAS_PAGES }, (_, p) => `@group(0) @binding(${MERGE_BINDINGS.ATLAS + p}) var atlasPage${p}: texture_3d<f32>;`).join("\n")}
@group(0) @binding(${MERGE_BINDINGS.OUT}) var fieldOut0: texture_storage_3d<r8unorm, write>;
@group(0) @binding(${MERGE_BINDINGS.OUT + 1}) var fieldOut1: texture_storage_3d<r8unorm, write>;
@group(0) @binding(${MERGE_BINDINGS.OUT + 2}) var fieldOut2: texture_storage_3d<r8unorm, write>;

const MERGE_LIST: u32 = ${MERGE_LIST}u;
const MERGE_FAR: f32 = 1.0e9;

var<workgroup> fineList: array<u32, ${MERGE_LIST}>;
var<workgroup> anyList: array<u32, ${MERGE_LIST}>;
var<workgroup> fineCount: atomic<u32>;
var<workgroup> anyCount: atomic<u32>;
var<workgroup> mip1Bytes: array<u32, 64>;
var<workgroup> mip2Bytes: array<u32, 8>;

fn mergeAtlas(page: u32, uvw: vec3f) -> f32 {
  ${atlasSwitch()}
}

// A mesh field's local distance at local (mesh units): level 0, or its mip when useMip or level 0 isn't resident.
fn mergeMeshLocal(entry: FieldEntry, local: vec3f, useMip: bool) -> f32 {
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
    return MERGE_FAR;
  }
  // Texel-centre coordinates, clamped to the box's outermost centres (the sampler never reads a neighbour's box).
  let c = (local - entry.localMin) / voxel - vec3f(0.5);
  let clamped = clamp(c, vec3f(0.0), vec3f(dims) - vec3f(1.0));
  let outside = length(c - clamped) * voxel;
  let uvw = (vec3f(texel) + clamped + vec3f(0.5)) / f32(FIELD_ATLAS_PAGE_SIZE);
  return fieldMeshLocal(mergeAtlas(page, uvw), voxel, outside);
}

// A heightmap's local distance at local: the height above it along the slope (shapes.ts' sampleHeightmap, bilinear,
// clamped to its edges).
fn mergeHeightmap(map: FieldHeightmap, local: vec3f) -> f32 {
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

// An instance's world distance at p (a lower bound); its box's distance when that is already past cap.
fn mergeInstanceDistance(row: u32, p: vec3f, voxel: f32, cap: f32) -> f32 {
  let inst = instances[row];
  let boxDistance = fieldBoxDistance(p, inst.boxMin, inst.boxMax);
  if (boxDistance >= cap) {
    return boxDistance;
  }
  let p1 = vec4f(p, 1.0);
  let local = vec3f(dot(inst.worldToLocal[0], p1), dot(inst.worldToLocal[1], p1), dot(inst.worldToLocal[2], p1));
  let kind = inst.source >> FIELD_SOURCE_KIND_SHIFT;
  let index = inst.source & FIELD_SOURCE_INDEX_MASK;
  var d = MERGE_FAR;
  if (kind == FIELD_SOURCE_MESH) {
    // An instance whose mesh has no field (FIELD_SOURCE_INDEX_MASK, the feed's) is in the table for the views only.
    if (index < arrayLength(&entries)) {
      let entry = entries[index];
      d = mergeMeshLocal(entry, local, fieldUseMeshMip(params.clipmap, entry.flags));
    }
  } else if (kind == FIELD_SOURCE_HEIGHTMAP) {
    d = mergeHeightmap(heightmaps[index], local);
  } else if (kind != FIELD_SOURCE_NONE) {
    d = fieldSdShape(kind, local, fieldSheetThickness(voxel, inst.scaleMin));
  }
  if (d >= MERGE_FAR * 0.5) {
    return MERGE_FAR;
  }
  return fieldInstanceBound(d, inst.scaleMin, boxDistance);
}

fn mergeIsMoving(row: u32) -> bool {
  return (instances[row].flags & FIELD_INSTANCE_FLAG_MOVING) != 0u;
}

// The still and moving distances at p over the kept list (fine: level 0's, else the margin's), or the brick's whole
// list when it overflowed.
fn mergeAt(p: vec3f, voxel: f32, cap: f32, fine: bool, brick: FieldBrick, fromStash: bool) -> vec2f {
  var still = cap;
  var moving = cap;
  let kept = select(atomicLoad(&anyCount), atomicLoad(&fineCount), fine);
  if (kept <= MERGE_LIST) {
    for (var i = 0u; i < kept; i++) {
      let row = select(anyList[i], fineList[i], fine);
      let d = mergeInstanceDistance(row, p, voxel, cap);
      if (mergeIsMoving(row)) { moving = min(moving, d); } else { still = min(still, d); }
    }
  } else {
    for (var i = 0u; i < brick.pairs; i++) {
      let row = pairs[brick.firstPair + i];
      if (fromStash && !mergeIsMoving(row)) { continue; }
      let d = mergeInstanceDistance(row, p, voxel, cap);
      if (mergeIsMoving(row)) { moving = min(moving, d); } else { still = min(still, d); }
    }
  }
  return vec2f(still, moving);
}

fn mergeStashByte(slot: u32, word: u32, byteIndex: u32) -> f32 {
  return f32((stash[slot * FIELD_STASH_BRICK_WORDS + word] >> (byteIndex * 8u)) & 0xffu) / 255.0;
}

@compute @workgroup_size(${MERGE_WORKGROUP})
fn main(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let brick = bricks[params.firstBrick + wid.x];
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
    if (wid.x == 0u) { atomicAdd(&counters.bricksPending, params.pending); }
  }
  workgroupBarrier();

  // 1. The fine cull.
  if (!restore) {
    for (var i = lid; i < brick.pairs; i += ${MERGE_WORKGROUP}u) {
      let row = pairs[brick.firstPair + i];
      if (fromStash && !mergeIsMoving(row)) { continue; }
      let inst = instances[row];
      let gap = fieldBoxGap(inst.boxMin, inst.boxMax, lo, hi);
      let atCentre = mergeInstanceDistance(row, centre, voxel, halfDiagonal + cap);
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

  // 2. Level 0: a row of 8 voxels an invocation.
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

  // Level 1: one voxel an invocation (4³ in a brick).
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

  // Level 2: invocations 0-7, one voxel each (2³ in a brick).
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

// A BRICK_COORD's texel brick (x, y, z) and clipmap (w).
fn fieldUnpackBrickCoord(coord: u32) -> vec4u {
  return vec4u(
    coord & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_AXIS_BITS) & FIELD_BRICK_AXIS_MASK,
    (coord >> (2u * FIELD_BRICK_AXIS_BITS)) & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_CLIPMAP_SHIFT) & FIELD_BRICK_CLIPMAP_MASK);
}
`;

let code: string | null = null;

/** The merge kernel's WGSL module (entry point `main`). */
export function mergeKernelWgsl(): string {
  code ??= [distanceFieldWgsl(), fieldShapesWgsl(), MERGE_RULES.text("wgsl"), BODY].join("\n\n");
  return code;
}
