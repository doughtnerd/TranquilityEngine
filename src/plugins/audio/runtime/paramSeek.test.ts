// ADR 0525: the parameter seek law, and the fallback's `TsAutomation` stepping it (a frame with no time moves nothing).
import { describe, expect, it } from "vitest";
import type { AudioVoice } from "./backend";
import { AutoTarget, TsAutomation } from "./automation";
import { seekToward } from "./paramSeek";

describe("seekToward (ADR 0525)", () => {
  it("moves linearly at the seek speed, never past the target, either way", () => {
    expect(seekToward(0, 1, 2, 0.25)).toBe(0.5);
    expect(seekToward(1, 0, 2, 0.25)).toBe(0.5);
    expect(seekToward(0, 1, 2, 0.5)).toBe(1);
    expect(seekToward(0, 1, 2, 9)).toBe(1);
  });

  it("jumps without a positive seek, and moves nothing without time", () => {
    expect(seekToward(0, 1, 0, 0.25)).toBe(1);
    expect(seekToward(0, 1, Number.NaN, 0.25)).toBe(1);
    expect(seekToward(0, 1, 2, 0)).toBe(0);
    expect(seekToward(0, 1, 2, -1)).toBe(0);
    expect(seekToward(0, 1, 2, Number.NaN)).toBe(0);
    expect(seekToward(0.5, 0.5, 2, 0)).toBe(0.5);
  });
});

describe("TsAutomation's parameter seek (ADR 0525)", () => {
  function rig() {
    const ts = new TsAutomation();
    ts.defineCurve(0, [[0, 0], [1, 1]]);
    const v = { id: 1, playing: true, volume: [] as number[], setVolume(x: number) { v.volume.push(x); }, setPitch() {} };
    ts.bindVoice(v as unknown as AudioVoice, 0, [{ param: { global: true, slot: 0 }, curve: 0, target: AutoTarget.Volume }], { volume: 1, pitch: 1 });
    return { ts, v };
  }

  it("keeps a seeking parameter where it is over a frame of no time (it used to jump to its target)", () => {
    const { ts, v } = rig();
    ts.setParam(0, 0, 1, 1); // from 0 toward 1 at 1/s
    ts.update(0.25);
    expect(v.volume.at(-1)).toBeCloseTo(0.25, 12);
    ts.update(0);
    expect(v.volume.at(-1)).toBeCloseTo(0.25, 12);
    ts.update(0.25);
    expect(v.volume.at(-1)).toBeCloseTo(0.5, 12);
  });
});
