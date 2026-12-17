// The night-city partition station's samples (ADR 0786 §1.10, samples/nightcity/scripts/bench/partitionReport.ts): a
// spike is a frame over twice the view's median that the streaming service counted over its budget, and nothing else;
// the summary reads its buffers in place, so sampling allocates nothing.
import { describe, expect, it } from "vitest";
import { SPIKE, StreamSamples } from "../../../samples/nightcity/scripts/bench/partitionReport";

describe("partition station samples", () => {
  it("counts the over-budget frames, and as spikes only those over twice the median", () => {
    const s = new StreamSamples(10);
    // Eight steady frames, a slow frame the service didn't count (a GC, the GPU), and a slow one it did.
    for (let i = 0; i < 8; i++) s.add(10, 0.5, i === 3 ? 2 : 0, i === 5);
    s.add(35, 0.2, 0, false);
    s.add(30, 6, 4, true);
    const r = s.report();
    expect(SPIKE).toBe(2);
    expect(r.overBudget).toBe(2); // frame 5 (not slow) and the last
    expect(r.spikes).toBe(1); // only the last: slow and the service's
    expect(r.frameMax).toBe(35);
    expect(r.streamingMs).toEqual({ p50: 0.5, max: 6 });
    expect(r.cellsPending).toEqual({ p50: 0, max: 4 });
  });

  it("drops frames past its capacity and reports nothing for an empty view", () => {
    const s = new StreamSamples(2);
    for (let i = 0; i < 5; i++) s.add(10, 1, 0, true);
    expect(s.count).toBe(2);
    expect(new StreamSamples(4).report()).toEqual({ frameMax: 0, streamingMs: { p50: 0, max: 0 }, cellsPending: { p50: 0, max: 0 }, overBudget: 0, spikes: 0 });
  });
});
