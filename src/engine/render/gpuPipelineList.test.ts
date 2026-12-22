// ADR 0821 (gap 19): the device's pipeline list, driven as a renderer drives a WebGPU device (modules, layouts,
// pipelines) on a stand-in that records its calls, over the real kept-text store on storage in memory. A "run" is a
// new device and list over the same storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../platform/Storage";
import { GpuPipelineList, gpuPipelineList, KEEP_RUNS, type ListDevice, type PipelineDescriptor } from "./gpuPipelineList";
import { shaderCodeStore } from "./shaderCodeStore";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

interface Made {
  kind: string;
  descriptor: Record<string, unknown>;
}

function standInDevice() {
  const d = {
    modules: [] as string[],
    compiled: [] as PipelineDescriptor[],
    /** Async compiles not settled yet: settle with `d.settle()`. */
    flying: [] as { resolve(): void; reject(err: Error): void }[],
    fail: (_descriptor: PipelineDescriptor) => false,
    settle() {
      for (const f of d.flying.splice(0)) f.resolve();
    },
    device: {
      createShaderModule(descriptor: { code: string }): Made {
        d.modules.push(descriptor.code);
        return { kind: "module", descriptor };
      },
      createBindGroupLayout: (descriptor: { entries: unknown }): Made => ({ kind: "bindGroupLayout", descriptor }),
      createPipelineLayout: (descriptor: { bindGroupLayouts: readonly object[] }): Made => ({ kind: "layout", descriptor }),
      createRenderPipeline(descriptor: PipelineDescriptor): Made {
        d.compiled.push(descriptor);
        return { kind: "pipeline", descriptor };
      },
      createRenderPipelineAsync(descriptor: PipelineDescriptor): Promise<Made> {
        d.compiled.push(descriptor);
        return new Promise((resolve, reject) => {
          if (d.fail(descriptor)) reject(new Error("invalid"));
          else d.flying.push({ resolve: () => resolve({ kind: "pipeline", descriptor }), reject });
        });
      },
    },
  };
  return d;
}

/** What a renderer does for one material in one pass: two modules, a layout, a descriptor. */
function describe_(device: ListDevice, code: string, state: Record<string, unknown> = {}): PipelineDescriptor {
  const group = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: { type: "uniform" } }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [group] });
  return {
    label: "RenderPipeline",
    layout,
    vertex: { module: device.createShaderModule({ label: "vertex", code: `vertex ${code}` }), entryPoint: "main", buffers: [{ arrayStride: 12 }] },
    fragment: { module: device.createShaderModule({ label: "fragment", code: `fragment ${code}` }), entryPoint: "main", targets: [{ format: "bgra8unorm" }] },
    primitive: { topology: "triangle-list", cullMode: "back", ...state },
    multisample: { count: 1 },
    depthStencil: undefined,
  };
}

function storage() {
  const backend = new MemoryStorage();
  const open = () => Promise.resolve(backend);
  /** One run: a device and its list over the storage, read. */
  return async () => {
    const stores = {
      code: shaderCodeStore(open, "test", undefined, { record: "pipeline-code", what: "code", lost: "lost" }),
      groups: shaderCodeStore(open, "test", undefined, { record: "pipeline-groups", what: "groups", lost: "lost" }),
    };
    const d = standInDevice();
    const list = new GpuPipelineList(d.device as unknown as ListDevice, stores);
    await Promise.all([stores.code.ready, stores.groups.ready]);
    await vi.advanceTimersByTimeAsync(0);
    const end = async () => {
      list.dispose();
      await stores.code.flush();
      await stores.groups.flush();
    };
    return { d, list, device: d.device as unknown as ListDevice, end };
  };
}

