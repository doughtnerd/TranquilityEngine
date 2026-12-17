// ADR 0782 (wave 3, T18): the virtual shadow maps' debug views on the Babylon backend. After the frame, one full-screen
// pass draws the chosen view over the canvas in the camera's rectangle, reading the camera's projection mask and the
// pools; the pipeline is made once (nothing is drawn until it is), the bind group again only when the mask or a pool
// changed, and nothing at all for a view that isn't a VSM one or a camera without a mask. On a recording fake device
// and engine (the internals the view uses); where the views can't run, NullEngine says why.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { VSM_DEBUG_MODE } from "../vsm/debugColours";
import { VirtualShadowDebugView, virtualShadowDebugMode, virtualShadowViewsUnsupported, type VsmDebugEngine } from "./virtualShadowDebugView";
import type { VsmDebugSource } from "./virtualShadowTask";

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeGpu() {
  const shaders: string[] = [];
  const groups: any[] = [];
  const writes: Float32Array[] = [];
  const passes: unknown[][][] = [];
  let resolvePipeline: (p: unknown) => void = () => {};
  let pipelines = 0;
  const buffer = { destroyed: false, destroy: () => void (buffer.destroyed = true) };
  const device = {
    createBuffer: () => buffer,
    createShaderModule: ({ code }: { code: string }) => (shaders.push(code), {}),
    createComputePipeline: () => ({}),
    createBindGroup: (d: any) => (groups.push(d), { group: groups.length }),
    createCommandEncoder: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: () => (pipelines++, new Promise((r) => (resolvePipeline = r))),
    queue: {
      writeBuffer: (_b: unknown, _o: number, data: Uint32Array, offset = 0, size = data.length) => void writes.push(new Float32Array(data.buffer, offset * 4, size).slice()),
      submit: () => {},
    },
  };
  const engine: VsmDebugEngine = {
    _device: device as any,
    _renderEncoder: {
      beginRenderPass: () => {
        const calls: unknown[][] = [];
        passes.push(calls);
        const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
        return { setPipeline: record("setPipeline"), setBindGroup: record("setBindGroup"), setViewport: record("setViewport"), draw: record("draw"), end: record("end") };
      },
    },
    _endCurrentRenderPass: () => {},
    _context: { getCurrentTexture: () => ({ format: "bgra8unorm", createView: () => ({}) }) },
    getRenderWidth: () => 800,
    getRenderHeight: () => 600,
  };
  return { engine, shaders, groups, writes, passes, buffer, resolve: (p: unknown) => resolvePipeline(p), pipelines: () => pipelines };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const camera = {} as never;
const whole = { x: 0, y: 0, width: 1, height: 1 };

/** A source that hands out `mask` and the pools, or nothing when `mask` is null. */
function sourceOf(state: { mask: unknown; staticPool: unknown }) {
  return (_c: unknown, out: VsmDebugSource) => {
    if (state.mask === null) return false;
    out.mask = state.mask;
    out.viewport = [0, 0, 400, 300];
    out.staticPool = state.staticPool;
    out.compositePool = "composite";
    out.pools.set([2048, 2048, 1024, 2048]);
    return true;
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the virtual shadow maps' debug views (ADR 0782, T18)", () => {
  it("maps each VSM draw mode to its shader mode, and nothing else", () => {
    expect(virtualShadowDebugMode("vsmLevel")).toBe(VSM_DEBUG_MODE.LEVEL);
    expect(virtualShadowDebugMode("vsmPage")).toBe(VSM_DEBUG_MODE.PAGE);
    expect(virtualShadowDebugMode("vsmCache")).toBe(VSM_DEBUG_MODE.CACHE);
    expect(virtualShadowDebugMode("vsmPool")).toBe(VSM_DEBUG_MODE.POOL);
    expect(virtualShadowDebugMode("vsmRays")).toBe(VSM_DEBUG_MODE.RAYS);
    expect(virtualShadowDebugMode("none")).toBeNull();
    expect(virtualShadowDebugMode("clusters")).toBeNull();
  });

  it("makes the pipeline once and draws nothing until it is made", async () => {
    const gpu = fakeGpu();
    const view = new VirtualShadowDebugView(gpu.engine, sourceOf({ mask: "mask", staticPool: "static" }));
    expect(view.draw(camera, whole, "vsmLevel")).toBe(false);
    expect(view.draw(camera, whole, "vsmLevel")).toBe(false);
    expect(gpu.pipelines()).toBe(1);
    expect(gpu.passes).toHaveLength(0);
    gpu.resolve({ pipeline: 1 });
    await settle();
    expect(view.draw(camera, whole, "vsmLevel")).toBe(true);
    expect(gpu.pipelines()).toBe(1);
    expect(gpu.passes).toHaveLength(1);
    expect(gpu.passes[0]!.map((c) => c[0])).toEqual(["setPipeline", "setBindGroup", "setViewport", "draw", "end"]);
    expect(gpu.passes[0]![3]).toEqual(["draw", 3]);
  });

  it("writes the rectangle in canvas pixels from the top, the mask's viewport, the pools and the mode", async () => {
    const gpu = fakeGpu();
    const view = new VirtualShadowDebugView(gpu.engine, sourceOf({ mask: "mask", staticPool: "static" }));
    view.draw(camera, whole, "vsmCache");
    gpu.resolve({});
    await settle();
    // The right half of the canvas, its upper 3/4 (fractions from the bottom left).
    expect(view.draw(camera, { x: 0.5, y: 0.25, width: 0.5, height: 0.75 }, "vsmCache")).toBe(true);
    const p = gpu.writes.at(-1)!;
    expect(Array.from(p.subarray(0, 12))).toEqual([400, 0, 400, 450, 0, 0, 400, 300, 2048, 2048, 1024, 2048]);
    expect(new Uint32Array(p.buffer)[12]).toBe(VSM_DEBUG_MODE.CACHE);
    expect(gpu.passes.at(-1)![2]).toEqual(["setViewport", 400, 0, 400, 450, 0, 1]);
  });

  it("makes the bind group again only when the mask or a pool changed", async () => {
    const gpu = fakeGpu();
    const state = { mask: "mask" as unknown, staticPool: "static" as unknown };
    const view = new VirtualShadowDebugView(gpu.engine, sourceOf(state));
    view.draw(camera, whole, "vsmPage");
    gpu.resolve({});
    await settle();
    view.draw(camera, whole, "vsmPage");
    view.draw(camera, whole, "vsmRays");
    expect(gpu.groups).toHaveLength(1);
    expect(gpu.groups[0].entries.map((e: { resource: unknown }) => e.resource).slice(1)).toEqual(["mask", "static", "composite"]);
    state.mask = "bigger mask";
    view.draw(camera, whole, "vsmPage");
    state.staticPool = "new static";
    view.draw(camera, whole, "vsmPage");
    expect(gpu.groups).toHaveLength(3);
  });

  it("draws nothing for a view that isn't a VSM one, a camera without a mask, or once disposed", async () => {
    const gpu = fakeGpu();
    const state = { mask: "mask" as unknown, staticPool: "static" };
    const view = new VirtualShadowDebugView(gpu.engine, sourceOf(state));
    view.draw(camera, whole, "vsmLevel");
    gpu.resolve({});
    await settle();
    expect(view.draw(camera, whole, "clusters")).toBe(false);
    state.mask = null;
    expect(view.draw(camera, whole, "vsmLevel")).toBe(false);
    state.mask = "mask";
    view.dispose();
    expect(gpu.buffer.destroyed).toBe(true);
    expect(view.draw(camera, whole, "vsmLevel")).toBe(false);
    expect(gpu.passes).toHaveLength(0);
  });

  it("compiles one shader with both entry points and the pool and mask reads", () => {
    const gpu = fakeGpu();
    new VirtualShadowDebugView(gpu.engine, sourceOf({ mask: "mask", staticPool: "static" })).draw(camera, whole, "vsmPool");
    expect(gpu.shaders).toHaveLength(1);
    const wgsl = gpu.shaders[0]!;
    expect(wgsl).toMatch(/fn vertexMain/);
    expect(wgsl).toMatch(/fn fragmentMain/);
    expect(wgsl).toMatch(/vsmDebugPoolTexel\(uv, params\.rect\.zw, params\.pools\)/);
    expect(wgsl).toMatch(/vsmDebugColour\(params\.mode, textureLoad\(mask, texel, 0\)\)/);
  });

  it("says why the views can't run on WebGL2, and makes no view there", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    new FreeCamera("c", new Vector3(0, 0, -5), scene);
    expect(virtualShadowViewsUnsupported(engine)).toBe("Virtual shadow maps run on WebGPU only.");
    expect(VirtualShadowDebugView.of(scene)).toBeNull();
    scene.dispose();
    engine.dispose();
  });
});
