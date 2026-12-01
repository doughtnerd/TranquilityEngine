// The Profiler screen's store and recorder through their interfaces: opening a project capture over the in-process
// capture Worker, the cursor keys and seeks, selecting a voice, a refused file; and the recorder's flow over a fake
// `Audio.capture` (start, stop, the take's bytes written into the captures folder and opened).
import { describe, expect, it, vi } from "vitest";
import { CaptureSource } from "../../../plugins/audio/editor/mix/profilerSource";
import { inProcessWorker } from "../../../plugins/audio/editor/mix/tracks/cpuCountersTestSupport";
import { assembleCapture } from "../../../plugins/audio/runtime/capture/assemble";
import { SAMPLE_HEADER, SAMPLE_META } from "../../../plugins/audio/runtime/capture/testSupport";
import { CaptureRecorder, recorderStatus, type RecorderSeams } from "./captureRecorder";
import { fixtureCapture } from "./profilerFixture";
import { ProfilerStore } from "./profilerStore";
import { whyNotRecord } from "./RecordButton";
import { clockText, extent, linePath, pct, stepPath, valueAt, wholeCapture } from "./timelineGeometry";

function store(files: Record<string, Uint8Array> = { "recordings/run.sporesample": fixtureCapture() }) {
  return new ProfilerStore({
    open: (bytes) => CaptureSource.openFile(bytes, { worker: inProcessWorker() }),
    readFile: async (path) => {
      const f = files[path];
      if (!f) throw new Error(`${path} isn't in the project.`);
      return f.slice().buffer;
    },
  });
}

describe("the Profiler store", () => {
  it("opens a project capture, reads its data and the state at the cursor", async () => {
    const s = store();
    expect(await s.openPath("recordings/run.sporesample")).toBe(true);
    expect(s.state.value).toEqual({ kind: "open", origin: "file", path: "recordings/run.sporesample", title: "run", replayOf: null, take: false });
    expect(s.data.value!.tracks.length).toBeGreaterThan(0);
    s.seekTo(5);
    await vi.waitFor(() => expect(s.readouts.value.map((r) => r.name)).toEqual(["Music", "Vehicles", "Dialogue"]));
    expect(s.cursor.value).toBe(5);
    expect(s.readouts.value[0]!.lanes.map((l) => l.reason)).toEqual(["ducked"]);
  });

  it("steps with the arrows and jumps to markers and warnings with Shift", async () => {
    const s = store();
    await s.openPath("recordings/run.sporesample");
    expect(s.key("stepBack")).toBe(false);
    expect(s.key("stepForward")).toBe(true);
    expect(s.cursor.value).toBeGreaterThan(0);
    const marks = s.data.value!.targets.marker;
    expect(s.key("markerForward")).toBe(true);
    expect(s.cursor.value).toBe(marks[0]);
    expect(s.key("markerForward")).toBe(true);
    expect(s.cursor.value).toBe(marks[1]);
    expect(s.key("markerBack")).toBe(true);
    expect(s.cursor.value).toBe(marks[0]);
  });

  it("selects a voice and seeks to its start; a refused file says why and leaves nothing open", async () => {
    const s = store({ "recordings/run.sporesample": fixtureCapture(), "recordings/bad.sporesample": new Uint8Array([1, 2, 3]) });
    await s.openPath("recordings/run.sporesample");
    const stolen = s.data.value!.voices.find((v) => v.status === "stolen")!;
    s.select(stolen.key, true);
    expect(s.selectedVoice.value).toBe(stolen);
    expect(s.cursor.value).toBe(stolen.start);
    expect(await s.openPath("recordings/bad.sporesample")).toBe(false);
    expect(s.state.value.kind).toBe("failed");
    expect(s.state.value.kind === "failed" && s.state.value.message).toMatch(/Not a Myco capture file/);
    expect(s.data.value).toBeNull();
    expect(s.selectedVoice.value).toBeNull();
  });

  it("closes the capture file when another project opens, so the same path there is read afresh", async () => {
    const files = { "recordings/run.sporesample": fixtureCapture() };
    const read = vi.fn(async (path: string) => files[path as keyof typeof files]!.slice().buffer);
    const s = new ProfilerStore({ open: (bytes) => CaptureSource.openFile(bytes, { worker: inProcessWorker() }), readFile: read });
    await s.openPath("recordings/run.sporesample");
    s.projectChanged();
    expect(s.state.value).toEqual({ kind: "none" });
    expect(s.data.value).toBeNull();
    expect(await s.openPath("recordings/run.sporesample")).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps a live recording of the Studio's runtime when another project opens", async () => {
    const live = await CaptureSource.openLive(assembleCapture(SAMPLE_HEADER, SAMPLE_META, []).slice().buffer, { worker: inProcessWorker() });
    const s = store();
    await s.openLive(live, "Recording the Studio");
    s.projectChanged();
    expect(s.state.value).toMatchObject({ kind: "open", origin: "live" });
    live.close();
  });

  it("a capture that opens but can't be read fails, closes its source and leaves nothing open", async () => {
    let opened: CaptureSource | null = null;
    const close = vi.fn();
    const s = new ProfilerStore({
      open: async (bytes) => {
        const real = await CaptureSource.openFile(bytes, { worker: inProcessWorker() });
        opened = real;
        // The Worker refuses the events read (a damaged event block).
        return Object.assign(Object.create(real) as CaptureSource, { events: async () => Promise.reject(new Error("bad event block")), close: () => (close(), real.close()) });
      },
      readFile: async () => fixtureCapture().slice().buffer,
    });
    expect(await s.openPath("recordings/run.sporesample")).toBe(false);
    expect(s.state.value).toMatchObject({ kind: "failed", message: "bad event block" });
    expect(opened).not.toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
    expect(s.source).toBeNull();
    expect(s.key("stepForward")).toBe(false);
  });

  it("says which take a replay capture came from (META replayOf)", async () => {
    const take = { path: "recordings/canyon_run_01.sporesample", audioHash: "5f3a90c1" };
    const s = store({ "recordings/replay.sporesample": fixtureCapture(undefined, take) });
    await s.openPath("recordings/replay.sporesample");
    expect(s.state.value).toMatchObject({ kind: "open", replayOf: take });
  });
});

