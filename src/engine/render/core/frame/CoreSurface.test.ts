// The core frame's surface (ADR 0834; seam T12): it starts the core, runs frames calling the hooks in their order and
// then `execute_frame`, draws nothing yet and says so once. Driven over the core's null-device build (the surface's
// `"null"` backend, ADR 0540), so no GPU is needed; the "gpu" backend's failure to get a device is driven with a WebGPU
// that gives no adapter.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Graphics } from "../../Graphics";
import { STATUS_NOT_IMPLEMENTED } from "../abi";
import { CoreSurface } from "./CoreSurface";
import { registerDraws, registerFrameStats, registerPresenter, registerRowWriter, registerWarmWait, type RowWriter } from "./hooks";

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
      // `execute_frame`'s status, given to the frame stats with Graphics' own record: the export's stub until task C6.
      `stats.frame:${STATUS_NOT_IMPLEMENTED}:true`,
    ]);
    expect(error).not.toHaveBeenCalled();
  });

  it("draws nothing yet and says so once for the surface", async () => {
    const world = new World();
    const s = surface(world);
    await s.started;
    for (let i = 0; i < 3; i++) {
      s.sync(world);
      s.render(world);
    }
    const said = warn.mock.calls.filter((c) => String(c[0]).includes("the core frame draws nothing yet"));
    expect(said).toHaveLength(1);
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
});
