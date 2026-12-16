import { describe, expect, it } from "vitest";
import { DrawCounter, GpuPassTimer, type DrawingEngine, type TimedEngine } from "./drawCounter";

/** An engine that records what it was asked to draw. */
function engine() {
  const drawn: string[] = [];
  const e: DrawingEngine = {
    drawElementsType: (mode, start, count, instances) => void drawn.push(`e${mode}:${start}:${count}:${instances}`),
    drawArraysType: (mode, start, count, instances) => void drawn.push(`a${mode}:${start}:${count}:${instances}`),
  };
  return { e, drawn };
}

describe("DrawCounter", () => {
  it("adds indexed and unindexed triangle draws, times their instances, and still draws", () => {
    const { e, drawn } = engine();
    const c = new DrawCounter();
    c.attach(e);
    e.drawElementsType(0, 0, 300); // not instanced: one
    e.drawElementsType(0, 6, 30, 5); // 10 triangles x 5
    e.drawArraysType(0, 0, 9, 0); // 0 instances means not instanced
    c.beginFrame();
    expect(c.triangles).toBe(100 + 50 + 3);
    expect(drawn).toEqual(["e0:0:300:undefined", "e0:6:30:5", "a0:0:9:0"]);
  });

  it("counts strips and fans as count - 2, and ignores lines and points", () => {
    const { e } = engine();
    const c = new DrawCounter();
    c.attach(e);
    e.drawElementsType(7, 0, 6);
    e.drawElementsType(8, 0, 5, 2);
    e.drawElementsType(1, 0, 600); // wireframe
    e.drawElementsType(2, 0, 600); // points
    e.drawArraysType(4, 0, 600); // line list
    c.beginFrame();
    expect(c.triangles).toBe(4 + 6);
  });

  it("reports the last finished frame, never the one in progress", () => {
    const { e } = engine();
    const c = new DrawCounter();
    c.attach(e);
    c.beginFrame();
    e.drawElementsType(0, 0, 30); // a shadow pass
    e.drawElementsType(0, 0, 60); // the main view
    expect(c.triangles).toBe(0); // the first frame hasn't finished
    c.beginFrame();
    expect(c.triangles).toBe(30); // read early in the next frame, before it draws anything
    e.drawElementsType(0, 0, 3);
    expect(c.triangles).toBe(30);
    expect(c.frameTriangles).toBe(1); // the frame in progress, so far
    c.beginFrame();
    expect(c.triangles).toBe(1);
    expect(c.frameTriangles).toBe(0);
  });

  it("counts a draw played back from its recorded bundle (ADR 0737) as the draw that recorded it, and a bundle a draw adds once", () => {
    // A WebGPU engine as the counter sees it: each draw records (or reuses) its context's bundle and adds it to the pass.
    const added: object[] = [];
    const context: { fastBundle?: object } = {};
    const bundle = { id: "crate" };
    const e: DrawingEngine = {
      _bundleList: { addBundle: (b) => void added.push(b) },
      _currentDrawContext: context,
      drawElementsType(_mode, _start, _count, _instances) {
        context.fastBundle = bundle; // Babylon's `_draw`: the draw records its bundle, then adds it
        this._bundleList!.addBundle(bundle);
      },
      drawArraysType: () => {},
    };
    const c = new DrawCounter();
    c.attach(e);
    c.beginFrame();
    e.drawElementsType(0, 0, 36, 4); // 12 triangles x 4 instances, recorded
    e._bundleList!.addBundle(bundle); // played back by replayedDraws.ts, without a draw
    e._bundleList!.addBundle({ id: "clear" }); // a bundle no draw recorded (a clear quad): no triangles
    c.beginFrame();
    expect(c.triangles).toBe(48 + 48);
    expect(added).toHaveLength(3); // every bundle still reaches the pass
  });
});

