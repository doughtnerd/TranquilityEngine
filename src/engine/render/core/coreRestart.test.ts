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
//
// **The attach is a GPU's in its order of events** (task FX17, the register's D18): on a `"gpu"` surface the module's
// `device_attach_web` is a double that lands the null build's device in the core a task later, as wgpu's attach does,
// through the host's own `attachDevice`; a test may have it never settle, panic, or lose the device meanwhile.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { Camera } from "../camera";
import { Fog } from "../components";
import { Graphics } from "../Graphics";
import { MeshRenderer } from "../meshRenderer";
import { CoreHost, type CoreHostOptions } from "./CoreHost";
import type { CoreCalls } from "./CoreMemory";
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
/** The devices a core was given, and how the module answers the next (`device_attach_web`, the module's own export). */
let attaches = 0;
let attaching: Attach;

type Attach = (call: CoreCalls, device: unknown) => Promise<number>;

/** The attach as a GPU's: it answers in a later task, with the device landed in the core by then (the null build's own device). */
const aTickLater: Attach = async (call) => {
  attaches++;
  await tick();
  return call.device_attach_null() >>> 0;
};

/** An attach the module threw out of in a later microtask: the promise it returned never settles, and no call saw anything. */
const neverSettles: Attach = () => {
  attaches++;
  return new Promise(() => {});
};

/** The same, and the module panicked: its hook wrote the panic's text (on the console too, as in a browser). */
const panics: Attach = async () => {
  attaches++;
  const beside = await besideTheSurface();
  armed = true;
  expect(() => beside.plan()).toThrow(TypeError);
  expect(() => beside.plan()).toThrow(WebAssembly.RuntimeError);
  return new Promise(() => {});
};

/** `first` for the next attach, then {@link aTickLater} for those after it. */
function nextAttach(first: Attach): void {
  attaching = (call, device) => {
    attaching = aTickLater;
    return first(call, device);
  };
}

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
  creates = vi.spyOn(CoreHost, "create").mockImplementation(async (feeds, options?: CoreHostOptions) => {
    const host = await create(feeds, { ...options, device: "null" });
    const call = host.memory.call;
    vi.spyOn(call, "device_attach_web").mockImplementation(((device: unknown) => attaching(call, device)) as never);
    return host;
  });
  attaches = 0;
  attaching = aTickLater;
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

  /** A surface drawing `world`, and another that waits for the page's one core. */
  async function oneDrawsAndOneWaits(world: World) {
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    const waiting = surface(world, "gpu");
    const state: { started: boolean | null } = { started: null };
    void waiting.started.then((ok) => (state.started = ok));
    for (let i = 0; i < 20; i++) await tick();
    expect(state.started).toBeNull();
    expect(said().filter((text) => text.includes("another World's surface has the render core"))).toHaveLength(1);
    return { s, before, waiting, state };
  }

  it("stays with the surface whose core died: it draws again, and the one that waits goes on waiting until it is disposed (D13)", async () => {
    const world = World.require();
    scene();
    const { s, before, waiting, state } = await oneDrawsAndOneWaits(world);
    throwing = 1;
    await frames(s, world);
    await framesUntilDrawn(s, world, before); // before the fix: never, the waiting surface took the core
    await frames(s, world, 20);
    expect(await drawsOfAFrame(s, world)).toEqual(before);
    expect(state.started).toBeNull();
    expect(waiting.diagnostics().started).toBe(false);

    s.dispose();
    for (let i = 0; i < 200 && state.started === null; i++) await tick();
    expect(state.started).toBe(true);
    await frames(waiting, world, 30);
    expect(await drawsOfAFrame(waiting, world)).toEqual(before);
    expect(said().filter((text) => text.includes("another World's surface has the render core"))).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  it("goes to the one that waits once the surface whose core died stops for good (D13)", async () => {
    const world = World.require();
    scene();
    const { s, before, waiting, state } = await oneDrawsAndOneWaits(world);
    throwing = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < 400 && error.mock.calls.length === 0; i++) await frames(s, world);
    throwing = 0;
    expect(s.diagnostics().started).toBe(false);
    for (let i = 0; i < 200 && state.started === null; i++) await tick();
    expect(state.started).toBe(true);
    await frames(waiting, world, 30);
    expect(await drawsOfAFrame(waiting, world)).toEqual(before);
  }, 120_000);

  it("is not taken by a surface made between the death and the frame that finds it (D13)", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    // the module panics in a callback the browser ran: no frame has looked yet
    const beside = await besideTheSurface();
    armed = true;
    expect(() => beside.plan()).toThrow(TypeError);
    expect(() => beside.plan()).toThrow(WebAssembly.RuntimeError);
    error.mockClear();
    const other = surface(world, "gpu");
    let started = false;
    void other.started.then((ok) => (started = ok));
    for (let i = 0; i < 20; i++) await tick();
    expect(started).toBe(false);
    await framesUntilDrawn(s, world, before);
    expect(started).toBe(false);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);
});

