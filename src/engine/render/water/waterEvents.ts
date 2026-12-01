/**
 * Splash and impact events and bursts (ADR 0657 §3). Renderer-neutral. The water's render feature finds a frame's
 * entry splashes (`splashes.ts`) and impacts (`waterImpacts.ts`) while it draws (`updateWakes`); `deliverWaterEvents`,
 * run by the Water plugin's `water.Events` system in the next frame's late update, takes them, calls the scripts'
 * `onWaterSplash` / `onWaterImpact` through the World's message delivery (ADR 0303), and lays the frame's bursts, which
 * the render feature plays that same frame (`takeWaterBursts`). So a script hears an event on the frame its burst plays.
 *
 * Only Worlds that draw water with interaction on detect anything, so a server (or interaction "off") never sends
 * these. They are visual feedback: near the camera, not networked, not deterministic.
 */
import type { World } from "../../core/World";
import { Vector3 } from "../../core/math";
import type { WaterImpactEvent, WaterSplashEvent } from "../../core/waterEvents";
import { takeWaterSplashes } from "./splashes";
import { takeWaterImpacts } from "./waterImpacts";
import { firstSurface, sampleSurface, waterTime, type WaterSurface } from "./WaterSurface";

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

interface EventState {
  bursts: WaterBurst[];
  pool: WaterBurst[];
  splash: WaterSplashEvent;
  impact: WaterImpactEvent;
}

const states = new WeakMap<World, EventState>();

function state(world: World, surface: WaterSurface): EventState {
  let s = states.get(world);
  if (!s) {
    s = {
      bursts: [],
      pool: [],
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
  if (existing) existing.bursts.length = 0;
  if (!splashes.length && !impacts.length) return;
  const surface = firstSurface(world) ?? impacts[0]?.surface;
  if (!surface) return;
  const s = state(world, surface);
  const time = waterTime(world);

  for (const splash of splashes) {
    const y = sampleSurface(surface, splash.x, splash.z, time).height;
    burst(s, "splash", surface.splashEffect, splash.x, y, splash.z, 0, 0, splash.size);
    if (!splash.node) continue;
    const e = s.splash;
    e.position.set(splash.x, y, splash.z);
    e.speed = splash.speed;
    e.size = splash.size;
    e.surface = surface;
    world._sendMessage([splash.node], "onWaterSplash", e);
  }

  for (const impact of impacts) {
    burst(s, "impact", impact.surface.impactEffect, impact.x, impact.y, impact.z, impact.nx, impact.nz, impact.size);
    const e = s.impact;
    e.kind = impact.kind;
    e.position.set(impact.x, impact.y, impact.z);
    e.normal.set(impact.nx, 0, impact.nz);
    e.strength = impact.strength;
    e.waveHeight = impact.waveHeight;
    e.size = impact.size;
    e.surface = impact.surface;
    world._sendMessage([impact.node], "onWaterImpact", e);
  }
}

/**
 * This frame's bursts, laid by `deliverWaterEvents` (late update), for the render feature to play. The array and its
 * objects are reused by the next `deliverWaterEvents`. A second call in the frame returns none.
 */
export function takeWaterBursts(world: World): readonly WaterBurst[] {
  const s = states.get(world);
  if (!s || !s.bursts.length) return [];
  const out = s.bursts.slice();
  s.bursts.length = 0;
  return out;
}

function burst(s: EventState, kind: WaterBurst["kind"], effect: string, x: number, y: number, z: number, nx: number, nz: number, size: number): void {
  const b = (s.pool[s.bursts.length] ??= { kind, effect, x: 0, y: 0, z: 0, nx: 0, nz: 0, size: 0 });
  b.kind = kind;
  b.effect = typeof effect === "string" ? effect : "";
  b.x = x;
  b.y = y;
  b.z = z;
  b.nx = nx;
  b.nz = nz;
  b.size = size;
  s.bursts.push(b);
}
