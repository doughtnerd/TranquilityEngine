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
import { WaterImpactDetector, type WaterImpact, type WaterImpactPoint, type WaterImpactSample } from "./impacts";
import { WaterDisturber } from "./WaterDisturber";
import { firstSurface, flatSample, sampleSurfaceInto, waterTime, type SurfaceQuery, type WaterSurface } from "./WaterSurface";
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

/**
 * The frame's lists are written by index and counted, never emptied: emptying a kept array (`length = 0`) gives V8's
 * storage for it back, and the next frame's first item grows a new one. A list handed out is cut to its count, or is
 * `NONE` when empty.
 */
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
  hullCount: number;
  hulls: Map<object, Hull>;
  /** This frame's impacts (`frontCount` of them) and the objects they are kept in; the previous frame's (taken) in `back`. */
  front: WaterImpactHit[];
  frontCount: number;
  back: WaterImpactHit[];
  frontPool: WaterImpactHit[];
  backPool: WaterImpactHit[];
}

/** The hull each hull point's key belongs to. */
const hullOfKey = new WeakMap<object, Hull>();

const states = new WeakMap<World, ImpactState>();

/** What `takeWaterImpacts` returns with none. */
const NONE: readonly WaterImpactHit[] = Object.freeze([]);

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
      hullCount: 0,
      hulls: new Map(),
      front: [],
      frontCount: 0,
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
/** A horizontal distance. Not `Math.hypot`: V8 doesn't inline it, so each call boxes its numbers. */
const distance = (dx: number, dz: number): number => Math.sqrt(dx * dx + dz * dz);

/**
 * The numbers the frame's detection hands between its functions (V8 boxes a number handed across a call it doesn't
 * inline): the surface's rest height, the water time, the focus, and a hull's centre, heading, half-axes and spray as
 * `lay` takes them.
 */
const NUM = new Float64Array(11);
const REST = 0, TIME = 1, FOCUS_X = 2, FOCUS_Z = 3, CX = 4, CZ = 5, HX = 6, HZ = 7, HALF_A = 8, HALF_B = 9, SPRAY = 10;

/** The surface the detector samples this frame, and the query and samples it reuses. */
const SAMPLING: { surface: WaterSurface | null } = { surface: null };
const QUERY: SurfaceQuery = { x: 0.5, z: 0.5, time: 0.5 };
const WATER = flatSample();
const IMPACT_SAMPLE: WaterImpactSample = { height: 0.5, vx: 0.5, vy: 0.5, vz: 0.5, waveHeight: 0.5 };

/** The detector's sampler: the frame's surface at the water time, heights above its rest level, in one reused sample. */
function sampleForImpacts(p: WaterImpactPoint): WaterImpactSample {
  QUERY.x = p.x;
  QUERY.z = p.z;
  const w = sampleSurfaceInto(SAMPLING.surface!, QUERY, WATER);
  IMPACT_SAMPLE.height = w.height - NUM[REST]!;
  IMPACT_SAMPLE.vx = w.vx;
  IMPACT_SAMPLE.vy = w.vy;
  IMPACT_SAMPLE.vz = w.vz;
  IMPACT_SAMPLE.waveHeight = w.waveHeight;
  return IMPACT_SAMPLE;
}

/**
 * Finds the frame's impacts on walls and hulls (see the module comment), replacing the frame before's. `footprints`
 * are the frame's water footprints (a `WaterDisturber`'s hull shape). Call it once a frame, only with `limits` (not
 * with interaction "off").
 */
