// ADR 0786 §4.6 (T25): crowd shadows' decisions, run as the JavaScript of the KSL the culling compiles (which agents a
// pass bins), and the box around the casting agents the shadow casters are given.
import { describe, expect, it } from "vitest";
import { AGENT_FLAGS, AGENT_WORDS, writeAgentRow } from "./layout";
import { CROWD_PASS, CROWD_SHADOW_RULES, CrowdCasterBounds } from "./shadows";

const skips = CROWD_SHADOW_RULES.js().fn("crowdSkipsPass") as unknown as (flags: number, casters: number) => boolean;

describe("crowd shadows (ADR 0786 §4.6, T25)", () => {
  it("draws every shown agent in a view, and only those marked to cast in a casters pass", () => {
    const { HIDDEN, CASTS } = AGENT_FLAGS;
    expect([0, CASTS, HIDDEN, HIDDEN | CASTS].map((f) => skips(f, CROWD_PASS.VIEW))).toEqual([false, false, true, true]);
    expect([0, CASTS, HIDDEN, HIDDEN | CASTS].map((f) => skips(f, CROWD_PASS.CASTERS))).toEqual([true, false, true, true]);
  });

  it("bounds the casting agents' capsules, and says when the box changed", () => {
    const rows = new ArrayBuffer(4 * AGENT_WORDS.WORDS * 4);
    const f32 = new Float32Array(rows), u32 = new Uint32Array(rows);
    writeAgentRow(f32, u32, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, AGENT_FLAGS.CASTS);
    writeAgentRow(f32, u32, 1, -3, 1, 5, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, AGENT_FLAGS.CASTS);
    writeAgentRow(f32, u32, 2, 100, 0, 100, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0); // doesn't cast
    writeAgentRow(f32, u32, 3, -100, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, AGENT_FLAGS.CASTS | AGENT_FLAGS.HIDDEN); // promoted
    const bounds = new CrowdCasterBounds();
    const capsule = { radius: 0.5, height: 2 };
    expect(bounds.update(f32, u32, 4, capsule)).toBe(true);
    expect(bounds.casters).toBe(2);
    expect([...bounds.box]).toEqual([-3.5, 0, 1.5, 1.5, 3, 5.5]);
    expect(bounds.update(f32, u32, 4, capsule)).toBe(false);
    // None casts: empty.
    expect(bounds.update(f32, u32, 0, capsule)).toBe(true);
    expect(bounds.box[0]! > bounds.box[3]!).toBe(true);
  });
});
