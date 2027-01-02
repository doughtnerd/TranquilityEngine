/**
 * The merge kernel's rules (ADR 0784 §2), in KSL: compiled into the kernel (`merge.ts`) and run as JavaScript by the
 * tests and by anything on the CPU that must write the same bytes the kernel does. Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * **Margins.** A brick's instance list (the render thread's region cull) holds every instance whose world box comes
 * within `MERGE_MARGIN_VOXELS` (one brick) of the brick's box; the kernel's fine cull keeps, for the level-0 voxels,
 * those within the band (`FIELD_BAND_VOXELS`). So a voxel no listed instance comes near reads the margin: a value
 * every unlisted surface is farther than, which keeps the stored distance a lower bound (sphere tracing never steps
 * through a surface for it). Mip 1's band is the margin (4 of its voxels, 8 fine ones); mip 2's band would be 16 fine
 * voxels, so it is capped at the margin too (`fieldLevelCap`), as a quarter-resolution field read only to skip space.
 *
 * **An instance's distance** at a world point (Lumen p. 42): its local distance (a mesh field, an analytic shape or a
 * heightmap) times its smallest axis scale, bounded below by the distance to its world box. A mesh field sampled
 * outside its own box reads the nearest texel of it less the distance to it, so the answer stays a lower bound.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { FIELD_BAND_VOXELS, FIELD_ENTRY_FLAGS } from "./layout";

/** Fine voxels around a brick within which the region cull lists an instance (one brick). */
export const MERGE_MARGIN_VOXELS = 8;

export const MERGE_RULES: ShaderSource = shaderSource(/* KSL */ `
CONST(KF, FIELD_MERGE_BAND) = ${FIELD_BAND_VOXELS.toFixed(1)};
CONST(KF, FIELD_MERGE_MARGIN) = ${MERGE_MARGIN_VOXELS.toFixed(1)};

// The world brick (or voxel) a texel brick holds: the one in [origin, origin + count) that is texel mod count.
FN(KI, fieldWorldBrick, KI texel, KI origin, KI count) {
  return origin + (((texel - origin) % count) + count) % count;
}

// A distance in metres, at a level of voxel metres, as the r8unorm value stored (the band of 4 voxels each side).
FN(KF, fieldEncode, KF metres, KF voxel) {
  return clamp(metres / (voxel * FIELD_MERGE_BAND), -1.0, 1.0) * 0.5 + 0.5;
}

// A stored value back to metres at a level of voxel metres.
FN(KF, fieldDecode, KF value, KF voxel) {
  return (value * 2.0 - 1.0) * FIELD_MERGE_BAND * voxel;
}

// A stored value as its byte.
FN(KU, fieldByte, KF value) {
  return KU(clamp(floor(value * 255.0 + 0.5), 0.0, 255.0));
}

// What a voxel of mip level (0, 1 or 2) reads where no listed instance comes near: the region cull's margin, in metres
// of the clipmap's fine voxel.
FN(KF, fieldLevelCap, KF voxel) {
  return FIELD_MERGE_MARGIN * voxel;
}

// The distance from p to the box [lo, hi] (0 inside).
FN(KF, fieldBoxDistance, KV3 p, KV3 lo, KV3 hi) {
  return length(max(max(lo - p, p - hi), KV3(0.0)));
}

// The gap between two boxes (0 where they overlap).
FN(KF, fieldBoxGap, KV3 aLo, KV3 aHi, KV3 bLo, KV3 bHi) {
  return length(max(max(aLo - bHi, bLo - aHi), KV3(0.0)));
}

// An instance's world distance from its local one: times its smallest scale, bounded below by its box's distance
// outside the box. Inside it (box distance 0) the local distance stands, negative within the surface: clamping it at
// the box's 0 left the field without an inside, so no radiance ray's sample ever reached the surface (ADR 0803).
FN(KF, fieldInstanceBound, KF local, KF scaleMin, KF boxDistance) {
  if (boxDistance <= 0.0) {
    return local * scaleMin;
  }
  return max(local * scaleMin, boxDistance);
}

// The world distance to an instance's own box, which stands turned with it: over is how far the point lies past the box's
// faces along its local axes (0 inside), and x, y and z are the rows of the instance's world-to-local matrix, so an axis
// is 1 / length(row) metres a unit. Its world box is larger where it is turned, and a local distance is only a bound by
// the smallest scale, so a flat box turned on its floor was as good as solid out to its world box (K138). Where the axes
// are sheared (a turned thing in a stretched parent) the farthest face alone is the bound.
FN(KF, fieldOwnBoxDistance, KV3 over, KV3 x, KV3 y, KV3 z) {
  VAR(KV3, lengths) = KV3(length(x), length(y), length(z));
  VAR(KV3, past) = over / max(lengths, KV3(1.0e-9));
  VAR(KF, shear) = max(abs(dot(x, y)) / max(lengths.x * lengths.y, 1.0e-18), max(abs(dot(y, z)) / max(lengths.y * lengths.z, 1.0e-18), abs(dot(z, x)) / max(lengths.z * lengths.x, 1.0e-18)));
  if (shear > 0.001) {
    return max(past.x, max(past.y, past.z));
  }
  return length(past);
}

// A mesh field's local distance from its filtered sample (value) at the clamped point, its voxel (mesh units), and how
// far the point lies outside the field's box (mesh units).
FN(KF, fieldMeshLocal, KF value, KF meshVoxel, KF outside) {
  return fieldDecode(value, meshVoxel) - outside;
}

// Whether clipmap k reads a mesh field's half-resolution mip: clipmaps 2 and 3, or a mesh dropped to its mip.
FN(KB, fieldUseMeshMip, KU clipmap, KU entryFlags) {
  return clipmap >= 2u || (entryFlags & ${FIELD_ENTRY_FLAGS.RESIDENT}u) == 0u;
}

// Whether clipmap k skips an instance whose box's longest side is extent metres: clipmaps 2 and 3 skip instances
// smaller than a voxel.
FN(KB, fieldSkipSmall, KU clipmap, KF extent, KF voxel) {
  return clipmap >= 2u && extent < voxel;
}

// The half-thickness of a sheet (plane, quad) in local units at a level of voxel metres: half a voxel.
FN(KF, fieldSheetThickness, KF voxel, KF scaleMin) {
  return 0.5 * voxel / max(scaleMin, 1.0e-6);
}

// A sheet's distance to its world box, at a level of voxel metres. Its box is flat (no thickness), but the sheet is half
// a voxel thick each side, so the bound under its local distance is the box's distance less that: else every point off
// the sheet's plane would read at least its height above it, and no sample would ever reach the surface.
FN(KF, fieldSheetBoxDistance, KF boxDistance, KF voxel) {
  return max(boxDistance - 0.5 * voxel, 0.0);
}

// The fine cull (Lumen's "sample SDF for fine culling", p. 41) for a brick of half-diagonal halfDiag: whether an
// instance whose box is gap metres from the brick and whose distance at the brick's centre is centre matters to the
// level-0 voxels (within the band) ...
FN(KB, fieldKeepFine, KF gap, KF centre, KF halfDiag, KF voxel) {
  return gap <= FIELD_MERGE_BAND * voxel && centre - halfDiag <= FIELD_MERGE_BAND * voxel;
}

// ... and to any level (within the margin).
FN(KB, fieldKeepAny, KF gap, KF centre, KF halfDiag, KF voxel) {
  return gap <= FIELD_MERGE_MARGIN * voxel && centre - halfDiag <= FIELD_MERGE_MARGIN * voxel;
}
`);
