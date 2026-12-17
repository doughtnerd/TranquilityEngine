// ADR 0784 §4–§5 (wave 3) on a recording device (the kernels run only in a browser; their WGSL is naga-validated):
// what `createGlobalIllumination` makes, which passes a frame records and with which bindings, that a steady frame
// records only the relight share, the probes and the publish with nothing made, that only changed material rows
// upload, and that the probe volumes follow the eye.
import { describe, expect, it } from "vitest";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer } from "../gpuKernels/webgpu";
import type { DistanceField, DistanceFieldMerge } from "../distanceField/index";
import { FIELD_CLIPMAPS } from "../distanceField/layout";
import { createGlobalIllumination, type GiDevice } from "./create";
import { giRules } from "./giRules";
import type { GiFrame } from "./index";
import { GI_MATERIAL } from "./layout";
import { GiLightTable, GI_LIGHT_KIND } from "./lights";
import { GiMaterialTable } from "./materials";
import { GI_ENTRY, GI_ENTRY_BINDINGS } from "./worldKernels";

const buffer = (label: string) => ({ label, destroy() {} }) as unknown as GpuBuffer;

function fakeDevice() {
  const made = { calls: [] as string[], groups: [] as { label: string; entries: { binding: number; resource: unknown }[] }[], writes: [] as { label: string; offset: number }[], pipelines: [] as { entryPoint: string; layout: unknown }[] };
  const device: GiDevice = {
    createBuffer(d) {
      made.calls.push("createBuffer");
      return buffer(d.label!);
    },
    createTexture(d: { label: string }) {
      made.calls.push("createTexture");
      return { label: d.label, createView: (v: unknown) => ({ texture: d.label, view: v }) };
    },
    createSampler(d: unknown) {
      made.calls.push("createSampler");
      return d;
    },
    createShaderModule(d) {
      made.calls.push("createShaderModule");
      return { code: d.code };
    },
    createComputePipeline(d: { label: string; layout: unknown; compute: { entryPoint: string } }) {
      made.calls.push("createComputePipeline");
      made.pipelines.push({ entryPoint: d.compute.entryPoint, layout: d.layout });
      return { label: d.label, getBindGroupLayout: (g: number) => `${d.compute.entryPoint}:${g}` };
    },
    createBindGroup(d: { label: string; entries: { binding: number; resource: unknown }[] }) {
      made.calls.push("createBindGroup");
      made.groups.push(d);
      return d.label;
    },
    createCommandEncoder() {
      throw new Error("GI records into the caller's encoder");
    },
    queue: {
      writeBuffer(b, offset) {
        made.writes.push({ label: (b as unknown as { label: string }).label, offset });
      },
      submit() {},
    },
  };
  return { device, made };
}

function fakeField() {
  const merge: { -readonly [K in keyof DistanceFieldMerge]: DistanceFieldMerge[K] } = {
    frame: -1,
    latest: 0,
    bricks: buffer("distanceField.bricks"),
    clipmapFirst: new Uint32Array(FIELD_CLIPMAPS),
    clipmapBricks: new Uint32Array(FIELD_CLIPMAPS),
    pairs: buffer("distanceField.pairs"),
    origins: new Int32Array(FIELD_CLIPMAPS * 3).fill(-96),
    voxels: new Float32Array(FIELD_CLIPMAPS),
    instances: buffer("distanceField.instances"),
    entries: buffer("distanceField.entries"),
    heightmaps: buffer("distanceField.heightmaps"),
    heights: buffer("distanceField.heights"),
    atlasPages: Array.from({ length: 8 }, (_, p) => `page${p}`),
    sampler: "atlasSampler",
    version: 0,
  };
  const field = {
    bindings: { clipmaps: ["c0", "c1", "c2", "c3"], sampler: "fieldSampler", uniforms: buffer("distanceField.uniforms"), counters: buffer("distanceField.counters"), version: 0 },
    merge,
  } as unknown as DistanceField;
  /** The field's frame: `bricks` merged in clipmap 0 (0: none). */
  const step = (bricks: number) => {
    merge.latest++;
    merge.clipmapBricks[0] = bricks;
    if (bricks > 0) merge.frame = merge.latest;
  };
  return { field, merge, step };
}

function encoder() {
  const log: string[] = [];
  const e: GpuEncoder = {
    beginComputePass() {
      return {
        setPipeline: (p: { label: string }) => log.push(p.label),
        setBindGroup: () => {},
        dispatchWorkgroups: (x: number) => log.push(`dispatch ${x}`),
        end: () => {},
      };
    },
    copyBufferToBuffer: () => {},
    copyBufferToTexture: () => {},
    clearBuffer: () => {},
    finish: () => ({}),
  };
  return { e, log };
}

