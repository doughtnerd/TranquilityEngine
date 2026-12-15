/**
 * Impact spray, each frame (ADR 0663 §3): which points to watch and where waves hit them. Renderer-neutral: `wakes.ts`'
 * `updateWakes` runs it once a frame with the water quality's limits and the camera's focus (so only Worlds that draw
 * water detect anything, and never with interaction "off"); the frame's impacts are read with `takeWaterImpacts`.
 *
 * - **Walls:** the World's first enabled surface's baked depth map (`surfaceDepthMap(surface).impactPoints`, in the
 *   surface's local XZ), taken to world space through the surface's world matrix (as `sampleSurface` does), within
 *   `IMPACT_RADIUS` of the focus. The water is sampled `WALL_SAMPLE_OFFSET` out along each point's normal (the map's
 *   points sit on the shore line, where shoaling caps the waves to nothing); the impact is reported on the wall. Up to `limits.wallImpactPoints` of them are checked a frame, round-robin, so every
 *   nearby point is checked over a few frames.
 * - **Hulls:** `HULL_POINTS` points around the waterline ellipse of each enabled `WaterWake` (stem at `bow`, stern at
 *   `stern` along the node's +Z, half beam 0.3 × `width` as the wake field takes it), and of each `WaterDisturber` with
 *   `impactSpray` above 0 that has a footprint in the water this frame (its footprint's ellipse: the collider's slice,
 *   or its `radius`; a Buoyancy body's sample discs as one circle around them). Normals point outward; the hull's
 *   velocity is measured from how its node moves. Hulls whose centre is further than `IMPACT_RADIUS` from the focus are
 *   skipped. A hull impact's `size` is multiplied by `impactSpray`: a `WaterWake` node's own `WaterDisturber`'s when it
 *   has one (0 turns its spray off), else 1.
 *
 * The water is sampled with `sampleSurface` (shoaled height, orbital velocity and wave height) at the water clock; the
 * detector (`impacts.ts`) decides what is an impact and keeps each point's cooldown. The tier only changes how many wall
 * points are checked a frame: hulls are checked on every tier.
 */
import type { WaterQualityLimits } from "../../core/graphics";
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import { surfaceDepthMap, type WaterDepthMap } from "./depthMap";
import type { WaterFootprint } from "./disturbances";
import { WaterImpactDetector, type WaterImpactPoint, type WaterImpactSample } from "./impacts";
import { WaterDisturber } from "./WaterDisturber";
import { firstSurface, sampleSurface, waterTime, type WaterSurface } from "./WaterSurface";
import { WaterWake } from "./WaterWake";

/** How far from the camera's focus (m) wall points and hulls are watched. */
const IMPACT_RADIUS = 60;
/**
 * How far out from a wall (m, along its normal) the water is sampled: the map's points sit on the shore line, where the
 * shoaled waves are capped to nothing, while what strikes the wall is the water at its foot. Two metres, since the
 * waves' sideways motion is held within the shore distance (ADR 0755): at 1 m a storm's surge into the wall was cut to
 * a metre's reach.
 */
const WALL_SAMPLE_OFFSET = 2;
/** Points watched around each hull's waterline. */
const HULL_POINTS = 8;

/** One impact this frame, in world space. */
export interface WaterImpactHit {
  /** "wall": a depth map's wall point; "hull": a point on a hull's waterline. */
  kind: "wall" | "hull";
  /** Who hears it: the hull's node, or the surface's node for a wall. */
  node: GameObject;
  /** The surface the waves are on (the World's first enabled one). */
  surface: WaterSurface;
  /** Where (world): on the water. */
  x: number;
  y: number;
  z: number;
  /** The obstacle's outward normal (horizontal, unit). */
  nx: number;
  nz: number;
  /** The water's speed into the obstacle (m/s). */
  strength: number;
  /** Crest-to-trough wave height there (m). */
  waveHeight: number;
  /** The burst's scale (`impacts.ts`), times the hull's `impactSpray`. */
  size: number;
}

/** A wall point to watch: sampled `WALL_SAMPLE_OFFSET` out from the wall (`x`, `z`), reported on it (`wx`, `wz`). */
interface WallPoint extends WaterImpactPoint {
  wx: number;
  wz: number;
}


interface Hull {
  node: GameObject;
  /** The `impactSpray` its impacts are scaled by. */
  spray: number;
  /** Its points' keys, stable across frames. */
  keys: object[];
  /** Last measured position and the water time it was measured at. */
  x: number;
  z: number;
  time: number;
  vx: number;
  vz: number;
  seen: number;
}

