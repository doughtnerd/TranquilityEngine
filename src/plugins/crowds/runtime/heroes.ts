/**
 * The crowd's heroes (ADR 0786 §4.4, T23): tier 0. A pool of pre-made characters (prefab instances with their
 * `Animator`, IK and `CharacterController`, made when the crowd starts, never at run time) that agents are promoted
 * into: an agent within the promote distance of a source, or one gameplay touches (`promote(slot, true)`: a contact on
 * its capsule, a car's sensor), takes a free hero placed at its position and heading, playing its clips at its phases,
 * and its row stops being simulated and drawn (`AGENT_STATE.PROMOTED`). Each frame the hero's pose (where its
 * controller moved it) is copied back to the row, so queries and tiers still see it; demotion (past the promote
 * distance plus 10 %, or `demote`) copies its locomotion state back and puts the agent on its lane again where it
 * stands. No instantiation and no allocation after the pool is made.
 *
 * The characters themselves are behind `HeroPort` (the `Crowd` component's prefab pool); poses cross it as rows of
 * typed arrays (`HeroPose`), never as doubles in arguments. Internal to the crowds plugin.
 *
 * References: Unreal's Mass "high-res actor" representation switching and Cournoyer and Fortier, "Massive Crowd on
 * Assassin's Creed Unity: AI Recycling" (GDC 2015), read through their documentation and summaries; no source used.
 */
import { AGENT_STATE, type CrowdAgents, type LaneGraph } from "./types";

/** Heroes' poses, one row per hero: what an agent hands a hero on promotion and a hero hands back each frame. */
export interface HeroPose {
  /** The agent's slot the hero stands for, or -1 while free. */
  readonly agent: Int32Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  readonly heading: Float32Array;
  readonly speed: Float32Array;
  readonly clipA: Uint16Array;
  readonly clipB: Uint16Array;
  readonly phaseA: Float32Array;
  readonly phaseB: Float32Array;
  readonly blend: Float32Array;
  readonly archetype: Uint16Array;
  readonly variant: Uint8Array;
}

/** The pooled characters (the `Crowd` component's prefab instances). Every call passes a hero's index. */
export interface HeroPort {
  /** Makes hero `hero`, hidden (called for each hero when the pool is made). */
  create(hero: number): void;
  /** Shows hero `hero` at `pose`'s row: placed, its animator playing the row's clips at their phases and blend. */
  take(hero: number, pose: HeroPose): void;
  /** Writes hero `hero`'s current position, heading, speed and locomotion state into `pose`'s row. */
  sync(hero: number, pose: HeroPose): void;
  /** Hides hero `hero` back into the pool. */
  release(hero: number): void;
}

/** The pool's counters (`crowd.stats`, the Profiler's promotions a second). Written in place. */
export interface HeroStats {
  /** Heroes standing for an agent now. */
  inUse: number;
  promotions: number;
  demotions: number;
  /** Promotions refused because every hero was in use (a frame an agent waited counts once). */
  refusals: number;
}

/** Distance from a source within which agents are promoted (§4.4: tier 0 under 6 m at High). */
export const DEFAULT_PROMOTE_DISTANCE = 6;

const HYSTERESIS = 1.1;

/** A crowd's hero pool over its agents. */
export class HeroPool {
  readonly pose: HeroPose;
  readonly stats: HeroStats = { inUse: 0, promotions: 0, demotions: 0, refusals: 0 };
  /** Per agent slot: its hero, or -1. */
  private readonly heroOf: Int16Array;
  /** Per hero: 1 when gameplay promoted it (it stays until `demote`). */
  private readonly pinned: Uint8Array;
  private readonly free: Int16Array;
  private freeCount: number;
  private promoteDistance: number;
  // The update's sources, as fields (no double argument crosses a call).
  private sources: Float64Array = new Float64Array(0);
  private sourceCount = 0;
  private reach2 = 0;

