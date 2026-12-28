// A core call that throws or traps under the core frame's surface (task FX13; the register's D10): the surface says so
// once, starts the core again on a new instance of the module, and draws the World again from its rows a bounded
// number of frames later; the page's one core is free at every end, so a second surface can start; and deaths in a row
// are bounded. Driven through the surface a World draws on (`frame/CoreSurface.ts`), over the core's null-device build,
// with the real parts (`frame/parts.ts`).
//
// **How the core is made to throw** (test doubles, nothing of the product): the module's clock is an import
// (`performance.now`), so a `performance.now` that throws at the read the core's `plan` makes is an exception a browser
// call the core makes throws through the module. It is armed by a row writer the test registers through the surface's
// own slot for one (`registerRowWriter`), in its `write` step, the last of the host's before `plan`. A panic outside
// the surface's calls (in a callback the browser runs) is made through the module's own exports, as
// `coreDeath.test.ts` makes it. Before the fix each of these left the surface saying an error every frame, drawing
// nothing for good, and holding the core so that no other surface could ever start.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Camera } from "../camera";
import { Fog } from "../components";
import { Graphics } from "../Graphics";
import { MeshRenderer } from "../meshRenderer";
import { CoreHost, type CoreHostOptions } from "./CoreHost";
import type { CoreDraw } from "./DrawLog";
import { CoreSurface } from "./frame/CoreSurface";
import { registerRowWriter } from "./frame/hooks";
import "./frame/parts";

/**
 * The most frames a World is not drawn for after its core died: a second of frames at 60 Hz. The restart's steps each
 * wait for a task of the page (the new instance, the features' and the parts' code), so the count follows the machine:
 * 6 here when nothing else runs.
 */
const FRAMES_NOT_DRAWN_MOST = 60;

/** Just enough DOM for a surface in Node (as `frame/deviceLoss.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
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
  const device = {
    label: "MycoSharedDevice",
    queue: {},
    lost,
    destroyed: false,
    destroy: () => {
      device.destroyed = true;
      settle({ reason: "destroyed" });
    },
    addEventListener: () => {},
  };
  return device;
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
let commits: MockInstance<CoreHost["meshCommit"]>;
let creates: MockInstance<typeof CoreHost.create>;
let devices: ReturnType<typeof standInDevice>[];
const surfaces: CoreSurface[] = [];
let tier = "";
let unregister: (() => void) | null = null;
/** How many of the coming frames' plans throw, and whether the clock's next read does. */
let throwing = 0;
let armed = false;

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
  creates = vi.spyOn(CoreHost, "create").mockImplementation((feeds, options?: CoreHostOptions) => create(feeds, { ...options, device: "null" }));
  vi.spyOn(CoreHost.prototype, "attachDevice").mockImplementation(async function (this: CoreHost) {
    return this.attachNullDevice();
  });
  commits = vi.spyOn(CoreHost.prototype, "meshCommit");
  // The test's doubles: the row writer that arms the clock, last of the writers, and the clock that then throws once.
  throwing = 0;
  armed = false;
  unregister = registerRowWriter(() => () => ({
    sync: () => {},
    write: () => {
      if (throwing > 0) {
        throwing--;
        armed = true;
      }
    },
  }));
  const real = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => {
    if (!armed) return real();
    armed = false;
    throw new TypeError("thrown by a browser call inside the core");
  });
});

afterEach(() => {
  throwing = 0;
  armed = false;
  for (const s of surfaces.splice(0)) s.dispose();
  unregister?.();
  unregister = null;
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function surface(world: World, device: "null" | "gpu" = "null"): CoreSurface {
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device });
  surfaces.push(s);
  return s;
}

async function start(world: World, device: "null" | "gpu" = "null"): Promise<CoreSurface> {
  const s = surface(world, device);
  expect(await s.started).toBe(true);
  return s;
}

/** Frames of `world` on `s`, a turn of the page's tasks after each (a restart's steps run in them). */
async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

/** A frame's draws as the pass draws them: the pass, its pipeline's range, the counts, viewport and scissor. */
function shape(draws: readonly CoreDraw[]): { pass: string; indexed: boolean }[] {
  return draws.map((d) => ({ pass: d.pass, range: d.pipeline.split("/")[0], count: d.count, first: d.first, instances: d.instances, firstInstance: d.firstInstance, indexed: d.indexed, viewport: d.viewport, scissor: d.scissor }));
}

/** The draws of one frame of `world` (the log is read before it, so draws of frames before it are not counted). */
async function drawsOfAFrame(s: CoreSurface, world: World): Promise<{ pass: string; indexed: boolean }[]> {
  s.diagnostics();
  await frames(s, world);
  return shape((s.diagnostics().draws ?? []) as readonly CoreDraw[]);
}

