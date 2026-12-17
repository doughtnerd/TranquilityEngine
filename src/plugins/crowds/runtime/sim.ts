/**
 * The crowd simulation (ADR 0786 §4.3): agents as typed-array rows walking a lane graph, on the game thread, with no
 * allocation per step.
 * - **Population:** a ring around the sources stays at the set density: agents spawn on lanes within `range` of a
 *   source and out of view (rejection-sampled by lane length), and despawn past `range × 1.1`.
 * - **Steering:** each agent follows its lane at a preferred speed and lateral offset; neighbours from the hash grid
 *   (`grid.ts`, rebuilt each step) slow it behind someone ahead and push it sideways to pass; closed crossings stop it;
 *   at a node it turns by a seeded choice (`lanes.ts`).
 * - **Locomotion:** clips by speed, playback rate `speed / clipSpeed` so feet don't slide, crossfades of 0.25 s with
 *   phase kept between moving clips.
 * - **Tiers** by distance to the nearest source with 10 % hysteresis (tier 0, promoted heroes, is T23's).
 * Deterministic from the seed and the step's `dt` (the benchmark's fixed step reproduces it). Doubles never cross a
 * call here (a double argument of a call that isn't inlined is boxed): per-agent work reads and writes the arrays.
 * Internal to the crowds plugin.
 *
 * References: Cournoyer and Fortier, "Massive Crowd on Assassin's Creed Unity: AI Recycling" (GDC 2015; the ring of
 * agents spawned out of view and recycled), read through summaries only.
 */
import { mulberry32Step, mulberry32Value } from "../../../engine/core/random";
import { chooseNextEdge } from "./lanes";
import { CrowdHashGrid } from "./grid";
import { AGENT_STATE, CROWD_DRAW_RANGE, DEFAULT_TIER_DISTANCES, LANE_FLAGS, createCrowdAgents, type CrowdAgents, type LaneGraph } from "./types";

/** What the simulation needs of an archetype (from its crowd-set entry and its baked clips). */
export interface SimArchetype {
  readonly weight: number;
  /** Capsule radius, metres. */
  readonly radius: number;
  /** Per clip of the archetype: in-place root speed (m/s; 0 for idle) and duration (s). */
  readonly clipSpeeds: Float32Array;
  readonly clipDurations: Float32Array;
  /** Material variants to draw from. */
  readonly variants: number;
}

/** The simulation's options. */
export interface CrowdSimOptions {
  readonly capacity: number;
  readonly seed: number;
  /** Multiplies the lanes' `agentsPerMetre` (the `Crowd.density` field times the tier's `crowdDensity`). */
  readonly density: number;
  /** Agents live within this distance of a source (the partition's `activateRange`). */
  readonly range: number;
  /** Spawns a step at most (default 64). */
  readonly maxSpawnsPerStep?: number;
  /** Where tiers 1–4 start (default §4.4's); past `drawRange` an agent isn't drawn. */
  readonly tierDistances?: readonly [number, number, number, number];
  readonly drawRange?: number;
  /** Whether a point is in view (spawns are kept out of it); none: nothing is. */
  readonly inView?: (x: number, y: number, z: number) => boolean;
}

/** An agent past the draw range. */
export const TIER_NOT_DRAWN = 255;

/** The simulation's counters, written in place. */
export interface CrowdSimStats {
  /** Live agents (promoted included). */
  agents: number;
  /** The population the lanes in range ask for. */
  target: number;
  /** Agents by tier 0–4, then not drawn (index 5). */
  readonly byTier: Uint32Array;
  spawned: number;
  despawned: number;
}

const FADE_SECONDS = 0.25;
const LOOKAHEAD = 2.5;
const ACCELERATION = 2;
const SIDESTEP = 0.8;
const IDLE_BELOW = 0.15;