export function detectWaterImpacts(world: World, limits: WaterQualityLimits, focus: { x: number; z: number }, footprints: readonly WaterFootprint[]): void {
  const s = state(world);
  s.frontCount = 0;
  const surface = firstSurface(world);
  if (!surface) return;
  const time = waterTime(world);
  const e = surface.node.entity;
  const m = surface.node.transform ? world.worldMatrix(e) : IDENTITY;
  const o = surface.node.transform ? e * 16 : 0;
  NUM[REST] = m[o + 13]!;
  NUM[TIME] = time;
  NUM[FOCUS_X] = focus.x;
  NUM[FOCUS_Z] = focus.z;
  SAMPLING.surface = surface;
  QUERY.time = time;

  // Walls: the map's points near the focus, a few a frame, round-robin.
  const map = surfaceDepthMap(surface);
  wallPoints(s, map, m, o);
  const near = s.near;
  let nearCount = 0;
  const all = s.wallPoints;
  for (let i = 0; i < all.length; i++) {
    const p = all[i]!;
    if (distance(p.wx - NUM[FOCUS_X]!, p.wz - NUM[FOCUS_Z]!) <= IMPACT_RADIUS) near[nearCount++] = p;
  }
  const checked = s.checked;
  const n = Math.min(nearCount, Math.max(0, Math.floor(limits.wallImpactPoints)));
  if (n > 0) {
    if (s.cursor >= nearCount) s.cursor = 0;
    for (let i = 0; i < n; i++) checked[i] = near[(s.cursor + i) % nearCount]!;
    s.cursor = (s.cursor + n) % nearCount;
  }
  const walls = s.wallDetector.check(checked, sampleForImpacts, time, n);
  for (let i = 0; i < walls.length; i++) {
    const impact = walls[i]!;
    const p = s.wallByKey.get(impact.key);
    if (!p) continue;
    const hit = add(s, "wall", surface.node, surface, impact);
    if (hit) {
      hit.x = p.wx;
      hit.z = p.wz;
    }
  }

  // Hulls: every wake, and every disturber with spray, near the focus.
  hullPoints(world, s, footprints);
  const hulls = s.hullDetector.check(s.hullPoints, sampleForImpacts, time, s.hullCount);
  for (let i = 0; i < hulls.length; i++) {
    const impact = hulls[i]!;
    const hull = hullOfKey.get(impact.key as object);
    if (!hull) continue;
    const hit = add(s, "hull", hull.node, surface, impact);
    if (hit) hit.size *= hull.spray;
  }
  SAMPLING.surface = null;
}

/**
 * The frame's impacts, once: a second call before the next frame's detection returns none. The array and its objects
 * are reused: they stay valid until the next `takeWaterImpacts` call on this World. Empty on a World that draws no water.
 */
