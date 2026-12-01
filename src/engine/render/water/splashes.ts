/**
 * Entry splashes (ADR 0657 §3): which bodies went into the water this frame fast enough to throw a splash. Read from
 * the frame's footprints (`disturbances.ts`), which only Worlds that draw water collect, so servers detect nothing.
 * Renderer-neutral: `wakes.ts` feeds each frame's footprints in; whoever plays the bursts and calls the scripts' hook
 * takes the frame's splashes with `takeWaterSplashes`.
 *
 * A body (a footprint's `group`: one `Buoyancy`'s sample points, one `RigidBody`'s colliders; else its `key`) enters
 * when it has footprints under water this frame and had none last frame. It splashes when its downward speed is over
 * `SPLASH_MIN_SPEED`. A body that drops out of the frame's footprints for a moment (a frame without a fixed step) still
 * counts as in the water for `OUT_AFTER` seconds, so it doesn't splash again on its way back.
 */
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import type { WaterFootprint } from "./disturbances";
import { WaterDisturber } from "./WaterDisturber";

/** The downward speed (m/s) a body must enter the water faster than to splash. */
export const SPLASH_MIN_SPEED = 1.5;
/** Speed × area (m/s × m²) of a splash of `size` 1: a 1 m² body entering at 5 m/s. */
export const SPLASH_REFERENCE = 5;
/** Seconds a body may go without a footprint before it counts as out of the water. */
const OUT_AFTER = 0.1;
/** Seconds after which a body out of the water is forgotten. */
const FORGET_AFTER = 2;

/** A body that went into the water this frame. */
export interface WaterSplash {
  /** The node that went in (the body's), or null when its footprints named none. */
  readonly node: GameObject | null;
  /** The entry point on the water (world x, z): the centre of its footprints, weighted by area. */
  readonly x: number;
  readonly z: number;
  /** Its downward speed (m/s), above `SPLASH_MIN_SPEED`. */
  readonly speed: number;
  /**
   * The burst's scale: speed × the footprints' area × the node's `WaterDisturber.splash`, over `SPLASH_REFERENCE`, so 1
   * is about a 1 m² body at 5 m/s (a crate dropped from about a metre and a quarter); it can go above 1.
   */
  readonly size: number;
  /** The node's `WaterDisturber`, if it has one. */
  readonly disturber: WaterDisturber | null;
}

interface Track {
  inWater: boolean;
  /** The World time it last had footprints. */
  seen: number;
}

interface Body {
  area: number;
  x: number;
  z: number;
  vy: number;
  under: boolean;
  node: GameObject | null;
}

interface SplashState {
  tracks: Map<object, Track>;
  bodies: Map<object, Body>;
  front: WaterSplash[];
  back: WaterSplash[];
  /** The time of the last detection. */
  last: number;
}

const states = new WeakMap<World, SplashState>();

function state(world: World): SplashState {
  let s = states.get(world);
  if (!s) states.set(world, (s = { tracks: new Map(), bodies: new Map(), front: [], back: [], last: -Infinity }));
  return s;
}

/**
 * Finds the frame's entry splashes in `footprints` (all of them, before any cap on how many the field stamps) at World
 * time `now`, replacing the splashes of the frame before. Call it once a frame.
 */
export function detectWaterSplashes(world: World, footprints: readonly WaterFootprint[], now: number): void {
  const s = state(world);
  s.front.length = 0;
  const bodies = s.bodies;
  bodies.clear();
  for (const f of footprints) {
    const g = f.group ?? f.key;
    let b = bodies.get(g);
    if (!b) bodies.set(g, (b = { area: 0, x: 0, z: 0, vy: 0, under: false, node: null }));
    const area = Math.PI * Math.max(0, f.halfLength) * Math.max(0, f.halfWidth);
    b.area += area;
    b.x += f.x * area;
    b.z += f.z * area;
    b.vy += f.vy * area;
    if (f.depth > 0) b.under = true;
    b.node ??= f.node ?? null;
  }
  for (const [g, b] of bodies) {
    let track = s.tracks.get(g);
    const wasIn = track !== undefined && track.inWater && (track.seen === s.last || now - track.seen <= OUT_AFTER);
    if (!track) s.tracks.set(g, (track = { inWater: false, seen: now }));
    track.inWater = b.under;
    track.seen = now;
    if (!b.under || wasIn || !(b.area > 0)) continue;
    const speed = -b.vy / b.area;
    if (!(speed > SPLASH_MIN_SPEED)) continue;
    const disturber = b.node?.getBehavior(WaterDisturber) ?? null;
    const scale = disturber ? (Number.isFinite(disturber.splash) ? Math.min(Math.max(disturber.splash, 0), 1) : 1) : 1;
    if (!(scale > 0)) continue;
    s.front.push({ node: b.node, x: b.x / b.area, z: b.z / b.area, speed, size: (speed * b.area * scale) / SPLASH_REFERENCE, disturber });
  }
  for (const [g, t] of s.tracks) {
    if (bodies.has(g)) continue;
    const away = now - t.seen;
    if (away > FORGET_AFTER || away < 0) s.tracks.delete(g);
    else if (away > OUT_AFTER) t.inWater = false;
  }
  s.last = now;
}

/**
 * The frame's entry splashes, once: a second call before the next frame's detection returns none. The array is reused:
 * it stays valid until the next `takeWaterSplashes` call on this World. Empty on a World that draws no water.
 */
export function takeWaterSplashes(world: World): readonly WaterSplash[] {
  const s = states.get(world);
  if (!s) return [];
  const out = s.front;
  s.front = s.back;
  s.back = out;
  s.front.length = 0;
  return out;
}
