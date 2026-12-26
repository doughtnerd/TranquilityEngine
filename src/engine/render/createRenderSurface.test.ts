// `createRenderSurface` chooses a World's renderer (ADR 0834; task F1): Babylon's surface, or the core frame's for a game
// World made while `Graphics.renderCore.frame` is on and the page has WebGPU. Babylon's surface is stood in for here
// (it would load Babylon); the core's is the real one, whose start fails for want of a GPU, which is not what is tested.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../core/World";
import { createRenderSurface } from "./createRenderSurface";
import { CoreSurface } from "./core/frame/CoreSurface";
import { WorkerSurface } from "./core/worker/WorkerSurface";
import { renderCoreSwitches } from "./core/flags";

const babylonMade = vi.hoisted(() => ({ count: 0 }));
vi.mock("./babylon/BabylonSurface", () => ({
  BabylonSurface: class {
    readonly started = Promise.resolve(true);
    constructor() {
      babylonMade.count++;
    }
    dispose(): void {}
  },
}));

/** How often the core's host module was loaded (the module the core's surface imports as it starts). */
const coreLoads = vi.hoisted(() => ({ count: 0 }));
vi.mock("./core/CoreHost", async (original) => {
  coreLoads.count++;
  return original();
});

function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 640, clientHeight: 360, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 640, clientHeight: 360, appendChild() {} } as unknown as HTMLElement;
}

/** A WebGPU that gives no adapter: the core's surface starts and fails (said on the console), which these cases don't test. */
const noAdapterGpu = { gpu: { requestAdapter: async () => null } };

let warn: MockInstance<typeof console.warn>;
const made: { dispose(): void; started: Promise<boolean> }[] = [];

