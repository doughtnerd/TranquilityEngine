// A lost GPU device on the core frame's path (ADR 0834, task F7), through the surface: the device's owner
// (`gpu/DeviceOwner.ts`) over a stand-in for `navigator.gpu` whose devices `destroy()` loses (as a page provokes a
// loss), and the core's null-device build, which takes each device the owner hands over as a new null device (a new
// epoch: every id of the one before is dead), as `CoreSurface.test.ts` stands in for the core's calls. A World with
// meshes is drawn, its device lost, and the World drawn again by itself: `Graphics.deviceState` goes lost then ready,
// the frames' draws are the ones before the loss, each mesh's bytes are handed to the core again exactly once, and
// nothing is said twice. What only a real device shows (the picture on the canvas) is `render-core-frame.spec.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Fog, ReflectionProbe } from "../../components";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { NO_INDEX } from "../../../scene/partition/cellFile";
import { STATIC_ROW, staticBlockRoute } from "../../staticBlocks";
import { WaterSurface } from "../../water/WaterSurface";
import { CoreHost, type CoreHostOptions } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import "./parts";

/** Just enough DOM for a surface in Node (as `worldRows.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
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

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
/** The host's own, which {@link commits} calls. */
const meshCommit = CoreHost.prototype.meshCommit;
let commits: MockInstance<CoreHost["meshCommit"]>;
let devices: ReturnType<typeof standInDevice>[];
let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "red.material.json": { format: "myco.material@1", shader: "lit", color: "#ff0000" } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  const gpu = standInGpu();
  devices = gpu.devices;
  vi.stubGlobal("navigator", { gpu: gpu.gpu });
  // The core's null build stands in for the browser's: each device the owner hands over is a new null device.
  const create = CoreHost.create.bind(CoreHost);
  vi.spyOn(CoreHost, "create").mockImplementation((feeds, options?: CoreHostOptions) => create(feeds, { ...options, device: "null" }));
  vi.spyOn(CoreHost.prototype, "attachDevice").mockImplementation(async function (this: CoreHost) {
    return this.attachNullDevice();
  });
  commits = vi.spyOn(CoreHost.prototype, "meshCommit");
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(world: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "gpu" }));
  expect(await s.started).toBe(true);
  return s;
}

/** Frames of `world` on `s`, a turn of the page's tasks after each (the owner's recovery runs in them). */
async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

/**
 * Waits, drawing frames, until the surface's device has failed `losses` times in all and `Graphics.deviceState` is
 * ready again (bounded): the states `Graphics.deviceState` went through, read at each turn of the page's microtasks.
 */
async function recover(s: CoreSurface, world: World, losses: number): Promise<string[]> {
  const states: string[] = [Graphics.deviceState];
  for (let i = 0; i < 4000; i++) {
    await Promise.resolve();
    const state = Graphics.deviceState;
    if (states.at(-1) !== state) states.push(state);
    if (state === "ready" && (s.diagnostics().device?.failures ?? 0) >= losses) return states;
    if (i % 20 === 19) await frames(s, world);
  }
  throw new Error(`the device did not come back; states seen: ${states.join(", ")}`);
}

/** A frame's draws as the pass draws them: the pass, its pipeline's range, the counts, viewport and scissor. */
function shape(draws: readonly CoreDraw[]): { pass: string; indexed: boolean }[] {
  return draws.map((d) => ({ pass: d.pass, range: d.pipeline.split("/")[0], count: d.count, first: d.first, instances: d.instances, firstInstance: d.firstInstance, indexed: d.indexed, viewport: d.viewport, scissor: d.scissor }));
}

/** The draws of one frame of `world` (the log is read before it, so draws of frames before it are not counted). */
async function drawsOfAFrame(s: CoreSurface, world: World): Promise<{ pass: string; indexed: boolean }[]> {
  s.diagnostics();
  await frames(s, world);
  return shape(s.diagnostics().draws as readonly CoreDraw[]);
}

/** A camera and three renderers on two meshes and two materials. */
function scene(): void {
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 0, -10);
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100 } as never);
  const renderer = (name: string, mesh: string, x: number, values: Record<string, unknown> = {}): void => {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, 0);
    node.addBehavior(MeshRenderer, { mesh, ...values } as never);
  };
  renderer("a", "builtin:cube", -2);
  renderer("b", "builtin:cube", 2);
  renderer("c", "builtin:sphere", 0, { material: "red.material.json" });
}

/** The mesh handles committed since call `from` (`CoreHost.meshCommit`'s first argument), sorted. */
const committed = (from = 0): number[] =>
  commits.mock.calls
    .slice(from)
    .map((c) => c[0])
    .sort((x, y) => x - y);

/** Every warning and error written, as text. */
const said = (): string[] => [...warn.mock.calls, ...error.mock.calls].map((c) => String(c[0]));

