// ADR 0786 §4.4, §4.7 (T23): crowd heroes (a pool made up front; promotion near a source and by gameplay, pinned
// until demoted; demotion past the distance plus 10 %, back on the lane where the hero stands; refusals when the pool
// is empty) and gameplay's queries (overlap and raycast against capsules, ids refused after a respawn, reactions), all
// without allocation in a steady frame.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../../engine/tests/allocationProfile";
import { CrowdApi, type CrowdRaycastHit } from "./api";
import type { HeroPort, HeroPose } from "./heroes";
import { buildLaneGraph } from "./lanes";
import type { SimArchetype } from "./sim";
import { AGENT_STATE, CROWD_LANES_FORMAT, type CrowdLanesAsset } from "./types";

/** One straight sidewalk along +x, 4 m wide, 200 m long, at y = 0. */
const street: CrowdLanesAsset = { format: CROWD_LANES_FORMAT, nodes: [[0, 0, 0], [200, 0, 0]], edges: [[0, 1, 4]], agentsPerMetre: 0.25 };
const walker: SimArchetype = { weight: 1, radius: 0.3, clipSpeeds: new Float32Array([0, 1.3, 3.5]), clipDurations: new Float32Array([2, 1.1, 0.7]), variants: 2 };

/** Heroes as a test sees them: made, shown and hidden; a shown hero moves where the test puts it. */
class Heroes implements HeroPort {
  readonly made: number[] = [];
  readonly shown = new Map<number, { x: number; z: number }>();
  readonly log: string[] = [];
  create(h: number): void {
    this.made.push(h);
  }
  take(h: number, pose: HeroPose): void {
    this.shown.set(h, { x: pose.x[h]!, z: pose.z[h]! });
    this.log.push(`take ${h}`);
  }
  sync(h: number, pose: HeroPose): void {
    const at = this.shown.get(h)!;
    pose.x[h] = at.x;
    pose.z[h] = at.z;
  }
  release(h: number): void {
    this.shown.delete(h);
    this.log.push(`release ${h}`);
  }
}

function crowd(heroes = 2, port: HeroPort | null = new Heroes()) {
  const api = new CrowdApi(buildLaneGraph(street), [walker], { capacity: 256, seed: 5, density: 1, range: 120, heroes, heroPort: port, now: () => 0 });
  const source = new Float64Array([100, 0, 0]);
  return { api, source, port: port as Heroes };
}

/** Steps until the population is in. */
function fill(api: CrowdApi, source: Float64Array, frames = 120): void {
  for (let f = 0; f < frames; f++) api.step(1 / 60, source, 1);
}

const slots = (api: CrowdApi, state: number) => Array.from({ length: api.sim.agents.count }, (_, i) => i).filter((i) => api.sim.agents.state[i] === state);

