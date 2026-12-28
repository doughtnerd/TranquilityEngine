// ADR 0827 (ruling R14), task C1: the render core's GPU device, made, handed out and recovered by its owner, driven
// through the owner's own interface against a stand-in for `navigator.gpu` whose devices can be lost (by the browser,
// or by `destroy()` as a test forces a loss on a real device) and whose requests can be made to fail. Recovery is timed
// by the owner's own timers, moved by the test (no wall clock). How Babylon's engine takes the device as the owner's
// guest (the patch's `deviceProvider`) is `engine/tests/createEngine.test.ts`'s; what only a real device shows is
// `tools/render-core-stages/c1-device.spec.ts.txt`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeviceProvider, type DeviceGrant, type DeviceState } from "./DeviceOwner";
import type { GpuDeviceDescriptor } from "./webgpu";

function standInDevice() {
  let settle!: (info: { reason: string; message?: string }) => void;
  const lost = new Promise<{ reason: string; message?: string }>((resolve) => (settle = resolve));
  type ErrorListener = (event: { error?: { message?: string } }) => void;
  const listeners: ErrorListener[] = [];
  const device = {
    queue: { of: "this device" },
    lost,
    /** As `GPUDevice.destroy()`: the device is lost, with the reason `"destroyed"`. */
    destroy: vi.fn(() => settle({ reason: "destroyed" })),
    /** The browser loses the device (a driver reset, the GPU process restarted). */
    lose: (message = "") => settle({ reason: "unknown", message }),
    /** `GPUDevice` is an event target; the owner listens for `uncapturederror` (and so does Babylon). */
    addEventListener: (type: "uncapturederror", listener: ErrorListener) => void (type === "uncapturederror" && listeners.push(listener)),
    /** The browser dispatches an error no error scope caught. */
    uncaptured: (message: string) => {
      for (const listener of listeners) listener({ error: { message } });
    },
  };
  return device;
}

/** `navigator.gpu` with one adapter. `failNext` makes that many of the next device requests fail. */
function standInGpu() {
  const devices: ReturnType<typeof standInDevice>[] = [];
  const requests: GpuDeviceDescriptor[] = [];
  const state = { failNext: 0, adapter: true };
  // A browser's limits are accessors on the prototype, not own properties. A desktop adapter's colour-attachment limits
  // are above WebGPU's defaults (8 attachments, 32 bytes a sample).
  const limits = Object.create({
    maxTextureDimension2D: 16384,
    maxBindGroups: 4,
    maxColorAttachments: 8,
    maxColorAttachmentBytesPerSample: 128,
    minSubgroupSize: 4,
    maxSubgroupSize: 64,
  }) as object;
  const adapter = {
    features: new Set(["timestamp-query", "texture-compression-bc", "float32-filterable"]),
    limits,
    requestDevice: async (descriptor: GpuDeviceDescriptor) => {
      requests.push(descriptor);
      if (state.failNext > 0) {
        state.failNext--;
        throw new Error("device creation failed");
      }
      const device = standInDevice();
      devices.push(device);
      return device;
    },
  };
  return { gpu: { requestAdapter: async () => (state.adapter ? adapter : null) }, adapter, devices, requests, state };
}

