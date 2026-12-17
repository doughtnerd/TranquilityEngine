/**
 * The wakes of a World (ADR 0459, 0663): each `WaterWake`'s measured speed and trail, the simulated height
 * field around the camera's focus, and the texels the water's renderer uploads for its shader. The field
 * draws wakes near the camera; trails draw the wakes that reach beyond it (the far LOD). Renderer-neutral:
 * the water's render feature calls `updateWakes` once a frame with the water quality's limits and the
 * point the camera looks at, and binds what it returns. Only Worlds that draw water ever call it, so
 * servers keep no wake state.
 *
 * ADR 0663: it also turns on the World's disturbances (so bodies in the water push footprints only where water is
 * drawn), stamps the frame's footprints nearest the focus into the field, holds the field still inside the first
 * surface's baked solid ground (`depthMapSolidMask`), and finds the frame's entry splashes (`splashes.ts`) and the waves
 * hitting walls and hulls (`waterImpacts.ts`).
 */
import type { WaterQualityLimits } from "../../core/graphics";
import type { World } from "../../core/World";
import { depthMapSolidMask, surfaceDepthMap, type WaterDepthMap } from "./depthMap";
import { enableWaterDisturbances, takeWaterFootprints, type WaterFootprint } from "./disturbances";
import { detectWaterSplashes } from "./splashes";
import { clearWaterImpacts, detectWaterImpacts } from "./waterImpacts";
import { WakeField, type WakeFieldSource, type WaterSolidMask } from "./wakeField";
import { WakeFieldPlan } from "./wakeFieldPlan";
import { firstSurface } from "./WaterSurface";
import { WakePath, wakeStrength } from "./wakeTrail";
import { WaterWake } from "./WaterWake";

/** Most wakes drawn as trails at once (the trail texture's rows; a quality's `farWakes` is capped here). */
export const MAX_WAKES = 16;
/** Points of a trail sent to the shader: the stern now, then the path, newest first. */
export const TRAIL_POINTS = 16;
/** Texels per wake row in the trail texture: four of header, then the points. */
export const TRAIL_HEADER = 4;
export const TRAIL_TEXELS = TRAIL_HEADER + TRAIL_POINTS;
/** The share of the field's side, at each edge, over which it fades out and the trails fade in (the shader's `mycoFieldFade`). */
export const WAKE_FIELD_FADE = 0.1;

/** Metres between trail points; a move further than `JUMP` in a frame (a respawn) starts a new trail. */
const SPACING = 1.6;
const JUMP = 8;
/** How quickly the measured speed and the strength follow the node (per second). */
const FOLLOW = 6;

interface Track {
  x: number;
  z: number;
  speed: number;
  /** The speed's wake strength, eased (0..1), times the wake's own `strength`. */
  eased: number;
  path: WakePath;
}

/** What the renderer binds for one frame. */
export interface WakeFrame {
  /** The trails beyond the field: wakes in use, and `MAX_WAKES` rows of `TRAIL_TEXELS` RGBA texels. */
  trailCount: number;
  trail: Float32Array;
  /** The field's world origin (its cell (0, 0)'s corner), side and cells per side, and its RGBA texels (height, ∂h/∂x, ∂h/∂z, foam); null while interaction is off. */
  fieldOrigin: [number, number];
  fieldSize: number;
  fieldResolution: number;
  field: Float32Array | null;
  /** Bumped whenever the texels change, so a renderer uploads only then. */
  version: number;
  /**
   * The GPU field's plan for this frame (ADR 0665) when the renderer runs the field (`updateWakes`' `gpu`): `field` is
   * then null and the renderer runs this and binds what it packs. Null otherwise.
   */
  gpu: WakeFieldPlan | null;
}

interface WakeState {
  frame: number;
  limits: WaterQualityLimits | null;
  time: number | null;
  tracks: Map<WaterWake, Track>;
  sim: WakeField | WakeFieldPlan | null;
  out: WakeFrame;
  /** The solid mask the field was last given, the map and the surface's world matrix it was made from. */
  mask: WaterSolidMask | null;
  maskMap: WaterDepthMap | null;
  maskMatrix: Float64Array;
}

const states = new WeakMap<World, WakeState>();

function state(world: World): WakeState {
  let s = states.get(world);
  if (!s) {
    s = {
      frame: -1,
      limits: null,
      time: null,
      tracks: new Map(),
      sim: null,
      mask: null,
      maskMap: null,
      maskMatrix: new Float64Array(16),
      out: { trailCount: 0, trail: new Float32Array(MAX_WAKES * TRAIL_TEXELS * 4), fieldOrigin: [0, 0], fieldSize: 1, fieldResolution: 1, field: null, version: 0, gpu: null },
    };
    states.set(world, s);
  }
  return s;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0);
