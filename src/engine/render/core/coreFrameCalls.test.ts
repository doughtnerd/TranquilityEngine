// The core host's calls for the core frame (ADR 0834; seams T11, T12, T15), driven through the null-device build of the
// module (`CoreHostOptions.device: "null"`, `myco_render_null.wasm`): the first use of that build from TypeScript. Until
// the tasks that fill the exports land, each answers its stub's status; these cases pin what the stubs answer, so a
// task that fills one changes its case here.
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS_BAD_ARGUMENT, STATUS_NO_DEVICE, STATUS_NOT_IMPLEMENTED, STATUS_OK } from "./abi";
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

  it("runs a whole frame after the plan: no device before an attach, then the passes' status", async () => {
    const h = await host("null");
    expect(h.frame(clock).refused).toBe(false);
    expect(h.executeFrame(0)).toBe(STATUS_NO_DEVICE);
    expect(h.attachNullDevice()).toBe(STATUS_OK);
    expect(h.frame({ ...clock, frame: 2 }).refused).toBe(false);
    expect(h.executeFrame(0)).toBe(STATUS_OK);
    expect(h.frame({ ...clock, frame: 3 }).refused).toBe(false);
    expect(h.executeFrame(0)).toBe(STATUS_OK);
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

  it("attaches, sizes, presents on and releases a present surface (D23); with no view the draw log is empty", async () => {
    const h = await host("null");
    expect(h.presentAttach(undefined)).toBe(0); // no device to make a surface for
    h.attachNullDevice();
    const surface = h.presentAttach(undefined); // the null build attaches with no canvas
    expect(surface).toBeGreaterThan(0);
    expect(h.presentConfigure(surface, 0, 360)).toBe(STATUS_BAD_ARGUMENT);
    expect(h.presentConfigure(surface, 640, 360)).toBe(STATUS_OK);
    expect(h.frame(clock).refused).toBe(false);
    expect(h.executeFrame(surface)).toBe(STATUS_OK);
    expect(h.presentConfigure(surface, 800, 450)).toBe(STATUS_OK); // a resize, between frames
    expect(h.frame({ ...clock, frame: 2 }).refused).toBe(false);
    expect(h.executeFrame(surface)).toBe(STATUS_OK);
    expect(h.presentRelease(surface)).toBe(STATUS_OK);
    expect(h.presentRelease(surface)).toBe(STATUS_BAD_ARGUMENT); // the handle means nothing after its release
    expect(h.presentConfigure(surface, 640, 360)).toBe(STATUS_BAD_ARGUMENT);
    const scratch = h.memory.call.args_ptr() >>> 0;
    expect(h.drawLog(scratch, 16)).toBe(0); // no view row: the passes drew nothing, so nothing is logged (F10's draws: frame/draws.test.ts)
  });

  it("warms (C4b): a key no pass owns is counted failed, and every request waits for a frame drawn after it", async () => {
    const h = await host("null");
    h.attachNullDevice();
    const at = h.memory.call.args_ptr() >>> 0;
    const progress = (): number[] => {
      expect(h.warmProgress(at)).toBe(STATUS_OK);
      h.memory.sync();
      return [...h.memory.u32.subarray(at >>> 2, (at >>> 2) + 4)];
    };
    expect(h.frame(clock).refused).toBe(false); // `frame_begin` gives the pipeline manager its room
    h.memory.u32[at >>> 2] = 0x0500_0000; // pass id 5: no pass's range
    expect(h.warmRequest(at, 1)).toBe(STATUS_OK);
    expect(progress()).toEqual([1, 0, 0, 0]); // asked, ready, failed, drained
    expect(h.executeFrame(0)).toBe(STATUS_OK);
    expect(progress()).toEqual([1, 0, 1, 0]); // failed in this frame's service, which had a key to start
    expect(h.frame({ ...clock, frame: 2 }).refused).toBe(false);
    expect(h.executeFrame(0)).toBe(STATUS_OK);
    expect(progress()).toEqual([1, 0, 1, 1]); // a frame that compiled nothing
    expect(h.warmRequest(at, 0)).toBe(STATUS_OK); // a load's readiness asks with no keys
    expect(progress()).toEqual([1, 0, 1, 0]);
  });
});