  constructor(
    private readonly agents: CrowdAgents,
    private readonly lanes: LaneGraph,
    readonly size: number,
    private readonly port: HeroPort,
    promoteDistance = DEFAULT_PROMOTE_DISTANCE,
  ) {
    if (!Number.isInteger(size) || size < 0 || size > 4096) throw new RangeError(`crowd heroes: a pool of ${size} isn't 0–4096`);
    this.pose = {
      agent: new Int32Array(size).fill(-1),
      x: new Float64Array(size),
      y: new Float64Array(size),
      z: new Float64Array(size),
      heading: new Float32Array(size),
      speed: new Float32Array(size),
      clipA: new Uint16Array(size),
      clipB: new Uint16Array(size),
      phaseA: new Float32Array(size),
      phaseB: new Float32Array(size),
      blend: new Float32Array(size),
      archetype: new Uint16Array(size),
      variant: new Uint8Array(size),
    };
    this.heroOf = new Int16Array(agents.capacity).fill(-1);
    this.pinned = new Uint8Array(size);
    this.free = new Int16Array(size);
    for (let h = 0; h < size; h++) this.free[h] = size - 1 - h;
    this.freeCount = size;
    this.promoteDistance = promoteDistance;
    for (let h = 0; h < size; h++) port.create(h);
  }

  /** The promote distance (the tier's distances scale it). */
  setPromoteDistance(metres: number): void {
    this.promoteDistance = Math.max(0, metres);
  }

  /** The hero standing for agent `slot`, or -1. */
  heroOfAgent(slot: number): number {
    return this.heroOf[slot] ?? -1;
  }

  /**
   * Promotes agent `slot` into a free hero. `pinned` (gameplay's promotion) keeps it until `demote`; promoting a
   * promoted agent pins it. False when the agent isn't walking or waiting, or every hero is in use.
   */
  promote(slot: number, pinned: boolean): boolean {
    const a = this.agents;
    const held = this.heroOf[slot]!;
    if (held >= 0) {
      if (pinned) this.pinned[held] = 1;
      return true;
    }
    const st = a.state[slot];
    if (st !== AGENT_STATE.WALKING && st !== AGENT_STATE.WAITING) return false;
    if (this.freeCount === 0) {
      this.stats.refusals++;
      return false;
    }
    const h = this.free[--this.freeCount]!;
    const p = this.pose;
    p.agent[h] = slot;
    p.x[h] = a.x[slot]!;
    p.y[h] = a.y[slot]!;
    p.z[h] = a.z[slot]!;
    p.heading[h] = a.heading[slot]!;
    p.speed[h] = a.speed[slot]!;
    p.clipA[h] = a.clipA[slot]!;
    p.clipB[h] = a.clipB[slot]!;
    p.phaseA[h] = a.phaseA[slot]!;
    p.phaseB[h] = a.phaseB[slot]!;
    p.blend[h] = a.blend[slot]!;
    p.archetype[h] = a.archetype[slot]!;
    p.variant[h] = a.variant[slot]!;
    this.pinned[h] = pinned ? 1 : 0;
    this.heroOf[slot] = h;
    a.state[slot] = AGENT_STATE.PROMOTED;
    a.tier[slot] = 0;
    this.stats.inUse++;
    this.stats.promotions++;
    this.port.take(h, p);
    return true;
  }

  /** Demotes agent `slot`: its hero's locomotion state is copied back and the agent walks its lane from where it stands. */
  demote(slot: number): boolean {
    const h = this.heroOf[slot]!;
    if (h === undefined || h < 0) return false;
    this.port.sync(h, this.pose);
    this.copyBack(h);
    const a = this.agents, p = this.pose;
    a.clipA[slot] = p.clipA[h]!;
    a.clipB[slot] = p.clipB[h]!;
    a.phaseA[slot] = p.phaseA[h]!;
    a.phaseB[slot] = p.phaseB[h]!;
    a.blend[slot] = p.blend[h]!;
    this.reattach(slot);
    a.state[slot] = AGENT_STATE.WALKING;
    p.agent[h] = -1;
    this.heroOf[slot] = -1;
    this.free[this.freeCount++] = h;
    this.stats.inUse--;
    this.stats.demotions++;
    this.port.release(h);
    return true;
  }