const num = (v: number, d: number) => (Number.isFinite(v) ? v : d);

/**
 * Advance the World's wakes to its current time and pack them: the height field (`limits.fieldResolution`
 * cells over `limits.fieldSize` m) centred on `focus` (world x, z), and the trails of up to
 * `limits.farWakes` wakes, the nearest `focus`, that reach beyond the field's inner area. `limits` null
 * (interaction off) packs neither and calms the field. Called more than once in a frame (several views
 * of one World), it steps once and returns the same frame.
 *
 * It takes the frame's water footprints (ADR 0663) every call: with `limits` it turns the World's disturbances on,
 * finds the frame's entry splashes in all of them (`takeWaterSplashes`), and stamps those of the `limits.disturbers`
 * bodies nearest `focus` into the field; with `limits` null they are dropped. With `limits` it also finds the frame's
 * wall and hull impacts around `focus` (`takeWaterImpacts`).
 *
 * `gpu` (ADR 0665): the renderer runs the field on the GPU. The field is then a `WakeFieldPlan` (`out.gpu`, `out.field`
 * null), which the renderer runs once a frame; changing it starts the field from still water.
 *
 * `originX`, `originZ` (ADR 0786 §3.2): the render origin. The field stays in world space (`out.fieldOrigin`; the
 * renderer places it), while the trails are packed relative to the origin (subtracted in doubles), as the water's pixels
 * read them, so they stay with their wakes on a rebase and keep their precision far out.
 */
export function updateWakes(world: World, limits: WaterQualityLimits | null, focus: { x: number; z: number } | null, gpu = false, originX = 0, originZ = 0): WakeFrame {
  const s = state(world);
  const out = s.out;
  if (s.frame === world.time.frameCount && s.limits === limits) return out;
  s.frame = world.time.frameCount;
  s.limits = limits;
  const now = world.time.time;
  const dt = s.time === null ? 0 : Math.min(Math.max(now - s.time, 0), 0.25);
  s.time = now;
  if (limits) enableWaterDisturbances(world);
  const footprints = takeWaterFootprints(world);
  if (limits) detectWaterSplashes(world, footprints, now);

  // Measure every wake's speed and lay its trail.
  const seen = new Set<WaterWake>();
  const live: { wake: WaterWake; track: Track; px: number; pz: number; hx: number; hz: number }[] = [];
  for (const wake of world._componentsOfType(WaterWake)) {
    if (!wake.isActiveAndEnabled || !wake.node.transform) continue;
    seen.add(wake);
    const m = world.worldMatrix(wake.node.entity), o = wake.node.entity * 16;
    const px = m[o + 12]!, pz = m[o + 14]!;
    const hl = Math.hypot(m[o + 8]!, m[o + 10]!) || 1;
    const hx = m[o + 8]! / hl, hz = m[o + 10]! / hl;
    let track = s.tracks.get(wake);
    if (!track) s.tracks.set(wake, (track = { x: px, z: pz, speed: 0, eased: 0, path: new WakePath(SPACING, 2.6, TRAIL_POINTS - 1) }));
    const moved = Math.hypot(px - track.x, pz - track.z);
    const k = 1 - Math.exp(-FOLLOW * dt);
    if (moved > JUMP) {
      track.path.clear();
      track.speed = 0;
      track.eased = 0;
    } else if (dt > 0) track.speed += (moved / dt - track.speed) * k;
    track.x = px;
    track.z = pz;
    const own = clamp01(wake.strength);
    const target = wakeStrength(track.speed, num(wake.fullSpeed, 6)) * own;
    track.eased = own <= 0 ? 0 : track.eased + (target - track.eased) * k;
    track.path.life = Math.max(0.1, num(wake.life, 2.6));
    const stern = num(wake.stern, -2);
    track.path.step(px + hx * stern, pz + hz * stern, dt, track.eased > 0.01 ? track.eased : 0);
    live.push({ wake, track, px, pz, hx, hz });
  }
  for (const w of [...s.tracks.keys()]) if (!seen.has(w)) s.tracks.delete(w);

  out.version++;
  if (limits) {
    const resolution = Math.max(2, Math.round(limits.fieldResolution));
    const size = Math.max(1, limits.fieldSize);
    // A new quality (or the field moving between the CPU and the GPU) makes a new field, from still water.
    if (!s.sim || s.sim.resolution !== resolution || s.sim.size !== size || s.sim instanceof WakeFieldPlan !== gpu) s.sim = gpu ? new WakeFieldPlan(resolution, size) : new WakeField(resolution, size);
    const sim = s.sim;
    const f = focus ?? (live[0] ? { x: live[0].px, z: live[0].pz } : { x: 0, z: 0 });
    sim.recenter(f.x, f.z);
    detectWaterImpacts(world, limits, f, footprints);
    const sources: WakeFieldSource[] = live.map(({ wake, track, px, pz, hx, hz }) => ({
      x: px, z: pz, hx, hz,
      bow: num(wake.bow, 2),
      stern: num(wake.stern, -2),
      beam: Math.max(0.2, num(wake.width, 3) * 0.3),
      strength: track.eased,
      foam: clamp01(wake.foam),
      footprint: wake.footprint ? {
        image: wake.footprint,
        sizeX: Math.max(0.01, num(wake.footprintSize?.x, 3)),
        sizeZ: Math.max(0.01, num(wake.footprintSize?.y, 6)),
        offsetX: num(wake.footprintOffset?.x, 0),
        offsetZ: num(wake.footprintOffset?.y, 0),
        draft: Math.max(0, num(wake.draft, 0.6)),
        feather: Math.max(0, num(wake.feather, 0.3)),
      } : null,
    }));
    sim.step(dt, sources, nearestBodies(footprints, Math.max(0, Math.floor(limits.disturbers)), f), solidMask(world, s));
    if (sim instanceof WakeFieldPlan) {
      out.field = null;
      out.gpu = sim;
    } else {
      if (!out.field || out.field.length !== resolution * resolution * 4) out.field = new Float32Array(resolution * resolution * 4);
      sim.pack(out.field);
      out.gpu = null;
    }
    out.fieldOrigin = [sim.originX, sim.originZ];
    out.fieldSize = size;
    out.fieldResolution = resolution;
    packTrails(out, live, Math.min(MAX_WAKES, Math.max(0, Math.floor(limits.farWakes))), f, sim.originX + size / 2, sim.originZ + size / 2, size * (0.5 - WAKE_FIELD_FADE) - size / resolution, originX, originZ);
  } else {
    // Interaction off: the water calms, so turning it back on starts from still water.
    s.sim?.clear();
    clearWaterImpacts(world);
    out.field = null;
    out.gpu = null;
    out.trailCount = 0;
  }
  return out;
}

