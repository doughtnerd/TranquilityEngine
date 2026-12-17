// ADR 0784: a steady frame of the world's global illumination (`encodeFrame`: the materials, lights, probe schedule,
// params, light grid and passes) allocates nothing in `render/gi/`, while the eye walks back and forth so the probe
// clipmaps scroll and the light grid moves. Sampled by V8's heap profiler (`allocationsIn`), which sees GI's own
// functions, not the test runner's heap. Its own file: V8's feedback from the other GI tests changes what inlines here.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { DistanceField } from "../distanceField/index";
import { FIELD_CLIPMAPS } from "../distanceField/layout";
import { createGlobalIllumination, type GiDevice } from "./create";
import { giRules } from "./giRules";
import type { GiFrame } from "./index";
import { GiLightTable, GI_LIGHT_KIND } from "./lights";
import { GiMaterialTable } from "./materials";

const buffer = (label: string) => ({ label, destroy() {} }) as unknown as GpuBuffer;

describe("a steady frame of the world's global illumination (ADR 0784, zero allocation)", () => {
  it("allocates nothing in render/gi while the world's probes trace, relight and scroll with the eye", async () => {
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
    const rules = giRules("high", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" });
    const gi = createGlobalIllumination(device, { rules, field, volumeTexture: (k) => ({ gpu: { createView: () => ({ volume: k }) }, handle: `volume${k}` }) })!;
    const materials = new GiMaterialTable(4);
    const lights = new GiLightTable();
    gi.setMaterials(materials);
    gi.setLights(lights);
    lights.begin();
    lights.add(GI_LIGHT_KIND.POINT, 0, 2, 0, 0, -1, 0, 5, 5, 5, 8, 0, 0, true);
    lights.end();
    const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
    const quiet: GpuEncoder = { beginComputePass: () => pass, copyBufferToBuffer() {}, copyBufferToTexture() {}, clearBuffer() {}, finish: () => null };
    const kept: GiFrame = { eye: [0, 1, 0], cut: false, sunDirection: [0, 1, 0], sunIrradiance: [3, 3, 3], sunConeTan: 0.01, preExposure: 1, sky: null };
    merge.latest++;
    merge.clipmapBricks[0] = 10;
    merge.frame = merge.latest;
    gi.encodeFrame(quiet, { ...kept, cut: true });
    let n = 0;
    const frame = (): void => {
      (kept.eye as number[])[0] = (n++ % 64) * 0.5;
      merge.latest++;
      merge.clipmapBricks[0] = 0;
      gi.encodeFrame(quiet, kept);
    };
    for (let i = 0; i < 20000; i++) frame();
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
