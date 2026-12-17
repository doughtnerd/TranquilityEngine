// ADR 0783 §10 (T24): the many-lights debug views on the Babylon backend. After the frame, one full-screen pass draws the
// scene camera's debug image (the pass coloured it at the end of the camera's view) over the canvas in the camera's
// rectangle, rows flipped (the image's row 0 is the viewport's bottom); the pipeline is made once (nothing is drawn
// until it is), the bind group again only when the image changed, and nothing at all for reference mode, a view that
// isn't a light one, or a camera without an image. On a recording fake device and engine (the internals the view uses);
// where the views can't run, NullEngine says why.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { defaultGraphics } from "../../core/graphics";
import { Graphics } from "../Graphics";
import { ManyLightsDebugView, manyLightsDebugMode, manyLightsViewsUnsupported } from "./manyLightsDebugView";
import type { ManyLightsDebugSource } from "./manyLightsTask";
import type { VsmDebugEngine } from "./virtualShadowDebugView";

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

/** A source that hands out `image` at 640 × 360, or nothing when `image` is null. */
function sourceOf(state: { image: unknown }) {
  return (_c: unknown, out: ManyLightsDebugSource) => {
    if (state.image === null) return false;
    out.image = state.image;
    out.width = 640;
    out.height = 360;
    return true;
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the many-lights debug views (ADR 0783, T24)", () => {
  it("maps each light draw mode to the pass's image, and reference mode and everything else to none", () => {
    expect(manyLightsDebugMode("lightsComplexity")).toBe("complexity");
    expect(manyLightsDebugMode("lightsPicked")).toBe("picked");
    expect(manyLightsDebugMode("lightsListed")).toBe("listed");
    expect(manyLightsDebugMode("lightsTrace")).toBe("trace");
    expect(manyLightsDebugMode("lightsNoisy")).toBe("noisy");
    expect(manyLightsDebugMode("lightsHistory")).toBe("history");
    expect(manyLightsDebugMode("lightsRatio")).toBe("ratio");
    expect(manyLightsDebugMode("lightsReference")).toBeNull();
    expect(manyLightsDebugMode("vsmRays")).toBeNull();
    expect(manyLightsDebugMode("none")).toBeNull();
  });

  it("makes the pipeline once and draws nothing until it is made", async () => {
    const gpu = fakeGpu();
    const view = new ManyLightsDebugView(gpu.engine, sourceOf({ image: "image" }));
    expect(view.draw(camera, whole, "lightsTrace")).toBe(false);
    expect(view.draw(camera, whole, "lightsTrace")).toBe(false);
    expect(gpu.pipelines()).toBe(1);
    expect(gpu.passes).toHaveLength(0);
    gpu.resolve({ pipeline: 1 });
    await settle();
    expect(view.draw(camera, whole, "lightsTrace")).toBe(true);
    expect(gpu.pipelines()).toBe(1);
    expect(gpu.passes[0]!.map((c) => c[0])).toEqual(["setPipeline", "setBindGroup", "setViewport", "draw", "end"]);
    expect(gpu.passes[0]![3]).toEqual(["draw", 3]);
  });

  it("writes the rectangle in canvas pixels from the top and the image's size, and draws in the rectangle", async () => {
    const gpu = fakeGpu();
    const view = new ManyLightsDebugView(gpu.engine, sourceOf({ image: "image" }));
    view.draw(camera, whole, "lightsComplexity");
    gpu.resolve({});
    await settle();
    expect(view.draw(camera, { x: 0.5, y: 0.25, width: 0.5, height: 0.75 }, "lightsComplexity")).toBe(true);
    expect(Array.from(gpu.writes.at(-1)!.subarray(0, 6))).toEqual([400, 0, 400, 450, 640, 360]);
    expect(gpu.passes.at(-1)![2]).toEqual(["setViewport", 400, 0, 400, 450, 0, 1]);
  });

  it("makes the bind group again only when the image changed", async () => {
    const gpu = fakeGpu();
    const state = { image: "image" as unknown };
    const view = new ManyLightsDebugView(gpu.engine, sourceOf(state));
    view.draw(camera, whole, "lightsNoisy");
    gpu.resolve({});
    await settle();
    view.draw(camera, whole, "lightsNoisy");
    view.draw(camera, whole, "lightsRatio");
    expect(gpu.groups).toHaveLength(1);
    expect(gpu.groups[0].entries[1].resource).toBe("image");
    state.image = "new image";
    view.draw(camera, whole, "lightsNoisy");
    expect(gpu.groups).toHaveLength(2);
  });

  it("draws nothing for reference mode, a view that isn't a light one, a camera without an image, or once disposed", async () => {
    const gpu = fakeGpu();
    const state = { image: "image" as unknown };
    const view = new ManyLightsDebugView(gpu.engine, sourceOf(state));
    view.draw(camera, whole, "lightsPicked");
    gpu.resolve({});
    await settle();
    expect(view.draw(camera, whole, "lightsReference")).toBe(false);
    expect(view.draw(camera, whole, "vsmLevel")).toBe(false);
    state.image = null;
    expect(view.draw(camera, whole, "lightsPicked")).toBe(false);
    state.image = "image";
    view.dispose();
    expect(gpu.buffer.destroyed).toBe(true);
    expect(view.draw(camera, whole, "lightsPicked")).toBe(false);
    expect(gpu.passes).toHaveLength(0);
  });

  it("compiles one shader that reads the image with its rows flipped", () => {
    const gpu = fakeGpu();
    new ManyLightsDebugView(gpu.engine, sourceOf({ image: "image" })).draw(camera, whole, "lightsHistory");
    expect(gpu.shaders).toHaveLength(1);
    const wgsl = gpu.shaders[0]!;
    expect(wgsl).toMatch(/fn vertexMain/);
    expect(wgsl).toMatch(/fn fragmentMain/);
    expect(wgsl).toContain("(1.0 - uv.y) * params.size.y");
  });

  it("says why the views can't run on WebGL2, and makes no view there", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    new FreeCamera("c", new Vector3(0, 0, -5), scene);
    expect(manyLightsViewsUnsupported(engine)).toBe("The many-lights pass runs on WebGPU only.");
    expect(ManyLightsDebugView.of(scene)).toBeNull();
    scene.dispose();
    engine.dispose();
  });

  describe("on WebGPU, by the tier", () => {
    /** An engine as `manyLightsViewsUnsupported` reads it: WebGPU with compute shaders and a device. */
    const webgpu = { isWebGPU: true, getCaps: () => ({ supportComputeShaders: true }), _device: {} } as never;
    afterEach(() => {
      Graphics.manyLights = true;
      Graphics._configure(defaultGraphics());
    });

    it("can be shown on a tier that samples its local lights with TAA (High, Ultra)", () => {
      Graphics._configure(defaultGraphics());
      for (const tier of ["High", "Ultra"]) {
        Graphics._apply(tier);
        expect(manyLightsViewsUnsupported(webgpu)).toBeNull();
      }
    });

    it("says why not where the tier keeps the clustered lights, or the switch is off", () => {
      Graphics._configure(defaultGraphics());
      for (const tier of ["Low", "Medium"]) {
        Graphics._apply(tier);
        expect(manyLightsViewsUnsupported(webgpu)).toBe("This graphics tier doesn't sample its local lights (many lights is off).");
      }
      Graphics._apply("High");
      Graphics.manyLights = false;
      expect(manyLightsViewsUnsupported(webgpu)).toBe("This graphics tier doesn't sample its local lights (many lights is off).");
    });

    it("says why not where the tier samples its lights but doesn't anti-alias with TAA", () => {
      const graphics = defaultGraphics();
      Graphics._configure({ ...graphics, tiers: graphics.tiers.map((t) => (t.name === "High" ? { ...t, antialias: "smaa" as const } : t)) });
      Graphics._apply("High");
      expect(manyLightsViewsUnsupported(webgpu)).toBe("The many-lights pass needs TAA anti-aliasing on this graphics tier.");
    });
  });
});
