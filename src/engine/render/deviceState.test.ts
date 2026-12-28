// ADR 0833, task C13: `Graphics.deviceState`, read through `Graphics` itself, where the render core's device owner
// (`core/gpu/DeviceOwner.ts`, task C1) holds the main surface's device. The owner runs as built, against a stand-in for
// `navigator.gpu` whose devices can be destroyed on purpose (as a test forces a loss on a real device, R62) and whose
// requests can be refused; recovery is timed by the owner's own timers, moved by the test (no wall clock). Where Babylon
// owns the device is `engine/tests/createEngine.test.ts`'s and `babylon/babylonDeviceState.test.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "./Graphics";
import { createDeviceProvider, type DeviceProvider } from "./core/gpu/DeviceOwner";
import { deviceReportOf, followDeviceOwner } from "./deviceState";

/** `navigator.gpu` with one adapter whose devices can be destroyed; `refuse` makes that many of the next requests fail. */
function standInGpu() {
  const devices: { destroy(): void; lose(message: string): void }[] = [];
  const state = { refuse: 0 };
  const adapter = {
    features: new Set<string>(),
    limits: {},
    requestDevice: async () => {
      if (state.refuse > 0) {
        state.refuse--;
        throw new Error("device creation failed");
      }
      let settle!: (info: { reason: string; message?: string }) => void;
      const lost = new Promise<{ reason: string; message?: string }>((resolve) => (settle = resolve));
      const device = { queue: {}, lost, destroy: () => settle({ reason: "destroyed" }), lose: (message: string) => settle({ reason: "unknown", message }), addEventListener: () => undefined };
      devices.push(device);
      return device;
    },
  };
  return { gpu: { requestAdapter: async () => adapter }, devices, state };
}

