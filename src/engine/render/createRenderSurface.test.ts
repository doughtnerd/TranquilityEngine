// `createRenderSurface` chooses a World's renderer (ADR 0834; task F1): Babylon's surface, or the core frame's for a game
// World made while `Graphics.renderCore.frame` is on and the page has WebGPU. Babylon's surface is stood in for here
// (it would load Babylon); the core's is the real one, whose start fails for want of a GPU, which is not what is tested.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../core/World";
import { createRenderSurface } from "./createRenderSurface";
import { CoreSurface } from "./core/frame/CoreSurface";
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