describe("the render core's GPU device (ADR 0827 R14, task C1)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("asks the adapter for what Babylon would: every feature, and its limits but the two a device can't be asked for (CR-E6)", async () => {
    const { gpu, adapter, devices, requests } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    expect(requests).toHaveLength(1);
    expect(requests[0].label).toBe("MycoSharedDevice");
    expect(requests[0].requiredFeatures).toEqual(["timestamp-query", "texture-compression-bc", "float32-filterable"]);
    // the colour-attachment limits are the adapter's, so six colour targets and a depth (36 bytes a sample) fit
    expect(requests[0].requiredLimits).toEqual({ maxTextureDimension2D: 16384, maxBindGroups: 4, maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 128 });
    expect(provider.state).toBe("ready");
    expect(provider.generation).toBe(1);
    expect(provider.grant).toEqual({ adapter, device: devices[0] });
    expect(await provider.provide()).toBe(provider.grant);
  });

  it("rejects when there is no adapter or no device, after one request", async () => {
    const none = standInGpu();
    none.state.adapter = false;
    await expect(createDeviceProvider(none.gpu)).rejects.toThrow("no WebGPU adapter");
    const failing = standInGpu();
    failing.state.failNext = 1;
    await expect(createDeviceProvider(failing.gpu)).rejects.toThrow("device creation failed");
    expect(failing.requests).toHaveLength(1);
  });

  it("after a loss, makes a new device and gives it to a provider call that was waiting", async () => {
    const { gpu, devices, requests } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const states: DeviceState[] = [];
    provider.onStateChange((state) => states.push(state));

    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    // the replacement was requested at once and is in use
    expect(requests).toHaveLength(2);
    expect(states).toEqual(["lost", "ready"]);
    expect(provider.grant?.device).toBe(devices[1]);
    expect(provider.generation).toBe(2);
    expect((await provider.provide()).device).toBe(devices[1]);
    expect(devices[0].destroy).not.toHaveBeenCalled();
  });

  it("recovers from a loss forced by destroy(), which only the owner's own dispose doesn't", async () => {
    const { gpu, devices, requests } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const states: DeviceState[] = [];
    provider.onStateChange((state) => states.push(state));

    devices[0].destroy(); // someone else's destroy: a test forcing a loss, as on a real device (R62)
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(["lost", "ready"]);
    expect(requests).toHaveLength(2);
    expect(provider.grant?.device).toBe(devices[1]);

    provider.dispose(); // the owner's: not replaced
    await vi.advanceTimersByTimeAsync(10_000);
    expect(states).toEqual(["lost", "ready", "disposed"]);
    expect(devices[1].destroy).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
    await expect(provider.provide()).rejects.toThrow("disposed");
  });

  it("holds a provider call made while the device is lost until the replacement exists", async () => {
    const { gpu, devices, state } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    state.failNext = 1; // the request made at once fails; the next is 1 s later
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(provider.state).toBe("lost");
    expect(provider.grant).toBeNull();

    let provided: unknown = "waiting";
    void provider.provide().then((grant) => (provided = grant.device));
    await vi.advanceTimersByTimeAsync(999);
    expect(provided).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(provided).toBe(devices[1]);
    expect(provider.state).toBe("ready");
  });

  it("requests a replacement at once, after 1 s and after 5 s, then is unavailable", async () => {
    const { gpu, devices, requests, state } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const states: DeviceState[] = [];
    provider.onStateChange((s) => states.push(s));
    state.failNext = 3;
    devices[0].lose();
    const waiting = provider.provide().then(
      () => "provided",
      (error: Error) => error.message,
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(4999);
    expect(requests).toHaveLength(3);
    expect(provider.state).toBe("lost");
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(4);

    expect(states).toEqual(["lost", "unavailable"]);
    expect(await waiting).toContain("unavailable");
    await expect(provider.provide()).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(4); // and it stops asking
  });

  it("replaces a second loss as it did the first", async () => {
    const { gpu, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    devices[1].lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(provider.state).toBe("ready");
    expect(provider.grant?.device).toBe(devices[2]);
    expect(provider.generation).toBe(3);
  });

  it("counts an uncaptured error and a loss as failures, tells them with the device's generation, a loss before the state listeners (task C2)", async () => {
    const { gpu, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const heard: string[] = [];
    const stop = provider.onFailure((f) => heard.push(`${f.kind} ${f.generation} ${f.message}`));
    provider.onStateChange((state) => heard.push(state));
    expect(provider.failures).toBe(0);
    devices[0].uncaptured("Invalid CommandBuffer");
    expect(provider.failures).toBe(1);
    devices[0].lose("the GPU process restarted");
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toEqual(["error 1 Invalid CommandBuffer", "lost 1 the GPU process restarted", "lost", "ready"]);
    expect(provider.failures).toBe(2);
    // the lost device's late errors are not the owner's any more; the replacement's are, with its generation
    devices[0].uncaptured("late");
    devices[1].uncaptured("on the new device");
    expect(heard.slice(4)).toEqual(["error 2 on the new device"]);
    // a listener that stopped hears nothing; the owner's own dispose is no failure
    stop();
    devices[1].uncaptured("unheard");
    expect(provider.failures).toBe(4);
    provider.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(provider.failures).toBe(4);
  });

  it("dispose destroys the device once, and ends a recovery that was under way", async () => {
    const { gpu, devices, requests, state } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    provider.dispose();
    provider.dispose();
    expect(devices[0].destroy).toHaveBeenCalledTimes(1);
    expect(provider.state).toBe("disposed");
    expect(provider.grant).toBeNull();
    await expect(provider.provide()).rejects.toThrow("disposed");

    const second = await createDeviceProvider(gpu);
    state.failNext = 1;
    devices[1].lose();
    await vi.advanceTimersByTimeAsync(0);
    const waiting = second.provide().then(
      () => "provided",
      (error: Error) => error.message,
    );
    const asked = requests.length;
    second.dispose();
    expect(await waiting).toContain("disposed");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requests).toHaveLength(asked); // the retry due at 1 s was dropped
  });

  it("asks for no replacement when a listener disposes the owner on hearing of the loss", async () => {
    const { gpu, devices, requests } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    provider.onStateChange((state) => {
      if (state === "lost") provider.dispose();
    });
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(provider.state).toBe("disposed");
    expect(requests).toHaveLength(1); // the first device's only
    expect(devices).toHaveLength(1);
  });

  it("recovers though a state listener throws, tells the others, and answers the provider calls that wait", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { gpu, devices, requests } = standInGpu();
      const provider = await createDeviceProvider(gpu);
      const heard: DeviceState[] = [];
      provider.onStateChange(() => {
        throw new Error("a listener's own fault");
      });
      provider.onStateChange((state) => heard.push(state));
      devices[0].lose();
      await Promise.resolve(); // the loss is handled before its replacement is asked for
      const waiting = provider.provide();
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toHaveLength(2); // a replacement was asked for
      expect(provider.state).toBe("ready");
      expect((await waiting).device).toBe(devices[1]);
      expect(heard).toEqual(["lost", "ready"]);
      expect(warn).toHaveBeenCalledTimes(2); // each time it threw
    } finally {
      warn.mockRestore();
    }
  });

  it("destroys a replacement that arrives after dispose", async () => {
    const { gpu, adapter, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    // the replacement's request is still out when dispose is called
    let answer!: (device: ReturnType<typeof standInDevice>) => void;
    adapter.requestDevice = () => new Promise((resolve) => (answer = resolve));
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    provider.dispose();
    const late = standInDevice();
    answer(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.destroy).toHaveBeenCalledTimes(1);
    expect(provider.grant).toBeNull();
    expect(provider.state).toBe("disposed");
  });

  it("gives the render core the device in use, its queue and no canvas, and passes the core's status back", async () => {
    const { gpu, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const attach = vi.fn(async () => 0);
    expect(await provider.attachCore(attach)).toBe(0);
    expect(attach).toHaveBeenCalledWith(devices[0], devices[0].queue, undefined);
    expect(await provider.attachCore(async () => 7)).toBe(7);

    provider.dispose();
    await expect(provider.attachCore(attach)).rejects.toThrow("disposed");
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it("lets the core re-attach after a forced loss, to the new device, and refuses it the device while it is lost", async () => {
    const { gpu, devices, state } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const attach = vi.fn(async (_device: unknown, _queue: unknown, _canvas: undefined) => 0);
    // the core's host, as `coreCascades.ts` is: attached once, and again whenever the state is "ready" after a loss
    const attachments: unknown[] = [];
    const reattach = () =>
      provider.attachCore(attach).then(
        () => void attachments.push(attach.mock.lastCall![0]),
        (error: Error) => void attachments.push(error.message),
      );
    provider.onStateChange((s) => {
      if (s === "ready") void reattach();
    });
    await reattach();

    state.failNext = 1;
    devices[0].destroy();
    await vi.advanceTimersByTimeAsync(0);
    await reattach(); // a frame drawn while the device is lost
    await vi.advanceTimersByTimeAsync(1000);

    expect(attachments).toEqual([devices[0], expect.stringContaining("lost"), devices[1]]);
    expect(attach).toHaveBeenLastCalledWith(devices[1], devices[1].queue, undefined);
  });

  describe("the loss path's restore steps", () => {
    it("run in the order added, with the new device, before anyone else is given it", async () => {
      const { gpu, devices } = standInGpu();
      const provider = await createDeviceProvider(gpu);
      const order: string[] = [];
      let finishFirst!: () => void;
      provider.addRestoreStep(async (grant) => {
        order.push(`first ${devices.indexOf(grant.device as never)}`);
        await new Promise<void>((resolve) => (finishFirst = resolve));
        order.push("first done");
      });
      provider.addRestoreStep((grant) => void order.push(`second ${devices.indexOf(grant.device as never)} after ${order.at(-1)}`));
      provider.onStateChange((s) => void order.push(s));
      provider.attachCore(async () => 0); // nothing is restored for the first device

      devices[0].lose();
      const provided = provider.provide().then((grant: DeviceGrant) => void order.push(`provided ${devices.indexOf(grant.device as never)}`));
      await vi.advanceTimersByTimeAsync(0);
      // the replacement exists, and is counted, but it is the first step's alone
      expect(devices).toHaveLength(2);
      expect(provider.generation).toBe(2);
      expect(provider.state).toBe("lost");
      expect(provider.grant).toBeNull();
      await expect(provider.attachCore(async () => 0)).rejects.toThrow("lost");
      expect(order).toEqual(["lost", "first 1"]);

      finishFirst();
      await provided;
      expect(order).toEqual(["lost", "first 1", "first done", "second 1 after first done", "ready", "provided 1"]);
      expect(provider.grant?.device).toBe(devices[1]);
    });

    it("go on past a step that fails, warning once for it", async () => {
      const { gpu, devices } = standInGpu();
      const provider = await createDeviceProvider(gpu);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const after = vi.fn();
      provider.addRestoreStep(() => {
        throw new Error("could not wrap");
      });
      provider.addRestoreStep(after);
      devices[0].lose();
      await vi.advanceTimersByTimeAsync(0);
      expect(after).toHaveBeenCalledTimes(1);
      expect(provider.state).toBe("ready");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("loss path");
      warn.mockRestore();
    });

    it("start over on the next device when the one being restored is lost too", async () => {
      const { gpu, devices } = standInGpu();
      const provider = await createDeviceProvider(gpu);
      const states: DeviceState[] = [];
      provider.onStateChange((s) => states.push(s));
      const seen: number[] = [];
      const afterIt: number[] = [];
      let losing = true;
      provider.addRestoreStep(async (grant) => {
        seen.push(devices.indexOf(grant.device as never));
        if (losing) {
          losing = false;
          (grant.device as ReturnType<typeof standInDevice>).lose(); // lost while it is restored
          await Promise.resolve();
        }
      });
      provider.addRestoreStep((grant) => void afterIt.push(devices.indexOf(grant.device as never)));
      devices[0].lose();
      // the loss, the replacement, its loss inside the step, and the next replacement: each its own turn of the timers
      for (let turn = 0; turn < 4; turn++) await vi.advanceTimersByTimeAsync(1);
      expect(seen).toEqual([1, 2]);
      expect(afterIt).toEqual([2]); // the steps after the loss did not run on the lost device
      expect(states).toEqual(["lost", "ready"]); // one loss as the listeners see it
      expect(provider.grant?.device).toBe(devices[2]);
    });

    it("no longer run once removed", async () => {
      const { gpu, devices } = standInGpu();
      const provider = await createDeviceProvider(gpu);
      const step = vi.fn();
      provider.addRestoreStep(step)();
      devices[0].lose();
      await vi.advanceTimersByTimeAsync(0);
      expect(provider.state).toBe("ready");
      expect(step).not.toHaveBeenCalled();
    });

    it("stop when the owner is disposed while they run, destroying the device they were given", async () => {
      const { gpu, devices } = standInGpu();
      const provider = await createDeviceProvider(gpu);
      const later = vi.fn();
      provider.addRestoreStep(() => provider.dispose());
      provider.addRestoreStep(later);
      devices[0].lose();
      await vi.advanceTimersByTimeAsync(0);
      expect(later).not.toHaveBeenCalled();
      expect(provider.state).toBe("disposed");
      expect(devices[1].destroy).toHaveBeenCalledTimes(1);
      await expect(provider.provide()).rejects.toThrow("disposed");
    });
  });
});
