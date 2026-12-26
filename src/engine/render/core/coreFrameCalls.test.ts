// The core host's calls for the core frame (ADR 0834; seams T11, T12, T15), driven through the null-device build of the
// module (`CoreHostOptions.device: "null"`, `myco_render_null.wasm`): the first use of that build from TypeScript. Until
// the tasks that fill the exports land, each answers its stub's status; these cases pin what the stubs answer, so a
// task that fills one changes its case here.
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS_NOT_IMPLEMENTED, STATUS_OK } from "./abi";
import { CoreBusyError, CoreHost } from "./CoreHost";

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

async function host(device: "gpu" | "null", wholeFrame = true): Promise<CoreHost> {
  const h = await CoreHost.create([], { device, wholeFrame });
  made.push(h);
  return h;
}

const clock = { frame: 1, dt: 1 / 60, time: 1 / 60, origin: [0, 0, 0] };

describe("the core host over the null device (seam T15)", () => {
  it("attaches the null build's device, which the browser's build does not have", async () => {
    const nullHost = await host("null");
    expect(nullHost.device).toBe("null");
    expect(nullHost.attachNullDevice()).toBe(STATUS_OK);
    // The browser's build is another instance with its own core: both live at once.
    const gpuHost = await host("gpu");
    expect(gpuHost.attachNullDevice()).toBe(STATUS_NOT_IMPLEMENTED);
  });

  it("keeps one host a build: a second null host is refused until the first is disposed", async () => {
    const first = await host("null");
    const refused = await CoreHost.create([], { device: "null" }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(CoreBusyError);
    first.dispose();
    await (refused as CoreBusyError).released;
    await host("null");
  });

  it("runs a whole frame after the plan, which answers the export's stub status until task C6", async () => {
    const h = await host("null");
    expect(h.attachNullDevice()).toBe(STATUS_OK);
    expect(h.frame(clock).refused).toBe(false);
    // Until C6 the export answers NotImplemented once a core exists (after C6: Ok here, NoDevice before an attach).
    expect(h.executeFrame(0)).toBe(STATUS_NOT_IMPLEMENTED);
    expect(h.frame({ ...clock, frame: 2 }).refused).toBe(false);
    expect(h.executeFrame(0)).toBe(STATUS_NOT_IMPLEMENTED);
  });

  it("serves the core frame without the hybrid switches: none of their 'not built' warnings", async () => {
    const { renderCoreSwitches } = await import("./flags");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderCoreSwitches.extraction = renderCoreSwitches.cascades = true;
    try {
      const whole = await host("null", true);
      whole.frame(clock);
      expect(warn).not.toHaveBeenCalled();
      whole.dispose();
      const hybrid = await host("null", false);
      hybrid.frame(clock);
      expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("is on and its feed is not built"))).toHaveLength(2);
    } finally {
      renderCoreSwitches.extraction = renderCoreSwitches.cascades = false;
      warn.mockRestore();
    }
  });

  it("answers the present, warm-up and draw log calls with their stubs' values", async () => {
    const h = await host("null");
    h.attachNullDevice();
    expect(h.presentAttach({})).toBe(0); // no surface until task D23 (and the null device has no canvas)
    expect(h.presentConfigure(1, 640, 360)).toBe(STATUS_NOT_IMPLEMENTED);
    expect(h.presentRelease(1)).toBe(STATUS_NOT_IMPLEMENTED);
    const scratch = h.memory.call.args_ptr() >>> 0;
    expect(h.warmRequest(scratch, 0)).toBe(STATUS_NOT_IMPLEMENTED); // until task C4b
    expect(h.warmProgress(scratch)).toBe(STATUS_NOT_IMPLEMENTED);
    expect(h.drawLog(scratch, 16)).toBe(0); // until task F10
  });
});
