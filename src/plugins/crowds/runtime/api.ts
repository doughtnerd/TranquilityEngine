/**
 * A crowd as gameplay sees it (ADR 0786 §4.7, T23): the simulation (`sim.ts`), its hero pool (`heroes.ts`) and the
 * synchronous queries gameplay asks of agents (a car's sensor, a bullet, the player's shoulder). Everything here is
 * what the `Crowd` component exposes (`crowd.overlap`, `crowd.raycast`, `crowd.promote`, …); the component holds one
 * `CrowdApi` and steps it once a frame with its World's sources.
 * - **Queries** run against agent capsules (radius from the archetype, `agentHeight` tall, standing on the agent's y)
 *   through the hash grid, rebuilt at the end of each step so it holds this frame's positions (a rebuild inside a
 *   query, done lazily, made the optimised query allocate). No allocation: the caller passes the output array or record.
 * - **Agent ids** carry their slot's generation (`sim.ts`): an id held across a despawn and respawn of its slot is
 *   refused, not misread.
 * - **Reactions** (`react`): agents within a radius stop or flee (walk away from the point at their fastest clip's
 *   speed) for a few seconds, then walk on at their own speed (the crowd-set behaviour table is a later field).
 * Internal to the crowds plugin.
 */
import { HeroPool, DEFAULT_PROMOTE_DISTANCE, type HeroPort, type HeroStats } from "./heroes";
import { CrowdSim, type CrowdSimOptions, type SimArchetype } from "./sim";
import { AGENT_STATE, type LaneGraph } from "./types";

/** A point or direction. */
export interface CrowdVector {
  x: number;
  y: number;
  z: number;
}

/** What `raycast` writes. */
export interface CrowdRaycastHit {
  /** The agent's id. */
  agent: number;
  /** Metres along the ray. */
  distance: number;
  readonly point: CrowdVector;
}

/** How agents react (§4.7 `crowd.react`). */
export type CrowdReaction = "flee" | "stop";

/** A crowd's counters (`crowd.stats`), written in place each step. */
export interface CrowdStats {
  /** Live agents, promoted included. */
  agents: number;
  /** The population the lanes in range ask for. */
  target: number;
  /** Agents by tier 0–4, then past the draw range (index 5). */
  readonly byTier: Uint32Array;
  /** Simulation time of the last step, milliseconds. */
  simMs: number;
  readonly heroes: Readonly<HeroStats>;
}

/** A crowd's options: the simulation's, and its heroes. */
export interface CrowdApiOptions extends CrowdSimOptions {
  /** Pooled heroes (the tier field `crowdHeroes`); 0 or no port: no promotion. */
  readonly heroes?: number;
  readonly heroPort?: HeroPort | null;
  /** Promote within this distance of a source (default the tier table's 6 m). */
  readonly promoteDistance?: number;
  /** Agents' capsule height, metres (default 1.8). */
  readonly agentHeight?: number;
  /** The clock the simulation time is measured with (default `performance.now`). */
  readonly now?: () => number;
}

const REACT_SECONDS = 4;

/** One crowd. */
export class CrowdApi {
  readonly sim: CrowdSim;
  readonly heroes: HeroPool | null;
  readonly stats: CrowdStats;
  /**
   * Whether steps are timed into `stats.simMs` (the clock returns a fresh double, which allocates): on while a Profiler
   * reads the crowd; off, `simMs` keeps its last value.
   */
  timed = false;
  private readonly height: number;
  private readonly maxRadius: number;
  private readonly radiusOf: Float32Array;
  private readonly scratch: Uint32Array;
  private readonly now: () => number;
  /** Reactions: seconds left per agent (0: none), and the preferred speed to restore. */
  private readonly reactLeft: Float32Array;
  private readonly calmSpeed: Float32Array;
  private readonly fastest: Float32Array;
  // A raycast's ray and best hit, as fields (doubles don't cross calls).
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private dx = 0;
  private dy = 0;
  private dz = 0;
  private bestT = Infinity;
  private bestSlot = -1;
  private capY = 0;
  private capR = 0;
  private readonly defaultHit: CrowdRaycastHit = { agent: -1, distance: 0, point: { x: 0, y: 0, z: 0 } };

