// Task C8: a lost device re-fetches the textures handed to the core (`assetsTextures.ts`, `assets.ts`), through the
// device's owner (`gpu/DeviceOwner.ts`, task C1) against a stand-in for `navigator.gpu` whose device the test loses, its
// recovery timed by the owner's own timers, moved by the test. The re-fetch is asked for once a texture and counted, and
// so is its answer; the GPU memory report equals what the core holds through the loss. Recovery itself is task C22's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets } from "./assets";
import { MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, MESH_VERTEX_LAYOUT_POSITION_NORMAL } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { createDeviceProvider } from "./gpu/DeviceOwner";

function standInDevice() {
  let settle!: (info: { reason: string; message?: string }) => void;
  const lost = new Promise<{ reason: string; message?: string }>((resolve) => (settle = resolve));
  return {
    queue: {},
    lost,
    destroy: () => settle({ reason: "destroyed" }),
    /** The browser loses the device (a driver reset, the GPU process restarted). */
    lose: () => settle({ reason: "unknown" }),
    addEventListener: () => {},
  };
}

function standInGpu() {
  const devices: ReturnType<typeof standInDevice>[] = [];
  const adapter = {
    features: new Set<string>(),
    limits: {},
    requestDevice: async () => {
      const device = standInDevice();
      devices.push(device);
      return device;
    },
  };
  return { gpu: { requestAdapter: async () => adapter }, devices };
}

describe("textures re-fetched after a lost device (task C8)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("asks the host to re-fetch every texture once the replacement is restored, counts each ask and answer, and reports the bytes held", async () => {
    const { gpu, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const assets = new Assets();
    const asked: number[] = [];
    const answers = new Map<number, (texture: unknown) => void>();
    const stop = assets.watch(provider, (handle) => {
      asked.push(handle);
      return new Promise((resolve) => answers.set(handle, resolve));
    });
    const t = assets.textures;
    const a = t.declare({ name: "albedo" }, 4096, 11);
    const b = t.declare({ name: "normal" }, 1024, 12);
    const c = t.declare({ name: "gone" }, 256, 13);
    t.free(c); // freed before the loss: never re-fetched
    expect(assets.memory()).toMatchObject({ textures: 2, textureBytes: 5120, gpuBytes: 5120 });

    devices[0]!.lose();
    await vi.advanceTimersByTimeAsync(0); // the loss is handled, the replacement requested and restored
    expect(t.counts.losses).toBe(1);
    expect(provider.generation).toBe(2);
    expect(provider.state).toBe("ready");
    expect(asked.sort()).toEqual([11, 12]);
    expect(t.counts.refetchAsked).toBe(2);
    expect(t.texture(a)).toBeNull();
    expect(assets.memory()).toMatchObject({ textures: 0, textureBytes: 0, gpuBytes: 0 });

    const remade = { name: "albedo again" };
    answers.get(11)!(remade);
    answers.get(12)!(null); // the host could not fetch it
    await vi.advanceTimersByTimeAsync(0);
    expect(t.counts).toEqual({ losses: 1, refetchAsked: 2, refetched: 1, refetchFailed: 1 });
    expect(t.texture(a)).toBe(remade);
    expect(t.texture(b)).toBeNull();
    expect(assets.memory()).toMatchObject({ textures: 1, textureBytes: 4096, gpuBytes: 4096 });

    // Stopped: a later loss asks for nothing.
    stop();
    devices[1]!.lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.counts.refetchAsked).toBe(2);
    provider.dispose();
  });

  it("an answer for a texture freed, or lost again, before it came is dropped; a host that throws is counted as failed", async () => {
    const { gpu, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const assets = new Assets();
    const answers: ((texture: unknown) => void)[] = [];
    assets.watch(provider, (handle) => {
      if (handle === 3) throw new Error("no source");
      return new Promise((resolve) => answers.push(resolve));
    });
    const t = assets.textures;
    const a = t.declare({}, 10, 1);
    const b = t.declare({}, 20, 2);
    t.declare({}, 30, 3);
    devices[0]!.lose();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.counts).toEqual({ losses: 1, refetchAsked: 3, refetched: 0, refetchFailed: 1 });
    t.free(a);
    const reused = t.declare({ name: "new" }, 40, 4); // takes a's id
    expect(reused).toBe(a);
    devices[1]!.lose(); // b waits on the second loss now
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ name: "late a" });
    answers[1]!({ name: "late b" });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.texture(a)).toBeNull(); // the new texture at a's id was lost with the second device; the late answer is a's old one's
    expect(t.texture(b)).toBeNull();
    expect(t.counts.losses).toBe(2);
    expect(t.counts.refetched).toBe(0);
    provider.dispose();
  });
});

function capacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 4, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0 };
}
const inputs = (frame: number): FrameInputs => ({ frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false });

describe("the GPU memory report (task C8)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("equals what was uploaded, meshes and textures, and loses the device's part at a loss", async () => {
    const { gpu, devices } = standInGpu();
    const provider = await createDeviceProvider(gpu);
    const host = await CoreHost.create([]);
    try {
      expect(host.beginFrame(capacities(), inputs(1))).toBe(true);
      const mesh = host.alloc(MESH.id);
      host.meshes.writeMesh(mesh, MESH_FLAGS.LIVE, MESH_VERTEX_LAYOUT_POSITION_NORMAL, MESH_INDEX_FORMAT_U32, 4, 6, [0, 0, 0, 1, 1, 0], 0, 0);
      const assets = new Assets();
      assets.watch(provider, () => null);
      const quad = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0), indices: Uint32Array.of(0, 1, 2, 0, 2, 3) };
      expect(assets.meshes.sync(host, [{ data: quad, handle: mesh, residency: "keptForPicking" }], provider.generation)).toBe(1);
      assets.textures.declare({}, 65536, 1);
      expect(assets.memory()).toEqual({ meshes: 1, meshBytes: 4 * 12 + 6 * 4, textures: 1, textureBytes: 65536, gpuBytes: 4 * 12 + 6 * 4 + 65536, keptBytes: 4 * 12 + 6 * 4, stagedBytes: 0 });
      host.plan();

      devices[0]!.lose();
      await vi.advanceTimersByTimeAsync(0);
      expect(assets.memory()).toEqual({ meshes: 1, meshBytes: 0, textures: 0, textureBytes: 0, gpuBytes: 0, keptBytes: 4 * 12 + 6 * 4, stagedBytes: 0 });

      // The meshes go to the new device at the next sync.
      expect(host.beginFrame(capacities(), inputs(2))).toBe(true);
      expect(assets.meshes.sync(host, [{ data: quad, handle: mesh, residency: "keptForPicking" }], provider.generation)).toBe(1);
      expect(assets.memory()).toMatchObject({ meshes: 1, meshBytes: 4 * 12 + 6 * 4, gpuBytes: 4 * 12 + 6 * 4 });
      host.plan();
    } finally {
      host.dispose();
      provider.dispose();
    }
  });
});