describe("GpuPassTimer", () => {
  /** A WebGPU engine's timing as the timer sees it: `endPass` hands each pass's counter to the test, which resolves it later. */
  function webgpu(features: string[]) {
    const passes: { index: number; counter: { _addDuration(frame: number, ns: number): void } }[] = [];
    const engine: TimedEngine & { enableGPUTimingMeasurements: boolean; frameId: number } = {
      isWebGPU: true,
      frameId: 7,
      enabledExtensions: features,
      enableGPUTimingMeasurements: false,
      _timestampQuery: { endPass: (index, counter) => void passes.push({ index, counter: counter as (typeof passes)[number]["counter"] }) },
      getCaps: () => ({}),
    };
    return { engine, passes };
  }

  it("sums every pass of a frame once the next frame's first pass comes back, and drops a late pass of an older frame", () => {
    const { engine, passes } = webgpu(["timestamp-query"]);
    const t = new GpuPassTimer();
    expect(t.attach(engine)).toBe(true);
    expect(engine.enableGPUTimingMeasurements).toBe(false); // not until it's active
    t.active = true;
    expect(engine.enableGPUTimingMeasurements).toBe(true);
    // Babylon passes no counter for a render target without one of its own: the timer times it anyway.
    engine._timestampQuery!.endPass(0, undefined);
    engine._timestampQuery!.endPass(2, undefined);
    expect(passes.map((p) => p.index)).toEqual([0, 2]);
    const sink = passes[0]!.counter;
    expect(passes[1]!.counter).toBe(sink);
    expect(t.ms).toBeNaN(); // nothing measured yet
    sink._addDuration(7, 1_500_000);
    sink._addDuration(7, 2_000_000);
    expect(t.ms).toBeNaN(); // frame 7 may still have passes to come
    sink._addDuration(8, 4_000_000);
    expect(t.ms).toBeCloseTo(3.5, 6);
    sink._addDuration(7, 9_000_000); // late: dropped
    sink._addDuration(8, 1_000_000);
    sink._addDuration(9, 0);
    expect(t.ms).toBeCloseTo(5, 6);
  });

  it("stays NaN without timestamp-query on the WebGPU device, and leaves Babylon's timing off", () => {
    const { engine } = webgpu([]);
    const t = new GpuPassTimer();
    expect(t.attach(engine)).toBe(false);
    t.active = true;
    expect(t.active).toBe(false);
    expect(engine.enableGPUTimingMeasurements).toBe(false);
    expect(t.ms).toBeNaN();
  });

  it("times only while active: off turns Babylon's timing off and reads NaN, and a new run drops the last run's late passes", () => {
    const { engine, passes } = webgpu(["timestamp-query"]);
    const t = new GpuPassTimer();
    t.attach(engine);
    t.active = true;
    engine._timestampQuery!.endPass(0, undefined);
    const sink = passes[0]!.counter;
    sink._addDuration(7, 2_000_000);
    sink._addDuration(8, 1_000_000);
    expect(t.ms).toBeCloseTo(2, 6);
    t.active = false;
    expect(engine.enableGPUTimingMeasurements).toBe(false);
    expect(t.ms).toBeNaN();
    engine.frameId = 20;
    t.active = true;
    expect(engine.enableGPUTimingMeasurements).toBe(true);
    expect(t.ms).toBeNaN(); // nothing of this run yet
    sink._addDuration(9, 5_000_000); // the last run's, resolved late: dropped
    sink._addDuration(10, 5_000_000);
    expect(t.ms).toBeNaN();
    sink._addDuration(20, 3_000_000);
    sink._addDuration(21, 1_000_000);
    expect(t.ms).toBeCloseTo(3, 6);
  });

  it("reads WebGL2's whole-frame timer query where the browser exposes it, NaN until it has a result", () => {
    const counter = { current: 0, count: 0 };
    let capturing = false;
    const engine: TimedEngine = { isWebGPU: false, getCaps: () => ({ timerQuery: {} }), captureGPUFrameTime: (on) => void (capturing = on), getGPUFrameTimeCounter: () => counter };
    const t = new GpuPassTimer();
    expect(t.attach(engine)).toBe(true);
    expect(capturing).toBe(false); // not until it's active
    t.active = true;
    expect(capturing).toBe(true);
    expect(t.ms).toBeNaN();
    counter.count = 1;
    counter.current = 2_500_000;
    expect(t.ms).toBeCloseTo(2.5, 6);
    // Off: no capture, NaN; on again: NaN until a sample of the new run.
    t.active = false;
    expect(capturing).toBe(false);
    expect(t.ms).toBeNaN();
    t.active = true;
    expect(t.ms).toBeNaN();
    counter.count = 2;
    counter.current = 4_000_000;
    expect(t.ms).toBeCloseTo(4, 6);
  });

  it("stays NaN on WebGL2 without a timer query (and on the null engine)", () => {
    let capturing = false;
    const engine: TimedEngine = { isWebGPU: false, getCaps: () => ({}), captureGPUFrameTime: (on) => void (capturing = on), getGPUFrameTimeCounter: () => ({ current: 1, count: 1 }) };
    const t = new GpuPassTimer();
    expect(t.attach(engine)).toBe(false);
    t.active = true;
    expect(capturing).toBe(false);
    expect(t.ms).toBeNaN();
  });
});