  constructor(lanes: LaneGraph, readonly archetypes: readonly SimArchetype[], options: CrowdApiOptions) {
    this.sim = new CrowdSim(lanes, archetypes, options);
    const heroes = options.heroes ?? 0;
    this.heroes = heroes > 0 && options.heroPort ? new HeroPool(this.sim.agents, lanes, heroes, options.heroPort, options.promoteDistance ?? DEFAULT_PROMOTE_DISTANCE) : null;
    this.height = options.agentHeight ?? 1.8;
    this.radiusOf = Float32Array.from(archetypes.map((a) => a.radius));
    this.maxRadius = Math.max(...archetypes.map((a) => a.radius));
    this.fastest = Float32Array.from(archetypes.map((a) => Math.max(0, ...a.clipSpeeds)));
    this.scratch = new Uint32Array(Math.max(1, options.capacity));
    this.reactLeft = new Float32Array(options.capacity);
    this.calmSpeed = new Float32Array(options.capacity);
    this.now = options.now ?? (() => performance.now());
    this.stats = { agents: 0, target: 0, byTier: this.sim.stats.byTier, simMs: 0, heroes: this.heroes?.stats ?? { inUse: 0, promotions: 0, demotions: 0, refusals: 0 } };
  }

  /** One frame: reactions run down, the simulation steps, heroes are promoted and demoted. */
  step(dt: number, sources: Float64Array, sourceCount: number): void {
    const start = this.timed ? this.now() : 0;
    this.calmDown(dt);
    this.sim.step(dt, sources, sourceCount);
    this.heroes?.update(sources, sourceCount);
    const a = this.sim.agents;
    this.sim.grid.rebuild(a.count, a.x, a.z, a.state);
    this.stats.agents = this.sim.stats.agents;
    this.stats.target = this.sim.stats.target;
    if (this.timed) this.stats.simMs = this.now() - start;
  }

  /** Live agents, promoted included. */
  get count(): number {
    return this.sim.stats.agents;
  }

  /** Agent `id`'s position into `out`; false when it has despawned. */
  agentPosition(id: number, out: CrowdVector): boolean {
    const slot = this.sim.slotOf(id);
    if (slot < 0) return false;
    const a = this.sim.agents;
    out.x = a.x[slot]!;
    out.y = a.y[slot]!;
    out.z = a.z[slot]!;
    return true;
  }

  /** Promotes agent `id` into a hero until `demote` (gameplay touched it). False with no free hero or no pool. */
  promote(id: number): boolean {
    const slot = this.sim.slotOf(id);
    return slot >= 0 && !!this.heroes && this.heroes.promote(slot, true);
  }

  /** Demotes agent `id` back into the crowd. */
  demote(id: number): boolean {
    const slot = this.sim.slotOf(id);
    return slot >= 0 && !!this.heroes && this.heroes.demote(slot);
  }