/** `run` with the page's intervals moved by the test, `advance` moving them (the product's limit on an attach is one). */
async function withIntervals(run: (advance: (ms: number) => Promise<void>) => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    await run(async (ms) => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  } finally {
    vi.useRealTimers();
  }
}

/** The most the product waits for an attach, in ms (`CoreHost.ts`' limit), as a player waits for it. */
const ATTACH_LIMIT_MS = 10_000;

describe("an attach to the GPU device that never settles (task FX17, D14)", () => {
  it("on the replacement of a lost device: the panic is said with its text, and the World drawn again", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    nextAttach(panics);
    devices[0]!.destroy();
    for (let i = 0; i < 200 && attaches < 2; i++) await tick();
    expect(attaches).toBe(2); // the replacement's, on its way for good
    await framesUntilDrawn(s, world, before); // before the fix: never (no frame looked while the core was not attached)
    const deaths = warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("the render core threw or trapped"));
    expect(deaths).toHaveLength(1);
    expect(deaths[0]).toContain("RefCell already borrowed");
    expect(Graphics.deviceState).toBe("ready");
  }, 120_000);

  it("at the start: ended by the panic, said, and started again; `started` is true", async () => {
    const world = World.require();
    scene();
    nextAttach(panics);
    await withIntervals(async (advance) => {
      const s = surface(world, "gpu");
      let started: boolean | null = null;
      void s.started.then((ok) => (started = ok));
      for (let i = 0; i < 400 && started === null; i++) {
        await tick();
        await advance(attaches > 0 ? 10 : 0);
      }
      expect(started).toBe(true); // before the fix: it never settled
      await frames(s, world, 30);
      expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    });
    expect(warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("restart 1 of 3"))).toHaveLength(1);
    expect(devices[0]!.destroyed).toBe(true);
  }, 120_000);

  it("with no panic's text: ended by the time limit, no sooner, at a start and at a restart", async () => {
    const world = World.require();
    scene();
    nextAttach(neverSettles);
    await withIntervals(async (advance) => {
      const s = surface(world, "gpu");
      let started: boolean | null = null;
      void s.started.then((ok) => (started = ok));
      for (let i = 0; i < 200 && attaches === 0; i++) await tick();
      expect(attaches).toBe(1);
      await advance(ATTACH_LIMIT_MS - 1000);
      for (let i = 0; i < 20; i++) await tick();
      expect(said().filter((text) => text.includes("the render core threw"))).toEqual([]);
      await advance(1000);
      for (let i = 0; i < 200 && started === null; i++) await tick();
      expect(started).toBe(true);
      const deaths = (): string[] => said().filter((text) => text.includes("the render core threw or trapped"));
      expect(deaths()).toHaveLength(1);
      expect(deaths()[0]).toContain("did not end within 10 s");
      await frames(s, world, 30);
      const before = await drawsOfAFrame(s, world);

      nextAttach(neverSettles); // the restart's own attach
      throwing = 1;
      await frames(s, world, 30);
      expect(attaches).toBe(3);
      await advance(ATTACH_LIMIT_MS);
      await framesUntilDrawn(s, world, before);
      expect(deaths().map((text) => /restart \d of 3/.exec(text)?.[0])).toEqual(["restart 1 of 3", "restart 2 of 3", "restart 3 of 3"]);
    });
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  it("an attach that answers after the limit gave it up changes nothing: the core made in its place draws on (D27)", async () => {
    const world = World.require();
    scene();
    let land!: (status: number) => void;
    nextAttach(() => {
      attaches++;
      return new Promise((resolve) => (land = resolve));
    });
    const present = vi.spyOn(CoreHost.prototype, "presentAttach");
    await withIntervals(async (advance) => {
      const s = surface(world, "gpu");
      let started: boolean | null = null;
      void s.started.then((ok) => (started = ok));
      for (let i = 0; i < 200 && attaches === 0; i++) await tick();
      await advance(ATTACH_LIMIT_MS);
      for (let i = 0; i < 200 && started === null; i++) await tick();
      expect(started).toBe(true);
      await frames(s, world, 30);
      const before = await drawsOfAFrame(s, world);
      expect(before.some((d) => d.pass === "colour" && d.indexed)).toBe(true);
      const count = () => [attaches, creates.mock.calls.length, devices.length, present.mock.calls.length, said().length];
      const counts = count();

      land(0); // the first instance's own device, long after its core was given up
      for (let i = 0; i < 20; i++) await tick();
      await frames(s, world, 10);
      expect(await drawsOfAFrame(s, world)).toEqual(before);
      expect(count()).toEqual(counts);
      expect(Graphics.deviceState).toBe("ready");
      await advance(2 * ATTACH_LIMIT_MS); // nor does a look at either attach go on
      await frames(s, world, 10);
      expect(count()).toEqual(counts);
      expect(vi.getTimerCount()).toBe(0);
    });
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  it("ends at once when the surface is disposed, and leaves the core to the next surface", async () => {
    const world = World.require();
    scene();
    nextAttach(neverSettles);
    const s = surface(world, "gpu");
    for (let i = 0; i < 200 && attaches === 0; i++) await tick();
    s.dispose();
    let started: boolean | null = null;
    void s.started.then((ok) => (started = ok));
    for (let i = 0; i < 20; i++) await tick();
    expect(started).toBe(false);
    const next = await start(world, "gpu");
    await frames(next, world, 30);
    expect((await drawsOfAFrame(next, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);
});

describe("a device lost while the core is started on it (task FX17, D15)", () => {
  /** The device is lost while the core is being attached to it, which then answers `status`. */
  const losesTheDevice = (status: (call: CoreCalls) => number): Attach => async (call, device) => {
    attaches++;
    (device as { destroy(): void }).destroy();
    await tick();
    return status(call);
  };

  for (const [what, status] of [
    ["lands all the same", (call: CoreCalls) => call.device_attach_null() >>> 0],
    ["is refused", () => 6],
  ] as const) {
    it(`in a restart, where the attach ${what}: the core is started on the next device, and counted in the same bound`, async () => {
      const world = World.require();
      scene();
      const s = await start(world, "gpu");
      await frames(s, world, 30);
      const before = await drawsOfAFrame(s, world);
      nextAttach(losesTheDevice(status));
      throwing = 1;
      await frames(s, world);
      await framesUntilDrawn(s, world, before);
      await frames(s, world, 10);
      expect(await drawsOfAFrame(s, world)).toEqual(before);
      expect(devices.map((d) => d.destroyed)).toEqual([true, true, false]);
      expect(error).not.toHaveBeenCalled();
      const restarts = warn.mock.calls.map((c) => /restart \d of 3/.exec(String(c[0]))?.[0]).filter(Boolean);
      expect(restarts).toEqual(["restart 1 of 3", "restart 2 of 3"]);
      expect(Graphics.deviceState).toBe("ready");
    }, 120_000);
  }

  /** The coming starts of a core end with `cause`, thrown as the device is lost: a fault that only coincides with a loss. */
  function failsAsTheDeviceIsLost(cause: Error, times: number): void {
    const make = creates.getMockImplementation()!;
    creates.mockImplementation(async (feeds, options) => {
      if (times-- <= 0) return make(feeds, options);
      devices.at(-1)!.destroy();
      await devices.at(-1)!.lost;
      throw cause;
    });
  }

  it("and something else thrown meanwhile: the core is started on the next device, and what was thrown is said (D26)", async () => {
    const world = World.require();
    scene();
    const cause = new RangeError("the module's memory could not be made");
    failsAsTheDeviceIsLost(cause, 1);
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    const losses = warn.mock.calls.filter((c) => String(c[0]).includes("the GPU device was lost as the render core was started on it"));
    expect(losses).toHaveLength(1);
    expect(String(losses[0]![0])).toContain("RangeError: the module's memory could not be made"); // before the fix: nowhere
    expect(losses[0]).toContain(cause); // with its stack
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  it("and something else thrown every time: the error that ends the surface says what it was (D26)", async () => {
    const world = World.require();
    const cause = new RangeError("the module's memory could not be made");
    failsAsTheDeviceIsLost(cause, 10);
    const s = surface(world, "gpu");
    expect(await s.started).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("4 times in a row");
    expect(String(error.mock.calls[0]![0])).toContain("RangeError: the module's memory could not be made");
    expect(error.mock.calls[0]).toContain(cause);
  }, 120_000);

  it("every time: the surface stops after three in a row, says so, and reads unavailable (D17)", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    attaching = losesTheDevice((call) => call.device_attach_null() >>> 0);
    throwing = 1;
    for (let i = 0; i < 400 && error.mock.calls.length === 0; i++) await frames(s, world);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("this World draws nothing more");
    expect(attaches).toBe(4); // the first core's and three restarts'
    expect(Graphics.deviceState).toBe("unavailable");
  }, 120_000);
});

describe("an attach to a replacement device that rejects, the core alive and the device there (task FX23, D28)", () => {
  const cause = new TypeError("the device could not be taken over");
  const rejects: Attach = async () => {
    attaches++;
    await tick();
    throw cause;
  };

  it("once: said with its cause, and the World drawn again on another device, in the same bound", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    nextAttach(rejects);
    devices.at(-1)!.destroy();
    await frames(s, world, 2); // the loss is heard: what is drawn from here is on another device
    await framesUntilDrawn(s, world, before); // before the fix: never, and nothing said
    const lines = warn.mock.calls.filter((c) => String(c[0]).includes("could not be attached to the replacement GPU device"));
    expect(lines).toHaveLength(1);
    expect(String(lines[0]![0])).toContain("TypeError: the device could not be taken over");
    expect(String(lines[0]![0])).toContain("restart 1 of 3");
    expect(lines[0]).toContain(cause);
    expect(error).not.toHaveBeenCalled();
    expect(Graphics.deviceState).toBe("ready");
  }, 120_000);

  it("every time: the surface stops after three in a row, says so with the cause, and reads unavailable", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    // each restart's own attach answers; the replacement's after it, once more lost, does not
    for (let i = 0; i < 4 && error.mock.calls.length === 0; i++) {
      nextAttach(rejects);
      devices.at(-1)!.destroy();
      for (let n = 0; n < 40; n++) await frames(s, world);
    }
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain("4 times in a row");
    expect(String(error.mock.calls[0]![0])).toContain("this World draws nothing more");
    expect(error.mock.calls[0]).toContain(cause);
    expect(Graphics.deviceState).toBe("unavailable");
  }, 120_000);

  it("as the core's parts are made: the start ends no blank World, and the cause is said", async () => {
    const world = World.require();
    scene();
    nextAttach(async (call, device) => {
      const status = await aTickLater(call, device);
      nextAttach(rejects);
      queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => (device as { destroy(): void }).destroy())))));
      return status;
    });
    const s = await start(world, "gpu");
    await frames(s, world, 40);
    expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    expect(warn.mock.calls.filter((c) => c.includes(cause))).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  /** The devices handed to an attach that did not end well, in order: none twice, or the core was given one it could not take again. */
  const refusedOn: unknown[] = [];
  const recording = (attach: Attach): Attach => async (call, device) => {
    refusedOn.push(device);
    return attach(call, device);
  };
  const returns = (status: number): Attach => async () => {
    attaches++;
    await tick();
    return status;
  };
  /**
   * The attach to the first device answers, and that device is lost while the parts are made; what comes after answers
   * as `then`. The code of one of the parts (registered here, before the surface starts) comes later than that: the
   * attach to the replacement ends while the parts are still being made.
   */
  const lostAsThePartsAreMade = (then: Attach): Attach => {
    let loaded!: () => void;
    const code = new Promise<void>((done) => (loaded = done));
    noSlowPart = registerRowWriter(() => code.then(() => () => ({ sync: () => {}, write: () => {} })));
    return async (call, device) => {
      const status = await aTickLater(call, device);
      attaching = then;
      setTimeout(() => (device as { destroy(): void }).destroy(), 0);
      setTimeout(loaded, 50);
      return status;
    };
  };
  let noSlowPart: (() => void) | null = null;
  afterEach(() => {
    noSlowPart?.();
    noSlowPart = null;
  });
  const NOT_READY = 8;

  for (const [how, bad, says] of [
    ["throws", rejects, "threw TypeError: the device could not be taken over"],
    ["returns a status that is not Ok (D32)", returns(NOT_READY), "returned NotReady (status 8)"],
  ] as const) {
    describe(`the attach ${how}`, () => {
      beforeEach(() => void (refusedOn.length = 0));

      it("as the parts are made, twice: each time on another device, and the World is drawn (D33)", async () => {
        const world = World.require();
        scene();
        const badTwice: Attach = (call, device) => {
          attaching = (c, d) => {
            attaching = aTickLater;
            return recording(bad)(c, d);
          };
          return recording(bad)(call, device);
        };
        attaching = lostAsThePartsAreMade(badTwice);
        const s = await start(world, "gpu"); // before the fix: the second ended the surface
        await frames(s, world, 40);
        expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
        expect(refusedOn).toHaveLength(2);
        expect(new Set(refusedOn).size).toBe(2); // before the fix: one device, given twice
        const lines = warn.mock.calls.map((c) => String(c[0])).filter((text) => text.includes("restart "));
        expect(lines.map((text) => /could not be attached to the (replacement )?GPU device: the attach (.*?)\. The core/.exec(text)?.slice(1))).toEqual([["replacement ", says], [undefined, says]]);
        expect(error).not.toHaveBeenCalled();
        expect(Graphics.deviceState).toBe("ready");
      }, 120_000);

      it("as the parts are made and ever after: the surface stops after three restarts, no device given twice", async () => {
        const world = World.require();
        scene();
        attaching = lostAsThePartsAreMade(recording(bad));
        const s = surface(world, "gpu");
        expect(await s.started).toBe(false);
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(error.mock.calls[0]![0])).toContain(`the attach ${says}, 4 times in a row`);
        expect(refusedOn).toHaveLength(4);
        expect(new Set(refusedOn).size).toBe(4);
        expect(Graphics.deviceState).toBe("unavailable");
      }, 120_000);

      it("at the start, once: the core is started on another device", async () => {
        const world = World.require();
        scene();
        nextAttach(recording(bad));
        const s = await start(world, "gpu");
        await frames(s, world, 40);
        expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
        expect(devices.map((d) => d.destroyed)).toEqual([true, false]);
        expect(error).not.toHaveBeenCalled();
      }, 120_000);

      it("at the start, every time: the surface stops after three restarts and says why", async () => {
        const world = World.require();
        attaching = recording(bad);
        const s = surface(world, "gpu");
        expect(await s.started).toBe(false);
        expect(error).toHaveBeenCalledTimes(1);
        expect(String(error.mock.calls[0]![0])).toContain(`the attach ${says}, 4 times in a row`);
        expect(new Set(refusedOn).size).toBe(4);
        expect(Graphics.deviceState).toBe("unavailable");
      }, 120_000);

      it("to the replacement, in a World that draws: said, and drawn again on another device", async () => {
        const world = World.require();
        scene();
        const s = await start(world, "gpu");
        await frames(s, world, 30);
        const before = await drawsOfAFrame(s, world);
        nextAttach(recording(bad));
        devices.at(-1)!.destroy();
        await frames(s, world, 2);
        await framesUntilDrawn(s, world, before); // before the fix, of a status: never
        expect(warn.mock.calls.filter((c) => String(c[0]).includes(`the replacement GPU device: the attach ${says}`))).toHaveLength(1);
        expect(error).not.toHaveBeenCalled();
        expect(Graphics.deviceState).toBe("ready");
      }, 120_000);
    });
  }

  it("as the parts are made, of a device lost again before them: nothing is said or counted", async () => {
    const world = World.require();
    scene();
    attaching = lostAsThePartsAreMade(async (call, device) => {
      attaching = aTickLater;
      (device as { destroy(): void }).destroy();
      return rejects(call, device);
    });
    const s = await start(world, "gpu");
    await frames(s, world, 40);
    expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    expect(said().filter((text) => text.includes("restart"))).toEqual([]);
    expect(creates).toHaveBeenCalledTimes(1);
  }, 120_000);

  it("of a device lost again meanwhile: nothing is said or counted, and the core is attached to the next", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const before = await drawsOfAFrame(s, world);
    nextAttach(async (_call, device) => {
      (device as { destroy(): void }).destroy();
      await tick();
      throw cause;
    });
    devices.at(-1)!.destroy();
    await frames(s, world, 2);
    await framesUntilDrawn(s, world, before);
    expect(said().filter((text) => text.includes("restart"))).toEqual([]);
    expect(creates).toHaveBeenCalledTimes(1);
  }, 120_000);

  // The browser tells the loss a task after the attach that it made fail: no fault of the core's (task FX28, D37). That
  // a failed attach with no loss is counted is the tests above.
  describe("of a device whose loss is told a task after the attach failed (D37)", () => {
    const lostATaskLater = (fails: Attach): Attach => async (call, device) => {
      const lost = device as { destroy(): void };
      return fails(call, device).finally(() => void setTimeout(() => lost.destroy(), 0));
    };

    for (const [how, fails] of [
      ["throws", rejects],
      ["returns a status that is not Ok", returns(NOT_READY)],
    ] as const) {
      it(`to the replacement (the attach ${how}): nothing is counted, no device dropped, and the core is attached to the next`, async () => {
        const world = World.require();
        scene();
        const s = await start(world, "gpu");
        await frames(s, world, 30);
        const before = await drawsOfAFrame(s, world);
        nextAttach(lostATaskLater(fails));
        devices.at(-1)!.destroy();
        await frames(s, world, 2);
        await framesUntilDrawn(s, world, before);
        expect(said().filter((text) => text.includes("restart"))).toEqual([]);
        expect(creates).toHaveBeenCalledTimes(1);
        expect(devices.map((d) => d.destroyed)).toEqual([true, true, false]);
      }, 120_000);

      it(`at the start (the attach ${how}): no fault of the core's is said`, async () => {
        const world = World.require();
        scene();
        nextAttach(lostATaskLater(fails));
        const s = await start(world, "gpu");
        await frames(s, world, 40);
        expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
        expect(said().filter((text) => text.includes("could not be attached"))).toEqual([]);
        expect(devices.map((d) => d.destroyed)).toEqual([true, false]);
        expect(error).not.toHaveBeenCalled();
      }, 120_000);
    }
  });
});

