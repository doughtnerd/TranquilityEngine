// ADR 0827 (ruling R14): the GPU device the host makes for Babylon and the render core, driven through its own
// interface against a stand-in for `navigator.gpu` whose devices can be lost and whose requests can be made to fail.
// Recovery is timed by the module's own timers, moved by the test (no wall clock). How Babylon's engine takes the
// device (the patch's `deviceProvider`) is `engine/tests/createEngine.test.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindSharedDevice, createSharedDevice, runSeam, sharedDeviceOf, type DeviceState, type GpuDeviceDescriptor } from "./sharedDevice";

function standInDevice() {
  let settle!: (info: { reason: string }) => void;
  const lost = new Promise<{ reason: string }>((resolve) => (settle = resolve));
  const device = {
    queue: { of: "this device" },
    lost,
    destroy: vi.fn(() => settle({ reason: "destroyed" })),
    /** The browser loses the device (a driver reset, the GPU process restarted). */
    lose: () => settle({ reason: "unknown" }),
  };
  return device;
}

/** `navigator.gpu` with one adapter. `failNext` makes that many of the next device requests fail. */
function standInGpu() {
  const devices: ReturnType<typeof standInDevice>[] = [];
  const requests: GpuDeviceDescriptor[] = [];
  const state = { failNext: 0, adapter: true };
  // A browser's limits are accessors on the prototype, not own properties.
  const limits = Object.create({ maxTextureDimension2D: 16384, maxBindGroups: 4, maxColorAttachments: 8, minSubgroupSize: 4, maxSubgroupSize: 64 }) as object;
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

describe("the shared GPU device (ADR 0827, R14)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("asks the adapter for what Babylon would: every feature, and its limits but the two a device can't be asked for", async () => {
    const { gpu, adapter, devices, requests } = standInGpu();
    const shared = await createSharedDevice(gpu);
    expect(requests).toHaveLength(1);
    expect(requests[0].requiredFeatures).toEqual(["timestamp-query", "texture-compression-bc", "float32-filterable"]);
    expect(requests[0].requiredLimits).toEqual({ maxTextureDimension2D: 16384, maxBindGroups: 4, maxColorAttachments: 8 });
    expect(shared.state).toBe("ready");
    expect(shared.grant).toEqual({ adapter, device: devices[0] });
    expect(await shared.provide()).toBe(shared.grant);
  });

  it("rejects when there is no adapter or no device, after one request", async () => {
    const none = standInGpu();
    none.state.adapter = false;
    await expect(createSharedDevice(none.gpu)).rejects.toThrow("no WebGPU adapter");
    const failing = standInGpu();
    failing.state.failNext = 1;
    await expect(createSharedDevice(failing.gpu)).rejects.toThrow("device creation failed");
    expect(failing.requests).toHaveLength(1);
  });

  it("after a loss, makes a new device and gives it to a provider call that was waiting", async () => {
    const { gpu, devices, requests } = standInGpu();
    const shared = await createSharedDevice(gpu);
    const states: DeviceState[] = [];
    shared.onStateChange((state) => states.push(state));

    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    // the replacement was requested at once and is in use
    expect(requests).toHaveLength(2);
    expect(states).toEqual(["lost", "ready"]);
    expect(shared.grant?.device).toBe(devices[1]);
    expect((await shared.provide()).device).toBe(devices[1]);
    expect(devices[0].destroy).not.toHaveBeenCalled();
  });

  it("holds a provider call made while the device is lost until the replacement exists", async () => {
    const { gpu, devices, state } = standInGpu();
    const shared = await createSharedDevice(gpu);
    state.failNext = 1; // the request made at once fails; the next is 1 s later
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(shared.state).toBe("lost");
    expect(shared.grant).toBeNull();

    let provided: unknown = "waiting";
    void shared.provide().then((grant) => (provided = grant.device));
    await vi.advanceTimersByTimeAsync(999);
    expect(provided).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(provided).toBe(devices[1]);
    expect(shared.state).toBe("ready");
  });

  it("requests a replacement at once, after 1 s and after 5 s, then is unavailable", async () => {
    const { gpu, devices, requests, state } = standInGpu();
    const shared = await createSharedDevice(gpu);
    const states: DeviceState[] = [];
    shared.onStateChange((s) => states.push(s));
    state.failNext = 3;
    devices[0].lose();
    const waiting = shared.provide().then(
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
    expect(shared.state).toBe("lost");
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(4);

    expect(states).toEqual(["lost", "unavailable"]);
    expect(await waiting).toContain("unavailable");
    await expect(shared.provide()).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(4); // and it stops asking
  });

  it("replaces a second loss as it did the first", async () => {
    const { gpu, devices } = standInGpu();
    const shared = await createSharedDevice(gpu);
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    devices[1].lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(shared.state).toBe("ready");
    expect(shared.grant?.device).toBe(devices[2]);
  });

  it("does not replace a device that was destroyed on purpose", async () => {
    const { gpu, devices, requests } = standInGpu();
    const shared = await createSharedDevice(gpu);
    devices[0].destroy();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shared.state).toBe("disposed");
    expect(requests).toHaveLength(1);
    await expect(shared.provide()).rejects.toThrow("disposed");
  });

  it("dispose destroys the device once, and ends a recovery that was under way", async () => {
    const { gpu, devices, requests, state } = standInGpu();
    const shared = await createSharedDevice(gpu);
    shared.dispose();
    shared.dispose();
    expect(devices[0].destroy).toHaveBeenCalledTimes(1);
    expect(shared.state).toBe("disposed");
    expect(shared.grant).toBeNull();
    await expect(shared.provide()).rejects.toThrow("disposed");

    const second = await createSharedDevice(gpu);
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

  it("destroys a replacement that arrives after dispose", async () => {
    const { gpu, adapter, devices } = standInGpu();
    const shared = await createSharedDevice(gpu);
    // the replacement's request is still out when dispose is called
    let answer!: (device: ReturnType<typeof standInDevice>) => void;
    adapter.requestDevice = () => new Promise((resolve) => (answer = resolve));
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    shared.dispose();
    const late = standInDevice();
    answer(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.destroy).toHaveBeenCalledTimes(1);
    expect(shared.grant).toBeNull();
    expect(shared.state).toBe("disposed");
  });

  it("gives the render core the device in use, its queue and no canvas, and passes the core's status back", async () => {
    const { gpu, devices } = standInGpu();
    const shared = await createSharedDevice(gpu);
    const attach = vi.fn(async () => 0);
    expect(await shared.attachCore(attach)).toBe(0);
    expect(attach).toHaveBeenCalledWith(devices[0], devices[0].queue, undefined);
    expect(await shared.attachCore(async () => 7)).toBe(7);

    // after a recovery the core is attached again, to the new device
    devices[0].lose();
    await vi.advanceTimersByTimeAsync(0);
    await shared.attachCore(attach);
    expect(attach).toHaveBeenLastCalledWith(devices[1], devices[1].queue, undefined);

    shared.dispose();
    await expect(shared.attachCore(attach)).rejects.toThrow("disposed");
    expect(attach).toHaveBeenCalledTimes(2);
  });

  it("is found from the engine it is bound to, and goes when that engine is disposed", async () => {
    const { gpu, devices } = standInGpu();
    const shared = await createSharedDevice(gpu);
    const disposers: (() => void)[] = [];
    const engine = { onDisposeObservable: { addOnce: (callback: () => void) => disposers.push(callback) } };
    expect(sharedDeviceOf(engine)).toBeNull();
    bindSharedDevice(engine, shared);
    expect(sharedDeviceOf(engine)).toBe(shared);
    expect(sharedDeviceOf({})).toBeNull();
    for (const dispose of disposers) dispose();
    expect(shared.state).toBe("disposed");
    expect(devices[0].destroy).toHaveBeenCalledTimes(1);
  });
});

