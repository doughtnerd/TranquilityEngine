// The Profiler screen's data reader over the fixture capture, opened through the real reader and the capture Worker's
// handler run in process: the tracks it plans from what the capture holds, the voices and their statuses, the messages
// in time order, the bus lines in dB, the parameter line and the cursor's marker targets.
import { describe, expect, it } from "vitest";
import { CaptureSource } from "../../../plugins/audio/editor/mix/profilerSource";
import { inProcessWorker } from "../../../plugins/audio/editor/mix/tracks/cpuCountersTestSupport";
import { metaTarget, ProfilerDataReader } from "./profilerData";
import { fixtureCapture } from "./profilerFixture";

async function openFixture(): Promise<CaptureSource> {
  return CaptureSource.openFile(fixtureCapture().slice().buffer, { worker: inProcessWorker() });
}

describe("the Profiler's data reader", () => {
  it("plans the tracks the fixture has data for, in the prototype's order", async () => {
    const source = await openFixture();
    const data = await new ProfilerDataReader(source).refresh();
    expect(data.tracks.map((t) => t.label)).toEqual(["Load", "Effects", "Memory", "Bus · Music", "Bus · Vehicles", "Bus · Dialogue", "Voices", "Game · Speed"]);
    expect(data.load!.cap.values[0]).toBe(4);
    // Music is ducked by 6 dB from 4 s to 7 s: -6 dB authored, -12 dB while ducked.
    const music = data.buses.get(1)!;
    const at = (t: number) => music.values[Array.from(music.times).filter((x) => x <= t).length - 1]!;
    expect(at(2)).toBeCloseTo(-6.02, 1);
    expect(at(5)).toBeCloseTo(-12.04, 1);
    expect(Array.from(data.parameters.get("Speed")!.values)).toEqual([20, 80, 118]);
    source.close();
  });

  it("reads the memory track: the clip arena from STATUS and the Forest package's memory from its PKG events (ADR 0351 §6)", async () => {
    const source = await openFixture();
    const m = (await new ProfilerDataReader(source).refresh()).memory!;
    const at = (s: { times: ArrayLike<number>; values: ArrayLike<number> }, t: number) => s.values[Array.from(s.times).filter((x) => x <= t).length - 1]!;
    expect(at(m.arena, 0.1)).toBe(2048 * 1024);
    expect(at(m.arena, 2)).toBe((2048 + 3 * 64 + 880) * 1024);
    expect(at(m.arena, 11)).toBe((2048 + 64) * 1024);
    expect(Array.from(m.packages.times)).toEqual([1.2, 9]);
    expect(Array.from(m.packages.values)).toEqual([901_120, 0]);
    expect(m.marks.map((k) => [k.time, k.kind, k.text])).toEqual([[1.2, "loaded", "Forest loaded · 880 KB"], [9, "unload", "Forest unloaded"]]);
    expect(m.peakPackages).toBe(901_120);
    expect(m.unknownPackages).toEqual([]);
    source.close();
  });

  it("a take's pictures from its source plan the Picture track first; a capture has none", async () => {
    const source = await openFixture();
    expect((await new ProfilerDataReader(source).refresh()).frames).toEqual([]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const frames = [{ t: 0, width: 320, height: 180, jpeg }, { t: 1, width: 320, height: 180, jpeg }];
    // The same source answering pictures, as the capture Worker does for a take file.
    const take = Object.assign(Object.create(source) as CaptureSource, { frames: async () => frames });
    const data = await new ProfilerDataReader(take).refresh();
    expect(data.tracks[0]).toEqual({ id: "picture", kind: "picture", label: "Picture" });
    expect(data.frames).toEqual(frames);
    source.close();
  });

  it("reads the voices with their statuses, and the messages in time order", async () => {
    const source = await openFixture();
    const data = await new ProfilerDataReader(source).refresh();
    const statuses = data.voices.map((v) => `${v.clipName}:${v.status}`);
    expect(statuses).toContain("impact_01.wav:stolen");
    expect(statuses).toContain("boost.wav:blocked");
    expect(statuses).toContain("vo_rider_07.wav:missing");
    expect(data.voices.find((v) => v.clipName === "music_explore.ogg")!.busName).toBe("Music");
    const times = data.messages.map((m) => m.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(data.messages.map((m) => m.text)).toEqual(expect.arrayContaining(["Marker: Boss spawned", "Music Explore → Combat", "Missing file vo_rider_07.wav"]));
    // Shift+arrows reach the marker and every warning.
    expect(data.targets.marker.length).toBe(data.marks.length);
    expect(data.targets.status.length).toBeGreaterThan(100);
    source.close();
  });

  it("reads a long capture whose events don't fit in one call's arguments (200,000 parameter changes)", async () => {
    const source = await openFixture();
    const all = await source.events(0);
    const param = all.events.find((e) => e.event.type === "parameter")!;
    const n = 200_000;
    const many = Array.from({ length: n }, (_, i) => ({ ...param, seconds: source.startSeconds + (i / n) * 10 }));
    // The same source answering a long capture's events in one page, as the capture Worker does for a stored file.
    const long = Object.assign(Object.create(source) as CaptureSource, { events: async (from: number) => (from === 0 ? { events: many, next: 1 } : { events: [], next: 1 }) });
    const data = await new ProfilerDataReader(long).refresh();
    expect(data.parameters.get("Speed")!.values.length).toBeGreaterThan(0);
    source.close();
  });

  it("reads a loudness target from the capture's META leniently", () => {
    expect(metaTarget({ name: "Console", integrated: -23, tolerance: 1, truePeak: -1 })).toEqual({ name: "Console", integrated: -23, tolerance: 1, truePeak: -1 });
    expect(metaTarget({ integrated: -16 })).toEqual({ integrated: -16, tolerance: 2, truePeak: -1 });
    expect(metaTarget(null)).toBeNull();
    expect(metaTarget({ integrated: "loud" })).toBeNull();
  });
});