describe("Graphics.deviceState (ADR 0833, task C13)", () => {
  const owners: DeviceProvider[] = [];
  /** A World surface whose device the core's owner holds, followed as `createEngine` follows it. */
  async function surfaceOnOwner(gpu = standInGpu()) {
    const owner = await createDeviceProvider(gpu.gpu);
    owners.push(owner);
    const surface = {};
    followDeviceOwner(surface, owner);
    return { ...gpu, owner, surface };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const owner of owners.splice(0)) owner.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads "ready" with no surface', () => {
    expect(Graphics.deviceState).toBe("ready");
  });

  it('reads "ready" on a surface whose device is there', async () => {
    await surfaceOnOwner();
    expect(Graphics.deviceState).toBe("ready");
  });

  it('reads "lost" when the device is destroyed on purpose, then "ready" when the owner has another', async () => {
    const { owner, devices } = await surfaceOnOwner();
    const seen: string[] = [];
    owner.onStateChange(() => seen.push(Graphics.deviceState));

    devices[0].destroy();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["lost", "ready"]);
    expect(Graphics.deviceState).toBe("ready");
    expect(devices).toHaveLength(2);
  });

  it('stays "lost" while the replacement is still being asked for', async () => {
    const gpu = standInGpu();
    const { devices } = await surfaceOnOwner(gpu);
    gpu.state.refuse = 1;

    devices[0].destroy();
    await vi.advanceTimersByTimeAsync(0); // the first request is refused; the next is in 1 s
    expect(Graphics.deviceState).toBe("lost");
    await vi.advanceTimersByTimeAsync(1000);
    expect(Graphics.deviceState).toBe("ready");
  });

  it('reads "unavailable" after three refused requests, and stays so', async () => {
    const gpu = standInGpu();
    const { devices } = await surfaceOnOwner(gpu);
    gpu.state.refuse = 3;

    devices[0].destroy();
    await vi.advanceTimersByTimeAsync(0);
    expect(Graphics.deviceState).toBe("lost");
    await vi.advanceTimersByTimeAsync(1000);
    expect(Graphics.deviceState).toBe("lost");
    await vi.advanceTimersByTimeAsync(5000);
    expect(Graphics.deviceState).toBe("unavailable");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(Graphics.deviceState).toBe("unavailable");
  });

  it("keeps the browser's reason out of the field: it goes to the console and the surface's diagnostics, with the failures", async () => {
    const warn = vi.mocked(console.warn);
    const { devices, surface } = await surfaceOnOwner();
    expect(deviceReportOf(surface)).toEqual({ state: "ready", failures: 0, lastLoss: "" });

    devices[0].lose("the GPU process restarted");
    await vi.advanceTimersByTimeAsync(0);
    expect(Graphics.deviceState).toBe("ready");
    expect(deviceReportOf(surface)).toEqual({ state: "ready", failures: 1, lastLoss: "the GPU process restarted" });
    expect(warn.mock.calls.some((call) => String(call[0]).includes("the GPU process restarted"))).toBe(true);
  });

  it("follows the newest surface; when it goes, the one before it again; with none left, \"ready\"", async () => {
    const gpu = standInGpu();
    const first = await surfaceOnOwner(gpu);
    gpu.state.refuse = 3;
    first.devices[0].destroy();
    await vi.advanceTimersByTimeAsync(6000);
    expect(Graphics.deviceState).toBe("unavailable");

    const second = await surfaceOnOwner(); // a newer surface: the main one now
    expect(Graphics.deviceState).toBe("ready");
    second.owner.dispose(); // its surface goes (the owner is disposed with its engine)
    expect(Graphics.deviceState).toBe("unavailable");
    expect(deviceReportOf(second.surface)).toBeNull();
    first.owner.dispose();
    expect(Graphics.deviceState).toBe("ready");
  });

  describe("with several surfaces, the newest that still draws (point 4 as task FX20 amends it)", () => {
    /** A surface that starts on an owner of its own, and the device it has. */
    async function starting() {
      const { gpu, devices, state } = standInGpu();
      const owner = await createDeviceProvider(gpu);
      owners.push(owner);
      const surface = {};
      return { followed: followDeviceOwner(surface, owner, true), surface, devices, state, owner };
    }
    /** Its device lost, with the replacement `after` a second (the first request is refused). */
    async function lose(of: { devices: { destroy(): void }[]; state: { refuse: number } }): Promise<void> {
      of.state.refuse = 1;
      of.devices.at(-1)!.destroy();
      await vi.advanceTimersByTimeAsync(0);
    }

    it("a surface that starts, waits, or draws no more is passed over beside one that draws, whose loss is read", async () => {
      const game = await starting();
      game.followed.draws();
      const tile = await starting();
      for (const say of [() => undefined, () => tile.followed.waits(), () => tile.followed.drawsNoMore()]) {
        say();
        expect(Graphics.deviceState).toBe("ready");
        await lose(game);
        expect(Graphics.deviceState).toBe("lost");
        await vi.advanceTimersByTimeAsync(1000);
        expect(Graphics.deviceState).toBe("ready");
      }
      expect(deviceReportOf(tile.surface)).toMatchObject({ state: "unavailable" }); // its own report says it
      tile.followed.release(); // (its owner's disposal no longer does)
      expect(deviceReportOf(tile.surface)).toBeNull();
    });

    it("the loss of a surface that starts or waits is not the game's; once it draws, it is", async () => {
      const game = await starting();
      game.followed.draws();
      const tile = await starting();
      await lose(tile);
      expect(Graphics.deviceState).toBe("ready");
      tile.followed.waits();
      expect(Graphics.deviceState).toBe("ready");
      tile.followed.draws();
      expect(Graphics.deviceState).toBe("lost");
    });

    it("where none draws: one that starts before one that waits before one that draws no more, whatever their order", async () => {
      const waits = await starting();
      waits.followed.waits();
      const starts = await starting();
      const ended = await starting();
      ended.followed.drawsNoMore();
      expect(Graphics.deviceState).toBe("ready");
      await lose(starts);
      expect(Graphics.deviceState).toBe("lost");
      starts.owner.dispose();
      expect(Graphics.deviceState).toBe("ready"); // the one that waits
      await lose(waits);
      expect(Graphics.deviceState).toBe("lost");
      waits.owner.dispose();
      expect(Graphics.deviceState).toBe("unavailable"); // only the one that draws no more is left
      ended.followed.release();
      expect(Graphics.deviceState).toBe("ready");
    });

    it("a newer surface whose device is gone for good gives way to an older one that draws", async () => {
      const older = await starting();
      older.followed.draws();
      const newer = await starting();
      newer.followed.draws();
      newer.state.refuse = 3;
      newer.devices[0]!.destroy();
      await vi.advanceTimersByTimeAsync(0);
      expect(Graphics.deviceState).toBe("lost");
      await vi.advanceTimersByTimeAsync(6000);
      expect(Graphics.deviceState).toBe("ready");
      older.owner.dispose();
      expect(Graphics.deviceState).toBe("unavailable");
    });
  });
});