function recorderSeams(over: Partial<RecorderSeams> = {}) {
  const capture = { state: "idle" as const, seconds: 3, start: vi.fn(async () => {}), stop: vi.fn() };
  const storeFake = { openLive: vi.fn(async () => {}), refreshLive: vi.fn(async () => {}), openPath: vi.fn(async () => true), close: vi.fn() };
  const seams: RecorderSeams = {
    capture,
    liveHost: null,
    store: storeFake,
    files: () => ["recordings/capture_01.sporesample"],
    fileBytes: vi.fn(async () => new Uint8Array([9])),
    write: vi.fn(async (path: string) => path),
    ...over,
  };
  return { seams, capture, storeFake };
}

describe("the recorder", () => {
  it("records, then on Stop saves into the captures folder under the next free name and opens it", async () => {
    const { seams, capture, storeFake } = recorderSeams();
    const r = new CaptureRecorder(seams);
    await r.start();
    expect(capture.start).toHaveBeenCalled();
    expect(r.state.value.kind).toBe("recording");
    expect(recorderStatus(r.state.value, r.seconds)).toBe("● Recording a new capture · 3.0 s");
    await r.stop();
    expect(capture.stop).toHaveBeenCalled();
    expect(seams.fileBytes).toHaveBeenCalled();
    expect(seams.write).toHaveBeenCalledWith("recordings/capture_02.sporesample", new Uint8Array([9]));
    expect(storeFake.openPath).toHaveBeenCalledWith("recordings/capture_02.sporesample");
    expect(r.state.value).toEqual({ kind: "saved", path: "recordings/capture_02.sporesample" });
  });

  it("reports a save that failed, and never writes into the project", async () => {
    const { seams } = recorderSeams({ fileBytes: async () => Promise.reject(new Error("nothing recorded")) });
    const r = new CaptureRecorder(seams);
    await r.start();
    await r.stop();
    expect(r.state.value).toEqual({ kind: "failed", message: "Couldn't save the capture: nothing recorded" });
    expect(seams.write).not.toHaveBeenCalled();
  });

  it("cancels a start still loading on Stop: nothing saved, and the late start doesn't come back as recording", async () => {
    const named: unknown[] = [];
    const { seams, capture } = recorderSeams({ nameReplay: (t) => named.push(t) });
    let loaded!: () => void;
    capture.start.mockImplementationOnce(() => new Promise<void>((res) => (loaded = res)));
    const r = new CaptureRecorder(seams);
    const starting = r.start();
    expect(r.state.value.kind).toBe("starting");
    await r.stop();
    expect(capture.stop).toHaveBeenCalled();
    expect(r.state.value).toEqual({ kind: "idle" });
    loaded();
    await starting;
    expect(r.state.value).toEqual({ kind: "idle" });
    expect(r.recording).toBe(false);
    expect(seams.fileBytes).not.toHaveBeenCalled(); // no earlier take saved again under a new name
    expect(seams.write).not.toHaveBeenCalled();
    expect(named).toEqual([null, null]);
    await r.start(); // and Record works again
    expect(r.state.value.kind).toBe("recording");
  });

  it("reports a start the core refused", async () => {
    const { seams } = recorderSeams();
    (seams.capture.start as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("the core is unavailable"));
    const r = new CaptureRecorder(seams);
    await r.start();
    expect(r.state.value).toEqual({ kind: "failed", message: "Couldn't start a capture: the core is unavailable" });
  });

  it("names the take that replays while it records in the capture's META, and stops naming it on Stop", async () => {
    const named: unknown[] = [];
    const take = { path: "recordings/HoverBike/canyon_run_01.sporesample", audioHash: "5f3a90c1" };
    const { seams, capture } = recorderSeams({ replaying: () => take, nameReplay: (t) => named.push(t) });
    capture.start.mockImplementation(async () => {
      expect(named).toEqual([take]); // named before the capture's META is made
    });
    const r = new CaptureRecorder(seams);
    await r.start();
    expect(r.replayOf).toEqual(take);
    expect(recorderStatus(r.state.value, r.seconds, r.replayOf)).toBe("● Recording the replay of canyon_run_01 · 3.0 s");
    await r.stop();
    expect(named).toEqual([take, null]);
    expect(r.replayOf).toBeNull();
  });

  it("names nothing when no take replays, or when the start fails", async () => {
    const named: unknown[] = [];
    const { seams } = recorderSeams({ replaying: () => null, nameReplay: (t) => named.push(t) });
    const r = new CaptureRecorder(seams);
    await r.start();
    expect(named).toEqual([null]);
    const failing = recorderSeams({ replaying: () => ({ path: "recordings/a.sporesample", audioHash: "" }), nameReplay: (t) => named.push(t) });
    failing.capture.start.mockRejectedValue(new Error("no core"));
    await new CaptureRecorder(failing.seams).start();
    expect(named.slice(1)).toEqual([{ path: "recordings/a.sporesample", audioHash: "" }, null]);
  });

  it("is offered only while the Studio's runtime plays something", () => {
    expect(whyNotRecord({ playable: false, voices: 0 })).toMatch(/isn't running/);
    expect(whyNotRecord({ playable: true, voices: 0 })).toMatch(/Nothing is playing/);
    expect(whyNotRecord({ playable: true, voices: 2 })).toBeNull();
    // A take replaying (the game session) records even while it sounds nothing of this project (journeys walk 2, J10.3).
    expect(whyNotRecord({ playable: true, voices: 0, replaying: true })).toBeNull();
    expect(whyNotRecord({ playable: false, voices: 0, replaying: true })).toMatch(/isn't running/);
  });
});

describe("the timeline's geometry", () => {
  it("places times, draws reduced lines and held steps, and labels the ruler", () => {
    expect(pct(3, 12)).toBe(25);
    expect(pct(20, 12)).toBe(100);
    const line = { times: [0.2, 1.2, 2], values: [0, 10, 5] };
    expect(linePath(line, wholeCapture(2), 0, 10, 2)).toBe("M250 100 L750 0 L750 50");
    expect(stepPath({ times: [0, 1], values: [0, 1] }, wholeCapture(2), 0, 1)).toBe("M0 100 L500 100 L500 0 L1000 0");
    // A parameter set every frame of a long capture: the path stays as small as a line's, each bucket one upright stroke.
    const n = 200_000;
    const busy = { times: Float64Array.from({ length: n }, (_, i) => (i / n) * 600), values: Float64Array.from({ length: n }, (_, i) => i % 2) };
    const d = stepPath(busy, wholeCapture(600), 0, 1);
    expect(d.split(" ").length / 2).toBeLessThanOrEqual(4 * 500 + 2);
    expect(d.startsWith("M0 100 L0 0")).toBe(true);
    expect(d.endsWith("L1000 0")).toBe(true); // the last value (1) held to the end
    expect(stepPath({ times: [0, 0.5, 1, 1.5, 2, 2.5], values: [0, 1, 0, 1, 1, 0] }, wholeCapture(3), 0, 1, 2)).toBe("M0 100 L0 0 L0 100 L500 100 L500 0 L500 100 L1000 100");
    expect(valueAt(line, 1.5)).toBe(10);
    expect(valueAt(line, -1)).toBeNull();
    expect(extent([3, 3])).toEqual({ min: 2, max: 4 });
    expect(clockText(62.54)).toBe("1:02.5");
    expect(clockText(59.97)).toBe("1:00.0"); // the carry reaches the minute (ADR 0487), never "0:60.0"
  });

  it("draws a zoomed view's lines at the view's own resolution, joined on past its edges (ADR 0661)", () => {
    // A ten-minute ramp, sampled 300 times a second. Over the whole capture the second 300..301 is part of one bucket;
    // zoomed to it, the line climbs across the whole view.
    const n = 180_000;
    const ramp = { times: Float64Array.from({ length: n }, (_, i) => i / 300), values: Float64Array.from({ length: n }, (_, i) => i / 300) };
    const whole = linePath(ramp, wholeCapture(600), 300, 301);
    const zoomed = linePath(ramp, { start: 300, end: 301 }, 300, 301);
    const ys = (d: string) => d.split(/[ML]/).filter(Boolean).map((p) => Number(p.trim().split(" ")[1]));
    const xs = (d: string) => d.split(/[ML]/).filter(Boolean).map((p) => Number(p.trim().split(" ")[0]));
    // Whole: the values inside 300..301 fall in one bucket, a single upright stroke.
    expect(ys(whole).filter((y) => y > 0 && y < 100).length).toBeLessThanOrEqual(2);
    // Zoomed: hundreds of points between the bottom and the top, starting before the view and ending after it.
    expect(ys(zoomed).filter((y) => y > 0 && y < 100).length).toBeGreaterThan(200);
    expect(xs(zoomed)[0]).toBeLessThan(0);
    expect(xs(zoomed).at(-1)).toBeGreaterThan(1000);
    // A view between two samples still shows the line running across it.
    expect(linePath({ times: [0, 10], values: [0, 10] }, { start: 4, end: 6 }, 0, 10)).toBe("M-2000 100 L3000 0");
  });

  it("draws a zoomed view's held steps from the value in force at its start (ADR 0661)", () => {
    const steps = { times: [0, 1, 2], values: [0, 1, 0] };
    expect(stepPath(steps, { start: 1.5, end: 2.5 }, 0, 1)).toBe("M0 0 L500 0 L500 100 L1000 100");
    expect(stepPath(steps, { start: 2.2, end: 2.8 }, 0, 1)).toBe("M0 100 L1000 100"); // after the last change: held
    expect(stepPath(steps, { start: -2, end: -1 }, 0, 1)).toBe(""); // before the first
    // Busy in the view: bucketed, starting from the value held into it.
    const busy = { times: Float64Array.from({ length: 5000 }, (_, i) => 10 + i / 5000), values: Float64Array.from({ length: 5000 }, (_, i) => i % 2) };
    const d = stepPath({ times: [0, ...busy.times], values: [1, ...busy.values] }, { start: 9, end: 11 }, 0, 1);
    expect(d.startsWith("M0 0 L500 0")).toBe(true);
    expect(d.split(" ").length / 2).toBeLessThanOrEqual(4 * 500 + 4);
  });
});