beforeEach(() => {
  babylonMade.count = 0;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  for (const s of made.splice(0)) {
    await s.started;
    s.dispose();
  }
  renderCoreSwitches.frame = false;
  renderCoreSwitches.worker = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function create(kind: "runtime" | "editor" | "server" = "runtime") {
  const s = createRenderSurface(fakeDom(), new World().settings, kind);
  made.push(s);
  return s;
}

describe("createRenderSurface (ADR 0834, task F1)", () => {
  it("makes Babylon's surface with the switch off, and loads nothing of the core", async () => {
    vi.stubGlobal("navigator", noAdapterGpu);
    for (const kind of ["runtime", "editor", "server"] as const) expect(create(kind)).not.toBeInstanceOf(CoreSurface);
    expect(babylonMade.count).toBe(3);
    await Promise.resolve();
    expect(coreLoads.count).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("makes the core's surface for a game World with the switch on and WebGPU there, which loads the core", async () => {
    vi.stubGlobal("navigator", noAdapterGpu);
    renderCoreSwitches.frame = true;
    const s = create("runtime");
    expect(s).toBeInstanceOf(CoreSurface);
    expect(babylonMade.count).toBe(0);
    expect(warn).not.toHaveBeenCalled();
    await s.started;
    expect(coreLoads.count).toBe(1); // the count the off case reads as 0 does count a load
  });

  it("keeps Babylon's surface for the editor's and the server's Worlds with the switch on", () => {
    vi.stubGlobal("navigator", noAdapterGpu);
    renderCoreSwitches.frame = true;
    expect(create("editor")).not.toBeInstanceOf(CoreSurface);
    expect(create("server")).not.toBeInstanceOf(CoreSurface);
    expect(babylonMade.count).toBe(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it("makes Babylon's surface with one warning where the page has no WebGPU", () => {
    vi.stubGlobal("navigator", {});
    renderCoreSwitches.frame = true;
    expect(create("runtime")).not.toBeInstanceOf(CoreSurface);
    expect(babylonMade.count).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/renderCore\.frame is on, and this browser has no WebGPU/);
  });

  it("reads the switch when the World's surface is made, not after", () => {
    vi.stubGlobal("navigator", noAdapterGpu);
    const before = create("runtime");
    renderCoreSwitches.frame = true;
    expect(before).not.toBeInstanceOf(CoreSurface);
    expect(create("runtime")).toBeInstanceOf(CoreSurface);
  });
});

/** A page that can host a worker: `Worker`, `OffscreenCanvas` and a canvas class that can be transferred. */
function stubWorkerHost(without: "Worker" | "OffscreenCanvas" | "transfer" | null = null): void {
  vi.stubGlobal("navigator", noAdapterGpu);
  if (without !== "Worker") vi.stubGlobal("Worker", class { postMessage(): void {} terminate(): void {} });
  if (without !== "OffscreenCanvas") vi.stubGlobal("OffscreenCanvas", class {});
  vi.stubGlobal("HTMLCanvasElement", without === "transfer" ? class {} : class { transferControlToOffscreen(): void {} });
}

/** A worker surface that never hears from its worker (the stub never answers): dispose it without waiting for `started`. */
function createWorker() {
  const s = createRenderSurface(fakeDom(), new World().settings, "runtime");
  workerMade.push(s);
  return s;
}
const workerMade: { dispose(): void }[] = [];

describe("createRenderSurface with Graphics.renderCore.worker (ADR 0834 decision 7, seam S0c)", () => {
  afterEach(async () => {
    // The worker surface imports its page half as it starts: let that finish before the environment goes.
    if (workerMade.length) await import("./core/worker/pageFrame");
    for (const s of workerMade.splice(0)) s.dispose();
    renderCoreSwitches.worker = false;
  });

  it("makes the worker's surface with frame and worker on and the page able to host a worker", () => {
    stubWorkerHost();
    renderCoreSwitches.frame = true;
    renderCoreSwitches.worker = true;
    const s = createWorker();
    expect(s).toBeInstanceOf(WorkerSurface);
    expect(babylonMade.count).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does nothing, and says nothing, with worker on and frame off", () => {
    stubWorkerHost();
    renderCoreSwitches.worker = true;
    const s = create("runtime");
    expect(s).not.toBeInstanceOf(WorkerSurface);
    expect(s).not.toBeInstanceOf(CoreSurface);
    expect(babylonMade.count).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps the core frame off the worker with worker off", () => {
    stubWorkerHost();
    renderCoreSwitches.frame = true;
    expect(create("runtime")).toBeInstanceOf(CoreSurface);
  });

  it("a worker that cannot start leaves the page's core frame drawing on the canvas input already listens to (W5′)", async () => {
    stubWorkerHost();
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          throw new Error("SecurityError");
        }
      },
    );
    renderCoreSwitches.frame = true;
    renderCoreSwitches.worker = true;
    const container = fakeDom();
    // A canvas element of its own for each one made, so the one drawn on can be told from the one listened to.
    const made: { removed: boolean; parentNode: unknown }[] = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const c = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 640, clientHeight: 360, removed: false, parentNode: null as unknown, remove: () => void (c.removed = true) };
        made.push(c);
        return c;
      },
    });
    (container as unknown as { appendChild(c: { parentNode: unknown }): void }).appendChild = (c) => void (c.parentNode = container);
    const s = createRenderSurface(container, new World().settings, "runtime");
    workerMade.push(s);
    expect(s).toBeInstanceOf(WorkerSurface);
    await s.started; // the fallback's (its start fails here for want of a GPU, which is not what is tested)
    expect(String(warn.mock.calls[0]![0])).toMatch(/could not start \(the worker could not be made: Error: SecurityError\)/);
    expect(made).toHaveLength(1); // the page's core frame made no canvas of its own...
    expect(made[0]!.removed).toBe(false); // ...and the surface's (its handle, which input listens to) stays in the page
    expect(s.surface).toBe(made[0] as never);
  });

  it.each([
    ["Worker", /no Worker/],
    ["OffscreenCanvas", /no OffscreenCanvas/],
    ["transfer", /no transferControlToOffscreen/],
  ] as const)("falls back to the page's core frame with one warning saying why, when the page has %s missing", (without, why) => {
    stubWorkerHost(without);
    renderCoreSwitches.frame = true;
    renderCoreSwitches.worker = true;
    const s = create("runtime");
    expect(s).toBeInstanceOf(CoreSurface);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/renderCore\.worker is on, and this browser cannot host/);
    expect(String(warn.mock.calls[0]![0])).toMatch(why);
  });
});
