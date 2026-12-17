import { describe, expect, it } from "vitest";
import { createCrowdAgents, AGENT_STATE, CROWD_LANES_FORMAT, LANE_FLAGS } from "../runtime/types";
import { agentTierSegments, laneSegments } from "./crowdsView";

describe("crowd debug views", () => {
  it("splits lanes into walkable edges, crossings and closed crossings", () => {
    const s = laneSegments({
      format: CROWD_LANES_FORMAT,
      nodes: [[0, 0, 0], [10, 0, 0], [10, 0, 10]],
      edges: [[0, 1, 2], [1, 2, 3, LANE_FLAGS.CROSSING], [2, 0, 3, LANE_FLAGS.CROSSING | LANE_FLAGS.CLOSED], [0, 9, 2]],
      agentsPerMetre: 1,
    });
    expect(Array.from(s.walk)).toEqual([0, 0.05, 0, 10, 0.05, 0].map(Math.fround));
    expect(s.crossings.length).toBe(6);
    expect(s.closed.length).toBe(6);
  });

  it("marks live agents by tier, not drawn apart", () => {
    const a = createCrowdAgents(4);
    a.count = 4;
    const put = (i: number, state: number, tier: number, x: number) => { a.state[i] = state; a.tier[i] = tier; a.x[i] = x; };
    put(0, AGENT_STATE.WALKING, 1, 5);
    put(1, AGENT_STATE.FREE, 1, 6);
    put(2, AGENT_STATE.PROMOTED, 0, 7);
    put(3, AGENT_STATE.WALKING, 255, 8);
    const out = agentTierSegments(a);
    expect(out.map((s) => s.length / 12)).toEqual([1, 1, 0, 0, 0, 1]);
    expect(out[1]![0]).toBeCloseTo(4.7);
    expect(out[1]![1]).toBe(1);
  });
});
