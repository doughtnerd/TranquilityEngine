/**
 * Water disturbances (ADR 0657, part 1): a per-World buffer of the frame's submerged footprints, which the
 * wake field rasterises into an occupancy and moves the water by its change. Anything can push: buoyant
 * bodies, moving colliders, `WaterDisturber` nodes. Renderer-neutral and visual only: the buffer exists
 * only once the water's render feature calls `enableWaterDisturbances`, so on a server (or a World that
 * draws no water) every push is a no-op and nothing is kept.
 *
 * Pushes are copied into pooled objects, so a caller may reuse one footprint object for every push.
 */
import type { World } from "../../core/World";

/** A body's slice through the water this frame. */
export interface WaterFootprint {
  /** Stable identity (the component or body): a later push with the same key replaces this frame's footprint, and entry is detected by it. */
  key: object;
  /** Centre on the water (world m). */
  x: number;
  z: number;
  /** Heading, a unit vector: the axis of `halfLength`. */
  hx: number;
  hz: number;
  /** The ellipse's half-axes (m): along the heading and across it. */
  halfLength: number;
  halfWidth: number;
  /** How far the body reaches below rest level at its centre (m, ≥ 0). */
  depth: number;
  /** "round": depth·√(1 − r²) across the ellipse (spheres, capsules, hulls); "flat": depth across it (boxes). */
  profile: "round" | "flat";
  /** Velocity (m/s). */
  vx: number;
  vy: number;
  vz: number;
  /** How hard it moves the water and how much foam it lays, 0..1. */
  strength: number;
  foam: number;
}

interface Buffer {
  items: WaterFootprint[];
  view: WaterFootprint[];
  count: number;
}

interface Disturbances {
  front: Buffer;
  back: Buffer;
  byKey: Map<object, number>;
}

const worlds = new WeakMap<World, Disturbances>();

const newBuffer = (): Buffer => ({ items: [], view: [], count: 0 });

/** Turns the buffer on for `world` (the water's render feature calls it). Until then pushes are dropped. */
export function enableWaterDisturbances(world: World): void {
  if (!worlds.has(world)) worlds.set(world, { front: newBuffer(), back: newBuffer(), byKey: new Map() });
}

/** Whether pushes to `world` are kept: pushers may skip working out footprints when they aren't. */
export function waterDisturbancesEnabled(world: World): boolean {
  return worlds.has(world);
}

/** Adds `f` to this frame's footprints, replacing one pushed earlier this frame with the same key (fixed steps may push several times a frame). */
export function pushWaterFootprint(world: World, f: WaterFootprint): void {
  const d = worlds.get(world);
  if (!d) return;
  const buf = d.front;
  let index = d.byKey.get(f.key);
  if (index === undefined) {
    index = buf.count++;
    d.byKey.set(f.key, index);
  }
  let slot = buf.items[index];
  if (!slot) {
    slot = { ...f };
    buf.items[index] = slot;
    return;
  }
  slot.key = f.key;
  slot.x = f.x;
  slot.z = f.z;
  slot.hx = f.hx;
  slot.hz = f.hz;
  slot.halfLength = f.halfLength;
  slot.halfWidth = f.halfWidth;
  slot.depth = f.depth;
  slot.profile = f.profile;
  slot.vx = f.vx;
  slot.vy = f.vy;
  slot.vz = f.vz;
  slot.strength = f.strength;
  slot.foam = f.foam;
}

/**
 * The frame's footprints, and clears the buffer for the next frame. The array and its objects are reused:
 * they stay valid until the next `takeWaterFootprints` call on this World. Empty when not enabled.
 */
export function takeWaterFootprints(world: World): WaterFootprint[] {
  const d = worlds.get(world);
  if (!d) return [];
  const buf = d.front;
  const view = buf.view;
  view.length = buf.count;
  for (let i = 0; i < buf.count; i++) view[i] = buf.items[i]!;
  d.front = d.back;
  d.back = buf;
  d.front.count = 0;
  d.byKey.clear();
  return view;
}