  /**
   * Once a frame, after the simulation's step: heroes' poses copied back to their rows, heroes past the promote distance
   * plus 10 % of every source demoted (unless pinned), and agents within it promoted while heroes are free.
   */
  update(sources: Float64Array, sourceCount: number): void {
    const p = this.pose, a = this.agents;
    this.sources = sources;
    this.sourceCount = sourceCount;
    const out = this.promoteDistance * HYSTERESIS;
    this.reach2 = out * out;
    for (let h = 0; h < this.size; h++) {
      const slot = p.agent[h]!;
      if (slot < 0) continue;
      this.port.sync(h, p);
      this.copyBack(h);
      if (this.pinned[h] === 1) continue;
      if (!this.within(slot)) this.demote(slot);
    }
    const near = this.promoteDistance;
    if (near <= 0) return;
    this.reach2 = near * near;
    let refused = false;
    for (let i = 0; i < a.count; i++) {
      // Tier 1 is everything nearer than its far boundary: only those can be within the promote distance.
      if (a.tier[i] !== 1) continue;
      const st = a.state[i];
      if (st !== AGENT_STATE.WALKING && st !== AGENT_STATE.WAITING) continue;
      if (!this.within(i)) continue;
      if (this.freeCount === 0) {
        if (!refused) this.stats.refusals++;
        refused = true;
        continue;
      }
      this.promote(i, false);
    }
  }

  /** Demotes every hero (the crowd stopped). */
  releaseAll(): void {
    for (let h = 0; h < this.size; h++) {
      const slot = this.pose.agent[h]!;
      if (slot >= 0) this.demote(slot);
    }
  }

  /** Whether agent `i` is within `sqrt(reach2)` of a source of this update (no double crosses the call). */
  private within(i: number): boolean {
    const a = this.agents, src = this.sources, r2 = this.reach2;
    for (let s = 0; s < this.sourceCount; s++) {
      const dx = a.x[i]! - src[s * 3]!, dy = a.y[i]! - src[s * 3 + 1]!, dz = a.z[i]! - src[s * 3 + 2]!;
      if (dx * dx + dy * dy + dz * dz <= r2) return true;
    }
    return false;
  }

  /** Hero `h`'s position, heading and speed onto its agent's row. */
  private copyBack(h: number): void {
    const a = this.agents, p = this.pose, slot = p.agent[h]!;
    a.x[slot] = p.x[h]!;
    a.y[slot] = p.y[h]!;
    a.z[slot] = p.z[h]!;
    a.heading[slot] = p.heading[h]!;
    a.speed[slot] = p.speed[h]!;
  }

  /** Puts agent `slot` back on its lane edge where it stands: `along` and `offset` by projection, clamped to the edge. */
  private reattach(slot: number): void {
    const g = this.lanes, a = this.agents, e = a.edge[slot]!;
    if (e >= g.edgeCount) return;
    const na = g.edgeA[e]! * 3, nb = g.edgeB[e]! * 3, len = g.edgeLength[e]!;
    if (len <= 0) return;
    const dx = (g.nodes[nb]! - g.nodes[na]!) / len, dy = (g.nodes[nb + 1]! - g.nodes[na + 1]!) / len, dz = (g.nodes[nb + 2]! - g.nodes[na + 2]!) / len;
    const qx = a.x[slot]! - g.nodes[na]!, qy = a.y[slot]! - g.nodes[na + 1]!, qz = a.z[slot]! - g.nodes[na + 2]!;
    const along = Math.max(0, Math.min(len, qx * dx + qy * dy + qz * dz));
    // The lateral axis `sim.ts` places offsets along: (wz, -wx) / |w| with w the walking direction.
    const dir = a.direction[slot]! >= 0 ? 1 : -1;
    const wx = dx * dir, wz = dz * dir, hw = Math.sqrt(wx * wx + wz * wz) || 1;
    const rx = qx - dx * along, rz = qz - dz * along;
    const half = g.edgeWidth[e]! / 2;
    a.along[slot] = along;
    a.offset[slot] = Math.max(-half, Math.min(half, (rx * wz - rz * wx) / hw));
  }
}