/** Frames of `world` until one draws `wanted` again: how many it took (bounded by {@link FRAMES_NOT_DRAWN_MOST}). */
async function framesUntilDrawn(s: CoreSurface, world: World, wanted: unknown): Promise<number> {
  for (let n = 1; n <= FRAMES_NOT_DRAWN_MOST; n++) {
    const draws = await drawsOfAFrame(s, world);
    if (draws.length !== 0 && JSON.stringify(draws) === JSON.stringify(wanted)) return n;
  }
  throw new Error(`the World was not drawn again within ${FRAMES_NOT_DRAWN_MOST} frames of its core's death`);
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

/** The module's own exports, to enter it beside the surface as a callback the browser runs does. */
async function besideTheSurface(): Promise<{ plan(): number }> {
  const glue = (await import("./wasm/myco_render_null.js")) as unknown as { initSync(): { plan(): number } };
  return glue.initSync();
}

describe("a core call that throws under the surface (task FX13)", () => {
  it("says so once, and draws the World again from its rows a bounded number of frames later", async () => {
    const world = World.require();
    scene();
    GameObject.create("fog").addBehavior(Fog, { mode: "linear" } as never); // not drawn yet: said once, before the death
    const s = await start(world);
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    expect(before.some((d) => d.pass === "colour" && d.indexed)).toBe(true); // the meshes are drawn
    const meshes = committed();
    expect(meshes).toHaveLength(2);
    const saidBefore = said().length, sent = commits.mock.calls.length;
    expect(creates).toHaveBeenCalledTimes(1);

    throwing = 1;
    // the frame whose plan throws: the game's frame goes on, nothing is thrown at it
    expect(() => {
      s.sync(world);
      s.render(world);
    }).not.toThrow();
    const notDrawn = await framesUntilDrawn(s, world, before);
    expect(notDrawn).toBeLessThanOrEqual(FRAMES_NOT_DRAWN_MOST);
    expect(creates).toHaveBeenCalledTimes(2); // one new core
    expect(committed(sent)).toEqual(meshes); // each mesh handed to the new core once
    await frames(s, world, 30);
    expect(await drawsOfAFrame(s, world)).toEqual(before);
    expect(committed(sent)).toEqual(meshes);
    expect(s.diagnostics().started).toBe(true);
    // One warning, with what was thrown; nothing the surface said before is said again, and no error.
    const after = said().slice(saidBefore);
    expect(after, after.join("\n")).toHaveLength(1);
    expect(after[0]).toContain("the render core threw or trapped (a call into the module threw TypeError: thrown by a browser call inside the core)");
    expect(after[0]).toContain("restart 1 of 3 in a row");
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  it("takes the GPU device with the dead core: destroyed, replaced, and Graphics.deviceState goes lost then ready", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    expect(devices).toHaveLength(1);
    expect(Graphics.deviceState).toBe("ready");
    const saidBefore = said().length;

    throwing = 1;
    const states: string[] = [Graphics.deviceState];
    let drawnAfter = 0;
    for (let n = 1; n <= 200 && drawnAfter === 0; n++) {
      const draws = await drawsOfAFrame(s, world);
      if (states.at(-1) !== Graphics.deviceState) states.push(Graphics.deviceState);
      if (draws.length !== 0 && JSON.stringify(draws) === JSON.stringify(before)) drawnAfter = n;
    }
    expect(drawnAfter).toBeGreaterThan(0);
    expect(states).toEqual(["ready", "lost", "ready"]);
    // the device the dead core's objects were on is destroyed (they are freed with it), and the new core has another
    expect(devices).toHaveLength(2);
    expect(devices[0]!.destroyed).toBe(true);
    expect(devices[1]!.destroyed).toBe(false);
    const after = said().slice(saidBefore);
    expect(after, after.join("\n")).toHaveLength(2);
    expect(after[0]).toContain("the render core threw or trapped");
    expect(after[0]).toContain("and a new GPU device");
    expect(after[1]).toContain("the graphics device was lost");
    expect(error).not.toHaveBeenCalled();
    s.dispose();
    expect(devices[1]!.destroyed).toBe(true);
  }, 120_000);

  it("finds a panic in a callback at the next frame, and warns with the panic's text", async () => {
    const world = World.require();
    scene();
    const s = await start(world);
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    // A throw through the module beside the surface's calls, then a second entry that panics on the core's held
    // borrow (the module's hook writes it on the console, as in a browser): no call of the surface saw either.
    const beside = await besideTheSurface();
    armed = true;
    expect(() => beside.plan()).toThrow(TypeError);
    expect(() => beside.plan()).toThrow(WebAssembly.RuntimeError);
    expect(String(error.mock.calls[0]?.[0])).toContain("RefCell already borrowed");
    error.mockClear();
    const saidBefore = said().length;

    // the next frame looks before it calls: the dead module is not entered again (its hook would say a second panic)
    await frames(s, world);
    expect(error).not.toHaveBeenCalled();
    await framesUntilDrawn(s, world, before);
    const after = said().slice(saidBefore);
    expect(after, after.join("\n")).toHaveLength(1);
    expect(after[0]).toMatch(/the render core threw or trapped \(the module panicked: panicked at crates\/render-wasm\/src\/lib\.rs:\d+:\d+:\nRefCell already borrowed\)/);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);
});

describe("deaths in a row (task FX13)", () => {
  it("starts the core again three times, then stops for good and says so as an error; the core is free for another surface", async () => {
    const world = World.require();
    scene();
    const s = await start(world);
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    const saidBefore = said().length;

    throwing = Number.MAX_SAFE_INTEGER; // every plan throws from here on: each new core dies in its first frame
    for (let i = 0; i < 400 && error.mock.calls.length === 0; i++) await frames(s, world);
    expect(creates).toHaveBeenCalledTimes(4); // the first core and three restarts: never one a frame
    const restarts = warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("the render core threw or trapped"));
    expect(restarts.map((text) => /restart \d of 3/.exec(text)?.[0])).toEqual(["restart 1 of 3", "restart 2 of 3", "restart 3 of 3"]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("4 times in a row: the core frame is not started again, and this World draws nothing more");
    expect(s.diagnostics().started).toBe(false);

    // nothing more is tried or said, however many frames follow
    const saidAfter = said().length;
    await frames(s, world, 50);
    expect(creates).toHaveBeenCalledTimes(4);
    expect(said().length).toBe(saidAfter);
    expect(said().length - saidBefore).toBe(4);

    // the page's one core is free: another surface starts at once and draws the World
    throwing = 0;
    const next = await start(world);
    await frames(next, world, 30);
    expect(await drawsOfAFrame(next, world)).toEqual(before);
    expect(said().some((text) => text.includes("another World's surface has the render core"))).toBe(false);
  }, 120_000);

  it("counts a death no more once the restarted core drew ten seconds of frames", async () => {
    const world = World.require();
    scene();
    const s = await start(world);
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    const die = async (): Promise<void> => {
      throwing = 1;
      await frames(s, world);
      await framesUntilDrawn(s, world, before);
    };
    await die();
    // 600 frames drawn: the death above is forgotten
    for (let i = 0; i < 620; i++) {
      s.sync(world);
      s.render(world);
    }
    await die();
    await die();
    await die();
    const restarts = warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("the render core threw or trapped"));
    expect(restarts.map((text) => /restart \d of 3/.exec(text)?.[0])).toEqual(["restart 1 of 3", "restart 1 of 3", "restart 2 of 3", "restart 3 of 3"]);
    expect(error).not.toHaveBeenCalled();
    expect(creates).toHaveBeenCalledTimes(5);
  }, 120_000);
});

describe("the page's one core after a death (task FX13)", () => {
  it("is free once a surface whose core died is disposed, restart or none: a second surface starts", async () => {
    const world = World.require();
    scene();
    const s = await start(world);
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    throwing = 1;
    s.sync(world);
    s.render(world); // the core dies, and the restart begins
    s.dispose(); // before the restart is done
    // the core the restart had asked for by then is given back as it arrives: nothing holds the page's one
    expect(creates).toHaveBeenCalledTimes(2);
    await (creates.mock.results[1]!.value as Promise<CoreHost>);
    for (let i = 0; i < 20; i++) await tick();
    const next = await start(world);
    await frames(next, world, 30);
    expect(await drawsOfAFrame(next, world)).toEqual(before);
    expect(said().some((text) => text.includes("another World's surface has the render core"))).toBe(false); // it did not wait
    expect(error).not.toHaveBeenCalled();
    // and a surface waiting for the core while the first has it starts when the first dies and is disposed
    const waiting = surface(world);
    let started: boolean | null = null;
    void waiting.started.then((ok) => (started = ok));
    for (let i = 0; i < 20; i++) await tick();
    expect(started).toBeNull();
    throwing = 1;
    next.sync(world);
    next.render(world);
    next.dispose();
    for (let i = 0; i < 200 && started === null; i++) await tick();
    expect(started).toBe(true);
    await frames(waiting, world, 30);
    expect(await drawsOfAFrame(waiting, world)).toEqual(before);
  }, 120_000);
});