describe("crowd heroes (ADR 0786 §4.4)", () => {
  it("makes the pool up front, promotes agents near a source and demotes them past the distance plus 10 %", () => {
    const { api, source, port } = crowd(64);
    expect(port.made).toHaveLength(64);
    fill(api, source);
    const a = api.sim.agents;
    const promoted = slots(api, AGENT_STATE.PROMOTED);
    expect(promoted.length).toBeGreaterThan(0);
    for (const i of promoted) expect(Math.hypot(a.x[i]! - 100, a.z[i]!)).toBeLessThanOrEqual(6.6 + 0.1);
    for (const i of slots(api, AGENT_STATE.WALKING)) expect(Math.hypot(a.x[i]! - 100, a.z[i]!)).toBeGreaterThan(6 - 0.1);
    expect(api.stats.byTier[0]).toBe(promoted.length);
    expect(api.stats.heroes.inUse).toBe(promoted.length);
    // The source leaves: every hero is demoted and walks its lane again.
    source[0] = 10;
    api.step(1 / 60, source, 1);
    expect(slots(api, AGENT_STATE.PROMOTED).filter((i) => Math.hypot(a.x[i]! - 10, a.z[i]!) > 6.6)).toEqual([]);
    expect(api.stats.heroes.demotions).toBeGreaterThan(0);
  });

  it("refuses promotions when every hero is in use, and counts it", () => {
    const { api, source } = crowd(1);
    const a = api.sim.agents;
    fill(api, source, 2);
    // Put three walkers right at the source.
    for (const i of slots(api, AGENT_STATE.WALKING).slice(0, 3)) {
      a.along[i] = 100 + i * 0.01;
      a.x[i] = 100 + i * 0.01;
    }
    api.step(1 / 60, source, 1);
    expect(api.stats.heroes.inUse).toBe(1);
    expect(api.stats.heroes.refusals).toBeGreaterThan(0);
  });

  it("gameplay's promotion pins a far agent until demote; the agent walks on from where its hero stood", () => {
    const { api, source, port } = crowd(2);
    fill(api, source);
    const a = api.sim.agents;
    const far = slots(api, AGENT_STATE.WALKING).find((i) => Math.abs(a.x[i]! - 100) > 30)!;
    const id = api.sim.idOf(far);
    expect(api.promote(id)).toBe(true);
    expect(a.state[far]).toBe(AGENT_STATE.PROMOTED);
    api.step(1 / 60, source, 1);
    expect(a.state[far]).toBe(AGENT_STATE.PROMOTED); // pinned: not demoted for its distance
    // Its hero walks 1 m off the lane's line and 5 m along it; the row follows.
    const h = [...port.shown.keys()].find((k) => api.heroes!.pose.agent[k] === far)!;
    port.shown.set(h, { x: 120, z: 1 });
    api.step(1 / 60, source, 1);
    const at = { x: 0, y: 0, z: 0 };
    expect(api.agentPosition(id, at)).toBe(true);
    expect([at.x, at.z]).toEqual([120, 1]);
    expect(api.demote(id)).toBe(true);
    expect(a.state[far]).toBe(AGENT_STATE.WALKING);
    expect(a.along[far]).toBeCloseTo(120, 6);
    expect(Math.abs(a.offset[far]!)).toBeCloseTo(1, 6);
    expect(port.log.filter((l) => l.startsWith("release"))).toHaveLength(1);
    expect(api.demote(id)).toBe(false);
  });

  it("does no promotion without a pool", () => {
    const { api, source } = crowd(0, null);
    fill(api, source);
    expect(slots(api, AGENT_STATE.PROMOTED)).toEqual([]);
    expect(api.promote(api.sim.idOf(slots(api, AGENT_STATE.WALKING)[0]!))).toBe(false);
  });
});