describe("the flush rule at a seam (architecture.md section 3.2)", () => {
  /** One queue; a guest that records passes into an encoder it submits when flushed, as Babylon's engine does. */
  function standInFrame() {
    const queue: string[] = [];
    const recorded: string[] = [];
    const babylon = {
      record: (pass: string) => void recorded.push(pass),
      flushFramebuffer: () => void queue.push(...recorded.splice(0)),
    };
    return { queue, babylon };
  }

  it("puts the core's passes after what Babylon recorded before the seam and before what it records after", () => {
    const { queue, babylon } = standInFrame();
    babylon.record("babylon: reads the texture as it was");
    babylon.record("babylon: draws into the texture");
    const status = runSeam(babylon, () => {
      queue.push("core: draws over it"); // the core submits inside its call
      return 0;
    });
    babylon.record("babylon: samples what the core drew");
    babylon.flushFramebuffer(); // the end of Babylon's frame

    expect(status).toBe(0);
    expect(queue).toEqual(["babylon: reads the texture as it was", "babylon: draws into the texture", "core: draws over it", "babylon: samples what the core drew"]);
  });

  it("flushes once a seam, before the core", () => {
    const order: string[] = [];
    runSeam({ flushFramebuffer: () => void order.push("flush") }, () => void order.push("core"));
    expect(order).toEqual(["flush", "core"]);
  });

  it("refuses core passes that would be submitted after the call returns", () => {
    expect(() => runSeam({ flushFramebuffer: () => undefined }, async () => 0)).toThrow("returned a promise");
  });
});
