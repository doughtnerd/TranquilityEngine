// ADR 0244: every Babylon engine is made by one factory, which falls back to WebGL2 when WebGPU is
// advertised but can't start. Node has neither GPU API, so the browser's are stood in for where the
// factory meets them: `navigator.gpu` (what WebGPU availability and start-up ask) and the canvas's
// `getContext` (what the WebGL2 engine asks). The canvas gives no WebGL context, so the WebGL2 engine
// can't finish starting here: the factory's rejection is Babylon's "WebGL not supported", after it asked
// the canvas for a WebGL2 context with the options it chose. Drawing on either backend is e2e's.
//
// ADR 0827 (ruling R14), ADR 0829: who makes the GPU device. Babylon's own WebGPU engine (with the project's patch)
// is started here on a stand-in device that answers any call, so what is checked is the real `initAsync`: whether it
// asked the adapter for a device itself or took the host's through the patch's provider, at start and after a loss.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEngine } from "../render/babylon/createEngine";
import { surfaceOf } from "../render/webSurface";
import { sharedDeviceOf } from "../render/babylon/sharedDevice";
import { renderCoreSwitches } from "../render/core/flags";
import { Graphics } from "../render/Graphics";

/** Whether anything imported the render core's module (its wasm glue). */
const core = vi.hoisted(() => ({ loaded: vi.fn() }));
vi.mock("../render/core/wasm/myco_render.js", () => {
  core.loaded();
  return {};
});

/** A canvas that records the contexts asked of it and gives none. */
function fakeCanvas() {
  const asked: { kind: string; options: Record<string, unknown> | undefined }[] = [];
  const canvas = {
    width: 300,
    height: 150,
    clientWidth: 300,
    clientHeight: 150,
    style: {},
    getContext: (kind: string, options?: Record<string, unknown>) => (asked.push({ kind, options }), null),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 150 }),
  };
  return { canvas: surfaceOf(canvas as unknown as HTMLCanvasElement), asked };
}