const frame = (eye: number[], cut = false): GiFrame => ({ eye, cut, sunDirection: [0, 1, 0], sunIrradiance: [3, 3, 3], sunConeTan: 0.01, preExposure: 1, sky: null });
const rules = giRules("medium", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" });

function running() {
  const { device, made } = fakeDevice();
  const { field, merge, step } = fakeField();
  const volumes: number[][] = [];
  const gi = createGlobalIllumination(device, { rules, field, volumeTexture: (k, w, h, d) => (volumes.push([k, w, h, d]), { gpu: { createView: (v: unknown) => ({ volume: k, v }) }, handle: `volume${k}` }) })!;
  const materials = new GiMaterialTable(4);
  const lights = new GiLightTable();
  gi.setMaterials(materials);
  gi.setLights(lights);
  return { gi, made, merge, step, materials, lights, volumes };
}

describe("createGlobalIllumination (ADR 0784 §4–§5, wave 3)", () => {
  it("is null without world lighting, and makes one module with a pipeline per entry point, laid out automatically", () => {
    const { device } = fakeDevice();
    const off = giRules("off", "off", { webgpu: true, manyLights: false, indirectLighting: "auto" });
    expect(createGlobalIllumination(device, { rules: off, field: fakeField().field })).toBeNull();
    const { made, volumes } = running();
    expect(made.calls.filter((c) => c === "createShaderModule")).toHaveLength(1);
    expect(made.pipelines.map((p) => [p.entryPoint, p.layout])).toEqual(GI_ENTRY.map((e) => [e, "auto"]));
    // A probe-volume texture a clipmap: 3 × 32 × 16 × 32 (0687's packed layout).
    expect(volumes).toEqual([0, 1, 2, 3].map((k) => [k, 96, 16, 32]));
  });

  it("records the light grid, the merged bricks' surfaces, the relight share, the probes and the publish, each with its own bindings", () => {
    const { gi, made, step, lights } = running();
    lights.begin();
    lights.add(GI_LIGHT_KIND.POINT, 0, 2, 0, 0, -1, 0, 5, 5, 5, 8, 0, 0, true);
    lights.end();
    step(10);
    const { e, log } = encoder();
    gi.encodeFrame(e, frame([0, 1, 0], true));
    expect(log).toEqual(["gi.lightGrid", "dispatch 256", "gi.voxelSurface", "dispatch 10", "gi.voxelLight", expect.stringMatching(/^dispatch \d+$/), "gi.probeTrace", "dispatch 2048", "gi.probePublish", "dispatch 1024"]);
    for (const entry of GI_ENTRY) {
      const group = made.groups.find((g) => g.label === `gi.${entry}`)!;
      expect(group.entries.map((x) => x.binding)).toEqual([...GI_ENTRY_BINDINGS[entry].group0]);
      expect(group.entries.every((x) => x.resource !== undefined && x.resource !== null)).toBe(true);
      expect(made.groups.some((g) => g.label === `gi.${entry}.field`)).toBe(GI_ENTRY_BINDINGS[entry].traces);
    }
  });

  it("makes nothing on a steady frame, and records no grid or surface pass when nothing changed", () => {
    const { gi, made, step } = running();
    step(10);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    const calls = made.calls.length;
    for (let f = 0; f < 5; f++) {
      step(0);
      const { e, log } = encoder();
      gi.encodeFrame(e, frame([0.01, 1, 0]));
      expect(log.filter((l) => l.startsWith("gi."))).toEqual(["gi.voxelLight", "gi.probeTrace", "gi.probePublish"]);
    }
    expect(made.calls.length).toBe(calls);
  });

  it("uploads only the material rows that changed", () => {
    const { gi, made, step, materials } = running();
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    made.writes.length = 0;
    materials.set(2, [1, 0, 0], 1, [0, 0, 0]);
    step(0);
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    expect(made.writes.filter((w) => w.label === "gi.materials")).toEqual([{ label: "gi.materials", offset: 2 * GI_MATERIAL.WORDS * 4 }]);
  });

  it("publishes the world-probe clipmaps as probe volumes around the eye, moved when they scroll", () => {
    const { gi, step } = running();
    step(1);
    gi.encodeFrame(encoder().e, frame([0, 1, 0], true));
    const source = gi.probeVolumes;
    expect(source.kind).toBe("dynamic");
    expect(source.volumes.map((v) => v.texture)).toEqual(["volume0", "volume1", "volume2", "volume3"]);
    const v0 = source.volumes[0]!;
    expect(Math.abs(v0.box.center[0]!)).toBeLessThan(v0.box.size[0]! / 8);
    const version = source.version;
    step(0);
    gi.encodeFrame(encoder().e, frame([0, 1, 0]));
    expect(source.version).toBe(version);
    step(0);
    gi.encodeFrame(encoder().e, frame([40, 1, 0]));
    expect(source.version).toBeGreaterThan(version);
    expect(v0.box.center[0]).toBeGreaterThan(30);
  });
});
