/**
 * Entry splashes (ADR 0663 §3): which bodies went into the water this frame fast enough to throw a splash. Read from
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

/** A body's footprints summed over one frame (`frame`); kept with its track, so a frame makes none. */
interface Body {
  frame: number;
  area: number;
  x: number;
  z: number;
  vy: number;
  under: boolean;
  node: GameObject | null;
}

type Splash = { -readonly [K in keyof WaterSplash]: WaterSplash[K] };

/**
 * The frame's lists are written by index and counted, never emptied: emptying a kept array (`length = 0`) gives V8's
 * storage for it back, and the next splash grows a new one. A list handed out is cut to its count, or is `NONE`.
 */
interface SplashState {
  tracks: Map<object, Track>;
  bodies: Map<object, Body>;
  /** The detection running now, and its time (read by the `forEach` callbacks). */
  frame: number;
  now: number;
  front: Splash[];
  frontCount: number;
  back: Splash[];
  frontPool: Splash[];
  backPool: Splash[];
  /** The time of the last detection. */
  last: number;
}

const states = new WeakMap<World, SplashState>();

/** What `takeWaterSplashes` returns with none. */
const NONE: readonly WaterSplash[] = Object.freeze([]);

function state(world: World): SplashState {
  let s = states.get(world);
  if (!s) states.set(world, (s = { tracks: new Map(), bodies: new Map(), frame: 0, now: 0.5, front: [], frontCount: 0, back: [], frontPool: [], backPool: [], last: -Infinity }));
  return s;
}

/**
 * Finds the frame's entry splashes in `footprints` (all of them, before any cap on how many the field stamps) at World
 * time `now`, replacing the splashes of the frame before. Call it once a frame.
 */
export function detectWaterSplashes(world: World, footprints: readonly WaterFootprint[], now: number): void {
  const s = state(world);
  s.frontCount = 0;
  const frame = ++s.frame;
  s.now = now;
  const bodies = s.bodies;
  for (let i = 0; i < footprints.length; i++) {
    const f = footprints[i]!;
    const g = f.group ?? f.key;
    let b = bodies.get(g);
    if (!b) bodies.set(g, (b = { frame: 0, area: 0.5, x: 0.5, z: 0.5, vy: 0.5, under: false, node: null }));
    if (b.frame !== frame) {
      b.frame = frame;
      b.area = b.x = b.z = b.vy = 0;
      b.under = false;
      b.node = null;
    }
    const area = Math.PI * Math.max(0, f.halfLength) * Math.max(0, f.halfWidth);
    b.area += area;
    b.x += f.x * area;
    b.z += f.z * area;
    b.vy += f.vy * area;
    if (f.depth > 0) b.under = true;
    b.node ??= f.node ?? null;
  }
  bodies.forEach(enter, s);
  s.tracks.forEach(leave, s);
  s.last = now;
}

/** A body with footprints this frame: splashes if it just went in fast enough (a `forEach` callback: no closure). */
function enter(this: SplashState, b: Body, g: object): void {
  if (b.frame !== this.frame) return;
  const now = this.now;
  let track = this.tracks.get(g);
  const wasIn = track !== undefined && track.inWater && (track.seen === this.last || now - track.seen <= OUT_AFTER);
  if (!track) this.tracks.set(g, (track = { inWater: false, seen: now }));
  track.inWater = b.under;
  track.seen = now;
  if (!b.under || wasIn || !(b.area > 0)) return;
  const speed = -b.vy / b.area;
  if (!(speed > SPLASH_MIN_SPEED)) return;
  const disturber = b.node?.getBehavior(WaterDisturber) ?? null;
  const scale = disturber ? (Number.isFinite(disturber.splash) ? Math.min(Math.max(disturber.splash, 0), 1) : 1) : 1;
  if (!(scale > 0)) return;
  const splash = (this.frontPool[this.frontCount] ??= { node: null, x: 0.5, z: 0.5, speed: 0.5, size: 0.5, disturber: null });
  splash.node = b.node;
  splash.x = b.x / b.area;
  splash.z = b.z / b.area;
  splash.speed = speed;
  splash.size = (speed * b.area * scale) / SPLASH_REFERENCE;
  splash.disturber = disturber;
  this.front[this.frontCount++] = splash;
}

/** A body without footprints this frame: out of the water after a while, forgotten (with its sums) after longer. */
function leave(this: SplashState, t: Track, g: object): void {
  const b = this.bodies.get(g);
  if (b && b.frame === this.frame) return;
  const away = this.now - t.seen;
  if (away > FORGET_AFTER || away < 0) {
    this.tracks.delete(g);
    this.bodies.delete(g);
  } else if (away > OUT_AFTER) t.inWater = false;
}

/**
 * The frame's entry splashes, once: a second call before the next frame's detection returns none. The array and its
 * objects are reused: they stay valid until the next `takeWaterSplashes` call on this World. Empty on a World that draws
 * no water.
 */
export function takeWaterSplashes(world: World): readonly WaterSplash[] {
  const s = states.get(world);
  if (!s) return NONE;
  const out = s.front;
  const n = s.frontCount;
  s.front = s.back;
  s.back = out;
  s.frontCount = 0;
  const pool = s.frontPool;
  s.frontPool = s.backPool;
  s.backPool = pool;
  if (n === 0) return NONE;
  if (out.length !== n) out.length = n;
  return out;
}