describe("Graphics.deviceState after a surface stopped for good (task FX17, D17)", () => {
  it("reads unavailable until a surface starts again, and is let go of with the surface", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    throwing = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < 400 && error.mock.calls.length === 0; i++) await frames(s, world);
    throwing = 0;
    expect(error).toHaveBeenCalledTimes(1);
    expect(Graphics.deviceState).toBe("unavailable"); // before the fix: "ready"
    expect(s.diagnostics().device).toMatchObject({ state: "unavailable" });
    expect(devices.every((d) => d.destroyed)).toBe(true);

    const next = await start(world, "gpu");
    expect(Graphics.deviceState).toBe("ready");
    next.dispose();
    expect(Graphics.deviceState).toBe("unavailable"); // the surface before it is the main one again
    s.dispose();
    expect(Graphics.deviceState).toBe("ready");
  }, 120_000);
});

describe("Graphics.deviceState with several surfaces (task FX20, D22 and D23)", () => {
  /** `Graphics.deviceState` over the coming frames of `world` on `s`, each value once as it changes. */
  async function statesOver(s: CoreSurface, world: World, n: number): Promise<string[]> {
    const states: string[] = [Graphics.deviceState];
    for (let i = 0; i < n; i++) {
      s.sync(world);
      s.render(world);
      for (let t = 0; t < 2; t++) {
        await Promise.resolve();
        if (states.at(-1) !== Graphics.deviceState) states.push(Graphics.deviceState);
      }
      await tick();
      if (states.at(-1) !== Graphics.deviceState) states.push(Graphics.deviceState);
    }
    return states;
  }

  it("a tile that waits for the core is passed over: the game's loss is read, the tile's is not, until the tile draws (D23)", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    const waiting = surface(world, "gpu");
    let started: boolean | null = null;
    void waiting.started.then((ok) => (started = ok));
    for (let i = 0; i < 20; i++) await tick();
    expect(started).toBeNull();
    expect(devices).toHaveLength(2);

    // the device of the game that draws; its replacement is held back, so that the state can be read meanwhile
    const adapter = await (navigator as unknown as { gpu: { requestAdapter(): Promise<{ requestDevice(): Promise<unknown> }> } }).gpu.requestAdapter();
    const request = adapter.requestDevice;
    let give!: () => void;
    const held = new Promise<void>((done) => (give = done));
    adapter.requestDevice = async () => {
      await held;
      return request();
    };
    devices[0]!.destroy();
    expect(await statesOver(s, world, 5)).toEqual(["ready", "lost"]); // before the fix: "ready", the waiting tile's
    give();
    adapter.requestDevice = request;
    expect(await statesOver(s, world, 20)).toEqual(["lost", "ready"]);

    // the waiting tile's own device
    devices[1]!.destroy();
    expect(await statesOver(s, world, 20)).toEqual(["ready"]);

    // the tile draws once the game is gone, and is the main surface then
    s.dispose();
    for (let i = 0; i < 200 && started === null; i++) await tick();
    expect(started).toBe(true);
    devices.at(-1)!.destroy();
    expect(await statesOver(waiting, world, 20)).toEqual(["ready", "lost", "ready"]);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);

  it("a tile that gets no device is passed over beside a game that draws, and is what is read once it is alone (D22)", async () => {
    const world = World.require();
    scene();
    const s = await start(world, "gpu");
    await frames(s, world, 30);
    vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => null } });
    const tile = surface(world, "gpu");
    expect(await tile.started).toBe(false);
    expect(tile.diagnostics().device).toMatchObject({ state: "unavailable" });
    expect(Graphics.deviceState).toBe("ready"); // before the fix: "unavailable", over a game that draws
    await frames(s, world, 5);
    expect(Graphics.deviceState).toBe("ready");
    s.dispose();
    expect(Graphics.deviceState).toBe("unavailable"); // only failed surfaces are left
    tile.dispose();
    expect(Graphics.deviceState).toBe("ready");
  }, 120_000);
});

describe("a device that is lost as the core's parts are made (task FX17)", () => {
  it("leaves one present surface, on the replacement", async () => {
    const world = World.require();
    scene();
    const present = vi.spyOn(CoreHost.prototype, "presentAttach");
    const release = vi.spyOn(CoreHost.prototype, "presentRelease");
    // the first core's attach answers, and the device is lost before the parts are made on it
    nextAttach(async (call, device) => {
      const status = await aTickLater(call, device);
      queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => (device as { destroy(): void }).destroy())))));
      return status;
    });
    const s = await start(world, "gpu");
    await frames(s, world, 40);
    expect((await drawsOfAFrame(s, world)).some((d) => d.pass === "colour" && d.indexed)).toBe(true);
    const live = present.mock.results.filter((r) => r.value !== 0).length - release.mock.calls.length;
    expect(live).toBe(1);
    expect(error).not.toHaveBeenCalled();
  }, 120_000);
});