export function takeWaterImpacts(world: World): readonly WaterImpactHit[] {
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

/** Clears the frame's impacts (interaction turned off). */
export function clearWaterImpacts(world: World): void {
  const s = states.get(world);
  if (s) s.frontCount = 0;
}

/**
 * The frame's next hit from the detector's `impact`: on the water at the surface's rest height plus the impact's, or
 * null for one too small to throw spray. The caller moves (a wall's) or scales (a hull's spray) it; a hull's scaled
 * size can't fall to 0 (its spray is above 0).
 */
function add(s: ImpactState, kind: "wall" | "hull", node: GameObject, surface: WaterSurface, impact: WaterImpact): WaterImpactHit | null {
  if (!(impact.size > 0)) return null;
  const hit = (s.frontPool[s.frontCount] ??= { kind, node, surface, x: 0.5, y: 0.5, z: 0.5, nx: 0.5, nz: 0.5, strength: 0.5, waveHeight: 0.5, size: 0.5 });
  hit.kind = kind;
  hit.node = node;
  hit.surface = surface;
  hit.x = impact.x;
  hit.y = NUM[REST]! + impact.height;
  hit.z = impact.z;
  hit.nx = impact.nx;
  hit.nz = impact.nz;
  hit.strength = impact.strength;
  hit.waveHeight = impact.waveHeight;
  hit.size = impact.size;
  s.front[s.frontCount++] = hit;
  return hit;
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

/** Lays this frame's hull points: `HULL_POINTS` around each hull near the focus, with the hull's measured velocity. */
function hullPoints(world: World, s: ImpactState, footprints: readonly WaterFootprint[]): void {
  s.hullCount = 0;
  const wakes = world._componentsOfType(WaterWake);
  for (let w = 0; w < wakes.length; w++) {
    const wake = wakes[w]!;
    if (!wake.isActiveAndEnabled || !wake.node.transform) continue;
    const disturber = wake.node.getBehavior(WaterDisturber);
    NUM[SPRAY] = disturber?.isActiveAndEnabled ? unit(disturber.impactSpray, 0) : 1;
    const m = world.worldMatrix(wake.node.entity), o = wake.node.entity * 16;
    const hl = Math.sqrt(m[o + 8]! * m[o + 8]! + m[o + 10]! * m[o + 10]!) || 1;
    const hx = m[o + 8]! / hl, hz = m[o + 10]! / hl;
    const bow = num(wake.bow, 2), stern = num(wake.stern, -2);
    const mid = (bow + stern) / 2;
    NUM[CX] = m[o + 12]! + hx * mid;
    NUM[CZ] = m[o + 14]! + hz * mid;
    NUM[HX] = hx;
    NUM[HZ] = hz;
    NUM[HALF_A] = Math.max(0.1, Math.abs(bow - stern) / 2);
    NUM[HALF_B] = Math.max(0.2, num(wake.width, 3) * 0.3);
    lay(s, wake, wake.node);
  }

  const disturbers = world._componentsOfType(WaterDisturber);
  for (let d = 0; d < disturbers.length; d++) {
    const disturber = disturbers[d]!;
    if (!disturber.isActiveAndEnabled || !(unit(disturber.impactSpray, 0) > 0)) continue;
    const node = disturber.node;
    const wake = node.getBehavior(WaterWake);
    if (wake?.isActiveAndEnabled && node.transform) continue; // laid as a wake above
    // Its footprints this frame: none, it isn't in the water.
    let count = 0, area = 0, x = 0, z = 0;
    let only: WaterFootprint | null = null;
    for (let i = 0; i < footprints.length; i++) {
      const f = footprints[i]!;
      if (f.node !== node) continue;
      const fa = Math.PI * Math.max(0.01, f.halfLength) * Math.max(0.01, f.halfWidth);
      area += fa;
      x += f.x * fa;
      z += f.z * fa;
      only = f;
      count++;
    }
    if (!only) continue;
    NUM[SPRAY] = unit(disturber.impactSpray, 0);
    if (count === 1) {
      NUM[CX] = only.x;
      NUM[CZ] = only.z;
      NUM[HX] = only.hx;
      NUM[HZ] = only.hz;
      NUM[HALF_A] = Math.max(0.1, only.halfLength);
      NUM[HALF_B] = Math.max(0.1, only.halfWidth);
      lay(s, disturber, node);
      continue;
    }
    // Several (a Buoyancy body's sample discs): one circle around them all.
    x /= area;
    z /= area;
    let r = 0.1;
    for (let i = 0; i < footprints.length; i++) {
      const f = footprints[i]!;
      if (f.node === node) r = Math.max(r, distance(f.x - x, f.z - z) + Math.max(f.halfLength, f.halfWidth));
    }
    NUM[CX] = x;
    NUM[CZ] = z;
    NUM[HX] = 1;
    NUM[HZ] = 0;
    NUM[HALF_A] = r;
    NUM[HALF_B] = r;
    lay(s, disturber, node);
  }

  s.hulls.forEach(forgetHull, s.hulls);
}

/** Drops a hull not laid for two seconds of water time (a `forEach` callback over the hulls: no closure). */
function forgetHull(this: Map<object, Hull>, hull: Hull, key: object): void {
  const time = NUM[TIME]!;
  if (hull.seen !== time && Math.abs(time - hull.seen) > 2) this.delete(key);
}

/**
 * `HULL_POINTS` points around the waterline ellipse of the hull in `NUM` (centre, heading, half-axes along and across
 * it, spray), unless its spray is 0 or it is further than `IMPACT_RADIUS` from the focus.
 */
function lay(s: ImpactState, key: object, node: GameObject): void {
  const spray = NUM[SPRAY]!, cx = NUM[CX]!, cz = NUM[CZ]!;
  if (!(spray > 0) || distance(cx - NUM[FOCUS_X]!, cz - NUM[FOCUS_Z]!) > IMPACT_RADIUS) return;
  const hull = track(s, key, node);
  hull.spray = spray;
  const hx = NUM[HX]!, hz = NUM[HZ]!, a = NUM[HALF_A]!, b = NUM[HALF_B]!;
  // Across: the heading turned a quarter (its sign doesn't matter: the points go all the way round).
  const sx = hz, sz = -hx;
  const points = s.hullPoints;
  for (let i = 0; i < HULL_POINTS; i++) {
    const t = (i / HULL_POINTS) * Math.PI * 2;
    const cos = Math.cos(t), sin = Math.sin(t);
    // The ellipse's outward normal at this point: the gradient of (u/a)² + (v/b)².
    let nu = cos / a, nv = sin / b;
    const len = Math.sqrt(nu * nu + nv * nv) || 1;
    nu /= len;
    nv /= len;
    const p = (points[s.hullCount] ??= { key: null, x: 0.5, z: 0.5, nx: 0.5, nz: 0.5, vx: 0.5, vz: 0.5 });
    p.key = hull.keys[i]!;
    p.x = cx + hx * a * cos + sx * b * sin;
    p.z = cz + hz * a * cos + sz * b * sin;
    p.nx = hx * nu + sx * nv;
    p.nz = hz * nu + sz * nv;
    p.vx = hull.vx;
    p.vz = hull.vz;
    s.hullCount++;
  }
}

/** The hull for `key`, its velocity measured from where its centre (`NUM`'s) was last frame. */
function track(s: ImpactState, key: object, node: GameObject): Hull {
  const x = NUM[CX]!, z = NUM[CZ]!, time = NUM[TIME]!;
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
