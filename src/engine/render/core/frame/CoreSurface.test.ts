// The core frame's surface (ADR 0834; seam T12): it starts the core, runs frames calling the hooks in their order and
// then `execute_frame`, draws nothing yet and says so once. Driven over the core's null-device build (the surface's
// `"null"` backend, ADR 0540), so no GPU is needed; the "gpu" backend's failure to get a device is driven with a WebGPU
// that gives no adapter.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { defineRenderFeature } from "../../feature/host";
import { Graphics } from "../../Graphics";
import { _registerRenderFeature } from "../../renderFeatures";
import { STATUS_DEVICE, STATUS_NOT_READY, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import { reportAs, reported } from "../coreReport.testSupport";
import { CoreSurface } from "./CoreSurface";
import { registerBuiltinDrawer, registerDraws, registerFrameStats, registerPresenter, registerRowWriter, registerWarmWait, type RowWriter } from "./hooks";

/** The console's line for a surface that waits for the core (the coordinator's browser spec matches on it). */
const WAITS = "[myco] Graphics.renderCore.frame is on, and another World's surface has the render core: a page has one core frame, so this World waits for it and starts when that surface is disposed.";

/** Just enough DOM for a surface to be made in Node: a canvas, a container and a resize observer that never reports. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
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

const removers: (() => void)[] = [];
const surfaces: CoreSurface[] = [];
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function surface(world: World, device: "gpu" | "null" = "null"): CoreSurface {
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device });
  surfaces.push(s);
  return s;
}

/** Hooks that write what they were called with into `log`, in call order. */
function logHooks(log: string[]): void {
  const writer = (name: string) => (): RowWriter => ({
    sync: (w) => log.push(`${name}.sync:${w.name}`),
    prepare: (capacities) => {
      capacities.drawables = Math.max(capacities.drawables, 4);
      log.push(`${name}.prepare`);
    },
    write: () => log.push(`${name}.write`),
    apply: (summary) => log.push(`${name}.apply:${summary.refused ? "refused" : "planned"}`),
    release: () => log.push(`${name}.release`),
    releaseWorld: () => log.push(`${name}.releaseWorld`),
    dispose: () => log.push(`${name}.dispose`),
  });
  removers.push(
    registerRowWriter(() => writer("meshes")), // as F3's line would
    registerRowWriter(async () => writer("lights")), // as F4's, from a module imported on demand
    registerPresenter(() => () => ({ frame: () => log.push("present.frame"), dispose: () => log.push("present.dispose") })),
    registerFrameStats(() => () => ({ frame: (out, _summary, status) => log.push(`stats.frame:${status}:${out === Graphics._frameStats}`) })),
    registerDraws(() => () => ({ draws: () => [{ pass: "geometry", pipeline: "geometry/meshes/test", firstInstance: 0, instances: 1 }] })),
  );
}

describe("the core frame's surface (seam T12)", () => {
  it("starts the core over the null device and calls the hooks in their order, then execute_frame", async () => {
    const log: string[] = [];
    logHooks(log);
    const world = new World("runtime", {}, { name: "core frame" });
    const s = surface(world);
    expect(await s.started).toBe(true);
    s.sync(world);
    s.render(world);
    expect(log).toEqual([
      "meshes.sync:core frame",
      "lights.sync:core frame",
      "meshes.prepare",
      "lights.prepare",
      "meshes.write",
      "lights.write",
      "meshes.apply:planned",
      "lights.apply:planned",
      "present.frame",
      // `execute_frame`'s status, given to the frame stats with Graphics' own record.
      `stats.frame:${STATUS_OK}:true`,
    ]);
    expect(error).not.toHaveBeenCalled();
  });

  it("writes where the frame's CPU time went and the drawing buffer's size into Graphics.frameStats", async () => {
    // A clock the hooks move: 2 ms in a row writer's sync, 5 in its write (inside the plan), 3 in the presenter's frame
    // (after the plan, with the passes), 16 between frames.
    let t = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => t);
    removers.push(
      registerRowWriter(() => () => ({ sync: () => void (t += 2), write: () => void (t += 5) })),
      registerPresenter(() => () => ({ frame: () => void (t += 3) })),
    );
    const world = new World();
    const s = surface(world);
    await s.started;
    const stats = Graphics._frameStats;
    const before = { ...stats };
    removers.push(() => Object.assign(Graphics._frameStats, before));
    for (let i = 0; i < 2; i++) {
      s.sync(world);
      s.render(world);
      t += 16;
    }
    expect([stats.syncMs, stats.prepareMs, stats.passesMs, stats.submitMs, stats.cpuMs, stats.frameMs]).toEqual([2, 5, 3, 0, 10, 26]);
    const canvas = (document as unknown as { createElement(): { width: number; height: number } }).createElement();
    expect(canvas.width).toBeGreaterThan(0);
    expect([stats.internalWidth, stats.internalHeight, stats.outputWidth, stats.outputHeight, stats.scale]).toEqual([canvas.width, canvas.height, canvas.width, canvas.height, 1]);
  });

  it("adopts a canvas it is given (a worker surface's fallback, W5′): draws on it, sizes it, leaves its place and tab order, and takes it off the page when disposed", async () => {
    const container = fakeDom();
    const appended: unknown[] = [];
    (container as unknown as { appendChild(c: unknown): void }).appendChild = (c) => void appended.push(c);
    const made = (document as unknown as { createElement(): unknown }).createElement();
    let removed = false;
    const given = { style: { objectFit: "cover" } as Record<string, string>, tabIndex: -1, width: 300, height: 150, clientWidth: 800, clientHeight: 450, parentNode: container, remove: () => void (removed = true) };
    const world = new World();
    const s = new CoreSurface(container, world.settings, "runtime", { device: "null", canvas: given as unknown as HTMLCanvasElement });
    surfaces.push(s);
    expect(await s.started).toBe(true);
    expect(s.surface).toBe(given as never); // the canvas input listens to is the one drawn on
    expect(appended).toEqual([]); // already in the page: not appended again
    expect(given.tabIndex).toBe(-1);
    expect(given.style.objectFit).toBe("cover");
    expect([given.style.width, given.style.height, given.width, given.height]).toEqual(["800px", "450px", 800, 450]);
    expect(made).not.toBe(given);
    s.dispose();
    expect(removed).toBe(true);
  });

  it("runs no frame before it has started", () => {
    const log: string[] = [];
    logHooks(log);
    const world = new World();
    const s = surface(world);
    s.sync(world);
    s.render(world);
    expect(log).toEqual([]);
  });

  it("reports started diagnostics with the draws part's answer, and none before it starts", async () => {
    logHooks([]);
    const world = new World();
    const s = surface(world);
    expect(s.diagnostics().started).toBe(false);
    expect(s.diagnostics().draws).toBeUndefined();
    await s.started;
    const d = s.diagnostics();
    expect(d.started).toBe(true);
    expect(d.draws).toEqual([{ pass: "geometry", pipeline: "geometry/meshes/test", firstInstance: 0, instances: 1 }]);
    expect(d.device).toBeUndefined(); // a null device is not followed by Graphics.deviceState
  });

  it("reports the core's counters and its plan's times by name, of the last frame, made anew each time it is asked (R156)", async () => {
    let host!: CoreHost;
    removers.push(registerRowWriter(() => (context): RowWriter => ((host = context.host), { sync() {} })));
    const world = new World();
    const s = surface(world);
    expect(s.diagnostics().features.coreFrame).toBeUndefined(); // no core yet: absent, never 0
    await s.started;
    reportAs(host);
    s.sync(world);
    s.render(world);
    const first = s.diagnostics().features.coreFrame!;
    expect(first).toMatchObject(reported());
    expect([Object.keys(first.counters!).length, Object.keys(first.stagesUs!).length]).toEqual([11, 12]);
    reportAs(host, 3);
    s.sync(world);
    s.render(world);
    expect(s.diagnostics().features.coreFrame).toMatchObject(reported(3));
    expect(first).toMatchObject(reported()); // what was read is its reader's
  });

  it("hands releases to the row writers and disposes every part, leaving the core to the next surface", async () => {
    const log: string[] = [];
    logHooks(log);
    const world = new World();
    const s = surface(world);
    await s.started;
    s.release({} as never);
    s.releaseWorld();
    s.dispose();
    expect(log).toEqual(["meshes.release", "lights.release", "meshes.releaseWorld", "lights.releaseWorld", "meshes.dispose", "lights.dispose", "present.dispose"]);
    // The null build's one core is free again: another surface starts.
    expect(await surface(new World()).started).toBe(true);
  });

  it("goes on without a part that throws, saying so once", async () => {
    const log: string[] = [];
    removers.push(
      registerRowWriter(() => () => ({
        sync: () => {
          throw new Error("broken writer");
        },
      })),
      registerRowWriter(() => () => ({ sync: () => log.push("sound writer") })),
    );
    const world = new World();
    const s = surface(world);
    await s.started;
    s.sync(world);
    s.sync(world);
    expect(log).toEqual(["sound writer", "sound writer"]);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("waits for the warm-up wait's answers, and for none with the slot empty", async () => {
    const world = new World();
    const empty = surface(world);
    await empty.warmUp({} as never);
    await empty.loadReadiness(world, () => {}, Date.now() + 1000);
    expect(empty.settingsReadiness(world, Date.now())).toBeNull();
    empty.dispose();

    const asked: string[] = [];
    removers.push(
      registerWarmWait(() => () => ({
        warmUp: async () => void asked.push("warmUp"),
        loadReadiness: async () => void asked.push("loadReadiness"),
        activationReadiness: async () => void asked.push("activationReadiness"),
        settingsReadiness: () => (asked.push("settingsReadiness"), Promise.resolve()),
      })),
    );
    const s = surface(new World());
    await s.warmUp({} as never);
    await s.loadReadiness(world, () => {}, 0);
    await s.activationReadiness(world, 0);
    await s.settingsReadiness(world, 0);
    expect(asked).toEqual(["warmUp", "loadReadiness", "activationReadiness", "settingsReadiness"]);
  });

  it("gives a built-in drawer its registered core half, with the surface's context and the feature's options, and leaves the other drawers' lines as they were (seam S0i)", async () => {
    const log: string[] = [];
    const options = { geometry: {} as never, grass: {} as never, feature: () => ({ sync() {}, dispose() {} }) };
    const world = new World();
    removers.push(
      // as D17a's line would: the half's module imported on demand
      registerBuiltinDrawer("terrain", async () => (context, given) => {
        log.push(`made:${context.host instanceof CoreHost}:${context.settings === world.settings}:${given === options}`);
        return { sync: (w) => log.push(`terrain.sync:${w === world ? "the world" : "another"}`), dispose: () => log.push("terrain.dispose") };
      }),
      // a plugin's feature that builds two drawers: one with a core half, one without
      _registerRenderFeature({
        spec: { name: "s0i.drawers", phase: "content", types: [], lazy: false },
        builtins: ["terrain", "water"],
        load: async () =>
          defineRenderFeature((host) => {
            const terrain = host.makeBuiltin("terrain", options);
            const water = host.makeBuiltin("water", {});
            return {
              sync: (w, ctx) => (terrain.sync(w, ctx), water.sync(w, ctx)),
              dispose: () => (terrain.dispose(), water.dispose()),
            };
          }),
      }),
    );
    const s = surface(world);
    expect(await s.started).toBe(true);
    s.sync(world);
    s.sync(world);
    expect(log).toEqual(["made:true:true:true", "terrain.sync:the world", "terrain.sync:the world"]);
    // the drawer with no half is said once, by its own line; the one with a half is not said at all
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("does not draw"));
    expect(lines).toEqual(["[myco] the core frame does not draw water yet (task D17b); drawn without it."]);
    s.dispose();
    expect(log.at(-1)).toBe("terrain.dispose");
    // one half a key
    expect(() => registerBuiltinDrawer("terrain", () => () => ({ sync() {}, dispose() {} }))).toThrow(/"terrain" has its core half already/);
  });

  it("routes a drawer whose half's module throws as one with no half, saying the throw once (seam S0i)", async () => {
    removers.push(
      // (water: a drawer whose row is still in the table, so the route's own words are what is said)
      registerBuiltinDrawer("water", () => {
        throw new Error("no such module");
      }),
      _registerRenderFeature({
        spec: { name: "s0i.broken", phase: "content", types: [], lazy: false },
        builtins: ["water"],
        load: async () => defineRenderFeature((host) => host.makeBuiltin("water", {})),
      }),
    );
    const world = new World();
    const s = surface(world);
    expect(await s.started).toBe(true);
    s.sync(world);
    s.sync(world);
    expect(error).toHaveBeenCalledTimes(1);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("does not draw"));
    expect(lines).toEqual(["[myco] the core frame does not draw water yet (task D17b); drawn without it."]);
  });

  it("refuses a second registration of a one-part slot", () => {
    removers.push(registerPresenter(() => () => ({})));
    expect(() => registerPresenter(() => () => ({}))).toThrow(/presenter slot is taken/);
  });

  it("resolves started false, with one console error, when WebGPU gives no device", async () => {
    vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => null } });
    const s = surface(new World(), "gpu");
    expect(await s.started).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toMatch(/WebGPU gave no device/);
    expect(s.diagnostics().started).toBe(false);
  });

  it("a second surface waits for the core, says so once, and starts when the first is disposed", async () => {
    const first = surface(new World());
    expect(await first.started).toBe(true);
    const second = surface(new World());
    let settled = false;
    void second.started.then(() => (settled = true));
    await vi.waitFor(() => expect(waits()).toBe(1));
    await new Promise((done) => setTimeout(done, 20));
    expect(settled).toBe(false);
    expect(second.diagnostics().started).toBe(false);
    first.dispose();
    expect(await second.started).toBe(true);
    expect(second.diagnostics().started).toBe(true);
    const world = new World();
    second.sync(world);
    second.render(world);
    expect(waits()).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });

  it("a surface disposed while it waits resolves started false at once and never takes the core", async () => {
    const first = surface(new World());
    expect(await first.started).toBe(true);
    const second = surface(new World());
    await vi.waitFor(() => expect(waits()).toBe(1));
    second.dispose();
    expect(await second.started).toBe(false); // without the first being disposed
    first.dispose();
    await new Promise((done) => setTimeout(done, 20));
    expect(second.diagnostics().started).toBe(false);
    // The core is free: a third surface starts without waiting.
    const third = surface(new World());
    expect(await third.started).toBe(true);
    expect(waits()).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });

  it("surfaces waiting in a queue each take the core once, in the order they asked", async () => {
    const a = surface(new World());
    expect(await a.started).toBe(true);
    const b = surface(new World());
    await vi.waitFor(() => expect(waits()).toBe(1));
    const c = surface(new World());
    await vi.waitFor(() => expect(waits()).toBe(2));
    const order: string[] = [];
    void b.started.then((ok) => order.push(`b:${ok}`));
    void c.started.then((ok) => order.push(`c:${ok}`));
    a.dispose();
    expect(await b.started).toBe(true);
    await new Promise((done) => setTimeout(done, 20));
    expect(order).toEqual(["b:true"]);
    expect(c.diagnostics().started).toBe(false);
    b.dispose();
    expect(await c.started).toBe(true);
    expect(order).toEqual(["b:true", "c:true"]);
    expect(waits()).toBe(2); // once a surface, however often it was refused
    expect(error).not.toHaveBeenCalled();
  });

  it("says once, by the ABI's name for the status, that a frame was not drawn, and nothing for a frame drawn", async () => {
    // A presenter that begins the core's frame again after its plan: `execute_frame` then finds no planned frame.
    const statuses: number[] = [];
    removers.push(
      registerPresenter(() => (context) => ({ frame: () => void context.host.beginFrame(context.host.capacities, context.host.settings) })),
      registerFrameStats(() => () => ({ frame: (_out, _summary, status) => void statuses.push(status) })),
    );
    const world = new World();
    const s = surface(world);
    expect(await s.started).toBe(true);
    for (let i = 0; i < 3; i++) {
      s.sync(world);
      s.render(world);
    }
    expect(statuses).toEqual([STATUS_NOT_READY, STATUS_NOT_READY, STATUS_NOT_READY]);
    expect(error.mock.calls.map((c) => c[0])).toEqual([`[myco] the core frame was not drawn: execute_frame returned NotReady (status ${STATUS_NOT_READY}). Said once for this status on this surface.`]);
  });

  // The null device's core takes any attach and any non-zero size, and the surface never asks for a zero one: the
  // core's refusals are its answers through the host's own calls (`CoreHost.presentConfigure`, `presentAttach`),
  // stood in for here with a spy that answers as the core would.
  it("says once a configure the core refused, tells the presenter no size it did not take, and tries again on later frames", async () => {
    const configured: string[] = [];
    removers.push(registerPresenter(() => () => ({ configured: (surface, w, h) => void configured.push(`${surface}:${w}x${h}`) })));
    const configure = vi.spyOn(CoreHost.prototype, "presentConfigure").mockReturnValue(STATUS_DEVICE);
    const world = new World();
    const s = surface(world);
    expect(await s.started).toBe(true);
    expect(configured).toEqual([]);
    const refused = (): unknown[] => error.mock.calls.map((c) => c[0]).filter((l) => String(l).includes("present_surface_configure"));
    expect(refused()).toEqual([`[myco] the core frame cannot present to this World's canvas yet: present_surface_configure returned Device (status ${STATUS_DEVICE}). The canvas stays as it is; the surface tries again on later frames. Said once for this status on this surface.`]);
    // Refused on: tried again after 1, 2, 4 and 8 frames (frames 1, 3, 7 and 15), said no more.
    const frames = (n: number): void => {
      for (let i = 0; i < n; i++) {
        s.sync(world);
        s.render(world);
      }
    };
    frames(15);
    expect(configure).toHaveBeenCalledTimes(5);
    expect(refused()).toHaveLength(1);
    expect(configured).toEqual([]);
    // The core takes it at the next try (frame 31): the presenter hears of the size once.
    configure.mockRestore();
    frames(16);
    const canvas = (document as unknown as { createElement(): { width: number; height: number } }).createElement();
    expect(configured).toHaveLength(1);
    expect(configured[0]).toMatch(new RegExp(`^[1-9]\\d*:${canvas.width}x${canvas.height}$`));
    frames(5);
    expect(configured).toHaveLength(1);
    expect(Graphics._frameStats.outputWidth).toBe(canvas.width);
  });

  it("says once an attach the core refused and attaches on a later frame", async () => {
    const configured: number[] = [];
    removers.push(registerPresenter(() => () => ({ configured: (surface) => void configured.push(surface) })));
    vi.spyOn(CoreHost.prototype, "presentAttach").mockReturnValueOnce(0);
    const world = new World();
    const s = surface(world);
    expect(await s.started).toBe(true);
    expect(configured).toEqual([]);
    expect(error.mock.calls.map((c) => c[0])).toEqual(["[myco] the core frame cannot present to this World's canvas yet: present_surface_attach returned no surface (0). The canvas stays as it is; the surface tries again on later frames. Said once for this status on this surface."]);
    s.sync(world);
    s.render(world);
    expect(configured).toHaveLength(1);
    expect(configured[0]).toBeGreaterThan(0);
    expect(error).toHaveBeenCalledTimes(1);
  });
});

/** How many times a surface said it waits for the core. */
function waits(): number {
  return warn.mock.calls.filter((c) => c[0] === WAITS).length;
}