describe("a lost device on the core frame (task F7)", () => {
  it("draws the World again by itself: the same draws, each mesh sent again once, nothing said twice", async () => {
    const world = World.require();
    scene();
    // things the core frame does not draw yet, said once each before the loss: the World's (fog, a reflection probe)
    // and a built-in drawer with no core half yet (water)
    GameObject.create("probe").addBehavior(ReflectionProbe, {} as never);
    GameObject.create("fog").addBehavior(Fog, { mode: "linear" } as never);
    GameObject.create("water").addBehavior(WaterSurface, {} as never);
    const s = await start(world);
    // the water's feature loads lazily, on the World's need: frames until it has said what it cannot draw (bounded)
    const cannotDrawSaid = (): string[] => said().filter((text) => text.includes("the core frame does not draw"));
    for (let i = 0; i < 1000 && !cannotDrawSaid().some((text) => text.includes("water")); i++) await frames(s, world);
    await frames(s, world, 30);
    const cannotDraw = cannotDrawSaid();
    expect(cannotDraw.some((text) => text.includes("water"))).toBe(true);
    expect(cannotDraw.length).toBeGreaterThanOrEqual(3);
    const before = await drawsOfAFrame(s, world);
    expect(before.some((d) => d.pass === "colour" && d.indexed)).toBe(true); // the meshes are drawn
    const meshes = committed();
    expect(meshes).toHaveLength(2);
    const saidBefore = said().length;
    expect(Graphics.deviceState).toBe("ready");

    const sent = commits.mock.calls.length;
    devices.at(-1)!.destroy();
    expect(await recover(s, world, 1)).toEqual(["ready", "lost", "ready"]);
    expect(devices).toHaveLength(2);
    await frames(s, world, 30);
    expect(await drawsOfAFrame(s, world)).toEqual(before);
    expect(committed(sent)).toEqual(meshes); // each mesh once on the new device
    // The loss is warned of once (`followDeviceOwner`); nothing else is said, nothing again, and no error.
    const after = said().slice(saidBefore);
    expect(after, after.join("\n")).toHaveLength(1);
    expect(after[0]).toContain("the graphics device was lost");
    expect(error).not.toHaveBeenCalled();
  });

  it("recovers from two losses in a row, the second before the first's replacement drew", async () => {
    const world = World.require();
    scene();
    const s = await start(world);
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    const meshes = committed();
    devices.at(-1)!.destroy();
    // the replacement arrives and is lost again before a frame is drawn on it
    for (let i = 0; i < 200 && devices.length < 2; i++) await tick();
    expect(devices).toHaveLength(2);
    devices.at(-1)!.destroy();
    await recover(s, world, 2);
    await frames(s, world, 30);
    expect(await drawsOfAFrame(s, world)).toEqual(before);
    // each mesh sent to the first device and to the last, once each
    const counts = new Map<number, number>();
    for (const h of committed()) counts.set(h, (counts.get(h) ?? 0) + 1);
    expect(meshes.map((h) => counts.get(h))).toEqual(meshes.map(() => 2));
    expect(error).not.toHaveBeenCalled();
  });

  it("a cell waiting for its pipelines waits for its mesh again, which the next device may refuse (FX28, D36)", async () => {
    const world = World.require();
    scene();
    const route = staticBlockRoute(world);
    route.bind(["builtin:plane"]); // a mesh nothing else draws
    const s = await start(world);
    await frames(s, world, 3);
    let compiling: number | null = 3;
    const own = CoreHost.prototype.diagnostics;
    vi.spyOn(CoreHost.prototype, "diagnostics").mockImplementation(function (this: CoreHost) {
      const d = own.call(this);
      if (compiling !== null) d.pipelinesSettled = compiling === 0;
      return d;
    });
    const words = new Uint32Array(STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
    words[STATIC_ROW.MATERIAL] = NO_INDEX;
    floats.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 3], STATIC_ROW.MATRIX);
    const before = new Set(committed());
    route.blocks.show({ key: 7, header: { origin: [0, 0, 0], assets: [0], layerRuns: [{ layer: 0, draws: 1 }] }, json: { statics: { entries: [], materialSets: [] } }, draws: { words, floats, rows: 1 } }, 1);
    await frames(s, world, 3);
    const cells = committed().filter((mesh) => !before.has(mesh));
    expect(cells, "taken by the first device").toHaveLength(1);
    expect(route.blocks.drawn(7)).toBe(false);

    let refusing = true;
    commits.mockImplementation(function (this: CoreHost, mesh) {
      return refusing && mesh === cells[0] ? false : meshCommit.call(this, mesh);
    });
    devices.at(-1)!.destroy();
    await recover(s, world, 1);
    compiling = null;
    const states: boolean[] = [];
    for (let i = 0; i < 12; i++) {
      await frames(s, world);
      states.push(route.blocks.drawn(7));
    }
    expect(states).toEqual(states.map(() => false));
    refusing = false;
    // taken at the next frame; drawn once the core has made the pipelines it still has to, however many frames that is
    const taken = commits.mock.calls.length;
    await frames(s, world);
    expect(commits.mock.calls.slice(taken).filter(([mesh]) => mesh === cells[0])).toHaveLength(1);
    for (let i = 0; i < 200 && !route.blocks.drawn(7); i++) await frames(s, world);
    expect(route.blocks.drawn(7)).toBe(true);
  });

  it("recovers from a loss while the World waits behind its loading screen", async () => {
    const world = World.require();
    scene();
    const s = await start(world);
    let done = false;
    void s.loadReadiness(world, () => {}, Date.now() + 15_000).then(() => (done = true));
    await frames(s, world, 2);
    devices.at(-1)!.destroy();
    await recover(s, world, 1);
    for (let i = 0; i < 300 && !done; i++) await frames(s, world);
    expect(done).toBe(true); // the wait ends on the new device, well before its deadline
    await frames(s, world, 30);
    expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});
