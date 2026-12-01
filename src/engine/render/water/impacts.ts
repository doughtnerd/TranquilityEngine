/**
 * The impact detector (ADR 0657 §3): finds where waves hit walls and hulls hard enough to throw spray. Pure: the
 * caller gives it the points to watch (a depth map's `impactPoints` near the camera, points around each hull's
 * waterline) and a sampler of the shoaled waves (`sampleSurface`'s height, velocity and wave height), and plays the
 * returned impacts as particle bursts and script events.
 *
 * An impact is the water's velocity relative to the obstacle, into it — `(v − v_obstacle) · −n`, with `n` the
 * obstacle's normal pointing out into the water — while a crest is rising past the point (the water moving up and
 * above rest level), when that speed is over `IMPACT_MIN_SPEED`. Each point (by its `key`) then waits
 * `IMPACT_COOLDOWN` seconds before it can fire again.
 */

/** Slowest water speed into an obstacle (units per second) that throws spray. */
export const IMPACT_MIN_SPEED = 1;
/** Seconds a point waits after an impact before it can fire again. */
export const IMPACT_COOLDOWN = 0.6;
/** A key not watched for this many seconds is forgotten. */
export const IMPACT_FORGET_AFTER = 5;
/** The impact speed (units per second) that, with waves of `IMPACT_REFERENCE_HEIGHT`, makes an impact of size 1. */
export const IMPACT_REFERENCE_SPEED = 2;
/** The wave height (crest to trough, units) that, at `IMPACT_REFERENCE_SPEED`, makes an impact of size 1. */
export const IMPACT_REFERENCE_HEIGHT = 2;

/** A point to watch: on an obstacle's water line, with its normal pointing out into the water. */
export interface WaterImpactPoint {
  /** Identifies the point across frames, for its cooldown (any value; compared with ===). */
  key: unknown;
  x: number;
  z: number;
  nx: number;
  nz: number;
  /** The obstacle's own velocity there (a hull's); 0 for walls. */
  vx?: number;
  vz?: number;
}

/** The water at a point, as the detector needs it. */
export interface WaterImpactSample {
  /** Height above rest level. */
  height: number;
  /** The water's velocity. */
  vx: number;
  vy: number;
  vz: number;
  /** Crest-to-trough height the waves reach there. */
  waveHeight: number;
}

/** One impact: where, how hard and how big a burst it throws. Read it before the next `check`. */
export interface WaterImpact {
  key: unknown;
  x: number;
  z: number;
  nx: number;
  nz: number;
  /** The water's height above rest level there. */
  height: number;
  /** The water's speed into the obstacle, units per second (over `IMPACT_MIN_SPEED`). */
  strength: number;
  /** Crest-to-trough height of the waves there. */
  waveHeight: number;
  /**
   * The burst's scale: `(strength / IMPACT_REFERENCE_SPEED)² × waveHeight / IMPACT_REFERENCE_HEIGHT`, so 1 is a
   * 2 m/s impact of 2 m waves (a rough sea against a wall); calmer seas give under 1, storms more.
   */
  size: number;
}

interface PointState {
  fired: number;
  seen: number;
}

/** Watches points on walls and hulls and reports where waves hit them (see the module comment). */
export class WaterImpactDetector {
  private readonly state = new Map<unknown, PointState>();
  private readonly out: WaterImpact[] = [];
  private readonly pool: WaterImpact[] = [];
  private lastSweep = -Infinity;

  /**
   * The impacts at `points` at water time `time` (seconds). The returned array and its objects are reused by the next
   * call. A point fires at most once per `IMPACT_COOLDOWN`; if `time` goes backwards (a restart), cooldowns reset.
   */
  check(points: readonly WaterImpactPoint[], sample: (x: number, z: number) => WaterImpactSample, time: number): readonly WaterImpact[] {
    const out = this.out;
    out.length = 0;
    for (const p of points) {
      let st = this.state.get(p.key);
      if (!st) {
        st = { fired: -Infinity, seen: time };
        this.state.set(p.key, st);
      }
      st.seen = time;
      if (time >= st.fired && time - st.fired < IMPACT_COOLDOWN) continue;
      const w = sample(p.x, p.z);
      if (!(w.vy > 0 && w.height > 0)) continue;
      const strength = -((w.vx - (p.vx ?? 0)) * p.nx + (w.vz - (p.vz ?? 0)) * p.nz);
      if (!(strength > IMPACT_MIN_SPEED)) continue;
      st.fired = time;
      const impact = (this.pool[out.length] ??= { key: null, x: 0, z: 0, nx: 0, nz: 0, height: 0, strength: 0, waveHeight: 0, size: 0 });
      impact.key = p.key;
      impact.x = p.x;
      impact.z = p.z;
      impact.nx = p.nx;
      impact.nz = p.nz;
      impact.height = w.height;
      impact.strength = strength;
      impact.waveHeight = w.waveHeight;
      const r = strength / IMPACT_REFERENCE_SPEED;
      impact.size = (r * r * Math.max(w.waveHeight, 0)) / IMPACT_REFERENCE_HEIGHT;
      out.push(impact);
    }
    if (Math.abs(time - this.lastSweep) >= 1) {
      this.lastSweep = time;
      for (const [key, st] of this.state) if (Math.abs(time - st.seen) > IMPACT_FORGET_AFTER) this.state.delete(key);
    }
    return out;
  }
}
