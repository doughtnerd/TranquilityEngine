// Task O1: the core frame's occlusion through a lost GPU device (ADR 0834, task F7). The same harness as
// `deviceLoss.test.ts`: the device's owner over a stand-in for `navigator.gpu` whose devices `destroy()` loses, and the
// core's null-device build, which takes each device the owner hands over as a new null device. A wall hides three
// spheres in LOD groups; the device is lost and comes back, and the spheres are hidden again, answered "occluded",
// and the frame draws what it drew before the loss (the occluders' declarations live in the core, which outlives the
// device).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { CoreHost, type CoreHostOptions } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import "./parts";

/** Just enough DOM for a surface in Node (as `deviceLoss.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

/** A device as the owner sees one (`gpu/webgpu.ts`); `destroy()` loses it, as `GPUDevice.destroy()` does. */
function standInDevice() {
  let settle!: (info: { reason: string; message?: string }) => void;
  const lost = new Promise<{ reason: string; message?: string }>((resolve) => (settle = resolve));
  return { label: "MycoSharedDevice", queue: {}, lost, destroy: () => settle({ reason: "destroyed" }), addEventListener: () => {} };
}

/** `navigator.gpu` with one adapter; every device it made, in order. */
function standInGpu() {
  const devices: ReturnType<typeof standInDevice>[] = [];
  const adapter = {
    features: new Set<string>(),
    limits: Object.create({ maxTextureDimension2D: 8192, maxBindGroups: 4 }) as object,
    requestDevice: async () => {
      const device = standInDevice();
      devices.push(device);
      return device;
    },
  };
  return { gpu: { requestAdapter: async () => adapter }, devices };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
const defaults = parseGraphics(undefined).graphics;

let devices: ReturnType<typeof standInDevice>[];
let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  const high = defaults.tiers.find((t) => t.name === "High")!;
  Graphics._configure({ ...defaults, tiers: [...defaults.tiers, { ...high, name: "Occluding" }] });
  expect(Graphics._apply("Occluding")).toBe(true);
  const gpu = standInGpu();
  devices = gpu.devices;
  vi.stubGlobal("navigator", { gpu: gpu.gpu });
  // The core's null build stands in for the browser's: each device the owner hands over is a new null device.
  const create = CoreHost.create.bind(CoreHost);
  vi.spyOn(CoreHost, "create").mockImplementation((feeds, options?: CoreHostOptions) => create(feeds, { ...options, device: "null" }));
  vi.spyOn(CoreHost.prototype, "attachDevice").mockImplementation(async function (this: CoreHost) {
    return this.attachNullDevice();
  });
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  Graphics._configure(defaults);
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Frames of `world` on `s`, a turn of the page's tasks after each (the owner's recovery runs in them). */
async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    world.advanceClock(1 / 60);
    s.sync(world);
    s.render(world);
    await tick();
  }
}

/** Waits, drawing frames, until the surface's device has failed once and `Graphics.deviceState` is ready (bounded). */
async function recover(s: CoreSurface, world: World): Promise<void> {
  for (let i = 0; i < 4000; i++) {
    await Promise.resolve();
    if (Graphics.deviceState === "ready" && (s.diagnostics().device?.failures ?? 0) >= 1) return;
    if (i % 20 === 19) await frames(s, world);
  }
  throw new Error(`the device did not come back; state ${Graphics.deviceState}`);
}

/** The colour pass's draws of one frame: each draw's count and instances. */
async function colourOfAFrame(s: CoreSurface, world: World): Promise<string[]> {
  s.diagnostics();
  await frames(s, world);
  return ((s.diagnostics().draws ?? []) as readonly CoreDraw[]).filter((d) => d.pass === "colour").map((d) => `${d.count}x${d.instances}`);
}

function at(node: GameObject, x: number, y: number, z: number): GameObject {
  node.transform!.position.set(x, y, z);
  return node;
}

describe("the core frame's occlusion through a lost device (task O1)", () => {
  it("hides what the wall hides again once the device is back, and draws what it drew", async () => {
    const world = World.require();
    at(GameObject.create("camera"), 0, 0, -8).addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
    const wall = at(GameObject.create("wall"), 0, 0, 0);
    wall.transform!.scale.set(10, 9, 0.5);
    wall.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
    const behind = [-2, 0, 2].map((x) => {
      const node = at(GameObject.create(`behind ${x}`), x, 0, 5);
      const group = node.addBehavior(LODGroup, { levels: [0.0001], size: 1 } as never) as LODGroup;
      GameObject.create(`behind ${x} mesh`, { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:sphere", castShadows: false } as never);
      return group;
    });
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "gpu" }));
    expect(await s.started).toBe(true);
    await frames(s, world, 30);
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
    const before = await colourOfAFrame(s, world);
    // the wall alone: no sphere's draw
    expect(before.some((d) => d.endsWith("x3"))).toBe(false);

    devices.at(-1)!.destroy();
    await recover(s, world);
    expect(devices).toHaveLength(2);
    await frames(s, world, 30);
    expect(behind.map((g) => g.visibility)).toEqual(["occluded", "occluded", "occluded"]);
    expect(await colourOfAFrame(s, world)).toEqual(before);
  });
});
