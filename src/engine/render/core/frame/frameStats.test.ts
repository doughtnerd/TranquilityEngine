// The core frame's statistics (ADR 0834; task C9): `Graphics.frameStats` filled by the frame stats part after each frame
// of the core surface, over the core's null-device build. The pass times' own reading (`gpuMs` the sum of the newest
// frame's passes, `passMs` by name, at the null device's clock) is `FrameStatsWriter.test.ts`'; here, the part on the
// surface and on the host.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { createFrameStats } from "../../frameStats";
import { Graphics } from "../../Graphics";
import { PIPELINE_DONE, STATUS_NO_DEVICE, STATUS_OK } from "../abi";
import { CoreHost, type PlanResult } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { frameStats } from "./frameStats";
import { registerFrameStats, type CoreFrameContext } from "./hooks";

/** Just enough DOM for a surface to be made in Node (as `CoreSurface.test.ts` makes it). */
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

const undo: (() => void)[] = [];
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const f of undo.splice(0).reverse()) f();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the core frame's statistics (C9)", () => {
  it("fills Graphics.frameStats after each frame of the surface, in the same object, with the core's keys", async () => {
    undo.push(registerFrameStats(() => import("./frameStats").then((m) => m.frameStats)));
    const stats = Graphics._frameStats;
    const before = { drawCalls: stats.drawCalls, triangles: stats.triangles, drawListsMs: stats.drawListsMs, pipelinesMade: stats.pipelinesMade, coreSeamMs: stats.coreSeamMs, backend: stats.backend };
    undo.push(() => Object.assign(Graphics._frameStats, before));
    // what Babylon's frame left there: the core frame's part writes over each of its keys
    Object.assign(stats, { drawCalls: 77, triangles: 7777, drawListsMs: 9, pipelinesMade: 3, coreSeamMs: 2, backend: "webgpu" });
    const world = new World("runtime", {}, { name: "stats" });
    const surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
    undo.push(() => surface.dispose());
    expect(await surface.started).toBe(true);
    for (let i = 0; i < 6; i++) {
      surface.sync(world);
      surface.render(world);
    }
    expect(Graphics._frameStats).toBe(stats);
    // an empty World on the null device: no draw, no pipeline, no seam; the plan's list stages took what they took
    expect(stats).toMatchObject({ drawCalls: 0, triangles: 0, pipelinesMade: 0, coreSeamMs: 0, backend: "none" });
    expect(stats.drawListsMs).toBeLessThan(9);
    // The core frame's passes on the null device's clock (`render-null`'s PASS_NANOS, 10 µs a pass with no draw; a
    // timing is readable at the second poll after its frame): the colour stub, the tone map and present, each timed,
    // named `core / <pass>`, and gpuMs their sum. An empty World has no view, so no pass draws.
    expect(stats.passMs).toEqual({ "core / colour": 0.01, "core / tonemap": 0.01, "core / present": 0.01 });
    expect(stats.gpuMs).toBeCloseTo(0.03, 6);
  });

  it("reports the shader modules made since the last frame: a count on the frames that made them, 0 after", async () => {
    undo.push(registerFrameStats(() => import("./frameStats").then((m) => m.frameStats)));
    const stats = Graphics._frameStats;
    const before = stats.shadersMade;
    undo.push(() => void (Graphics._frameStats.shadersMade = before));
    stats.shadersMade = 99; // what Babylon's frame left there
    const world = new World("runtime", {}, { name: "shaders" });
    const surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
    undo.push(() => surface.dispose());
    expect(await surface.started).toBe(true);
    const counts: number[] = [];
    for (let i = 0; i < 8; i++) {
      surface.sync(world);
      surface.render(world);
      counts.push(stats.shadersMade);
    }
    // the frame's passes make their pipelines' modules on the frame that first draws them, reported by that frame
    // alone (on the null device, the first: [1, 0, 0, ...] today); every later frame made none
    const made = counts.filter((c) => c !== 0);
    expect(made).toHaveLength(1);
    expect(made[0]).toBeGreaterThan(0);
    expect(made[0]).toBeLessThan(99);
    expect(counts.slice(-3)).toEqual([0, 0, 0]);
  });

  describe("on the host", () => {
    let host: CoreHost;
    beforeEach(async () => {
      host = await CoreHost.create([], { device: "null", wholeFrame: true });
      undo.push(() => host.dispose());
      expect(host.attachNullDevice()).toBe(STATUS_OK);
    });

    const part = () => frameStats({ host } as unknown as CoreFrameContext);
    const clock = (frame: number) => ({ frame, dt: 1 / 60, time: frame / 60, origin: [0, 0, 0] });

    it("counts the plan's draws only for a frame execute_frame drew, and leaves a refused frame's stats alone", () => {
      const p = part();
      const out = createFrameStats();
      const summary = host.frame(clock(1));
      expect(host.executeFrame(0)).toBe(STATUS_OK);
      // the plan's counts as the geometry pass's lists will give them (C7b): this frame's summary with draws in it
      const drew: PlanResult = { ...summary, drawCalls: 5, triangles: 60 };
      p.frame(out, drew, STATUS_OK);
      expect([out.drawCalls, out.triangles]).toEqual([5, 60]);
      p.frame(out, drew, STATUS_NO_DEVICE);
      expect([out.drawCalls, out.triangles]).toEqual([0, 0]);
      out.drawCalls = 42;
      p.frame(out, { ...drew, refused: true }, -1);
      expect(out.drawCalls).toBe(42);
    });

    it("counts only the pipelines the core made: a key no pass owns fails and is not one", () => {
      const p = part();
      const out = createFrameStats();
      out.pipelinesMade = 9;
      const summary = host.frame(clock(1));
      const at = host.memory.call.args_ptr() >>> 0;
      host.memory.u32[at >>> 2] = 0x0500_0000; // pass id 5: no pass's range
      expect(host.warmRequest(at, 1)).toBe(STATUS_OK);
      const status = host.executeFrame(0);
      let done = 0;
      host.readResults((opcode) => void (opcode === PIPELINE_DONE.opcode && done++)); // its `PipelineDone` is in the ring
      expect(done).toBe(1);
      p.frame(out, summary, status);
      expect(out.pipelinesMade).toBe(0);
    });
  });
});