/**
 * The footprints of the `max` bodies (a footprint's `group`, else its `key`) nearest `focus`, by each body's nearest
 * footprint; all of them when there are no more bodies than that.
 */
function nearestBodies(footprints: readonly WaterFootprint[], max: number, focus: { x: number; z: number }): readonly WaterFootprint[] {
  if (footprints.length <= max) return footprints;
  const nearest = new Map<object, number>();
  for (const f of footprints) {
    const g = f.group ?? f.key;
    const d = Math.hypot(f.x - focus.x, f.z - focus.z);
    const was = nearest.get(g);
    if (was === undefined || d < was) nearest.set(g, d);
  }
  if (nearest.size <= max) return footprints;
  const kept = new Set([...nearest.entries()].sort((a, b) => a[1] - b[1]).slice(0, max).map(([g]) => g));
  return footprints.filter((f) => kept.has(f.group ?? f.key));
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * Where the field can't hold water: the World's first enabled surface's baked depth map in world XZ, or null without
 * one. The same mask object while the map and the surface's world matrix stay the same (the field samples a new mask
 * once), a new one when either changes.
 */
function solidMask(world: World, s: WakeState): WaterSolidMask | null {
  const surface = firstSurface(world);
  const map = surface ? surfaceDepthMap(surface) : null;
  if (!surface || !map) {
    s.mask = s.maskMap = null;
    return null;
  }
  const e = surface.node.entity;
  const m = surface.node.transform ? world.worldMatrix(e) : IDENTITY;
  const o = surface.node.transform ? e * 16 : 0;
  let moved = false;
  for (let i = 0; i < 16; i++) {
    if (s.maskMatrix[i] !== m[o + i]) {
      moved = true;
      s.maskMatrix[i] = m[o + i]!;
    }
  }
  if (moved || map !== s.maskMap || !s.mask) {
    s.mask = depthMapSolidMask(map, s.maskMatrix);
    s.maskMap = map;
  }
  return s.mask;
}

