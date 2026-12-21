/**
 * Indoor fog zones (ADR 0814): how much of the World's analytic fog a camera keeps. An `IndoorFog` is a box around its
 * node (`size`, shaped by the node's transform); a camera inside it sees the World's Fog as if everything were `factor`
 * times as far, which for exponential and height fog is `factor` times the density. Several zones: the one that leaves
 * the least fog wins. Pure maths over matrices and numbers, so the renderer and the sky share one rule.
 */
import type { World } from "../core/World";
import { IndoorFog } from "./components";
import { renderSpace } from "./renderOrigin";

/**
 * How far into a zone the point (`ex`, `ey`, `ez`) is, 0 (outside) … 1. The zone is the box of (`sx`, `sy`, `sz`)
 * centred on the node whose world matrix is the 16 numbers of `m` from `o` (column by column), in the node's space, so
 * its rotation and scale shape it. With `blend` metres, the weight rises from 0 at the box's faces to 1 that far in;
 * without, it is 1 from the faces on.
 */
export function indoorFogWeight(m: ArrayLike<number>, o: number, sx: number, sy: number, sz: number, blend: number, ex: number, ey: number, ez: number): number {
  const dx = ex - m[o + 12]!, dy = ey - m[o + 13]!, dz = ez - m[o + 14]!;
  let depth = Infinity;
  for (let i = 0; i < 3; i++) {
    const ax = m[o + i * 4]!, ay = m[o + i * 4 + 1]!, az = m[o + i * 4 + 2]!;
    const length = Math.hypot(ax, ay, az);
    if (!(length > 0)) return 0;
    // Metres along this axis from the centre, against the box's half extent there.
    const inside = (Math.max(0, i === 0 ? sx : i === 1 ? sy : sz) / 2) * length - Math.abs(dx * ax + dy * ay + dz * az) / length;
    if (!(inside >= 0)) return 0;
    if (inside < depth) depth = inside;
  }
  return blend > 0 ? Math.min(1, depth / blend) : 1;
}

/** The share of the fog a camera `weight` into a zone of `factor` keeps: 1 outside, `factor` (within 0 … 1) fully in. */
export function indoorFogShare(weight: number, factor: number): number {
  return 1 - Math.min(1, Math.max(0, weight)) * (1 - Math.min(1, Math.max(0, factor)));
}

/**
 * The share of `world`'s analytic fog a camera at (`ex`, `ey`, `ez`) keeps, 0 … 1: the least any enabled IndoorFog
 * leaves it, 1 outside them all. The point is in `world`'s render space (ADR 0786 §3.2), as a view's camera is.
 */
export function indoorFogScale(world: World, ex: number, ey: number, ez: number): number {
  const zones = world._componentsOfType(IndoorFog);
  let scale = 1;
  for (let i = 0; i < zones.length; i++) {
    const zone = zones[i]!;
    if (!zone.isActiveAndEnabled || !zone.node.transform) continue;
    const e = zone.node.entity, size = zone.size;
    const weight = indoorFogWeight(renderSpace(world).matrix(world, e), e * 16, size.x, size.y, size.z, zone.blendDistance, ex, ey, ez);
    if (weight > 0) scale = Math.min(scale, indoorFogShare(weight, zone.factor));
  }
  return scale;
}
