// The crowd's upload (ADR 0786 §4.3): rows for drawn agents only, render space, promoted agents hidden, shadow flags by
// tier, and no allocation per frame.
import { describe, expect, it } from "vitest";
import { CrowdFrame } from "../../../engine/render/crowds/frames";
import { AGENT_FLAGS, readAgentRow, type AgentRowValues } from "../../../engine/render/crowds/layout";
import { allocationsIn } from "../../../engine/tests/allocationProfile";
import { TIER_NOT_DRAWN } from "./sim";
import { AGENT_STATE, createCrowdAgents } from "./types";
import { writeCrowdFrame } from "./upload";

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

describe("writeCrowdFrame", () => {
  it("writes drawn agents relative to the origin, hides promoted ones and flags casters by tier", () => {
    const frame = new CrowdFrame(8, []);
    const origin = Float64Array.of(4096, 0, -2048);
    expect(writeCrowdFrame(agents(), frame, origin, 1)).toBe(4);
    expect(frame.count).toBe(4);
    expect(frame.version).toBe(1);
    expect([...frame.origin]).toEqual([4096, 0, -2048]);
    const r = {} as AgentRowValues;
    const rows = [0, 1, 2, 3].map((i) => ({ ...readAgentRow(frame.f32, frame.u32, i, r) }));
    expect(rows.map((v) => [v.x, v.tier, v.flags])).toEqual([
      [0.5, 1, AGENT_FLAGS.CASTS],
      [4, 3, 0],
      [1, 0, AGENT_FLAGS.HIDDEN | AGENT_FLAGS.CASTS],
      [2, 2, 0],
    ]);
    expect(rows[0]).toMatchObject({ y: 1.5, z: -0.25, clipA: 1, clipB: 2, phaseA: 0.25, phaseB: 0.75, variant: 3, archetype: 1, fade: 1 });
    // `all` shadows: tier 2 casts too.
    writeCrowdFrame(agents(), frame, origin, 2);
    expect(readAgentRow(frame.f32, frame.u32, 3, r).flags).toBe(AGENT_FLAGS.CASTS);
  });

  it("stops at the frame's capacity", () => {
    const frame = new CrowdFrame(2, []);
    expect(writeCrowdFrame(agents(), frame, new Float64Array(3), 1)).toBe(2);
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
    const run = () => {
      for (let k = 0; k < 60; k++) writeCrowdFrame(a, frame, origin, 1);
    };
    for (let k = 0; k < 20; k++) run();
    const runs: string[] = [];
    for (let k = 0; k < 5; k++) runs.push(JSON.stringify(await allocationsIn(/crowds\/runtime\/upload\.ts|render\/crowds\/layout\.ts/, run)));
    expect(runs, runs.join("\n")).toContain("[]");
  });
});