type LiveWake = { wake: WaterWake; track: Track; px: number; pz: number; hx: number; hz: number };

/**
 * Pack the trails of up to `max` wakes, the nearest `focus`, into the trail texels (layout in `trailRow`): only
 * wakes whose bounds reach outside the field's inner area (the square centred on `cx`, `cz` within the fade band,
 * `inner` m from its centre to each side), since the shader draws the field alone there.
 */
function packTrails(out: WakeFrame, live: LiveWake[], max: number, focus: { x: number; z: number }, cx: number, cz: number, inner: number, ox: number, oz: number): void {
  out.trail.fill(0);
  out.trailCount = 0;
  if (max <= 0) return;
  const drawn: { l: LiveWake; bounds: [number, number, number] }[] = [];
  for (const l of live) {
    if (!(clamp01(l.wake.strength) > 0) || !(l.track.path.points.length > 0 || l.track.eased > 0.01)) continue;
    const b = trailBounds(l);
    if (Math.abs(b[0] - cx) + b[2] <= inner && Math.abs(b[1] - cz) + b[2] <= inner) continue;
    drawn.push({ l, bounds: b });
  }
  if (drawn.length > max) drawn.sort((a, b) => Math.hypot(a.l.px - focus.x, a.l.pz - focus.z) - Math.hypot(b.l.px - focus.x, b.l.pz - focus.z));
  const n = Math.min(max, drawn.length);
  for (let w = 0; w < n; w++) trailRow(out.trail, w * TRAIL_TEXELS * 4, drawn[w]!.l, drawn[w]!.bounds, ox, oz);
  out.trailCount = n;
}

/** The points a wake's trail row holds: the stern now, then its path, newest first. */
function trailPoints(l: LiveWake): { x: number; z: number; age: number; strength: number }[] {
  const stern = num(l.wake.stern, -2);
  return [{ x: l.px + l.hx * stern, z: l.pz + l.hz * stern, age: 0, strength: l.track.eased }, ...l.track.path.points].slice(0, TRAIL_POINTS);
}

/** How long the bow wave's arms are, at the wake's measured speed. */
const bowLength = (l: LiveWake): number => 0.8 + Math.min(4, l.track.speed * 0.3);

/** A trail's bounds: centre x, z and radius over every point and the stem, widened by the widest the foam and the Kelvin wedge get. */
function trailBounds(l: LiveWake): [number, number, number] {
  const width = Math.max(0.1, num(l.wake.width, 3));
  const bow = num(l.wake.bow, 2);
  const bx = l.px + l.hx * bow, bz = l.pz + l.hz * bow;
  const pts = trailPoints(l);
  let minX = bx, maxX = bx, minZ = bz, maxZ = bz, length = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    if (i > 0) length += Math.hypot(p.x - pts[i - 1]!.x, p.z - pts[i - 1]!.z);
  }
  const pad = width * 1.5 + length * 0.4 + bowLength(l) + 1;
  return [(minX + maxX) / 2, (minZ + maxZ) / 2, Math.hypot(maxX - minX, maxZ - minZ) / 2 + pad];
}

/**
 * One wake's row of texels:
 * - 0: (points in use, width at the stern, foam, ripples) — foam and ripples already × the wake's strength;
 * - 1: (stem x, stem z, heading x, heading z);
 * - 2: (bounds centre x, z, bounds radius, bow wave arm length);
 * (positions relative to the render origin `ox`, `oz`)
 * - 3: (bow wave strength 0..1, life (s), unused, unused);
 * - 4…: points, the stern now first, then its path newest first: (x, z, age / life, strength laid at).
 */
function trailRow(t: Float32Array, o: number, l: LiveWake, bounds: [number, number, number], ox: number, oz: number): void {
  const { wake, track, px, pz, hx, hz } = l;
  const own = clamp01(wake.strength);
  const width = Math.max(0.1, num(wake.width, 3));
  const life = track.path.life;
  const bow = num(wake.bow, 2);
  const bx = px + hx * bow, bz = pz + hz * bow;
  const pts = trailPoints(l);
  t.set([pts.length, width, clamp01(wake.foam) * own, clamp01(wake.ripples) * own], o);
  t.set([bx - ox, bz - oz, hx, hz], o + 4);
  t.set([bounds[0] - ox, bounds[1] - oz, bounds[2], bowLength(l)], o + 8);
  t.set([track.eased, life, 0, 0], o + 12);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    t.set([p.x - ox, p.z - oz, Math.min(1, p.age / life), p.strength], o + (TRAIL_HEADER + i) * 4);
  }
}
