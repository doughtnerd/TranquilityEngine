// The crowd's upload (ADR 0786 §4.3): a row per agent slot (stable rows for motion vectors), reused slots flagged new,
// render space, promoted and undrawn agents hidden, shadow flags by tier, and no allocation per frame.
import { describe, expect, it } from "vitest";
import { CrowdFrame } from "../../../engine/render/crowds/frames";
import { AGENT_FLAGS, readAgentRow, type AgentRowValues } from "../../../engine/render/crowds/layout";
import { allocationsIn } from "../../../engine/tests/allocationProfile";
import { TIER_NOT_DRAWN } from "./sim";
import { AGENT_STATE, createCrowdAgents } from "./types";
import { CrowdUpload } from "./upload";

function agents() {
  const a = createCrowdAgents(8);
  const put = (i: number, state: number, tier: number, x: number) => {
    a.state[i] = state;
    a.tier[i] = tier;
    a.x[i] = x;
    a.y[i] = 1.5;
    a.z[i] = -2048.25;
    a.heading[i] = 0.5;
    a.clipA[i] = 1;
    a.clipB[i] = 2;
    a.phaseA[i] = 0.25;
    a.phaseB[i] = 0.75;
    a.blend[i] = 0.5;
    a.variant[i] = 3;
    a.archetype[i] = 1;
  };
  put(0, AGENT_STATE.WALKING, 1, 4096.5);
  put(1, AGENT_STATE.FREE, 1, 0);
  put(2, AGENT_STATE.WAITING, 3, 4100);
  put(3, AGENT_STATE.WALKING, TIER_NOT_DRAWN, 9000);
  put(4, AGENT_STATE.PROMOTED, 0, 4097);
  put(5, AGENT_STATE.WALKING, 2, 4098);
  a.count = 6;
  return a;
}

describe("CrowdUpload", () => {
  const r = {} as AgentRowValues;
  const flagsOf = (frame: CrowdFrame, i: number) => readAgentRow(frame.f32, frame.u32, i, r).flags;

  it("writes each slot at its own row relative to the origin, hides promoted, free and undrawn ones and flags casters by tier", () => {
    const frame = new CrowdFrame(8, []);
    const origin = Float64Array.of(4096, 0, -2048);
    const up = new CrowdUpload(8);
    expect(up.write(agents(), frame, origin, 1)).toBe(6);
    expect(frame.count).toBe(6);
    expect(frame.version).toBe(1);
    expect([...frame.origin]).toEqual([4096, 0, -2048]);
    const rows = [0, 1, 2, 3, 4, 5].map((i) => ({ ...readAgentRow(frame.f32, frame.u32, i, r) }));
    const N = AGENT_FLAGS.NEW;
    expect([0, 2, 4, 5].map((i) => [rows[i]!.x, rows[i]!.tier, rows[i]!.flags])).toEqual([
      [0.5, 1, AGENT_FLAGS.CASTS | N],
      [4, 3, N],
      [1, 0, AGENT_FLAGS.HIDDEN | AGENT_FLAGS.CASTS | N],
      [2, 2, N],
    ]);
    // The free slot and the agent past the draw range keep their rows, hidden.
    expect([rows[1]!.flags, rows[3]!.flags]).toEqual([AGENT_FLAGS.HIDDEN, AGENT_FLAGS.HIDDEN]);
    expect(rows[0]).toMatchObject({ y: 1.5, z: -0.25, clipA: 1, clipB: 2, phaseA: 0.25, phaseB: 0.75, variant: 3, archetype: 1, fade: 1 });
    // `all` shadows: tier 2 casts too; the same agents again are no longer new.
    up.write(agents(), frame, origin, 2);
    expect(flagsOf(frame, 5)).toBe(AGENT_FLAGS.CASTS);
    expect(flagsOf(frame, 0)).toBe(AGENT_FLAGS.CASTS);
  });

  it("keeps an agent at its row when agents before it go (motion vectors read last frame's row i as the same agent)", () => {
    const a = agents(), frame = new CrowdFrame(8, []), up = new CrowdUpload(8), origin = new Float64Array(3);
    up.write(a, frame, origin, 1);
    const before = readAgentRow(frame.f32, frame.u32, 5, r).x;
    a.state[0] = AGENT_STATE.FREE;
    a.state[2] = AGENT_STATE.FREE;
    up.write(a, frame, origin, 1);
    expect(readAgentRow(frame.f32, frame.u32, 5, r).x).toBe(before);
    expect(flagsOf(frame, 5) & AGENT_FLAGS.NEW).toBe(0);
    expect(flagsOf(frame, 0)).toBe(AGENT_FLAGS.HIDDEN);
  });

  it("flags an agent new when its slot was freed and reused, or held nothing drawn last frame", () => {
    const a = agents(), frame = new CrowdFrame(8, []), up = new CrowdUpload(8), origin = new Float64Array(3);
    up.write(a, frame, origin, 1);
    up.write(a, frame, origin, 1);
    expect(flagsOf(frame, 0) & AGENT_FLAGS.NEW).toBe(0);
    // Slot 0 released and respawned within one step: its generation moved.
    a.generation[0] = a.generation[0]! + 1;
    // Slot 3 walks into the draw range.
    a.tier[3] = 4;
    up.write(a, frame, origin, 1);
    expect(flagsOf(frame, 0) & AGENT_FLAGS.NEW).toBe(AGENT_FLAGS.NEW);
    expect(flagsOf(frame, 3) & AGENT_FLAGS.NEW).toBe(AGENT_FLAGS.NEW);
    expect(flagsOf(frame, 2) & AGENT_FLAGS.NEW).toBe(0);
    // Past the high-water mark and back: new again.
    a.count = 2;
    up.write(a, frame, origin, 1);
    a.count = 6;
    up.write(a, frame, origin, 1);
    expect(flagsOf(frame, 5) & AGENT_FLAGS.NEW).toBe(AGENT_FLAGS.NEW);
  });

  it("stops at the frame's capacity", () => {
    const frame = new CrowdFrame(2, []);
    expect(new CrowdUpload(8).write(agents(), frame, new Float64Array(3), 1)).toBe(2);
  });

  it("allocates nothing", async () => {
    const a = createCrowdAgents(4000);
    for (let i = 0; i < 4000; i++) {
      a.state[i] = AGENT_STATE.WALKING;
      a.tier[i] = 1 + (i % 4);
      a.x[i] = i * 0.37;
      a.z[i] = -i * 0.11;
    }
    a.count = 4000;
    const frame = new CrowdFrame(4000, []);
    const origin = Float64Array.of(1024, 0, 0);
    const up = new CrowdUpload(4000);
    const run = () => {
      for (let k = 0; k < 60; k++) up.write(a, frame, origin, 1);
    };
    for (let k = 0; k < 20; k++) run();
    const runs: string[] = [];
    for (let k = 0; k < 5; k++) runs.push(JSON.stringify(await allocationsIn(/crowds\/runtime\/upload\.ts|render\/crowds\/layout\.ts/, run)));
    expect(runs, runs.join("\n")).toContain("[]");
  });
});
