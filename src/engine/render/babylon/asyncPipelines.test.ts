// ADR 0698 §5: a draw whose pipeline is missing compiles it asynchronously and is skipped meanwhile. A compile the
// device rejects is not started again: retried every frame, a scene with one invalid pipeline compiled it every draw.
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AsyncPipelines } from "./asyncPipelines";

/** An engine shaped as the hook expects of Babylon's WebGPU engine: one pipeline state, compiled by `compile`. */
function fakeEngine(compile: () => Promise<object>) {
  const cache = {
    disabled: false,
    _parameter: { token: "state-1", pipeline: null as object | null },
    built: null as object | null,
    _lookupRenderPipeline: () => cache.built,
    _buildRenderPipelineDescriptor: () => ({}) as object,
    _setRenderPipeline: (p: { pipeline: object | null }) => void (cache.built = p.pipeline),
    getRenderPipeline: (..._args: unknown[]) => cache.built!,
    constructor: { _GetTopology: () => "triangle-list" },
  };
  const drawn: number[] = [];
  const engine = {
    isWebGPU: true,
    _cacheRenderPipeline: cache,
    _device: { createRenderPipelineAsync: vi.fn(compile) },
    _draw() {
      engine._cacheRenderPipeline.getRenderPipeline(0, {} as never, 1);
      drawn.push(1);
    },
  };
  return { engine, drawn, draw: () => engine._draw() };
}

describe("async pipeline compiles (ADR 0698 §5)", () => {
  let hook: AsyncPipelines | null = null;
  afterEach(() => hook?.dispose());

  it("skips a draw while its pipeline compiles, then draws it", async () => {
    const f = fakeEngine(async () => ({}) as object);
    hook = AsyncPipelines.install(f.engine as unknown as AbstractEngine, () => true)!;
    f.draw();
    expect(f.drawn).toEqual([]);
    await hook.settled();
    f.draw();
    expect(f.drawn).toEqual([1]);
    expect(hook.started).toBe(1);
  });

  it("draws at once with a pipeline the device already made for the description: no compile, no skip (ADR 0821, gap 19)", () => {
    const f = fakeEngine(async () => ({}) as object);
    const made = {};
    hook = AsyncPipelines.install(f.engine as unknown as AbstractEngine, () => true, () => true, () => made)!;
    f.draw();
    f.draw();
    expect(f.drawn).toEqual([1, 1]);
    expect(f.engine._cacheRenderPipeline.built).toBe(made); // in Babylon's cache from now on
    expect(f.engine._device.createRenderPipelineAsync).not.toHaveBeenCalled();
    expect(hook.skipped).toBe(0);
  });

  it("doesn't compile a rejected pipeline again, keeps its draws skipped and warns once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fakeEngine(() => Promise.reject(new Error("The number of samplers (17) exceeds the limit (16).\nmore")));
    hook = AsyncPipelines.install(f.engine as unknown as AbstractEngine, () => true)!;
    for (let frame = 0; frame < 5; frame++) {
      f.draw();
      await hook.settled();
    }
    expect(f.engine._device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
    expect(f.drawn).toEqual([]);
    expect(hook.finished).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("The number of samplers (17)");
    warn.mockRestore();
  });
});