describe("crowd queries (ADR 0786 §4.7)", () => {
  it("overlap finds the agents whose capsules reach the sphere, as ids", () => {
    const { api, source } = crowd(0, null);
    fill(api, source);
    const a = api.sim.agents;
    const i = slots(api, AGENT_STATE.WALKING)[0]!;
    const out: number[] = new Array(64);
    const n = api.overlap({ x: a.x[i]!, y: 1, z: a.z[i]! }, 0.1, out);
    expect(out.slice(0, n)).toContain(api.sim.idOf(i));
    for (const id of out.slice(0, n)) {
      const s = api.sim.slotOf(id);
      expect(Math.hypot(a.x[s]! - a.x[i]!, a.z[s]! - a.z[i]!)).toBeLessThanOrEqual(0.1 + 0.3 + 1e-9);
    }
    expect(api.overlap({ x: a.x[i]!, y: 5, z: a.z[i]! }, 0.1, out)).toBe(0); // above their heads
    expect(api.overlap({ x: 100, y: 0, z: 0 }, 300, [0, 0])).toBe(2); // at most out.length
  });

  it("raycast hits the nearest capsule along the ray, and misses above heads and past the distance", () => {
    const { api, source } = crowd(0, null);
    fill(api, source);
    const a = api.sim.agents;
    const walking = slots(api, AGENT_STATE.WALKING);
    // From the street's start, along +x at chest height: the first agent along x that the 4 m-wide ray line passes within reach of.
    const hit: CrowdRaycastHit = { agent: -1, distance: 0, point: { x: 0, y: 0, z: 0 } };
    const i = walking.reduce((best, j) => (a.x[j]! < a.x[best]! ? j : best), walking[0]!);
    const got = api.raycast({ x: a.x[i]! - 20, y: 1.2, z: a.z[i]! }, { x: 2, y: 0, z: 0 }, 50, hit);
    expect(got).toBe(hit);
    const s = api.sim.slotOf(hit.agent);
    // Nothing nearer than the hit along the ray.
    for (const j of walking) {
      if (Math.abs(a.z[j]! - a.z[i]!) < 0.3 + 1e-6 && a.x[j]! > a.x[i]! - 20) expect(a.x[j]! - 0.3 - (a.x[i]! - 20)).toBeGreaterThanOrEqual(hit.distance - 1e-6);
    }
    expect(hit.point.x).toBeCloseTo(a.x[i]! - 20 + hit.distance, 9);
    expect(Math.hypot(hit.point.x - a.x[s]!, hit.point.z - a.z[s]!)).toBeCloseTo(0.3, 6);
    expect(api.raycast({ x: a.x[i]! - 20, y: 5, z: a.z[i]! }, { x: 1, y: 0, z: 0 }, 50)).toBeNull();
    expect(api.raycast({ x: a.x[i]! - 20, y: 1.2, z: a.z[i]! }, { x: 1, y: 0, z: 0 }, 5)).toBeNull();
    expect(api.raycast({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 5)).toBeNull();
    // Straight down onto a head: the top cap.
    const down = api.raycast({ x: a.x[i]!, y: 10, z: a.z[i]! }, { x: 0, y: -1, z: 0 }, 20)!;
    expect(down.agent).toBe(api.sim.idOf(i));
    expect(down.distance).toBeCloseTo(10 - 1.8, 6);
  });

  it("refuses an id whose slot was reused", () => {
    const { api, source } = crowd(0, null);
    fill(api, source);
    const i = slots(api, AGENT_STATE.WALKING)[0]!;
    const id = api.sim.idOf(i);
    source[0] = 5000; // everyone despawns
    fill(api, source, 2);
    source[0] = 100;
    fill(api, source);
    expect(api.agentPosition(id, { x: 0, y: 0, z: 0 })).toBe(false);
    expect(api.promote(id)).toBe(false);
  });

  it("react stops agents, or sends them away at a run, then lets them walk on", () => {
    const { api, source } = crowd(0, null);
    fill(api, source);
    const a = api.sim.agents;
    const near = (x: number) => slots(api, AGENT_STATE.WALKING).filter((i) => Math.abs(a.x[i]! - x) < 10);
    const stopped = near(60);
    expect(api.react({ x: 60, y: 0, z: 0 }, 10, "stop", 1)).toBeGreaterThanOrEqual(stopped.length);
    fill(api, source, 30);
    for (const i of stopped) if (a.state[i] === AGENT_STATE.WALKING) expect(a.speed[i]).toBeLessThan(0.2);
    fill(api, source, 60);
    for (const i of stopped) if (a.state[i] === AGENT_STATE.WALKING) expect(a.preferredSpeed[i]).toBeGreaterThan(1);
    const fleeing = near(140);
    api.react({ x: 140, y: 0, z: 0 }, 10, "flee");
    for (const i of fleeing) {
      expect(a.preferredSpeed[i]).toBeCloseTo(3.5, 5);
      expect(Math.sign(a.x[i]! - 140) || 1).toBe(a.direction[i]);
    }
  });

  it("allocates nothing in a steady frame: the step, heroes followed, overlap and raycast", async () => {
    const { api, source, port } = crowd(8);
    fill(api, source);
    // Gameplay holds eight heroes (the pool is full: promotions near the source are refused, not made).
    for (const i of slots(api, AGENT_STATE.WALKING).slice(0, 8)) api.promote(api.sim.idOf(i));
    expect(api.stats.heroes.inUse).toBe(8);
    const out: number[] = new Array(32).fill(0);
    const hit: CrowdRaycastHit = { agent: -1, distance: 0, point: { x: 0, y: 0, z: 0 } };
    const at = { x: 0, y: 1, z: 0 }, dir = { x: 1, y: 0, z: 0 };
    let f = 0;
    const run = () => {
      for (let k = 0; k < 200; k++, f++) {
        source[0] = 100 + (f % 20) * 0.25;
        api.step(1 / 60, source, 1);
        at.x = 60 + (f % 10);
        api.overlap(at, 3, out);
        api.raycast(at, dir, 40, hit);
      }
    };
    for (let w = 0; w < 30; w++) run(); // warm: the query paths reach their optimised code
    expect(port.made).toHaveLength(8);
    const runs: number[] = [];
    for (let k = 0; k < 5; k++) runs.push((await allocationsIn(/crowds\/runtime\/(api|heroes)\.ts/, run)).reduce((n, [, bytes]) => n + bytes, 0));
    expect(Math.min(...runs)).toBe(0);
  });
});

describe("crowd step timing", () => {
  it("times steps into stats.simMs only while timed (the clock allocates)", () => {
    let t = 0;
    const api = new CrowdApi(buildLaneGraph(street), [walker], { capacity: 64, seed: 5, density: 1, range: 120, now: () => (t += 2) });
    const source = new Float64Array([100, 0, 0]);
    api.step(1 / 60, source, 1);
    expect(api.stats.simMs).toBe(0);
    expect(t).toBe(0);
    api.timed = true;
    api.step(1 / 60, source, 1);
    expect(api.stats.simMs).toBe(2);
    api.timed = false;
    api.step(1 / 60, source, 1);
    expect(api.stats.simMs).toBe(2);
  });
});
