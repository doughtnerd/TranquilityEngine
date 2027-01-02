/**
 * An instance's distance on the GPU (ADR 0784 §2), shared by the merge kernel (`mergeKernel.ts`) and the passes that
 * follow its bricks (GI's voxel surface, §4): a mesh field from the atlas, a heightmap, or an analytic shape, as a
 * world-space lower bound. WGSL over globals the including kernel declares with these names: `instances`
 * (`array<FieldInstance>`), `entries` (`array<FieldEntry>`), `heightmaps` (`array<FieldHeightmap>`), `heights`
 * (`array<f32>`), `atlasSampler` and `atlasPage0…` (`MAX_ATLAS_PAGES` `texture_3d<f32>`). Needs `distanceFieldWgsl()`
 * and `fieldShapesWgsl()` before it. Renderer-neutral, no Babylon. Internal: not public API.
 */
import { MAX_ATLAS_PAGES } from "./layout";

/** "Far": what a source without a resident field answers. */
export const FIELD_INSTANCE_FAR = 1.0e9;

/** The globals' declarations for a kernel that binds them in group `group` from `first`, in `fieldInstanceBindings` order. */
export function fieldInstanceDeclarations(group: number, first: number): string {
  const b = fieldInstanceBindings(first);
  return [
    `@group(${group}) @binding(${b.instances}) var<storage, read> instances: array<FieldInstance>;`,
    `@group(${group}) @binding(${b.entries}) var<storage, read> entries: array<FieldEntry>;`,
    `@group(${group}) @binding(${b.heightmaps}) var<storage, read> heightmaps: array<FieldHeightmap>;`,
    `@group(${group}) @binding(${b.heights}) var<storage, read> heights: array<f32>;`,
    `@group(${group}) @binding(${b.sampler}) var atlasSampler: sampler;`,
    ...Array.from({ length: MAX_ATLAS_PAGES }, (_, p) => `@group(${group}) @binding(${b.atlas + p}) var atlasPage${p}: texture_3d<f32>;`),
  ].join("\n");
}

/** Where `fieldInstanceDeclarations` puts each global, from binding `first`. */
export function fieldInstanceBindings(first: number) {
  return { instances: first, entries: first + 1, heightmaps: first + 2, heights: first + 3, sampler: first + 4, atlas: first + 5, count: 5 + MAX_ATLAS_PAGES } as const;
}

const atlasSwitch = (): string =>
  `switch page {\n${Array.from({ length: MAX_ATLAS_PAGES }, (_, p) => `    case ${p}u: { return textureSampleLevel(atlasPage${p}, atlasSampler, uvw, 0.0).x; }`).join("\n")}\n    default: { return 1.0; }\n  }`;

const BODY = /* wgsl */ `
const FIELD_INSTANCE_FAR: f32 = ${FIELD_INSTANCE_FAR.toExponential()};

fn fieldAtlasAt(page: u32, uvw: vec3f) -> f32 {
  ${atlasSwitch()}
}

// A mesh field's local distance at local (mesh units): level 0, or its mip when useMip or level 0 isn't resident.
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
  // Texel-centre coordinates, clamped to the box's outermost centres (the sampler never reads a neighbour's box).
  let c = (local - entry.localMin) / voxel - vec3f(0.5);
  let clamped = clamp(c, vec3f(0.0), vec3f(dims) - vec3f(1.0));
  let outside = length(c - clamped) * voxel;
  let uvw = (vec3f(texel) + clamped + vec3f(0.5)) / f32(FIELD_ATLAS_PAGE_SIZE);
  return fieldMeshLocal(fieldAtlasAt(page, uvw), voxel, outside);
}

// A heightmap's local distance at local: the height above it along the slope (shapes.ts' sampleHeightmap, bilinear,
// clamped to its edges).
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

// An instance's world distance at p (a lower bound) for clipmap \`clipmap\`; its box's distance when that is already past cap.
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
    // An instance whose mesh has no field (FIELD_SOURCE_INDEX_MASK, the feed's) is in the table for the views only.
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

// A BRICK_COORD's texel brick (x, y, z) and clipmap (w).
fn fieldUnpackBrickCoord(coord: u32) -> vec4u {
  return vec4u(
    coord & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_AXIS_BITS) & FIELD_BRICK_AXIS_MASK,
    (coord >> (2u * FIELD_BRICK_AXIS_BITS)) & FIELD_BRICK_AXIS_MASK,
    (coord >> FIELD_BRICK_CLIPMAP_SHIFT) & FIELD_BRICK_CLIPMAP_MASK);
}
`;

/** The library's WGSL (after `distanceFieldWgsl()`, `fieldShapesWgsl()`, the merge rules and the globals). */
export function fieldInstanceWgsl(): string {
  return BODY;
}