/** One crowd's simulation over a lane graph. */
export class CrowdSim {
  readonly agents: CrowdAgents;
  readonly stats: CrowdSimStats = { agents: 0, target: 0, byTier: new Uint32Array(6), spawned: 0, despawned: 0 };
  /** The agents' hash grid (rebuilt each step; gameplay queries rebuild it after the step, `api.ts`). */
  readonly grid: CrowdHashGrid;
  private readonly rng: Uint32Array;
  private readonly free: Uint16Array;
  private freeCount: number;
  /** Cumulative edge lengths, for spawning by length. */
  private readonly cumulative: Float64Array;
  private readonly archetypeCumulative: Float64Array;
  private readonly preferredOffset: Float32Array;
  /** The closed crossing a waiting agent stands at, to take once it opens. */
  private readonly waitingFor: Int32Array;
  private readonly radius: Float32Array;
  private readonly tiers: readonly [number, number, number, number];
  private readonly drawRange: number;
  private readonly maxSpawns: number;
  private readonly lookupRadius: number;
  // The step's inputs, as fields (no double argument crosses a call).
  private dt = 0;
  private sources: Float64Array = new Float64Array(0);
  private sourceCount = 0;
  private tierDistance = 0;

  constructor(
    readonly lanes: LaneGraph,
    readonly archetypes: readonly SimArchetype[],
    private readonly options: CrowdSimOptions,
  ) {
    if (archetypes.length === 0) throw new Error("crowd simulation: a crowd needs at least one archetype");
    this.agents = createCrowdAgents(options.capacity);
    const maxRadius = Math.max(...archetypes.map((a) => a.radius));
    this.lookupRadius = LOOKAHEAD + 2 * maxRadius;
    this.grid = new CrowdHashGrid(options.capacity, Math.max(1, 2 * maxRadius + LOOKAHEAD));
    this.rng = new Uint32Array([options.seed >>> 0]);
    this.free = new Uint16Array(options.capacity);
    for (let i = 0; i < options.capacity; i++) this.free[i] = options.capacity - 1 - i;
    this.freeCount = options.capacity;
    this.cumulative = new Float64Array(lanes.edgeCount);
    let sum = 0;
    for (let e = 0; e < lanes.edgeCount; e++) this.cumulative[e] = sum += lanes.edgeLength[e]!;
    this.archetypeCumulative = new Float64Array(archetypes.length);
    let w = 0;
    archetypes.forEach((a, i) => (this.archetypeCumulative[i] = w += Math.max(0, a.weight)));
    this.preferredOffset = new Float32Array(options.capacity);
    this.waitingFor = new Int32Array(options.capacity).fill(-1);
    this.radius = new Float32Array(options.capacity);
    this.tiers = options.tierDistances ?? DEFAULT_TIER_DISTANCES;
    this.drawRange = options.drawRange ?? CROWD_DRAW_RANGE;
    this.maxSpawns = options.maxSpawnsPerStep ?? 64;
  }

  /** The id of the agent in `slot` (its generation in the high bits), for gameplay to hold. */
  idOf(slot: number): number {
    return (this.agents.generation[slot]! << 16) | slot;
  }

  /** The slot of a live agent's id, or −1 when it has despawned since. */
  slotOf(id: number): number {
    const slot = id & 0xffff;
    return slot < this.agents.count && this.agents.state[slot] !== AGENT_STATE.FREE && this.agents.generation[slot] === id >>> 16 ? slot : -1;
  }

  /** Opens or closes a crossing edge (a traffic light; `crowd.react`'s stop). */
  setEdgeClosed(edge: number, closed: boolean): void {
    const f = this.lanes.edgeFlags;
    f[edge] = closed ? f[edge]! | LANE_FLAGS.CLOSED : f[edge]! & ~LANE_FLAGS.CLOSED;
  }

  /** One step of `dt` seconds around `sourceCount` sources (x, y, z each in `sources`). */
  step(dt: number, sources: Float64Array, sourceCount: number): void {
    this.dt = dt;
    this.sources = sources;
    this.sourceCount = sourceCount;
    this.despawnAndTier();
    this.populate();
    const a = this.agents;
    this.grid.rebuild(a.count, a.x, a.z, a.state);
    for (let i = 0; i < a.count; i++) {
      const s = a.state[i]!;
      if (s === AGENT_STATE.WALKING || s === AGENT_STATE.WAITING) this.steer(i);
    }
    for (let i = 0; i < a.count; i++) if (a.state[i] === AGENT_STATE.WALKING || a.state[i] === AGENT_STATE.WAITING) this.animate(i);
  }

