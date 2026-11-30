// ADR 0567: the snapshot lanes' next segment, planned from a snapshot player through `planSnapshotSegment`.
import { describe, expect, it } from "vitest";
import type { ParameterDef } from "./parameters";
import { dbToGain } from "./project/gain";
import { SnapshotPlayer } from "./project/snapshotPlayer";
import type { Snapshot } from "./project/types";
import { planSnapshotSegment, SNAPSHOT_SEGMENT_MS } from "./snapshotSegment";

const snap = (s: Partial<Snapshot> & { name: string }): Snapshot => ({
  folder: "", start: { kind: "code" }, fadeInMs: 1000, fadeOutMs: 1000, holdMs: 0, priority: 0, combine: "override", buses: {}, effects: {}, ...s,
});
const PARAMS: ParameterDef[] = [];
const noBase = () => undefined;

describe("planSnapshotSegment", () => {
  it("a settled blend never ends and its gain is the blend's", () => {
    const p = new SnapshotPlayer();
    p.configure([snap({ name: "Base", start: { kind: "base" }, buses: { Music: -6 } })], PARAMS);
    const seg = planSnapshotSegment(p, 2, 0, false, noBase, 4);
    expect(seg.end).toBe(Number.POSITIVE_INFINITY);
    expect(seg.seconds).toBe(0);
    expect(seg.gain("Music")).toBeCloseTo(dbToGain(-6), 9);
    expect(seg.gain("SFX")).toBe(1);
    expect(seg.gainNow("Music")).toBeNull();
  });

  it("during a fade, the gain heads for the next break while the segment steps by SNAPSHOT_SEGMENT_MS", () => {
    const p = new SnapshotPlayer();
    p.configure([snap({ name: "A", buses: { Music: -12 }, fadeInMs: 1000 })], PARAMS);
    p.start("A", 10);
    const seg = planSnapshotSegment(p, 10.25, 0, true, noBase, 4);
    expect(seg.end).toBeCloseTo(10.25 + SNAPSHOT_SEGMENT_MS / 1000, 9);
    expect(seg.seconds).toBeCloseTo(SNAPSHOT_SEGMENT_MS / 1000, 9);
    expect(seg.gainSeconds).toBeCloseTo(0.75, 9);
    expect(seg.gain("Music")).toBeCloseTo(dbToGain(-12), 6);
    expect(seg.gainNow("Music")).toBeCloseTo(dbToGain(-3), 6);
  });

  it("a definition edit's minimum stretches both steps, and gains are capped", () => {
    const p = new SnapshotPlayer();
    p.configure([snap({ name: "Loud", start: { kind: "base" }, buses: { Music: 24 } })], PARAMS);
    const seg = planSnapshotSegment(p, 0, 0.02, false, noBase, 4);
    expect(seg.seconds).toBe(0.02);
    expect(seg.gainSeconds).toBe(0.02);
    expect(seg.gain("Music")).toBe(4);
  });
});
