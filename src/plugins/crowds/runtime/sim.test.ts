// ADR 0786 §4.3: crowd lanes, the hash grid and the simulation: population ring, steering along lanes, avoidance,
// crossings, locomotion, tiers, determinism, and a steady step that allocates nothing.
import { describe, expect, it } from "vitest";
import { buildLaneGraph, chooseNextEdge, lanePoint } from "./lanes";
import { CrowdHashGrid } from "./grid";
import { CrowdSim, TIER_NOT_DRAWN, type SimArchetype } from "./sim";
import { AGENT_STATE, CROWD_LANES_FORMAT, LANE_FLAGS, createCrowdAgents, type CrowdLanesAsset } from "./types";
import { mulberry32 } from "../../../engine/core/random";
import { allocationsIn } from "../../../engine/tests/allocationProfile";

/** A block's sidewalk: a square loop of `side` metres, 4 m wide, its corners joined across a road by crossings. */
function blocks(side = 100, n = 3): CrowdLanesAsset {
  const nodes: [number, number, number][] = [];
  const edges: [number, number, number, number?][] = [];
  const corner = (bx: number, bz: number, k: number) => bx * (side + 20) + (k === 1 || k === 2 ? side : 0);
  for (let bx = 0; bx < n; bx++) for (let bz = 0; bz < n; bz++) {
    const base = nodes.length;
    for (let k = 0; k < 4; k++) nodes.push([corner(bx, bz, k), 0, bz * (side + 20) + (k >= 2 ? side : 0)]);
    for (let k = 0; k < 4; k++) edges.push([base + k, base + ((k + 1) % 4), 4]);
  }
  // Crossings between neighbouring blocks (corner 1 of a block to corner 0 of the next in x).
  for (let bx = 0; bx + 1 < n; bx++) for (let bz = 0; bz < n; bz++) edges.push([(bx * n + bz) * 4 + 1, ((bx + 1) * n + bz) * 4, 3, LANE_FLAGS.CROSSING]);
  return { format: CROWD_LANES_FORMAT, nodes, edges, agentsPerMetre: 0.1 };
}

const walker: SimArchetype = { weight: 1, radius: 0.3, clipSpeeds: new Float32Array([0, 1.3, 1.9, 3.5]), clipDurations: new Float32Array([2, 1.1, 0.9, 0.7]), variants: 4 };
const centre = new Float64Array([180, 0, 180]);