interface ImpactState {
  wallDetector: WaterImpactDetector;
  hullDetector: WaterImpactDetector;
  /** The map and world matrix the wall points were transformed with, and the points in world space. */
  wallMap: WaterDepthMap | null;
  wallMatrix: Float64Array;
  wallPoints: WallPoint[];
  /** Each wall point by its key (the baked site). */
  wallByKey: Map<unknown, WallPoint>;
  /** Nearby wall points this frame, and where the round-robin is. */
  near: WallPoint[];
  cursor: number;
  /** The points checked this frame. */
  checked: WaterImpactPoint[];
  hullPoints: WaterImpactPoint[];
  hulls: Map<object, Hull>;
  /** This frame's impacts and the objects they are kept in; the previous frame's (taken) in `back`. */
  front: WaterImpactHit[];
  back: WaterImpactHit[];
  frontPool: WaterImpactHit[];
  backPool: WaterImpactHit[];
}

/** The hull each hull point's key belongs to. */
const hullOfKey = new WeakMap<object, Hull>();

const states = new WeakMap<World, ImpactState>();

function state(world: World): ImpactState {
  let s = states.get(world);
  if (!s) {
    s = {
      wallDetector: new WaterImpactDetector(),
      hullDetector: new WaterImpactDetector(),
      wallMap: null,
      wallMatrix: new Float64Array(16).fill(NaN),
      wallPoints: [],
      wallByKey: new Map(),
      near: [],
      cursor: 0,
      checked: [],
      hullPoints: [],
      hulls: new Map(),
      front: [],
      back: [],
      frontPool: [],
      backPool: [],
    };
    states.set(world, s);
  }
  return s;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const unit = (v: number, d: number) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : d);
const num = (v: number, d: number) => (Number.isFinite(v) ? v : d);

/**
 * Finds the frame's impacts on walls and hulls (see the module comment), replacing the frame before's. `footprints`
 * are the frame's water footprints (a `WaterDisturber`'s hull shape). Call it once a frame, only with `limits` (not
 * with interaction "off").
 */
export function detectWaterImpacts(world: World, limits: WaterQualityLimits, focus: { x: number; z: number }, footprints: readonly WaterFootprint[]): void {
  const s = state(world);
  s.front.length = 0;
  const surface = firstSurface(world);
  if (!surface) return;
  const time = waterTime(world);
  const e = surface.node.entity;
  const m = surface.node.transform ? world.worldMatrix(e) : IDENTITY;
  const o = surface.node.transform ? e * 16 : 0;
  const rest = m[o + 13]!;
  const sample = sampler(surface, time, rest);

  // Walls: the map's points near the focus, a few a frame, round-robin.
  const map = surfaceDepthMap(surface);
  wallPoints(s, map, m, o);
  const near = s.near;
  near.length = 0;
  for (const p of s.wallPoints) if (Math.hypot(p.wx - focus.x, p.wz - focus.z) <= IMPACT_RADIUS) near.push(p);
  const checked = s.checked;
  checked.length = 0;
  const n = Math.min(near.length, Math.max(0, Math.floor(limits.wallImpactPoints)));
  if (n > 0) {
    if (s.cursor >= near.length) s.cursor = 0;
    for (let i = 0; i < n; i++) checked.push(near[(s.cursor + i) % near.length]!);
    s.cursor = (s.cursor + n) % near.length;
  }
  for (const impact of s.wallDetector.check(checked, sample, time)) {
    const p = s.wallByKey.get(impact.key);
    if (p) add(s, "wall", surface.node, surface, p.wx, rest + impact.height, p.wz, impact.nx, impact.nz, impact.strength, impact.waveHeight, impact.size);
  }

  // Hulls: every wake, and every disturber with spray, near the focus.
  hullPoints(world, s, footprints, focus, time);
  for (const impact of s.hullDetector.check(s.hullPoints, sample, time)) {
    const hull = hullOfKey.get(impact.key as object);
    if (!hull) continue;
    add(s, "hull", hull.node, surface, impact.x, rest + impact.height, impact.z, impact.nx, impact.nz, impact.strength, impact.waveHeight, impact.size * hull.spray);
  }
}

/**
 * The frame's impacts, once: a second call before the next frame's detection returns none. The array and its objects
 * are reused: they stay valid until the next `takeWaterImpacts` call on this World. Empty on a World that draws no water.
 */