  // --- population ---------------------------------------------------------------------------------------------------

  /** Frees agents past `range × 1.1` of every source; sets the others' tiers. */
  private despawnAndTier(): void {
    const a = this.agents, by = this.stats.byTier;
    by.fill(0);
    const keep = this.options.range * 1.1;
    let live = 0;
    for (let i = 0; i < a.count; i++) {
      if (a.state[i] === AGENT_STATE.FREE) continue;
      let best = Infinity;
      for (let s = 0; s < this.sourceCount; s++) {
        const dx = a.x[i]! - this.sources[s * 3]!, dy = a.y[i]! - this.sources[s * 3 + 1]!, dz = a.z[i]! - this.sources[s * 3 + 2]!;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) best = d;
      }
      best = Math.sqrt(best);
      if (a.state[i] !== AGENT_STATE.PROMOTED && best > keep) {
        this.release(i);
        continue;
      }
      live++;
      if (a.state[i] === AGENT_STATE.PROMOTED) a.tier[i] = 0;
      else {
        this.tierDistance = best;
        a.tier[i] = this.tierFor(a.tier[i]!);
      }
      by[a.tier[i] === TIER_NOT_DRAWN ? 5 : a.tier[i]!]!++;
    }
    while (a.count > 0 && a.state[a.count - 1] === AGENT_STATE.FREE) a.count--;
    this.stats.agents = live;
  }

  /** The tier at distance `this.tierDistance` for an agent now in `current`, with 10 % hysteresis on each boundary. */
  private tierFor(current: number): number {
    const d = this.tierDistance;
    const raw = d < this.tiers[1] ? 1 : d < this.tiers[2] ? 2 : d < this.tiers[3] ? 3 : d < this.drawRange ? 4 : TIER_NOT_DRAWN;
    if (current === 0 || raw === current) return raw; // 0: promoted or new, no hysteresis
    const rank = raw === TIER_NOT_DRAWN ? 5 : raw, now = current === TIER_NOT_DRAWN ? 5 : current;
    // Moving out: only once 10 % past the boundary it crosses; moving in: only once 10 % inside it.
    return rank > now ? (d > this.boundary(now) * 1.1 ? raw : current) : d < this.boundary(rank) * 0.9 ? raw : current;
  }

  /** The outer boundary of tier rank `r` (1–4): where the next tier starts. */
  private boundary(r: number): number {
    return r === 1 ? this.tiers[1] : r === 2 ? this.tiers[2] : r === 3 ? this.tiers[3] : this.drawRange;
  }

  /** Spawns toward the target population (§4.3): the lanes within range of a source, times density. */
  private populate(): void {
    const g = this.lanes, range = this.options.range;
    let inRange = 0;
    // An edge counts when its midpoint is within range of a source, less half its length (inline: no double returned).
    for (let e = 0; e < g.edgeCount; e++) {
      const na = g.edgeA[e]! * 3, nb = g.edgeB[e]! * 3;
      const mx = (g.nodes[na]! + g.nodes[nb]!) / 2, my = (g.nodes[na + 1]! + g.nodes[nb + 1]!) / 2, mz = (g.nodes[na + 2]! + g.nodes[nb + 2]!) / 2;
      const reach = range + g.edgeLength[e]! / 2;
      for (let s = 0; s < this.sourceCount; s++) {
        const dx = mx - this.sources[s * 3]!, dy = my - this.sources[s * 3 + 1]!, dz = mz - this.sources[s * 3 + 2]!;
        if (dx * dx + dy * dy + dz * dz <= reach * reach) {
          inRange += g.edgeLength[e]!;
          break;
        }
      }
    }
    const target = Math.min(this.agents.capacity, Math.round(inRange * g.agentsPerMetre * this.options.density));
    this.stats.target = target;
    let want = Math.min(this.maxSpawns, target - this.stats.agents);
    for (let tries = want * 8; want > 0 && tries > 0 && this.freeCount > 0; tries--) if (this.trySpawn()) want--;
  }

  private random(): number {
    const s = mulberry32Step(this.rng[0]!);
    this.rng[0] = s;
    return mulberry32Value(s);
  }

  /** One spawn attempt: an edge by length, a point on it in range and out of view. */
  private trySpawn(): boolean {
    const g = this.lanes;
    if (g.edgeCount === 0) return false;
    const e = upperBound(this.cumulative, this.random() * g.totalLength);
    if ((g.edgeFlags[e]! & (LANE_FLAGS.CROSSING | LANE_FLAGS.CLOSED)) === (LANE_FLAGS.CROSSING | LANE_FLAGS.CLOSED)) return false; // not onto a closed crossing
    const along = this.random() * g.edgeLength[e]!;
    const a = this.agents;
    const i = this.free[--this.freeCount]!;
    if (i >= a.count) a.count = i + 1;
    a.edge[i] = e;
    a.along[i] = along;
    a.direction[i] = (g.edgeFlags[e]! & LANE_FLAGS.ONE_WAY) !== 0 || this.random() < 0.5 ? 1 : -1;
    const arch = upperBound(this.archetypeCumulative, this.random() * this.archetypeCumulative[this.archetypeCumulative.length - 1]!);
    const at = this.archetypes[arch]!;
    const r = at.radius;
    this.radius[i] = r;
    const halfWidth = Math.max(0, g.edgeWidth[e]! / 2 - r);
    this.preferredOffset[i] = (this.random() * 2 - 1) * halfWidth;
    a.offset[i] = this.preferredOffset[i]!;
    this.place(i);
    // In range of a source, and out of view.
    let nearest = Infinity;
    for (let s = 0; s < this.sourceCount; s++) {
      const dx = a.x[i]! - this.sources[s * 3]!, dy = a.y[i]! - this.sources[s * 3 + 1]!, dz = a.z[i]! - this.sources[s * 3 + 2]!;
      nearest = Math.min(nearest, dx * dx + dy * dy + dz * dz);
    }
    const near = nearest <= this.options.range * this.options.range;
    if (!near || (this.options.inView && this.options.inView(a.x[i]!, a.y[i]!, a.z[i]!))) {
      this.freeCount++;
      if (i === a.count - 1) a.count--;
      return false;
    }
    a.state[i] = AGENT_STATE.WALKING;
    a.archetype[i] = arch;
    a.variant[i] = Math.floor(this.random() * Math.max(1, at.variants));
    a.preferredSpeed[i] = walkSpeed(at) * (0.85 + 0.3 * this.random());
    a.speed[i] = a.preferredSpeed[i]!;
    a.clipA[i] = clipFor(at, a.speed[i]!);
    a.clipB[i] = a.clipA[i]!;
    a.phaseA[i] = this.random();
    a.phaseB[i] = a.phaseA[i]!;
    a.blend[i] = 0;
    this.tierDistance = Math.sqrt(nearest);
    a.tier[i] = this.tierFor(0); // a new agent takes its tier outright (no hysteresis from a tier it never had)
    this.stats.byTier[a.tier[i] === TIER_NOT_DRAWN ? 5 : a.tier[i]!]!++;
    this.stats.agents++;
    this.stats.spawned++;
    return true;
  }

  private release(i: number): void {
    const a = this.agents;
    a.state[i] = AGENT_STATE.FREE;
    this.waitingFor[i] = -1;
    a.generation[i] = (a.generation[i]! + 1) & 0xffff;
    this.free[this.freeCount++] = i;
    this.stats.despawned++;
  }

  // --- steering -----------------------------------------------------------------------------------------------------

  /** Agent `i`'s position and heading from its lane, along and offset. */
  private place(i: number): void {
    const g = this.lanes, a = this.agents, e = a.edge[i]!;
    const na = g.edgeA[e]! * 3, nb = g.edgeB[e]! * 3, len = g.edgeLength[e]!;
    const dx = (g.nodes[nb]! - g.nodes[na]!) / len, dy = (g.nodes[nb + 1]! - g.nodes[na + 1]!) / len, dz = (g.nodes[nb + 2]! - g.nodes[na + 2]!) / len;
    const dir = a.direction[i]!;
    const wx = dx * dir, wz = dz * dir;
    const h = Math.sqrt(wx * wx + wz * wz) || 1; // not Math.hypot: its variadic builtin allocates
    const along = a.along[i]!, off = a.offset[i]!;
    a.x[i] = g.nodes[na]! + dx * along + (wz / h) * off;
    a.y[i] = g.nodes[na + 1]! + dy * along;
    a.z[i] = g.nodes[na + 2]! + dz * along - (wx / h) * off;
    a.heading[i] = Math.atan2(wx, wz);
  }

  private steer(i: number): void {
    const a = this.agents, g = this.lanes, dt = this.dt;
    const e = a.edge[i]!;
    const hx = Math.sin(a.heading[i]!), hz = Math.cos(a.heading[i]!);
    const rx = hz, rz = -hx;
    const ri = this.radius[i]!;
    // Nearest agent ahead within the lookahead, on this agent's line; and a push from anyone overlapping.
    let ahead = Infinity, push = 0;
    const px = a.x[i]!, pz = a.z[i]!, reach = this.lookupRadius, size = this.grid.cellSize;
    const c0 = Math.floor((px - reach) / size), c1 = Math.floor((px + reach) / size), d0 = Math.floor((pz - reach) / size), d1 = Math.floor((pz + reach) / size);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = d0; cz <= d1; cz++) {
        const b = this.grid.bucketOfCell(cx, cz);
        for (let k = this.grid.bucketStart[b]!; k < this.grid.bucketStart[b + 1]!; k++) {
          const j = this.grid.sorted[k]!;
          if (j === i || Math.floor(a.x[j]! / size) !== cx || Math.floor(a.z[j]! / size) !== cz) continue;
          const qx = a.x[j]! - px, qz = a.z[j]! - pz;
          const fwd = qx * hx + qz * hz, side = qx * rx + qz * rz;
          const clear = ri + this.radius[j]!;
          if (fwd > 0 && fwd < LOOKAHEAD && Math.abs(side) < clear + 0.2 && fwd < ahead) {
            ahead = fwd;
            push += side >= 0 ? -1 : 1; // step to the side the other isn't on
          } else if (fwd * fwd + side * side < clear * clear) push += side >= 0 ? -0.5 : 0.5;
        }
      }
    }
    // Speed: slow behind someone ahead; wait at a closed crossing.
    let desired = a.preferredSpeed[i]!;
    if (ahead < Infinity) desired = Math.min(desired, desired * Math.max(0, Math.min(1, (ahead - 2 * ri) / 1.0)));
    if (a.state[i] === AGENT_STATE.WAITING) desired = 0;
    const sp = a.speed[i]!;
    a.speed[i] = sp < desired ? Math.min(desired, sp + ACCELERATION * dt) : Math.max(desired, sp - 2 * ACCELERATION * dt);
    // Offset: sidestep while blocked, else drift back to the preferred offset.
    const halfWidth = Math.max(0, g.edgeWidth[e]! / 2 - ri);
    let off = a.offset[i]!;
    if (push !== 0) off += Math.sign(push) * SIDESTEP * dt;
    else off += Math.sign(this.preferredOffset[i]! - off) * Math.min(Math.abs(this.preferredOffset[i]! - off), 0.3 * dt);
    a.offset[i] = Math.max(-halfWidth, Math.min(halfWidth, off));
    // Advance; at the edge's end, take the next edge (or wait at a closed crossing until it opens).
    let along = a.along[i]! + a.speed[i]! * dt * a.direction[i]!;
    const len = g.edgeLength[e]!;
    const waitingFor = this.waitingFor[i]!;
    const atEnd = along > len || along < 0 || (waitingFor >= 0 && (g.edgeFlags[waitingFor]! & LANE_FLAGS.CLOSED) === 0);
    if (atEnd) {
      const node = a.direction[i]! > 0 ? g.edgeB[e]! : g.edgeA[e]!;
      const over = along > len ? along - len : along < 0 ? -along : 0;
      const next = waitingFor >= 0 ? waitingFor : chooseNextEdge(g, node, e, this.rng);
      if (next < 0) {
        along = along > len ? len : 0; // a dead end: turn back
        a.direction[i] = a.direction[i]! > 0 ? -1 : 1;
      } else if ((g.edgeFlags[next]! & LANE_FLAGS.CROSSING) !== 0 && (g.edgeFlags[next]! & LANE_FLAGS.CLOSED) !== 0 && next !== e) {
        along = a.direction[i]! > 0 ? len : 0; // a closed crossing: wait at its kerb
        a.state[i] = AGENT_STATE.WAITING;
        a.speed[i] = 0;
        this.waitingFor[i] = next;
      } else {
        a.state[i] = AGENT_STATE.WALKING;
        this.waitingFor[i] = -1;
        a.edge[i] = next;
        const nl = g.edgeLength[next]!;
        const forward = g.edgeA[next] === node;
        a.direction[i] = forward ? 1 : -1;
        along = forward ? Math.min(over, nl) : Math.max(0, nl - over);
        const nh = Math.max(0, g.edgeWidth[next]! / 2 - ri);
        this.preferredOffset[i] = Math.max(-nh, Math.min(nh, this.preferredOffset[i]!));
      }
    }
    a.along[i] = along;
    this.place(i);
  }

  // --- locomotion ---------------------------------------------------------------------------------------------------

  /** Clips by speed, rates that keep feet planted, and crossfades (§4.3 "Animation state per agent"). */
  private animate(i: number): void {
    const a = this.agents, at = this.archetypes[a.archetype[i]!]!, dt = this.dt, sp = a.speed[i]!;
    const target = clipFor(at, sp);
    if (a.blend[i] === 0 && target !== a.clipA[i]) {
      a.clipB[i] = target;
      // Between moving clips the phase carries over (footfalls line up); into or out of idle it doesn't matter.
      a.phaseB[i] = at.clipSpeeds[target]! > 0 && at.clipSpeeds[a.clipA[i]!]! > 0 ? a.phaseA[i]! : 0;
      a.blend[i] = 1e-6;
    }
    a.phaseA[i] = advance(a.phaseA[i]!, dt, sp, at.clipSpeeds[a.clipA[i]!]!, at.clipDurations[a.clipA[i]!]!);
    if (a.blend[i]! > 0) {
      a.phaseB[i] = advance(a.phaseB[i]!, dt, sp, at.clipSpeeds[a.clipB[i]!]!, at.clipDurations[a.clipB[i]!]!);
      const b = a.blend[i]! + dt / FADE_SECONDS;
      if (b >= 1) {
        a.clipA[i] = a.clipB[i]!;
        a.phaseA[i] = a.phaseB[i]!;
        a.blend[i] = 0;
      } else a.blend[i] = b;
    }
  }
}