  /**
   * The ids of agents whose capsule is within `radius` of `center` into `out` (at most `out.length`; the rest are left
   * as they were); returns how many were written.
   */
  overlap(center: CrowdVector, radius: number, out: number[]): number {
    const a = this.sim.agents, grid = this.sim.grid, size = grid.cellSize;
    const cx = center.x, cy = center.y, cz = center.z, h = this.height, reach = radius + this.maxRadius;
    // The grid's buckets walked here (no double passed to a call): cells within reach, each agent from its own cell.
    const x0 = Math.floor((cx - reach) / size), x1 = Math.floor((cx + reach) / size), z0 = Math.floor((cz - reach) / size), z1 = Math.floor((cz + reach) / size);
    let written = 0;
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const b = grid.bucketOfCell(gx, gz);
        for (let k = grid.bucketStart[b]!; k < grid.bucketStart[b + 1]!; k++) {
          if (written >= out.length) return written;
          const i = grid.sorted[k]!;
          if (a.state[i] === AGENT_STATE.FREE || Math.floor(a.x[i]! / size) !== gx || Math.floor(a.z[i]! / size) !== gz) continue;
          const ri = this.radiusOf[a.archetype[i]!]!, r = ri + radius;
          const qx = a.x[i]! - cx, qz = a.z[i]! - cz;
          // Distance from the centre to the capsule's axis segment, against both radii.
          const lo = a.y[i]! + ri, hi = Math.max(lo, a.y[i]! + h - ri);
          const qy = cy < lo ? cy - lo : cy > hi ? cy - hi : 0;
          if (qx * qx + qy * qy + qz * qz > r * r) continue;
          out[written++] = this.sim.idOf(i);
        }
      }
    }
    return written;
  }

  /**
   * The nearest agent capsule along a ray within `maxDistance`, written to `out` (or a record this crowd reuses, valid
   * until its next raycast); null when none is hit.
   */
  raycast(origin: CrowdVector, direction: CrowdVector, maxDistance: number, out: CrowdRaycastHit = this.defaultHit): CrowdRaycastHit | null {
    const len = Math.sqrt(direction.x * direction.x + direction.y * direction.y + direction.z * direction.z);
    if (!(len > 0) || !(maxDistance > 0)) return null;
    this.ox = origin.x;
    this.oy = origin.y;
    this.oz = origin.z;
    this.dx = direction.x / len;
    this.dy = direction.y / len;
    this.dz = direction.z / len;
    this.bestT = maxDistance;
    this.bestSlot = -1;
    this.walkRay(maxDistance);
    if (this.bestSlot < 0) return null;
    out.agent = this.sim.idOf(this.bestSlot);
    out.distance = this.bestT;
    out.point.x = this.ox + this.dx * this.bestT;
    out.point.y = this.oy + this.dy * this.bestT;
    out.point.z = this.oz + this.dz * this.bestT;
    return out;
  }

  /**
   * Agents within `radius` of `position` stop, or flee from it, for `seconds` (default 4); returns how many react. A
   * promoted agent isn't affected (gameplay drives its hero).
   */
  react(position: CrowdVector, radius: number, kind: CrowdReaction, seconds = REACT_SECONDS): number {
    const a = this.sim.agents, sc = this.scratch, g = this.sim.lanes;
    const n = this.sim.grid.query(position.x, position.z, radius, a.x, a.z, sc); // an event, not a frame's work
    let reacted = 0;
    for (let k = 0; k < n; k++) {
      const i = sc[k]!;
      const st = a.state[i];
      if (st !== AGENT_STATE.WALKING && st !== AGENT_STATE.WAITING) continue;
      if (this.reactLeft[i] === 0) this.calmSpeed[i] = a.preferredSpeed[i]!;
      this.reactLeft[i] = Math.max(1e-3, seconds);
      if (kind === "stop") a.preferredSpeed[i] = 0;
      else {
        // Walk the lane away from the point: the direction whose step increases the distance.
        const e = a.edge[i]!, na = g.edgeA[e]! * 3, nb = g.edgeB[e]! * 3;
        const ex = g.nodes[nb]! - g.nodes[na]!, ez = g.nodes[nb + 2]! - g.nodes[na + 2]!;
        const away = (a.x[i]! - position.x) * ex + (a.z[i]! - position.z) * ez;
        a.direction[i] = away >= 0 ? 1 : -1;
        a.preferredSpeed[i] = Math.max(this.calmSpeed[i]!, this.fastest[a.archetype[i]!]!);
      }
      reacted++;
    }
    return reacted;
  }

  /** The crowd stopped: every hero demoted. */
  dispose(): void {
    this.heroes?.releaseAll();
  }

  /** Reactions run down; agents whose reaction ended take their own speed again. */
  private calmDown(dt: number): void {
    const a = this.sim.agents, left = this.reactLeft;
    for (let i = 0; i < a.count; i++) {
      const t = left[i]!;
      if (t === 0) continue;
      if (a.state[i] === AGENT_STATE.FREE) {
        left[i] = 0; // despawned while reacting
        continue;
      }
      const next = t - dt;
      if (next > 0) left[i] = next;
      else {
        left[i] = 0;
        a.preferredSpeed[i] = this.calmSpeed[i]!;
      }
    }
  }

  /** Walks the grid cells the ray crosses (horizontally, 2D DDA), testing the agents of each and its neighbours. */
  private walkRay(maxDistance: number): void {
    const grid = this.sim.grid, size = grid.cellSize;
    let cx = Math.floor(this.ox / size), cz = Math.floor(this.oz / size);
    const stepX = this.dx > 0 ? 1 : -1, stepZ = this.dz > 0 ? 1 : -1;
    const tdx = this.dx !== 0 ? size / Math.abs(this.dx) : Infinity, tdz = this.dz !== 0 ? size / Math.abs(this.dz) : Infinity;
    let tx = this.dx !== 0 ? ((this.dx > 0 ? cx + 1 : cx) * size - this.ox) / this.dx : Infinity;
    let tz = this.dz !== 0 ? ((this.dz > 0 ? cz + 1 : cz) * size - this.oz) / this.dz : Infinity;
    let t = 0;
    // Neighbours too: an agent's capsule reaches past its own cell (cells are wider than two radii, so one ring is enough).
    for (let steps = 0; steps < 65536; steps++) {
      for (let nx = cx - 1; nx <= cx + 1; nx++) for (let nz = cz - 1; nz <= cz + 1; nz++) this.testCell(nx, nz);
      // Past the best hit by more than a cell: nothing nearer can follow.
      if (t > this.bestT + size || t > maxDistance) return;
      if (tx < tz) {
        t = tx;
        tx += tdx;
        cx += stepX;
      } else {
        t = tz;
        tz += tdz;
        cz += stepZ;
      }
      if (t === Infinity) return;
    }
  }

  private testCell(cx: number, cz: number): void {
    const grid = this.sim.grid, a = this.sim.agents;
    const b = grid.bucketOfCell(cx, cz);
    for (let k = grid.bucketStart[b]!; k < grid.bucketStart[b + 1]!; k++) {
      const i = grid.sorted[k]!;
      if (Math.floor(a.x[i]! / grid.cellSize) !== cx || Math.floor(a.z[i]! / grid.cellSize) !== cz || a.state[i] === AGENT_STATE.FREE) continue;
      this.testCapsule(i);
    }
  }

  /** The ray against agent `i`'s vertical capsule; a nearer hit replaces the best. */
  private testCapsule(i: number): void {
    const a = this.sim.agents, r = this.radiusOf[a.archetype[i]!]!;
    const lo = a.y[i]! + r, hi = Math.max(lo, a.y[i]! + this.height - r);
    // The cylinder's side: |(o + t d − c)_xz| = r.
    const px = this.ox - a.x[i]!, pz = this.oz - a.z[i]!;
    const qa = this.dx * this.dx + this.dz * this.dz, qb = px * this.dx + pz * this.dz, qc = px * px + pz * pz - r * r;
    if (qa > 1e-12) {
      const disc = qb * qb - qa * qc;
      if (disc >= 0) {
        const t = Math.max(0, (-qb - Math.sqrt(disc)) / qa);
        const y = this.oy + this.dy * t;
        if (t < this.bestT && y >= lo && y <= hi && (qc > 0 || t === 0)) {
          this.bestT = t;
          this.bestSlot = i;
        }
      }
    }
    // The end caps: spheres at lo and hi.
    this.capR = r;
    this.capY = lo;
    this.testSphere(i);
    this.capY = hi;
    this.testSphere(i);
  }

  /** The ray against the sphere of radius `capR` at height `capY` on agent `i`'s axis. */
  private testSphere(i: number): void {
    const a = this.sim.agents, r = this.capR;
    const px = this.ox - a.x[i]!, py = this.oy - this.capY, pz = this.oz - a.z[i]!;
    const b = px * this.dx + py * this.dy + pz * this.dz, c = px * px + py * py + pz * pz - r * r;
    const disc = b * b - c;
    if (disc < 0) return;
    const t = Math.max(0, -b - Math.sqrt(disc));
    if (-b + Math.sqrt(disc) < 0) return; // behind the origin
    if (t < this.bestT) {
      this.bestT = t;
      this.bestSlot = i;
    }
  }
}
