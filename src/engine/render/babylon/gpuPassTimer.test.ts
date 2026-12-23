import { describe, expect, it } from "vitest";
import { GpuPassTimer, type TimedDevice, type TimedEngine, type TimestampWrites } from "./gpuPassTimer";

interface Desc {
  label?: string;
  colorAttachments?: unknown[];
  timestampWrites?: TimestampWrites;
}

/**
 * A WebGPU device as far as the timer uses it. Each pass begun records the timestamp writes it was given; a submitted
 * resolve fills the read-back buffer with the durations the test set for the passes timed (`gpuNs`, in pass order),
 * and the buffer maps when the test says so (`map()`), as a GPU would a few frames later.
 */
function webgpu(features: string[] = ["timestamp-query"]) {
  const passes: { kind: "render" | "compute"; writes: TimestampWrites | undefined; own: boolean }[] = [];
  const pendingMaps: (() => void)[] = [];
  let submits = 0;
  const gpuNs: number[] = [];
  class Encoder {
    private resolved: { count: number; read: FakeBuffer } | null = null;
    private resolveCount = 0;
    beginRenderPass(d: Desc) {
      passes.push({ kind: "render", writes: d.timestampWrites ? { ...d.timestampWrites } : undefined, own: false });
      return {};
    }
    beginComputePass(d?: Desc) {
      passes.push({ kind: "compute", writes: d?.timestampWrites ? { ...d.timestampWrites } : undefined, own: false });
      return {};
    }
    resolveQuerySet(_q: unknown, first: number, count: number) {
      expect(first).toBe(0);
      this.resolveCount = count;
    }
    copyBufferToBuffer(_src: unknown, _so: number, dst: FakeBuffer) {
      this.resolved = { count: this.resolveCount, read: dst };
    }
    finish() {
      return { resolved: this.resolved };
    }
  }
  class FakeBuffer {
    data = new Uint32Array(0);
    mapped = false;
    mapAsync(_mode: number, _offset: number, size: number) {
      return new Promise<void>((done) => pendingMaps.push(() => { this.mapped = true; done(); void size; }));
    }
    getMappedRange(_o: number, size: number) {
      return this.data.buffer.slice(0, size);
    }
    unmap() {
      this.mapped = false;
    }
  }
  const device = {
    features: new Set(features),
    createCommandEncoder: () => new Encoder(),
    createQuerySet: () => ({}),
    createBuffer: () => new FakeBuffer(),
    queue: {
      submit(list: { resolved: { count: number; read: FakeBuffer } | null }[]) {
        submits++;
        for (const c of list) {
          if (!c.resolved) continue;
          const words = new Uint32Array(c.resolved.count * 2);
          for (let i = 0; i < c.resolved.count / 2; i++) {
            const begin = 1000 + i * 10_000_000, ns = gpuNs.shift() ?? 0;
            words[i * 4] = begin;
            words[i * 4 + 2] = begin + ns;
          }
          c.resolved.read.data = words;
        }
      },
    },
  } as unknown as TimedDevice;
  const engine: TimedEngine = { isWebGPU: true, _device: device, getCaps: () => ({}) };
  /** Map every read-back buffer waiting (the GPU caught up) and let the timer's callbacks run. */
  const map = async () => {
    for (const m of pendingMaps.splice(0)) m();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { engine, device, passes, gpuNs, map, submits: () => submits };
}

describe("GpuPassTimer", () => {
  it("times every pass of a frame, render and compute, with one read-back after its last submit, and sums them", async () => {
    const { engine, device, passes, gpuNs, map, submits } = webgpu();
    const t = new GpuPassTimer();
    expect(t.attach(engine)).toBe(true);
    // Babylon makes the next frame's encoders before the timer starts: they're timed too.
    const early = device.createCommandEncoder();
    t.active = true;
    t.endFrame(); // the frame the timer started in: no passes yet, nothing to read
    early.beginRenderPass({ label: "scene" } as Desc);
    const kernels = device.createCommandEncoder();
    kernels.beginComputePass();
    const compute = { label: "gi" } as Desc;
    kernels.beginComputePass(compute);
    expect(compute.timestampWrites).toBeUndefined(); // the caller's descriptor is left as it came
    expect(passes.map((p) => [p.kind, p.writes?.beginningOfPassWriteIndex, p.writes?.endOfPassWriteIndex])).toEqual([
      ["render", 0, 1],
      ["compute", 2, 3],
      ["compute", 4, 5],
    ]);
    gpuNs.push(2_000_000, 7_000_000, 1_500_000);
    const before = submits();
    t.endFrame();
    expect(submits() - before).toBe(1); // one resolve for the frame's three passes
    expect(t.ms).toBeNaN(); // not back yet
    await map();
    expect(t.ms).toBeCloseTo(10.5, 6);
  });

  it("names each pass by the frame graph task it ran in and its label, and sums passes of one name", async () => {
    const { engine, device, gpuNs, map } = webgpu();
    const groups: string[] = [];
    // Babylon's debug groups, which the frame graph opens around each task.
    const tracing = engine as { _debugPushGroup?: (n: string) => void; _debugPopGroup?: () => void };
    tracing._debugPushGroup = (n) => void groups.push(n);
    tracing._debugPopGroup = () => void groups.pop();
    const t = new GpuPassTimer();
    t.attach(engine);
    expect(t.passMs).toBeNull();
    t.active = true;
    t.endFrame();
    const enc = device.createCommandEncoder();
    tracing._debugPushGroup("FrameGraphObjectRendererTask (colour)");
    tracing._debugPushGroup("inner group"); // nested: the task still names the pass
    enc.beginRenderPass({});
    tracing._debugPopGroup();
    tracing._debugPopGroup();
    tracing._debugPushGroup("GiTask (gi)");
    enc.beginComputePass({ label: "gi.trace" } as Desc);
    enc.beginComputePass({ label: "gi.trace" } as Desc);
    enc.beginComputePass({ label: "gi.blur" } as Desc);
    tracing._debugPopGroup();
    enc.beginComputePass({ label: "culling" } as Desc); // outside any task
    gpuNs.push(5_000_000, 1_000_000, 2_000_000, 3_000_000, 4_000_000);
    t.endFrame();
    expect(t.passMs).toBeNull(); // not back yet
    await map();
    expect(t.passMs).toEqual({ colour: 5, "gi / gi.trace": 3, "gi / gi.blur": 3, culling: 4 });
    expect(groups).toEqual([]); // the engine's own functions still ran
    // The next frame writes the same record in place; a pass that didn't run reads 0.
    const record = t.passMs;
    device.createCommandEncoder().beginComputePass({ label: "culling" } as Desc);
    gpuNs.push(1_500_000);
    t.endFrame();
    await map();
    expect(t.passMs).toBe(record);
    expect(t.passMs).toEqual({ colour: 0, "gi / gi.trace": 0, "gi / gi.blur": 0, culling: 1.5 });
    t.active = false;
    expect(t.passMs).toBeNull();
  });

  it("names Babylon's own render passes by their task: their labels count the frame and the pass, so they never repeat", async () => {
    const { engine, device, gpuNs, map } = webgpu();
    const tracing = engine as { _debugPushGroup?: (n: string) => void; _debugPopGroup?: () => void };
    tracing._debugPushGroup = () => {};
    tracing._debugPopGroup = () => {};
    const t = new GpuPassTimer();
    t.attach(engine);
    t.active = true;
    t.endFrame();
    for (let frame = 0; frame < 3; frame++) {
      const enc = device.createCommandEncoder();
      tracing._debugPushGroup("FrameGraphPostProcessTask (upscale0)");
      enc.beginRenderPass({ label: `[${frame}|${frame * 3}] - upscale0_prepare - RenderPass` } as Desc);
      enc.beginRenderPass({ label: `[${frame}|${frame * 3 + 1}] - upscale0_sharpen - RenderPass` } as Desc);
      tracing._debugPopGroup();
      enc.beginRenderPass({ label: `[${frame}|${frame * 3 + 2}] - MainRenderPass` } as Desc); // outside any task
      gpuNs.push(1_000_000, 2_000_000, 4_000_000);
      t.endFrame();
      await map();
      expect(t.passMs).toEqual({ upscale0: 3, "main render pass": 4 });
    }
  });

  it("leaves a pass with its own timestamp writes alone", () => {
    const { engine, device, passes } = webgpu();
    const t = new GpuPassTimer();
    t.attach(engine);
    t.active = true;
    t.endFrame();
    const own = { querySet: {}, beginningOfPassWriteIndex: 9, endOfPassWriteIndex: 10 };
    device.createCommandEncoder().beginRenderPass({ label: "scene", timestampWrites: own } as Desc);
    expect(passes[0]!.writes).toEqual(own);
  });

  it("times only while active, and drops a read-back of an earlier run", async () => {
    const { engine, device, passes, gpuNs, map } = webgpu();
    const t = new GpuPassTimer();
    t.attach(engine);
    device.createCommandEncoder().beginComputePass();
    expect(passes[0]!.writes).toBeUndefined(); // not active: untimed
    t.active = true;
    t.endFrame();
    device.createCommandEncoder().beginComputePass();
    gpuNs.push(4_000_000);
    t.endFrame();
    t.active = false; // before its read-back came
    expect(t.ms).toBeNaN();
    t.active = true;
    await map();
    expect(t.ms).toBeNaN(); // the last run's frame: dropped
    device.createCommandEncoder().beginComputePass();
    gpuNs.push(3_000_000);
    t.endFrame();
    await map();
    expect(t.ms).toBeCloseTo(3, 6);
  });

  it("leaves a frame untimed while every slot is still being read back", async () => {
    const { engine, device, passes, gpuNs, map } = webgpu();
    const t = new GpuPassTimer();
    t.attach(engine);
    t.active = true;
    t.endFrame();
    for (let frame = 0; frame < 5; frame++) {
      device.createCommandEncoder().beginComputePass();
      gpuNs.push(1_000_000 * (frame + 1));
      t.endFrame();
    }
    expect(passes.map((p) => p.writes !== undefined)).toEqual([true, true, true, true, false]);
    await map();
    expect(t.ms).toBeCloseTo(4, 6); // the last frame read back
    t.endFrame(); // the untimed frame ends: the next takes a slot freed meanwhile (never one partway through a frame)
    device.createCommandEncoder().beginComputePass();
    expect(passes[5]!.writes).toBeDefined();
  });

  it("stays NaN without timestamp-query on the WebGPU device", () => {
    const { engine, device, passes } = webgpu([]);
    const t = new GpuPassTimer();
    expect(t.attach(engine)).toBe(false);
    t.active = true;
    expect(t.active).toBe(false);
    device.createCommandEncoder().beginComputePass();
    expect(passes[0]!.writes).toBeUndefined();
    expect(t.ms).toBeNaN();
    expect(t.passMs).toBeNull();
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
    expect(t.passMs).toBeNull(); // only the whole frame is timed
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
