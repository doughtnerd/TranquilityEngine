// ADR 0785 (T25): planar reflections' debug views on the Babylon backend. After the frame, one raw pass over the canvas
// in the scene camera's rectangle: the mirrors filled with their views' images (planarProbes) and the outlines, or the
// outlines and the boxes each view kept (planarVisibility). Both pipelines are made once (nothing is drawn until they
// are), the vertex buffer and the bind group again only when outgrown or the atlas changed. On a recording fake device
// and engine (the internals the view uses); where the views can't run, the reason says why.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { afterEach, describe, expect, it } from "vitest";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { defaultGraphics } from "../../core/graphics";
import { Graphics } from "../Graphics";
import { emptyPlanarDebugSlot, PLANAR_DEBUG_COLORS, reservePlanarDebugBoxes } from "../planarDebug";
import type { PlanarDebugCamera } from "./framePasses";
import { PLANAR_DEBUG_WGSL, PlanarDebugView, planarViewsUnsupported, type PlanarDebugEngine } from "./planarDebugView";

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeGpu() {
  const shaders: string[] = [];
  const groups: any[] = [];
  const writes: { buffer: unknown; data: Float32Array }[] = [];
  const passes: unknown[][][] = [];
  const buffers: { label?: string; size: number; destroyed: boolean }[] = [];
  const pipelines: { d: any; resolve: (p: unknown) => void }[] = [];
  const device = {
    createBuffer: (d: { label?: string; size: number }) => {
      const b = { label: d.label, size: d.size, destroyed: false, destroy: () => void (b.destroyed = true) };
      buffers.push(b);
      return b;
    },
    createShaderModule: ({ code }: { code: string }) => (shaders.push(code), {}),
    createBindGroup: (d: any) => (groups.push(d), { group: groups.length }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createSampler: () => ({ sampler: true }),
    createRenderPipelineAsync: (d: any) => new Promise((resolve) => pipelines.push({ d, resolve })),
    queue: { writeBuffer: (buffer: unknown, _o: number, data: Float32Array, offset = 0, size = data.length) => void writes.push({ buffer, data: data.slice(offset, offset + size) }) },
  };
  const engine: PlanarDebugEngine = {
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
  const resolveAll = () => pipelines.forEach((p) => p.resolve({ entry: p.d.fragment.entryPoint }));
  return { engine, shaders, groups, writes, passes, buffers, pipelines, resolveAll };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const VP = Float32Array.from({ length: 16 }, (_, i) => i + 1);
const camera = { getTransformationMatrix: () => ({ m: VP }) } as never;
const whole = { x: 0, y: 0, width: 1, height: 1 };

/** A source with `slots` mirrors (the second view kept from an earlier frame), the first having kept `boxes`. */
function sourceOf(state: { slots: number; boxes: number; atlas: unknown }) {
  return (_c: unknown, out: PlanarDebugCamera) => {
    if (state.slots === 0) return false;
    for (let k = 0; k < state.slots; k++) {
      const s = (out.slots[k] ??= emptyPlanarDebugSlot());
      s.shown = true;
      s.drew = k === 0;
      s.viewProjection.fill(100 + k);
      s.rect.set([0.5 * k, 0, 0.5, 1]);
      reservePlanarDebugBoxes(s, state.boxes);
      s.boxCount = k === 0 ? state.boxes : 0;
    }
    out.count = state.slots;
    out.atlas = state.atlas as never;
    return true;
  };
}
const viewOf = (texture: unknown) => texture;
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("planar reflections' debug views (ADR 0785, T25)", () => {
  afterEach(() => Graphics._apply(defaultGraphics().quality));

  it("says why they can't be shown: off WebGPU, or on a tier without planar reflections", () => {
    const babylon = new NullEngine();
    expect(planarViewsUnsupported(babylon)).toBe("The planar reflection views draw on WebGPU only.");
    babylon.dispose();
    const webgpu = { isWebGPU: true, _device: {} } as unknown as AbstractEngine;
    Graphics._apply("Low");
    expect(planarViewsUnsupported(webgpu)).toBe("This graphics tier renders no planar reflections.");
    for (const tier of ["Medium", "High", "Ultra"] as const) {
      Graphics._apply(tier);
      expect(planarViewsUnsupported(webgpu)).toBeNull();
    }
  });

  it("makes both pipelines once (a line list and a triangle list) and draws nothing until they are made", async () => {
    const gpu = fakeGpu();
    const view = new PlanarDebugView(gpu.engine, sourceOf({ slots: 1, boxes: 0, atlas: "atlas" }), viewOf);
    expect(view.draw(camera, whole, "planarProbes")).toBe(false);
    expect(view.draw(camera, whole, "planarProbes")).toBe(false);
    expect(gpu.pipelines.map((p) => [p.d.fragment.entryPoint, p.d.primitive.topology])).toEqual([["lineMain", "line-list"], ["fillMain", "triangle-list"]]);
    expect(gpu.shaders).toEqual([PLANAR_DEBUG_WGSL]);
    expect(gpu.passes).toHaveLength(0);
    gpu.pipelines[0]!.resolve({});
    await settle();
    expect(view.draw(camera, whole, "planarProbes")).toBe(false); // the fill isn't made yet
    gpu.pipelines[1]!.resolve({});
    await settle();
    expect(view.draw(camera, whole, "planarProbes")).toBe(true);
    expect(gpu.pipelines).toHaveLength(2);
  });

  it("planarProbes: fills the mirrors, then outlines them, in the camera's rectangle", async () => {
    const gpu = fakeGpu();
    const view = new PlanarDebugView(gpu.engine, sourceOf({ slots: 2, boxes: 3, atlas: "atlas" }), viewOf);
    view.draw(camera, whole, "planarProbes");
    gpu.resolveAll();
    await settle();
    expect(view.draw(camera, { x: 0.5, y: 0.25, width: 0.5, height: 0.75 }, "planarProbes")).toBe(true);
    const calls = gpu.passes.at(-1)!;
    expect(calls.map((c) => c[0])).toEqual(["setViewport", "setBindGroup", "setPipeline", "draw", "setPipeline", "draw", "end"]);
    expect(calls[0]).toEqual(["setViewport", 400, 0, 400, 450, 0, 1]);
    expect(calls[2]).toEqual(["setPipeline", { entry: "fillMain" }]);
    expect(calls[3]).toEqual(["draw", 12, 1, 0]);
    expect(calls[4]).toEqual(["setPipeline", { entry: "lineMain" }]);
    expect(calls[5]).toEqual(["draw", 16, 1, 12]); // the outlines; boxes are planarVisibility's
  });

  it("planarVisibility: the outlines and the kept boxes' edges, no fill", async () => {
    const gpu = fakeGpu();
    const view = new PlanarDebugView(gpu.engine, sourceOf({ slots: 2, boxes: 3, atlas: "atlas" }), viewOf);
    view.draw(camera, whole, "planarVisibility");
    gpu.resolveAll();
    await settle();
    expect(view.draw(camera, whole, "planarVisibility")).toBe(true);
    const calls = gpu.passes.at(-1)!;
    expect(calls.map((c) => c[0])).toEqual(["setViewport", "setBindGroup", "setPipeline", "draw", "end"]);
    expect(calls[3]).toEqual(["draw", 8 + 3 * 24 + 8, 1, 0]);
  });

  it("writes the camera's view-projection, each slot's view-projection and rectangle, and the slots' colours", async () => {
    const gpu = fakeGpu();
    const view = new PlanarDebugView(gpu.engine, sourceOf({ slots: 2, boxes: 0, atlas: "atlas" }), viewOf);
    view.draw(camera, whole, "planarProbes");
    gpu.resolveAll();
    await settle();
    view.draw(camera, whole, "planarProbes");
    const params = gpu.writes.find((w) => (w.buffer as { label?: string }).label === "planar debug params")!.data;
    expect(Array.from(params.subarray(0, 16))).toEqual(Array.from(VP));
    expect(Array.from(params.subarray(16, 32))).toEqual(new Array(16).fill(100));
    expect(Array.from(params.subarray(32, 48))).toEqual(new Array(16).fill(101));
    const rects = 16 + 4 * 16;
    expect(Array.from(params.subarray(rects, rects + 8))).toEqual([0, 0, 0.5, 1, 0.5, 0, 0.5, 1]);
    const colors = rects + 16;
    expect(Array.from(params.subarray(colors, colors + 3))).toEqual(Array.from(Float32Array.from(PLANAR_DEBUG_COLORS[0]!)));
  });

  it("keeps its vertex buffer and bind group frame to frame; makes them again only when outgrown or the atlas changes", async () => {
    const gpu = fakeGpu();
    const state = { slots: 1, boxes: 1, atlas: "atlas" as unknown };
    const view = new PlanarDebugView(gpu.engine, sourceOf(state), viewOf);
    view.draw(camera, whole, "planarVisibility");
    gpu.resolveAll();
    await settle();
    for (let i = 0; i < 3; i++) view.draw(camera, whole, "planarVisibility");
    view.draw(camera, whole, "planarProbes");
    const points = () => gpu.buffers.filter((b) => b.label === "planar debug points");
    expect(points()).toHaveLength(1);
    expect(gpu.groups).toHaveLength(1);
    expect(gpu.groups[0].entries[2].resource).toBe("atlas");
    state.atlas = "new atlas";
    view.draw(camera, whole, "planarVisibility");
    expect(gpu.groups).toHaveLength(2);
    state.boxes = 500; // 12,000 vertices: past the first buffer
    view.draw(camera, whole, "planarVisibility");
    expect(points()).toHaveLength(2);
    expect(points()[0]!.destroyed).toBe(true);
    expect(gpu.groups).toHaveLength(3);
    expect(gpu.groups[2].entries[1].resource.buffer).toBe(points()[1]);
  });

  it("draws nothing for another draw mode, a camera without planar views or atlas, or once disposed", async () => {
    const gpu = fakeGpu();
    const state = { slots: 1, boxes: 0, atlas: "atlas" as unknown };
    const view = new PlanarDebugView(gpu.engine, sourceOf(state), viewOf);
    view.draw(camera, whole, "planarProbes");
    gpu.resolveAll();
    await settle();
    expect(view.draw(camera, whole, "giScene")).toBe(false);
    expect(view.draw(camera, whole, "none")).toBe(false);
    state.atlas = null;
    expect(view.draw(camera, whole, "planarProbes")).toBe(false);
    state.atlas = "atlas";
    state.slots = 0;
    expect(view.draw(camera, whole, "planarProbes")).toBe(false);
    state.slots = 1;
    expect(view.draw(camera, whole, "planarProbes")).toBe(true);
    const drawn = gpu.passes.length;
    view.dispose();
    expect(view.draw(camera, whole, "planarProbes")).toBe(false);
    expect(gpu.passes).toHaveLength(drawn);
    expect(gpu.buffers.every((b) => b.destroyed || b.label === undefined)).toBe(true);
  });
});