/** `navigator.gpu` with an adapter whose device can't be made (a blocklisted or lost GPU). */
function gpuThatFailsToStart() {
  const device = vi.fn(async () => {
    throw new Error("device creation failed");
  });
  const adapter = { features: new Set<string>(), limits: {}, info: {}, requestDevice: device };
  return { gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" }, device };
}

/** An object that answers any property with a function and any call with another like it, but for what `known` holds. */
function anything(known: Record<string, unknown> = {}): any {
  return new Proxy(function () {} as unknown as Record<string | symbol, unknown>, {
    get(_target, key) {
      if (key in known) return known[key as string];
      if (key === "then" || typeof key === "symbol") return undefined; // not a promise, not iterable
      if (key === "getMappedRange") return (_offset?: number, size?: number) => new ArrayBuffer(size ?? 65536);
      return (known[key as string] = anything());
    },
    set: (_target, key, value) => ((known[key as string] = value), true),
    apply: () => anything(),
    construct: () => anything(),
  });
}

/** A canvas whose "webgpu" context answers anything. */
function gpuCanvas() {
  return surfaceOf({ ...fakeCanvas().canvas, getContext: (kind: string) => (kind === "webgpu" ? anything() : null) } as unknown as HTMLCanvasElement);
}

/**
 * `navigator.gpu` whose adapter makes devices an engine can start on. Each device records the label it was requested
 * with (who asked: Babylon labels its own `BabylonWebGPUDevice…`, the host `MycoSharedDevice`), counts the command
 * encoders made on it (an engine that started on it made some), and can be lost. `refused.next` makes that many of the
 * next device requests fail.
 */
function gpuThatStarts() {
  const refused = { next: 0 };
  const devices: { label: string; encoders: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; lose(): void; device: unknown }[] = [];
  const limits = { maxTextureDimension2D: 8192, maxSampledTexturesPerShaderStage: 16, maxUniformBufferBindingSize: 65536, maxVertexAttributes: 16, maxInterStageShaderVariables: 16, maxUniformBuffersPerShaderStage: 12, maxTextureArrayLayers: 256, maxBindGroups: 4 };
  const adapter = {
    features: new Set<string>(),
    limits,
    info: {},
    requestDevice: vi.fn(async (descriptor: { label: string }) => {
      if (refused.next > 0) {
        refused.next--;
        throw new Error("device creation failed");
      }
      let settle!: (info: { reason: string }) => void;
      const lost = new Promise<{ reason: string }>((resolve) => (settle = resolve));
      const encoders = vi.fn(() => anything());
      const destroy = vi.fn(() => settle({ reason: "destroyed" }));
      const device = anything({ features: new Set<string>(), limits, lost, addEventListener: () => undefined, createCommandEncoder: encoders, destroy });
      devices.push({ label: descriptor.label, encoders, destroy, lose: () => settle({ reason: "unknown" }), device });
      return device;
    }),
  };
  return { gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" }, devices, refused };
}

describe("the engine factory (ADR 0244)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    renderCoreSwitches.cascades = false;
    core.loaded.mockClear();
  });

  it("falls back to WebGL2 when WebGPU is advertised but can't start, warning once", async () => {
    const { gpu, device } = gpuThatFailsToStart();
    vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { canvas, asked } = fakeCanvas();
    await expect(createEngine(canvas)).rejects.toThrow("WebGL not supported");
    expect(device).toHaveBeenCalledTimes(1); // WebGPU was tried
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("WebGPU couldn't start"))).toHaveLength(1);
    expect(asked.map((a) => a.kind)).toContain("webgl2"); // then WebGL2
    expect(asked.find((a) => a.kind === "webgl2")!.options).toMatchObject({ antialias: true });
  });

  it("asks WebGL2 for a transparent, readable canvas for previews", async () => {
    vi.stubGlobal("navigator", { ...globalThis.navigator, gpu: gpuThatFailsToStart().gpu });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { canvas, asked } = fakeCanvas();
    await expect(createEngine(canvas, { antialias: false, transparent: true })).rejects.toThrow("WebGL not supported");
    expect(asked.find((a) => a.kind === "webgl2")!.options).toMatchObject({ antialias: false, alpha: true, preserveDrawingBuffer: true });
  });

  it("goes straight to WebGL2 where there's no WebGPU, without a warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { canvas, asked } = fakeCanvas();
    await expect(createEngine(canvas)).rejects.toThrow("WebGL not supported");
    expect(asked[0]?.kind).toBe("webgl2");
    expect(asked.find((a) => a.kind === "webgl2")!.options).toMatchObject({ antialias: true, preserveDrawingBuffer: false }); // a game's canvas isn't read back
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("WebGPU"))).toHaveLength(0);
  });

  describe("who makes the GPU device (ADR 0827 R14, ADR 0829)", () => {
    it("with the switch off, Babylon makes its own device, even for a World's surface, and the core's module is not loaded", async () => {
      const { gpu, devices } = gpuThatStarts();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
      const engine = await createEngine(gpuCanvas(), { worldSurface: true });
      expect(engine.isWebGPU).toBe(true);
      expect(devices.map((d) => d.label)).toEqual([expect.stringMatching(/^BabylonWebGPUDevice/)]);
      expect(devices[0].encoders).toHaveBeenCalled();
      expect(sharedDeviceOf(engine)).toBeNull();
      expect(core.loaded).not.toHaveBeenCalled();
      engine.dispose();
      expect(devices[0].destroy).toHaveBeenCalledTimes(1); // its own device: Babylon destroys it, as before
    });

    it("with the switch on, a preview or a thumbnail still makes its own device", async () => {
      renderCoreSwitches.cascades = true;
      const { gpu, devices } = gpuThatStarts();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
      for (const options of [{}, { antialias: true, transparent: true }, { worldSurface: false }]) {
        const engine = await createEngine(gpuCanvas(), options);
        expect(sharedDeviceOf(engine)).toBeNull();
      }
      expect(devices.map((d) => d.label)).toEqual([expect.stringMatching(/^Babylon/), expect.stringMatching(/^Babylon/), expect.stringMatching(/^Babylon/)]);
    });

    it("the other switches don't share the device", async () => {
      renderCoreSwitches.extraction = true;
      renderCoreSwitches.casterFeed = true;
      try {
        const { gpu, devices } = gpuThatStarts();
        vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
        const engine = await createEngine(gpuCanvas(), { worldSurface: true });
        expect(sharedDeviceOf(engine)).toBeNull();
        expect(devices.map((d) => d.label)).toEqual([expect.stringMatching(/^Babylon/)]);
      } finally {
        renderCoreSwitches.extraction = false;
        renderCoreSwitches.casterFeed = false;
      }
    });

    it("with the switch on, a World's surface starts on the host's device, through the provider", async () => {
      renderCoreSwitches.cascades = true;
      const { gpu, devices } = gpuThatStarts();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
      const engine = await createEngine(gpuCanvas(), { worldSurface: true });
      expect(engine.isWebGPU).toBe(true);
      // one device, the host's: Babylon requested none
      expect(devices.map((d) => d.label)).toEqual(["MycoSharedDevice"]);
      expect(devices[0].encoders).toHaveBeenCalled(); // and Babylon started on it
      const shared = sharedDeviceOf(engine)!;
      expect(shared.state).toBe("ready");
      expect(shared.grant!.device).toBe(devices[0].device);

      // the host owns it: Babylon's dispose leaves it, and the host destroys it with the engine
      engine.dispose();
      expect(devices[0].destroy).toHaveBeenCalledTimes(1);
      expect(shared.state).toBe("disposed");
    });

    it("after the shared device is lost, Babylon starts over on the host's new device, asking the provider again", async () => {
      renderCoreSwitches.cascades = true;
      const { gpu, devices } = gpuThatStarts();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
      vi.spyOn(console, "warn").mockImplementation(() => undefined); // Babylon's "context lost"
      const engine = await createEngine(gpuCanvas(), { worldSurface: true });
      const shared = sharedDeviceOf(engine)!;
      const restored = new Promise<void>((resolve) => engine.onContextRestoredObservable.addOnce(() => resolve()));

      devices[0].lose();
      await restored;

      // still no device of Babylon's own: the second is the host's too, and Babylon could only have it from the provider
      expect(devices.map((d) => d.label)).toEqual(["MycoSharedDevice", "MycoSharedDevice"]);
      expect(devices[1].encoders).toHaveBeenCalled();
      expect(shared.grant!.device).toBe(devices[1].device);
      expect(shared.state).toBe("ready");
      expect(devices[0].destroy).not.toHaveBeenCalled();
      engine.dispose();
      expect(devices[1].destroy).toHaveBeenCalledTimes(1);
    });

    it("after a loss forced by destroy(), Babylon and the core both come back on the core's new device (task C1)", async () => {
      renderCoreSwitches.cascades = true;
      const { gpu, devices } = gpuThatStarts();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
      vi.spyOn(console, "warn").mockImplementation(() => undefined); // Babylon's "context lost"
      const engine = await createEngine(gpuCanvas(), { worldSurface: true });
      const shared = sharedDeviceOf(engine)!;
      // the core's host, as `coreCascades.ts` is: attached, and attached again when the device is ready after a loss
      const attached: unknown[] = [];
      const attach = (device: unknown) => (attached.push(device), Promise.resolve(0));
      shared.onStateChange((state) => void (state === "ready" && shared.attachCore(attach)));
      await shared.attachCore(attach);
      const restored = new Promise<void>((resolve) => engine.onContextRestoredObservable.addOnce(() => resolve()));

      (devices[0].device as { destroy(): void }).destroy(); // as a test forces a loss on a real device (R62)
      await restored;

      expect(devices.map((d) => d.label)).toEqual(["MycoSharedDevice", "MycoSharedDevice"]);
      expect(devices[1].encoders).toHaveBeenCalled(); // Babylon started over on the new device
      expect(attached).toEqual([devices[0].device, devices[1].device]); // and the core was attached to it
      expect(shared.state).toBe("ready");
      engine.dispose();
      expect(devices[1].destroy).toHaveBeenCalledTimes(1);
      expect(shared.state).toBe("disposed");
    });

    it("falls back to WebGL2 when the host's device can't be made", async () => {
      renderCoreSwitches.cascades = true;
      const { gpu, device } = gpuThatFailsToStart();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { canvas, asked } = fakeCanvas();
      await expect(createEngine(canvas, { worldSurface: true })).rejects.toThrow("WebGL not supported");
      expect(device).toHaveBeenCalledTimes(1); // the host asked once; no engine was made to ask again
      expect((device.mock.calls[0] as unknown[])[0]).toMatchObject({ label: "MycoSharedDevice" });
      expect(warn.mock.calls.filter((c) => String(c[0]).includes("WebGPU couldn't start"))).toHaveLength(1);
      expect(asked.map((a) => a.kind)).toContain("webgl2");
    });
  });

  describe("Graphics.deviceState where Babylon owns the device (ADR 0833, task C13)", () => {
    /** A World's surface on a device Babylon made itself (every switch off), Babylon's "context lost" warning kept quiet. */
    async function worldSurface(options = { worldSurface: true }) {
      const made = gpuThatStarts();
      vi.stubGlobal("navigator", { ...globalThis.navigator, gpu: made.gpu });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.spyOn(console, "error").mockImplementation(() => undefined); // Babylon's "context restoration failed"
      const engine = await createEngine(gpuCanvas(), options);
      return { ...made, engine };
    }

    it('reads "lost" when Babylon tells of a loss, then "ready" when it has restored itself on a new device', async () => {
      const { engine, devices } = await worldSurface();
      expect(Graphics.deviceState).toBe("ready");
      const restored = new Promise<void>((resolve) => engine.onContextRestoredObservable.addOnce(() => resolve()));
      const lost = new Promise<string>((resolve) => engine.onContextLostObservable.addOnce(() => queueMicrotask(() => resolve(Graphics.deviceState))));

      devices[0].lose();
      expect(await lost).toBe("lost");
      await restored;
      expect(Graphics.deviceState).toBe("ready");
      expect(devices).toHaveLength(2); // Babylon asked for its new device itself
      engine.dispose();
    });

    it('reads "unavailable" when Babylon\'s re-initialisation fails, and "ready" again once that surface is gone', async () => {
      const { engine, devices, refused } = await worldSurface();
      refused.next = 1;

      devices[0].lose();
      await vi.waitFor(() => expect(Graphics.deviceState).toBe("unavailable"), { timeout: 2000 });
      engine.dispose();
      expect(Graphics.deviceState).toBe("ready");
    });

    it("is not changed by a preview's or a thumbnail's device", async () => {
      const { engine, devices } = await worldSurface({ worldSurface: false });
      const lost = new Promise<void>((resolve) => engine.onContextLostObservable.addOnce(() => resolve()));
      devices[0].lose();
      await lost;
      expect(Graphics.deviceState).toBe("ready");
      engine.dispose();
    });
  });
});