describe("the device's pipeline list (ADR 0821, gap 19)", () => {
  it("makes in the next run what a run asked for, before anything asks: a number known ahead", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    first.device.createRenderPipeline(describe_(first.device, "rock"));
    void first.device.createRenderPipelineAsync(describe_(first.device, "water", { cullMode: "none" }));
    first.d.settle();
    expect(first.list.listed).toBe(0); // nothing was listed before this run
    await first.end();

    const second = await run();
    second.list.use("level|low");
    expect(second.list.listed).toBe(2);
    expect(second.list.pending).toBe(2);
    expect(second.list.counts).toEqual({ opened: true, listed: 2, made: 0, dropped: 0, asked: 0 });
    expect(second.d.modules.sort()).toEqual(["fragment rock", "fragment water", "vertex rock", "vertex water"]);
    expect(second.d.compiled.map((c) => (c.primitive as { cullMode: string }).cullMode).sort()).toEqual(["back", "none"]);
    expect(second.d.compiled[0]).toMatchObject({ label: "RenderPipeline", vertex: { entryPoint: "main", buffers: [{ arrayStride: 12 }] }, fragment: { targets: [{ format: "bgra8unorm" }] }, multisample: { count: 1 } });
    expect((second.d.compiled[0]!.layout as unknown as Made).descriptor).toMatchObject({ bindGroupLayouts: [{ descriptor: { entries: [{ binding: 0, visibility: 3, buffer: { type: "uniform" } }] } }] });
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.list.finished).toBe(2);
    expect(second.list.pending).toBe(0);
    // What it did for this group, for the load's line in the log: made both, and the scene then drew with one.
    second.device.createRenderPipeline(describe_(second.device, "rock"));
    expect(second.list.counts).toEqual({ opened: true, listed: 2, made: 2, dropped: 0, asked: 1 });
    second.list.use("level|high");
    expect(second.list.counts).toEqual({ opened: true, listed: 0, made: 0, dropped: 0, asked: 0 });
  });

  it("hands a pipeline it made to the request for the same description, with no compile", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    first.device.createRenderPipeline(describe_(first.device, "rock"));
    await first.end();

    const second = await run();
    second.list.use("level|low");
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    const ahead = second.d.compiled.length;
    const descriptor = describe_(second.device, "rock");
    const ready = second.list.ready(descriptor);
    expect(ready).not.toBeNull();
    expect(second.device.createRenderPipeline(descriptor)).toBe(ready);
    await expect(second.device.createRenderPipelineAsync(describe_(second.device, "rock"))).resolves.toBe(ready);
    expect(second.d.compiled).toHaveLength(ahead);
    expect(second.list.asked).toBe(1);
    expect(second.list.ready(describe_(second.device, "rock", { cullMode: "front" }))).toBeNull(); // another state: another pipeline
  });

  it("shares one compile between the list and a request made while it compiles", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    first.device.createRenderPipeline(describe_(first.device, "rock"));
    await first.end();

    const second = await run();
    second.list.use("level|low");
    const asked = second.device.createRenderPipelineAsync(describe_(second.device, "rock"));
    expect(second.d.compiled).toHaveLength(1);
    second.d.settle();
    await expect(asked).resolves.toMatchObject({ kind: "pipeline" });
  });

  it("keeps each group's list apart", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    first.device.createRenderPipeline(describe_(first.device, "rock"));
    first.list.use("level|cinematic");
    first.device.createRenderPipeline(describe_(first.device, "rock", { cullMode: "none" }));
    first.device.createRenderPipeline(describe_(first.device, "fog"));
    await first.end();

    const second = await run();
    second.list.use("level|cinematic");
    expect(second.list.listed).toBe(2);
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    second.list.use("level|low");
    expect(second.list.listed).toBe(3);
    second.list.use("menu|low");
    expect(second.list.listed).toBe(3); // nothing listed there yet
  });

  it("compiles a long list a window at a time", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    for (let i = 0; i < 80; i++) first.device.createRenderPipeline(describe_(first.device, `m${i}`));
    await first.end();

    const second = await run();
    second.list.use("level|low");
    expect(second.list.listed).toBe(80);
    expect(second.d.compiled).toHaveLength(32);
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.d.compiled).toHaveLength(64);
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.list.finished).toBe(80);
  });

  it("leaves a group's waiting pipelines unmade when another group comes on screen, and keeps them listed", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|cinematic");
    for (let i = 0; i < 40; i++) first.device.createRenderPipeline(describe_(first.device, `m${i}`));
    await first.end();

    const second = await run();
    second.list.use("level|cinematic");
    expect(second.d.compiled).toHaveLength(32);
    second.list.use("level|low"); // the player chose another tier
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.d.compiled).toHaveLength(32);
    expect(second.list.pending).toBe(0);
    await second.end();

    const third = await run();
    third.list.use("level|cinematic");
    expect(third.list.listed).toBe(40);
  });

  it("drops from the list a pipeline that doesn't compile, and still finishes", async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    first.device.createRenderPipeline(describe_(first.device, "rock"));
    first.device.createRenderPipeline(describe_(first.device, "broken"));
    await first.end();

    const second = await run();
    second.d.fail = (c) => ((c.vertex.module as unknown as Made).descriptor.code as string).includes("broken");
    second.list.use("level|low");
    second.d.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.list.finished).toBe(2);
    expect(second.list.pending).toBe(0);
    expect(second.list.counts).toMatchObject({ listed: 2, made: 1, dropped: 1 });
    await second.end();

    const third = await run();
    third.list.use("level|low");
    expect(third.list.listed).toBe(1);
  });

  it(`drops a pipeline nothing asked for in the group's last ${KEEP_RUNS} runs`, async () => {
    const run = storage();
    const first = await run();
    first.list.use("level|low");
    first.device.createRenderPipeline(describe_(first.device, "rock"));
    first.device.createRenderPipeline(describe_(first.device, "old material"));
    await first.end();

    for (let i = 0; i < KEEP_RUNS; i++) {
      const next = await run();
      next.list.use("level|low");
      expect(next.list.listed).toBe(2);
      next.d.settle();
      await vi.advanceTimersByTimeAsync(0);
      next.device.createRenderPipeline(describe_(next.device, "rock")); // the scene still draws the rock
      await next.end();
    }
    const last = await run();
    last.list.use("level|low");
    expect(last.list.listed).toBe(1);
    expect(last.d.modules).toEqual(["vertex rock", "fragment rock"]);
  });

  it("leaves alone what it can't describe: an automatic layout, modules and layouts made before it", async () => {
    const run = storage();
    const d = standInDevice();
    const before = describe_(d.device as unknown as ListDevice, "early");
    const first = await run();
    first.list.use("level|low");
    const auto = { ...describe_(first.device, "blit"), layout: "auto" };
    expect(first.device.createRenderPipeline(auto)).not.toBe(first.device.createRenderPipeline(auto));
    first.device.createRenderPipeline(before);
    expect(first.list.ready(before)).toBeNull();
    await first.end();

    const second = await run();
    second.list.use("level|low");
    expect(second.list.listed).toBe(0);
  });

  it("puts the device back as it was when disposed", async () => {
    const d = standInDevice();
    const original = { ...d.device };
    const stores = { code: shaderCodeStore(() => Promise.resolve(new MemoryStorage()), "test"), groups: shaderCodeStore(() => Promise.resolve(new MemoryStorage()), "test") };
    const list = gpuPipelineList(d.device, stores)!;
    expect(d.device.createRenderPipeline).not.toBe(original.createRenderPipeline);
    list.dispose();
    expect(d.device).toEqual(original);
    expect(gpuPipelineList({}, stores)).toBeNull();
    expect(gpuPipelineList(d.device, null)).toBeNull();
  });
});