describe("crowd lanes (ADR 0786 §4.3)", () => {
  it("flatten the authored graph: lengths, each node's edges, the total", () => {
    const g = buildLaneGraph(blocks(100, 1));
    expect([g.nodeCount, g.edgeCount, g.totalLength]).toEqual([4, 4, 400]);
    expect([...g.nodeEdges.subarray(g.nodeFirst[0]!, g.nodeFirst[1]!)].sort()).toEqual([0, 3]);
    expect(() => buildLaneGraph({ format: CROWD_LANES_FORMAT, nodes: [[0, 0, 0]], edges: [[0, 1, 2]], agentsPerMetre: 1 })).toThrow(/aren't two nodes/);
    expect(() => buildLaneGraph({ format: CROWD_LANES_FORMAT, nodes: [[0, 0, 0], [0, 0, 0]], edges: [[0, 1, 2]], agentsPerMetre: 1 })).toThrow(/no length/);
  });

  it("place a walker along an edge, offset to its right, facing its way", () => {
    const g = buildLaneGraph({ format: CROWD_LANES_FORMAT, nodes: [[0, 0, 0], [0, 2, 10]], edges: [[0, 1, 4]], agentsPerMetre: 1 });
    const out = new Float64Array(3);
    const len = Math.hypot(2, 10);
    const yaw = lanePoint(g, 0, len / 2, 1, 1, out, 0);
    expect(yaw).toBeCloseTo(0, 9); // facing +Z
    expect([...out].map((v) => +v.toFixed(9))).toEqual([1, 1, 5]); // right of +Z is +X
    expect(Math.abs(lanePoint(g, 0, len / 2, 1, -1, out, 0))).toBeCloseTo(Math.PI, 9);
    expect(out[0]).toBeCloseTo(-1, 9);
  });

  it("choose the next edge by a seeded draw, never turning back but at a dead end, and one-way edges only forward", () => {
    const g = buildLaneGraph({ format: CROWD_LANES_FORMAT, nodes: [[0, 0, 0], [10, 0, 0], [20, 0, 0], [10, 0, 10], [10, 0, -10]], edges: [[0, 1, 2], [1, 2, 2], [1, 3, 2], [4, 1, 2, LANE_FLAGS.ONE_WAY]], agentsPerMetre: 1 });
    const seen = new Set<number>();
    const state = new Uint32Array([7]);
    for (let k = 0; k < 200; k++) seen.add(chooseNextEdge(g, 1, 0, state));
    expect([...seen].sort()).toEqual([1, 2]); // not back by 0, not against the one-way edge 3
    expect(chooseNextEdge(g, 2, 1, state)).toBe(1); // a dead end turns back
    expect(chooseNextEdge(g, 4, -1, state)).toBe(3); // leaving by a one-way edge's start
    const a = new Uint32Array([42]), b = new Uint32Array([42]);
    for (let k = 0; k < 50; k++) expect(chooseNextEdge(g, 1, 0, a)).toBe(chooseNextEdge(g, 1, 0, b));
  });
});

describe("the crowd's hash grid (ADR 0786 §4.3)", () => {
  it("finds exactly the agents within a radius, each once, even with few buckets", () => {
    const n = 500;
    const a = createCrowdAgents(n);
    const rnd = mulberry32(3);
    for (let i = 0; i < n; i++) {
      a.x[i] = rnd() * 200 - 100;
      a.z[i] = rnd() * 200 - 100;
      a.state[i] = i % 7 === 0 ? AGENT_STATE.FREE : AGENT_STATE.WALKING;
    }
    const grid = new CrowdHashGrid(n, 4, 64); // 64 buckets for thousands of cells: many collisions
    grid.rebuild(n, a.x, a.z, a.state);
    const out = new Uint32Array(n);
    for (const [px, pz, r] of [[0, 0, 10], [50, -30, 25], [-99, 99, 3], [10, 10, 0.5]] as const) {
      const found = [...out.subarray(0, grid.query(px, pz, r, a.x, a.z, out))].sort((p, q) => p - q);
      const brute = [];
      for (let i = 0; i < n; i++) if (a.state[i] !== AGENT_STATE.FREE && Math.hypot(a.x[i]! - px, a.z[i]! - pz) <= r) brute.push(i);
      expect(found).toEqual(brute);
    }
    const small = [0, 0];
    expect(grid.query(0, 0, 200, a.x, a.z, small)).toBe(2); // at most out.length
  });
});

describe("the crowd simulation (ADR 0786 §4.3)", () => {
  const graph = () => buildLaneGraph(blocks());

  it("fills the lanes in range to the set density, out of view, and keeps everyone on a lane", () => {
    const sim = new CrowdSim(graph(), [walker], { capacity: 2000, seed: 1, density: 1, range: 150, maxSpawnsPerStep: 1000, inView: (x) => x > 180 });
    sim.step(1 / 60, centre, 1);
    const a = sim.agents;
    expect(sim.stats.target).toBeGreaterThan(50);
    expect(sim.stats.agents).toBe(sim.stats.target);
    for (let i = 0; i < a.count; i++) {
      if (a.state[i] === AGENT_STATE.FREE) continue;
      expect(a.x[i]).toBeLessThanOrEqual(180 + 0.1); // spawned out of view, then one step of walking
      expect(Math.hypot(a.x[i]! - 180, a.z[i]! - 180)).toBeLessThanOrEqual(150 + 0.1);
    }
    for (let k = 0; k < 600; k++) sim.step(1 / 60, centre, 1);
    const g = sim.lanes, p = new Float64Array(3);
    for (let i = 0; i < a.count; i++) {
      if (a.state[i] === AGENT_STATE.FREE) continue;
      const half = g.edgeWidth[a.edge[i]!]! / 2 - 0.3;
      expect(Math.abs(a.offset[i]!)).toBeLessThanOrEqual(half + 1e-6);
      lanePoint(g, a.edge[i]!, a.along[i]!, a.offset[i]!, a.direction[i]!, p, 0);
      expect([a.x[i], a.z[i]]).toEqual([p[0], p[2]]);
      expect(a.along[i]).toBeGreaterThanOrEqual(0);
      expect(a.along[i]).toBeLessThanOrEqual(g.edgeLength[a.edge[i]!]!);
    }
    expect(Math.abs(sim.stats.agents - sim.stats.target)).toBeLessThanOrEqual(sim.stats.target * 0.1 + 2);
  });

  it("despawns agents past the range when the source leaves, and repopulates around it", () => {
    const sim = new CrowdSim(graph(), [walker], { capacity: 2000, seed: 2, density: 1, range: 100, maxSpawnsPerStep: 1000 });
    sim.step(1 / 60, new Float64Array([0, 0, 0]), 1);
    const first = sim.stats.agents;
    expect(first).toBeGreaterThan(0);
    sim.step(1 / 60, new Float64Array([360, 0, 360]), 1);
    expect(sim.stats.despawned).toBe(first);
    const a = sim.agents;
    for (let i = 0; i < a.count; i++) if (a.state[i] !== AGENT_STATE.FREE) expect(Math.hypot(a.x[i]! - 360, a.z[i]! - 360)).toBeLessThan(110);
  });

  it("is deterministic from its seed and step", () => {
    const run = (seed: number) => {
      const sim = new CrowdSim(graph(), [walker, { ...walker, radius: 0.35, weight: 2 }], { capacity: 1000, seed, density: 2, range: 150 });
      for (let k = 0; k < 300; k++) sim.step(1 / 30, centre, 1);
      return [...sim.agents.x.subarray(0, sim.agents.count), ...sim.agents.phaseA.subarray(0, sim.agents.count)];
    };
    expect(run(5)).toEqual(run(5));
    expect(run(5)).not.toEqual(run(6));
  });

  it("slows and sidesteps behind someone ahead instead of walking through them", () => {
    // One straight lane, a slow agent ahead of a fast one.
    const g = buildLaneGraph({ format: CROWD_LANES_FORMAT, nodes: [[0, 0, 0], [0, 0, 200]], edges: [[0, 1, 3]], agentsPerMetre: 0.01 });
    const sim = new CrowdSim(g, [walker], { capacity: 2, seed: 9, density: 1, range: 500, maxSpawnsPerStep: 2 });
    const src = new Float64Array([0, 0, 100]);
    sim.step(1 / 60, src, 1);
    const a = sim.agents;
    expect(sim.stats.agents).toBe(2);
    // Line them up by hand: both walking +Z in the lane's middle, the slow one 3 m ahead.
    for (const [i, along, speed] of [[0, 50, 0.4], [1, 47, 1.9]] as const) {
      a.edge[i] = 0;
      a.along[i] = along;
      a.direction[i] = 1;
      a.offset[i] = 0;
      a.preferredSpeed[i] = speed;
      a.speed[i] = speed;
    }
    let closest = Infinity;
    for (let k = 0; k < 600; k++) {
      sim.step(1 / 60, src, 1);
      closest = Math.min(closest, Math.hypot(a.x[0]! - a.x[1]!, a.z[0]! - a.z[1]!));
    }
    expect(closest).toBeGreaterThan(0.45); // never through each other (radii 0.3 each)
    expect(a.along[1]).toBeGreaterThan(a.along[0]!); // and it got past
  });

  it("waits at a closed crossing and goes when it opens", () => {
    const sim = new CrowdSim(graph(), [walker], { capacity: 2000, seed: 4, density: 3, range: 400, maxSpawnsPerStep: 2000 });
    const g = sim.lanes;
    const crossings: number[] = [];
    for (let e = 0; e < g.edgeCount; e++) if (g.edgeFlags[e]! & LANE_FLAGS.CROSSING) crossings.push(e);
    for (const e of crossings) sim.setEdgeClosed(e, true);
    sim.step(1 / 30, centre, 1);
    const a = sim.agents;
    const onCrossing = () => {
      let n = 0;
      for (let i = 0; i < a.count; i++) if (a.state[i] !== AGENT_STATE.FREE && crossings.includes(a.edge[i]!)) n++;
      return n;
    };
    for (let k = 0; k < 3000 && onCrossing() > 0; k++) sim.step(1 / 30, centre, 1); // those spawned on one walk off
    for (let k = 0; k < 900; k++) sim.step(1 / 30, centre, 1);
    expect(onCrossing()).toBe(0);
    let waiting = 0;
    for (let i = 0; i < a.count; i++) if (a.state[i] === AGENT_STATE.WAITING) {
      waiting++;
      expect(a.speed[i]).toBeLessThan(0.05);
    }
    expect(waiting).toBeGreaterThan(0);
    for (const e of crossings) sim.setEdgeClosed(e, false);
    for (let k = 0; k < 300; k++) sim.step(1 / 30, centre, 1);
    expect(onCrossing()).toBeGreaterThan(0);
  });

  it("plays clips by speed at a rate that keeps feet planted, crossfading in 0.25 s", () => {
    const sim = new CrowdSim(graph(), [walker], { capacity: 1, seed: 3, density: 1, range: 400, maxSpawnsPerStep: 1 });
    sim.step(1 / 60, centre, 1);
    const a = sim.agents;
    a.preferredSpeed[0] = 1.3;
    a.speed[0] = 1.3;
    for (let k = 0; k < 30; k++) sim.step(1 / 60, centre, 1);
    expect([a.clipA[0], a.blend[0]]).toEqual([1, 0]); // walk
    let p = a.phaseA[0]!;
    sim.step(0.11, centre, 1);
    expect((a.phaseA[0]! - p + 1) % 1).toBeCloseTo(0.1, 4); // 0.11 s of a 1.1 s cycle at rate 1
    a.preferredSpeed[0] = 0.65;
    a.speed[0] = 0.65;
    p = a.phaseA[0]!;
    sim.step(0.11, centre, 1);
    expect((a.phaseA[0]! - p + 1) % 1).toBeCloseTo(0.05, 4); // half speed: half the rate
    a.preferredSpeed[0] = 3.5; // run: a crossfade
    a.speed[0] = 3.5;
    sim.step(0.01, centre, 1);
    expect([a.clipA[0], a.clipB[0]]).toEqual([1, 3]);
    expect(a.blend[0]).toBeGreaterThan(0);
    expect(a.phaseB[0]).toBeCloseTo(a.phaseA[0]!, 1); // footfalls kept between moving clips
    for (let k = 0; k < 30; k++) sim.step(0.01, centre, 1);
    expect([a.clipA[0], a.blend[0]]).toEqual([3, 0]);
    a.preferredSpeed[0] = 0; // stop: idle
    for (let k = 0; k < 120; k++) sim.step(1 / 60, centre, 1);
    expect(a.clipA[0]).toBe(0);
  });

  it("tiers agents by distance with 10 % hysteresis", () => {
    const sim = new CrowdSim(graph(), [walker], { capacity: 1, seed: 8, density: 1, range: 1000, maxSpawnsPerStep: 1 });
    sim.step(1 / 60, centre, 1);
    const a = sim.agents;
    a.preferredSpeed[0] = 0;
    a.speed[0] = 0;
    const at = (d: number) => {
      sim.step(1 / 60, new Float64Array([a.x[0]! + d, a.y[0]!, a.z[0]!]), 1);
      return a.tier[0];
    };
    expect(at(10)).toBe(1);
    expect(at(41)).toBe(1); // past 40 but within 44
    expect(at(45)).toBe(2);
    expect(at(37)).toBe(2); // back inside 40, not yet 36
    expect(at(35)).toBe(1);
    expect(at(300)).toBe(4);
    expect(at(450)).toBe(TIER_NOT_DRAWN);
    expect(sim.stats.byTier[5]).toBe(1);
  });

  it("allocates nothing in a steady step of a thousand agents", async () => {
    const sim = new CrowdSim(graph(), [walker, { ...walker, weight: 0.5, radius: 0.32 }], { capacity: 4000, seed: 11, density: 4, range: 200, maxSpawnsPerStep: 4000 });
    // Long enough for V8 to have seen every path (edge ends, crossings, spawns) and settle its optimised code.
    for (let k = 0; k < 1500; k++) sim.step(1 / 60, centre, 1);
    expect(sim.stats.agents).toBeGreaterThan(500);
    const run = () => {
      for (let k = 0; k < 60; k++) sim.step(1 / 60, centre, 1);
    };
    run();
    const runs: string[] = [];
    for (let k = 0; k < 5; k++) runs.push(JSON.stringify(await allocationsIn(/crowds\/runtime\/(sim|grid|lanes)\.ts/, run)));
    expect(runs, runs.join("\n")).toContain("[]");
  });
});