/** The phase after `dt` at walking speed `speed` for a clip of root speed `clipSpeed` and `duration`: rate `speed / clipSpeed` (1 for idle). */
function advance(phase: number, dt: number, speed: number, clipSpeed: number, duration: number): number {
  const rate = clipSpeed > 0 ? speed / clipSpeed : 1;
  const p = phase + (dt * rate) / Math.max(1e-3, duration);
  return p - Math.floor(p);
}

/** The clip for `speed`: idle below 0.15 m/s (the slowest clip if none is idle), else the moving clip nearest in speed. */
function clipFor(at: SimArchetype, speed: number): number {
  let best = 0, bestGap = Infinity, idle = -1, slowest = 0;
  for (let c = 0; c < at.clipSpeeds.length; c++) {
    const s = at.clipSpeeds[c]!;
    if (s === 0 && idle < 0) idle = c;
    if (s < at.clipSpeeds[slowest]!) slowest = c;
    if (s > 0 && Math.abs(s - speed) < bestGap) {
      bestGap = Math.abs(s - speed);
      best = c;
    }
  }
  if (speed < IDLE_BELOW) return idle >= 0 ? idle : slowest;
  return bestGap === Infinity ? slowest : best;
}

/** An archetype's walking speed: the slowest moving clip's (1.3 m/s with none). */
function walkSpeed(at: SimArchetype): number {
  let s = Infinity;
  for (let c = 0; c < at.clipSpeeds.length; c++) if (at.clipSpeeds[c]! > 0 && at.clipSpeeds[c]! < s) s = at.clipSpeeds[c]!;
  return s === Infinity ? 1.3 : s;
}

/** The first index whose cumulative value exceeds `v` (clamped to the last). */
function upperBound(cumulative: Float64Array, v: number): number {
  let lo = 0, hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid]! > v) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
