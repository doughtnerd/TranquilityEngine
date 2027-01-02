/**
 * Analytic shapes in the global distance field (ADR 0784 §1): the built-in meshes need no mesh field, because their
 * distance is a formula the merge kernel evaluates (`INSTANCE_SOURCE` kinds `BOX` … `QUAD`), and terrain is merged from
 * its heightmap (Lumen's second primitive, p. 33, 37). A WGSL library (`fieldShapesWgsl`) and its JavaScript mirror, the
 * functions below, kept line for line alike; the tests check the mirror, and naga checks the WGSL. Internal: not
 * public API.
 *
 * Every shape is in its instance's local space, at the built-in mesh's size (`scene/builtinMeshes.ts`, Unity's sizes):
 * - box: a 1 m cube, half-size 0.5;
 * - sphere: radius 0.5;
 * - capsule: radius 0.5, 2 m tall (its segment from y −0.5 to 0.5);
 * - cylinder: radius 0.5, 2 m tall (y −1 to 1), capped;
 * - plane: a 10 m × 10 m sheet in xz at y = 0;
 * - quad: a 1 m × 1 m sheet in xy at z = 0.
 * Solids are signed (negative inside, exact). Plane and quad have no inside: they are sheets `thickness` thick on each
 * side (the merge passes half a voxel of the level it writes, as two-sided mesh fields are built, `msdf-core`).
 *
 * A local distance becomes a world one by the instance's smallest scale (`INSTANCE.SCALE_MIN`): a bound, exact for
 * uniform scale, never too long (sphere tracing stays safe). Off the instance's own box its distance to that box is the
 * closer bound (`mergeRules.ts`' `fieldOwnBoxDistance`): a box's exact distance at any scale and turn.
 *
 * The heightmap distance is the height above the surface times the slope's cosine, `(y − h) / √(1 + |∇h|²)`: exact on
 * a plane and a bound on curved ground, never too long where the curvature is gentle against the band.
 */
import { INSTANCE_SOURCE } from "./layout";

/** A local point. */
export type LocalPoint = readonly [number, number, number];

const length3 = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

/** The 1 m cube. */
export function sdBox(p: LocalPoint): number {
  const qx = Math.abs(p[0]) - 0.5, qy = Math.abs(p[1]) - 0.5, qz = Math.abs(p[2]) - 0.5;
  return length3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
}

/** The sphere of radius 0.5. */
export const sdSphere = (p: LocalPoint): number => length3(p[0], p[1], p[2]) - 0.5;

/** The 2 m capsule of radius 0.5. */
export function sdCapsule(p: LocalPoint): number {
  const y = p[1] - Math.min(Math.max(p[1], -0.5), 0.5);
  return length3(p[0], y, p[2]) - 0.5;
}

/** The 2 m capped cylinder of radius 0.5. */
export function sdCylinder(p: LocalPoint): number {
  const dx = Math.hypot(p[0], p[2]) - 0.5, dy = Math.abs(p[1]) - 1;
  return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
}

/** The 10 m plane in xz, a sheet `thickness` thick each side. */
export const sdPlaneSheet = (p: LocalPoint, thickness: number): number => length3(Math.max(Math.abs(p[0]) - 5, 0), p[1], Math.max(Math.abs(p[2]) - 5, 0)) - thickness;

/** The 1 m quad in xy, a sheet `thickness` thick each side. */
export const sdQuadSheet = (p: LocalPoint, thickness: number): number => length3(Math.max(Math.abs(p[0]) - 0.5, 0), Math.max(Math.abs(p[1]) - 0.5, 0), p[2]) - thickness;

/** The local distance of the analytic shape `kind` (an `INSTANCE_SOURCE` kind) at `p`; Infinity for a kind that isn't one. */
export function sdShape(kind: number, p: LocalPoint, thickness: number): number {
  switch (kind) {
    case INSTANCE_SOURCE.BOX: return sdBox(p);
    case INSTANCE_SOURCE.SPHERE: return sdSphere(p);
    case INSTANCE_SOURCE.CAPSULE: return sdCapsule(p);
    case INSTANCE_SOURCE.CYLINDER: return sdCylinder(p);
    case INSTANCE_SOURCE.PLANE: return sdPlaneSheet(p, thickness);
    case INSTANCE_SOURCE.QUAD: return sdQuadSheet(p, thickness);
    default: return Infinity;
  }
}

/** The distance above a heightfield whose height at the point's column is `height`, with gradient (`gx`, `gz`). */
export const heightfieldDistance = (y: number, height: number, gx: number, gz: number): number => (y - height) / Math.sqrt(1 + gx * gx + gz * gz);

/**
 * A heightmap's height and gradient at (`x`, `z`), bilinear over `heights` (`columns` × `rows`, row-major, x fastest,
 * cell `cell` m, from (0, 0)), clamped to its edges. Written into `out` as [height, ∂h/∂x, ∂h/∂z].
 */
export function sampleHeightmap(heights: ArrayLike<number>, columns: number, rows: number, cell: number, x: number, z: number, out: [number, number, number]): [number, number, number] {
  const fx = Math.min(Math.max(x / cell, 0), columns - 1), fz = Math.min(Math.max(z / cell, 0), rows - 1);
  const x0 = Math.min(Math.floor(fx), columns - 2), z0 = Math.min(Math.floor(fz), rows - 2);
  const tx = fx - x0, tz = fz - z0;
  const h = (i: number, k: number) => heights[(z0 + k) * columns + x0 + i]!;
  const h00 = h(0, 0), h10 = h(1, 0), h01 = h(0, 1), h11 = h(1, 1);
  out[0] = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  out[1] = ((h10 - h00) * (1 - tz) + (h11 - h01) * tz) / cell;
  out[2] = ((h01 - h00) * (1 - tx) + (h11 - h10) * tx) / cell;
  return out;
}

/** The WGSL library: the functions above, by the same names with the `field` prefix. Needs `distanceFieldWgsl()`'s constants. */
export function fieldShapesWgsl(): string {
  return /* wgsl */ `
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

// Half the size of the analytic shape \`kind\`'s own box, which stands round its origin.
fn fieldShapeHalf(kind: u32) -> vec3f {
  switch kind {
    case FIELD_SOURCE_CAPSULE: { return vec3f(0.5, 1.0, 0.5); }
    case FIELD_SOURCE_CYLINDER: { return vec3f(0.5, 1.0, 0.5); }
    case FIELD_SOURCE_PLANE: { return vec3f(5.0, 0.0, 5.0); }
    case FIELD_SOURCE_QUAD: { return vec3f(0.5, 0.5, 0.0); }
    default: { return vec3f(0.5); }
  }
}

// The local distance of the analytic shape \`kind\` at \`p\`; a huge distance for a kind that isn't one.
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

// The distance above a heightfield of height \`height\` and gradient \`gradient\` (∂h/∂x, ∂h/∂z) at the point's column.
fn fieldHeightfieldDistance(y: f32, height: f32, gradient: vec2f) -> f32 {
  return (y - height) / sqrt(1.0 + dot(gradient, gradient));
}
`;
}
