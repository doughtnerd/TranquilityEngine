/**
 * Splash and impact events and bursts (ADR 0663 §3). Renderer-neutral. The water's render feature finds a frame's
 * entry splashes (`splashes.ts`) and impacts (`waterImpacts.ts`) while it draws (`updateWakes`); `deliverWaterEvents`,
 * run by the Water plugin's `water.Events` system in the next frame's late update, takes them, calls the scripts'
 * `onWaterSplash` / `onWaterImpact` through the World's message delivery (ADR 0303), and lays the frame's bursts, which
 * the render feature plays that same frame (`takeWaterBursts`). So a script hears an event on the frame its burst plays.
 *
 * Only Worlds that draw water with interaction on detect anything, so a server (or interaction "off") never sends
 * these. They are visual feedback: near the camera, not networked, not deterministic.
 */
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import { Vector3 } from "../../core/math";
import type { WaterImpactEvent, WaterSplashEvent } from "../../core/waterEvents";
import { takeWaterSplashes } from "./splashes";
import { takeWaterImpacts } from "./waterImpacts";
import { firstSurface, flatSample, sampleSurfaceInto, waterTime, type SurfaceQuery, type WaterSurface } from "./WaterSurface";

/** One particle burst to play this frame. */
export interface WaterBurst {
  /** "splash": something fell in; "impact": a wave struck a wall or a hull. */
  kind: "splash" | "impact";
  /** The surface's `splashEffect` or `impactEffect` (an asset path; "" for the engine's own). */
  effect: string;
  /** Where (world). */
  x: number;
  y: number;
  z: number;
  /** An impact's obstacle normal (horizontal, unit; the spray is thrown up and out along it); 0, 0 for a splash. */
  nx: number;
  nz: number;
  /** The event's size (`WaterSplashEvent.size`, `WaterImpactEvent.size`). */
  size: number;
}

/**
 * The frame's bursts are written by index and counted (`count`), never emptied: emptying a kept array gives V8's storage
 * for it back and the next burst grows a new one. `takeWaterBursts` hands out `taken`, cut to the count, or `NONE`.
 */
interface EventState {
  bursts: WaterBurst[];
  count: number;
  taken: WaterBurst[];
  pool: WaterBurst[];
  /** The one node an event is sent to (`World._sendMessage` takes a list). */
  to: GameObject[];
  splash: WaterSplashEvent;
  impact: WaterImpactEvent;
}

const states = new WeakMap<World, EventState>();

/** What `takeWaterBursts` returns with none. */
const NONE: readonly WaterBurst[] = Object.freeze([]);

/** Where a splash's height is sampled, and the sample, reused. */
const QUERY: SurfaceQuery = { x: 0.5, z: 0.5, time: 0.5 };
const WATER = flatSample();

function state(world: World, surface: WaterSurface): EventState {
  let s = states.get(world);
  if (!s) {
    s = {
      bursts: [],
      count: 0,
      taken: [],
      pool: [],
      to: [],
      splash: { position: new Vector3(), speed: 0, size: 0, surface },
      impact: { kind: "wall", position: new Vector3(), normal: new Vector3(), strength: 0, waveHeight: 0, size: 0, surface },
    };
    states.set(world, s);
  }
  return s;
}

/**
 * Takes the splashes and impacts the water found since the last call, calls `onWaterSplash` on each splash's node and
 * `onWaterImpact` on each impact's node (a hull's, or the surface's for a wall), and lays this frame's bursts (the
 * previous frame's, if not taken, are dropped). The Water plugin runs it in late update.
 */
export function deliverWaterEvents(world: World): void {
  const splashes = takeWaterSplashes(world);
  const impacts = takeWaterImpacts(world);
  const existing = states.get(world);
  if (existing) existing.count = 0;
  if (!splashes.length && !impacts.length) return;
  const surface = firstSurface(world) ?? impacts[0]?.surface;
  if (!surface) return;
  const s = state(world, surface);
  QUERY.time = waterTime(world);

  for (let i = 0; i < splashes.length; i++) {
    const splash = splashes[i]!;
    QUERY.x = splash.x;
    QUERY.z = splash.z;
    const y = sampleSurfaceInto(surface, QUERY, WATER).height;
    const b = burst(s, "splash", surface.splashEffect);
    b.x = splash.x;
    b.y = y;
    b.z = splash.z;
    b.nx = b.nz = 0;
    b.size = splash.size;
    if (!splash.node) continue;
    const e = s.splash;
    e.position.set(splash.x, y, splash.z);
    e.speed = splash.speed;
    e.size = splash.size;
    e.surface = surface;
    s.to[0] = splash.node;
    world._sendMessage(s.to, "onWaterSplash", e);
  }

  for (let i = 0; i < impacts.length; i++) {
    const impact = impacts[i]!;
    const b = burst(s, "impact", impact.surface.impactEffect);
    b.x = impact.x;
    b.y = impact.y;
    b.z = impact.z;
    b.nx = impact.nx;
    b.nz = impact.nz;
    b.size = impact.size;
    const e = s.impact;
    e.kind = impact.kind;
    e.position.set(impact.x, impact.y, impact.z);
    e.normal.set(impact.nx, 0, impact.nz);
    e.strength = impact.strength;
    e.waveHeight = impact.waveHeight;
    e.size = impact.size;
    e.surface = impact.surface;
    s.to[0] = impact.node;
    world._sendMessage(s.to, "onWaterImpact", e);
  }
}

/**
 * This frame's bursts, laid by `deliverWaterEvents` (late update), for the render feature to play. The array and its
 * objects are reused by the next `deliverWaterEvents`. A second call in the frame returns none.
 */
export function takeWaterBursts(world: World): readonly WaterBurst[] {
  const s = states.get(world);
  if (!s || !s.count) return NONE;
  const n = s.count;
  const out = s.taken;
  for (let i = 0; i < n; i++) out[i] = s.bursts[i]!;
  if (out.length !== n) out.length = n;
  s.count = 0;
  return out;
}

/** The frame's next burst, of `kind` with `effect`; the caller sets where and how big. */
function burst(s: EventState, kind: WaterBurst["kind"], effect: string): WaterBurst {
  const b = (s.pool[s.count] ??= { kind, effect, x: 0.5, y: 0.5, z: 0.5, nx: 0.5, nz: 0.5, size: 0.5 });
  b.kind = kind;
  b.effect = typeof effect === "string" ? effect : "";
  s.bursts[s.count++] = b;
  return b;
}