export function takeWaterImpacts(world: World): readonly WaterImpactHit[] {
  const s = states.get(world);
  if (!s) return [];
  const out = s.front;
  s.front = s.back;
  s.back = out;
  s.front.length = 0;
  const pool = s.frontPool;
  s.frontPool = s.backPool;
  s.backPool = pool;
  return out;
}

/** Clears the frame's impacts (interaction turned off). */
export function clearWaterImpacts(world: World): void {
  const s = states.get(world);
  if (s) s.front.length = 0;
}

function add(s: ImpactState, kind: "wall" | "hull", node: GameObject, surface: WaterSurface, x: number, y: number, z: number, nx: number, nz: number, strength: number, waveHeight: number, size: number): void {
  if (!(size > 0)) return;
  const hit = (s.frontPool[s.front.length] ??= { kind, node, surface, x: 0, y: 0, z: 0, nx: 0, nz: 0, strength: 0, waveHeight: 0, size: 0 });
  hit.kind = kind;
  hit.node = node;
  hit.surface = surface;
  hit.x = x;
  hit.y = y;
  hit.z = z;
  hit.nx = nx;
  hit.nz = nz;
  hit.strength = strength;
  hit.waveHeight = waveHeight;
  hit.size = size;
  s.front.push(hit);
}

/** A sampler of `surface` at water time `time` for the detector: heights above `rest`, reusing one sample. */
function sampler(surface: WaterSurface, time: number, rest: number): (x: number, z: number) => WaterImpactSample {
  const out: WaterImpactSample = { height: 0, vx: 0, vy: 0, vz: 0, waveHeight: 0 };
  return (x, z) => {
    const w = sampleSurface(surface, x, z, time);
    out.height = w.height - rest;
    out.vx = w.velocity.x;
    out.vy = w.velocity.y;
    out.vz = w.velocity.z;
    out.waveHeight = w.waveHeight;
    return out;
  };
}

/** The map's wall points in world space: remade only when the map or the surface's world matrix changes. */
function wallPoints(s: ImpactState, map: WaterDepthMap | null, m: ArrayLike<number>, o: number): void {
  if (!map) {
    s.wallMap = null;
    s.wallPoints.length = 0;
    s.wallByKey.clear();
    return;
  }
  let moved = map !== s.wallMap;
  for (let i = 0; i < 16; i++) {
    if (s.wallMatrix[i] !== m[o + i]) {
      moved = true;
      s.wallMatrix[i] = m[o + i]!;
    }
  }
  if (!moved) return;
  s.wallMap = map;
  // XZ through the matrix's horizontal part; normals through its inverse transpose (the 2×2 cofactor), unit length.
  const a = m[o]!, b = m[o + 8]!, c = m[o + 2]!, d = m[o + 10]!;
  const sign = a * d - b * c < 0 ? -1 : 1;
  s.wallPoints = map.impactPoints.map((site) => {
    let nx = (d * site.nx - c * site.nz) * sign;
    let nz = (-b * site.nx + a * site.nz) * sign;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len;
    nz /= len;
    const wx = a * site.x + b * site.z + m[o + 12]!, wz = c * site.x + d * site.z + m[o + 14]!;
    return { key: site, wx, wz, x: wx + nx * WALL_SAMPLE_OFFSET, z: wz + nz * WALL_SAMPLE_OFFSET, nx, nz };
  });
  s.wallByKey = new Map(s.wallPoints.map((p) => [p.key, p]));
  s.cursor = 0;
}

