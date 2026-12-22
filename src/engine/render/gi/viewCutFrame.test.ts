// ADR 0784 §6, ADR 0821 gap 14: a view's frames (`encodeView`: the uniform block, the gather's passes, the outputs)
// allocate nothing in `render/gi/`, through cuts as well: the frames after one, which record the diffuse's bilateral
// (`bilateral.ts`), and the settled ones, which copy the temporal filter's output instead. Sampled by V8's heap profiler
// (`allocationsIn`). Its own file: V8's feedback from the other GI tests changes what inlines here.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { DistanceField } from "../distanceField/index";
import { FIELD_CLIPMAPS } from "../distanceField/layout";
import { GI_BILATERAL_FRAMES } from "./bilateral";
import { createGlobalIllumination, type GiDevice } from "./create";
import { giRules } from "./giRules";
import type { GiFrame, GiView, GiViewTexture } from "./index";
import { GiLightTable } from "./lights";
import { GiMaterialTable } from "./materials";

const buffer = (label: string) => ({ label, destroy() {} }) as unknown as GpuBuffer;

describe("a view's frames of global illumination, cuts included (ADR 0784, ADR 0821 gap 14, zero allocation)", () => {
  it("allocates nothing in render/gi on the frames after a cut or on the settled ones", async () => {
    const device: GiDevice = {
      createBuffer: (d) => buffer(d.label!),
      createTexture: (d: { label: string }) => ({ label: d.label, createView: () => ({}) }),
      createSampler: (d: unknown) => d,
      createShaderModule: (d) => ({ code: d.code }),
      createComputePipeline: (d: { label: string; compute: { entryPoint: string } }) => ({ label: d.label, getBindGroupLayout: (g: number) => `${d.compute.entryPoint}:${g}` }),
      createBindGroup: (d: { label: string }) => d.label,
      createCommandEncoder() {
        throw new Error("GI records into the caller's encoder");
      },
      queue: { writeBuffer() {}, submit() {} },
    };
    const merge = {
      frame: -1,
      latest: 0,
      bricks: buffer("bricks"),
      clipmapFirst: new Uint32Array(FIELD_CLIPMAPS),
      clipmapBricks: new Uint32Array(FIELD_CLIPMAPS),
      pairs: buffer("pairs"),
      origins: new Int32Array(FIELD_CLIPMAPS * 3).fill(-96),
      voxels: new Float32Array(FIELD_CLIPMAPS),
      instances: buffer("instances"),
      entries: buffer("entries"),
      heightmaps: buffer("heightmaps"),
      heights: buffer("heights"),
      atlasPages: Array.from({ length: 8 }, (_, p) => `page${p}`),
      sampler: "atlasSampler",
      version: 0,
    };
    const field = { bindings: { clipmaps: ["c0", "c1", "c2", "c3"], sampler: "s", uniforms: buffer("u"), counters: buffer("c"), version: 0 }, merge } as unknown as DistanceField;
    const rules = giRules("high", "high", { webgpu: true, manyLights: false, indirectLighting: "auto" });
    // Textures the outputs are copied into, as the renderer's are.
    const viewTexture = (_w: number, _h: number, label: string): GiViewTexture => ({ view: `${label}.view`, handle: `${label}.handle`, gpu: { label }, destroy() {} });
    const gi = createGlobalIllumination(device, { rules, field, viewTexture, volumeTexture: (k) => ({ gpu: { createView: () => ({ volume: k }) }, handle: `volume${k}` }) })!;
    gi.setMaterials(new GiMaterialTable(4));
    gi.setLights(new GiLightTable());
    const recorded = { filters: 0, copies: 0 };
    const pass = {
      setPipeline(p: { label: string }) {
        if (p.label === "gi.diffuseBilateral") recorded.filters++;
      },
      setBindGroup() {},
      dispatchWorkgroups() {},
      end() {},
    };
    const quiet: GpuEncoder = {
      beginComputePass: () => pass,
      copyBufferToBuffer() {},
      copyBufferToTexture() {},
      copyTextureToTexture() {
        recorded.copies++;
      },
      clearBuffer() {},
      finish: () => null,
    };
    const kept: GiFrame = { eye: [0, 1, 0], cut: false, sunDirection: [0, 1, 0], sunIrradiance: [3, 3, 3], sunConeTan: 0.01, preExposure: 1, sky: null };
    merge.latest++;
    merge.clipmapBricks[0] = 1;
    merge.frame = merge.latest;
    gi.encodeFrame(quiet, { ...kept, cut: true });
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    // One view object, kept, as the task's: a cut every `period` frames, so each run has new and settled frames.
    const view: { -readonly [K in keyof GiView]: GiView[K] } = {
      id: 0,
      width: 320,
      height: 180,
      clip: identity,
      previousClip: identity,
      eye: [0, 1, 0],
      depth: "depth",
      normals: "normals",
      velocity: "velocity",
      reflectivity: "reflectivity",
      sceneColorHistory: "colorHistory",
      sceneColorMips: 4,
      sceneColorExposure: 1,
      reset: false,
      view: identity,
      inverseView: identity,
      near: 0.1,
      far: 1000,
      projectX: 1,
      projectY: 0.5625,
      jitterX: 0,
      jitterY: 0,
      debug: null,
      reference: false,
    };
    const period = GI_BILATERAL_FRAMES * 2;
    let n = 0;
    const frame = (): void => {
      view.reset = n++ % period === 0;
      gi.encodeView(quiet, view);
    };
    for (let i = 0; i < 20000; i++) frame();
    // Both kinds of frame ran: of each period, the frames with the bilateral, and the others' copy of the diffuse (the
    // reflections' bilateral writes the specular, so only the diffuse is ever copied).
    expect(recorded.filters).toBe((20000 / period) * (GI_BILATERAL_FRAMES - 1));
    expect(recorded.copies).toBe(20000 - recorded.filters);
    const sampled = await allocationsIn(
      /render\/gi\/(?!.*\.test\.ts)/,
      () => {
        for (let i = 0; i < 2000; i++) frame();
      },
      { tries: 40 },
    );
    expect(sampled).toEqual([]);
  });
});