/** Lays this frame's hull points: `HULL_POINTS` around each hull near `focus`, with the hull's measured velocity. */
function hullPoints(world: World, s: ImpactState, footprints: readonly WaterFootprint[], focus: { x: number; z: number }, time: number): void {
  const points = s.hullPoints;
  let used = 0;
  const lay = (key: object, node: GameObject, spray: number, cx: number, cz: number, hx: number, hz: number, a: number, b: number) => {
    if (!(spray > 0) || Math.hypot(cx - focus.x, cz - focus.z) > IMPACT_RADIUS) return;
    const hull = track(s, key, node, cx, cz, time);
    hull.spray = spray;
    // Across: the heading turned a quarter (its sign doesn't matter: the points go all the way round).
    const sx = hz, sz = -hx;
    for (let i = 0; i < HULL_POINTS; i++) {
      const t = (i / HULL_POINTS) * Math.PI * 2;
      const cos = Math.cos(t), sin = Math.sin(t);
      // The ellipse's outward normal at this point: the gradient of (u/a)² + (v/b)².
      let nu = cos / a, nv = sin / b;
      const len = Math.hypot(nu, nv) || 1;
      nu /= len;
      nv /= len;
      const p = (points[used] ??= { key: null, x: 0, z: 0, nx: 0, nz: 0, vx: 0, vz: 0 });
      p.key = hull.keys[i]!;
      p.x = cx + hx * a * cos + sx * b * sin;
      p.z = cz + hz * a * cos + sz * b * sin;
      p.nx = hx * nu + sx * nv;
      p.nz = hz * nu + sz * nv;
      p.vx = hull.vx;
      p.vz = hull.vz;
      used++;
    }
  };

  for (const wake of world._componentsOfType(WaterWake)) {
    if (!wake.isActiveAndEnabled || !wake.node.transform) continue;
    const disturber = wake.node.getBehavior(WaterDisturber);
    const spray = disturber?.isActiveAndEnabled ? unit(disturber.impactSpray, 0) : 1;
    const m = world.worldMatrix(wake.node.entity), o = wake.node.entity * 16;
    const hl = Math.hypot(m[o + 8]!, m[o + 10]!) || 1;
    const hx = m[o + 8]! / hl, hz = m[o + 10]! / hl;
    const bow = num(wake.bow, 2), stern = num(wake.stern, -2);
    const mid = (bow + stern) / 2;
    lay(wake, wake.node, spray, m[o + 12]! + hx * mid, m[o + 14]! + hz * mid, hx, hz, Math.max(0.1, Math.abs(bow - stern) / 2), Math.max(0.2, num(wake.width, 3) * 0.3));
  }

  for (const disturber of world._componentsOfType(WaterDisturber)) {
    if (!disturber.isActiveAndEnabled || !(unit(disturber.impactSpray, 0) > 0)) continue;
    const node = disturber.node;
    const wake = node.getBehavior(WaterWake);
    if (wake?.isActiveAndEnabled && node.transform) continue; // laid as a wake above
    // Its footprints this frame: none, it isn't in the water.
    let count = 0, area = 0, x = 0, z = 0;
    let only: WaterFootprint | null = null;
    for (const f of footprints) {
      if (f.node !== node) continue;
      const fa = Math.PI * Math.max(0.01, f.halfLength) * Math.max(0.01, f.halfWidth);
      area += fa;
      x += f.x * fa;
      z += f.z * fa;
      only = f;
      count++;
    }
    if (!only) continue;
    if (count === 1) {
      lay(disturber, node, unit(disturber.impactSpray, 0), only.x, only.z, only.hx, only.hz, Math.max(0.1, only.halfLength), Math.max(0.1, only.halfWidth));
      continue;
    }
    // Several (a Buoyancy body's sample discs): one circle around them all.
    x /= area;
    z /= area;
    let r = 0.1;
    for (const f of footprints) if (f.node === node) r = Math.max(r, Math.hypot(f.x - x, f.z - z) + Math.max(f.halfLength, f.halfWidth));
    lay(disturber, node, unit(disturber.impactSpray, 0), x, z, 1, 0, r, r);
  }

  points.length = used;
  for (const [key, hull] of s.hulls) if (hull.seen !== time && Math.abs(time - hull.seen) > 2) s.hulls.delete(key);
}

/** The hull for `key`, its velocity measured from where its centre was last frame. */
function track(s: ImpactState, key: object, node: GameObject, x: number, z: number, time: number): Hull {
  let hull = s.hulls.get(key);
  if (!hull) {
    hull = { node, spray: 1, keys: Array.from({ length: HULL_POINTS }, () => ({})), x, z, time, vx: 0, vz: 0, seen: time };
    for (const k of hull.keys) hullOfKey.set(k, hull);
    s.hulls.set(key, hull);
    return hull;
  }
  const dt = time - hull.time;
  if (dt > 0 && dt < 0.5) {
    hull.vx = (x - hull.x) / dt;
    hull.vz = (z - hull.z) / dt;
  } else if (dt !== 0) {
    hull.vx = hull.vz = 0;
  }
  if (dt !== 0) {
    hull.x = x;
    hull.z = z;
    hull.time = time;
  }
  hull.node = node;
  hull.seen = time;
  return hull;
}
