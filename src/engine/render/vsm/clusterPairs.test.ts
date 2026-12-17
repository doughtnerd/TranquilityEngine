// ADR 0782 §4 "The cluster path" (wave 5, T25): cluster casters crossed with a view's pages, on a fake device. The kernels
// only run in a browser (their WGSL and the raster's cluster program are validated with naga; their decisions are KSL
// rules run as JavaScript in `rules.test.ts`); here: the culling state a view's cluster casters take, the three steps each
// view records (prep, the indirect pair dispatch, the draws' arguments) at its own parameter slot, the bins' places
// written only when they move, bind groups made again only when the cluster buffers are replaced, the raster drawing each
// pool's pairs after its bins, and nothing made or written on the device in a steady frame.
import { describe, expect, it } from "vitest";
import type { ClusterViewState } from "../clusters/index";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { clusterCasterView, VsmClusterPairs } from "./clusterPairs";
import { createVirtualShadows, type VsmCapacities } from "./index";
import { CLUSTER_PAIR_PARAMS, NONE } from "./layout";
import { VsmRaster, type VsmRenderEncoder } from "./raster";

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeDevice() {
  const made = { buffers: 0, groups: 0, writes: 0, bundles: 0 };
  const modules: { label: string; code: string }[] = [];
  const writes: { label: string; offset: number; words: number[] }[] = [];
  const bundles: string[][] = [];
  const device = {
    createBuffer: ({ size, label }: { size: number; label: string }) => (made.buffers++, { label, size, destroy: () => {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(size), unmap: () => {} }),
    createTexture: (d: any) => ({ ...d, destroy: () => {}, createView: () => ({ label: d.label }) }),
    createShaderModule: (d: { label: string; code: string }) => (modules.push(d), { label: d.label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createComputePipeline: (d: any) => d,
    createRenderPipeline: (d: any) => d,
    createBindGroup: (d: any) => (made.groups++, d),
    createRenderBundleEncoder: () => {
      made.bundles++;
      const log: string[] = [];
      let pipeline = "";
      return {
        setPipeline: (p: { label: string }) => void (pipeline = p.label),
        setBindGroup: (i: number, g: { label: string }, offsets?: number[]) => void log.push(`group ${i} ${g.label}${offsets ? ` @${offsets[0]}` : ""}`),
        setVertexBuffer: () => {},
        setIndexBuffer: () => {},
        drawIndirect: (b: { label: string }, offset: number) => void log.push(`${pipeline} drawIndirect ${b.label} +${offset}`),
        drawIndexedIndirect: (b: { label: string }, offset: number) => void log.push(`${pipeline} drawIndexedIndirect ${b.label} +${offset}`),
        finish: () => (bundles.push(log), log),
      };
    },
    createCommandEncoder: () => ({}),
    queue: {
      writeBuffer: (b: { label: string }, offset: number, data: ArrayBufferLike | ArrayBufferView, dataOffset = 0, size?: number) => {
        made.writes++;
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data as ArrayBuffer, dataOffset, size);
        writes.push({ label: b.label, offset, words: [...new Uint32Array(bytes.slice().buffer)] });
      },
      submit: () => {},
    },
    lost: new Promise<unknown>(() => {}),
  } as unknown as GpuDevice;
  return { device, made, modules, writes, bundles };
}

/** An encoder logging its compute passes' steps. */
function computeEncoder() {
  const log: string[] = [];
  const encoder = {
    beginComputePass: () => {
      let pipeline = "";
      return {
        setPipeline: (p: { label: string }) => void (pipeline = p.label),
        setBindGroup: (_i: number, g: { label: string }, offsets?: number[]) => void log.push(`${g.label} @${offsets?.[0]}`),
        dispatchWorkgroups: (x: number) => void log.push(`${pipeline} ${x}`),
        dispatchWorkgroupsIndirect: (b: { label: string }, offset: number) => void log.push(`${pipeline} indirect ${b.label} +${offset}`),
        end: () => void log.push("end"),
      };
    },
  } as unknown as GpuEncoder;
  return { encoder, log };
}

function renderEncoder() {
  const passes: { bundles: readonly unknown[] }[] = [];
  const encoder: VsmRenderEncoder = {
    beginRenderPass: () => {
      const pass = { bundles: [] as readonly unknown[] };
      passes.push(pass);
      return { executeBundles: (b) => void (pass.bundles = b), end: () => {} };
    },
  };
  return { encoder, passes };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const commands = (): GpuCommands => ({ record: (work) => work({} as GpuEncoder), write: () => {}, submitted: (done) => done() });
const CAPACITIES: VsmCapacities = { localLights: 0, casters: 16, dirty: 8, bins: 4, views: 2, tiles: 100 };
const buffer = (label: string) => ({ label }) as unknown as GpuBuffer;
const clusterBuffers = (version = 1) => ({ pool: buffer("cluster pool"), clusters: buffer("cluster records"), instances: buffer("cluster instances"), visible: buffer("cluster visible"), args: buffer("cluster args"), version });

function setup() {
  const fake = fakeDevice();
  const tier = VIRTUAL_SHADOW_TIERS.high;
  const shadows = createVirtualShadows(fake.device, commands(), { tier, capacities: CAPACITIES });
  const raster = new VsmRaster(fake.device, shadows, { tier, bins: CAPACITIES.bins, clipDistances: false });
  const pairs = new VsmClusterPairs(fake.device, shadows, raster, { capacity: 64, views: CAPACITIES.views });
  return { ...fake, shadows, raster, pairs };
}

describe("cluster casters' culling state (ADR 0782 §4, T25)", () => {
  const state = () => ({ planes: new Float32Array(4), clip: new Float32Array(16), eye: new Float32Array(3), orthographic: true, pixelScale: 0, pixelError: 0, near: 0, minSize: 0, layers: 0, pyramid: null }) as { -readonly [K in keyof ClusterViewState]: ClusterViewState[K] };

  it("measures a perspective view's error in texels of the level marking picks at each distance: footprint × 2^bias", () => {
    const s = state();
    clusterCasterView([1, 2, 3], 0.001, 0, 1, 1.5, 0.002, s);
    expect(s.orthographic).toBe(false);
    expect(s.pixelScale).toBeCloseTo(1 / 0.002, 9);
    expect(s.pixelError).toBe(1.5);
    expect(Array.from(s.eye)).toEqual([1, 2, 3]);
    expect(s.planes.length).toBe(0);
    expect(s.minSize).toBe(0.002);
    expect(s.pyramid).toBeNull();
    // A finer bias, finer clusters.
    clusterCasterView([1, 2, 3], 0.001, 0, -1, 1, 0, s);
    expect(s.pixelScale).toBeCloseTo(1 / 0.0005, 9);
  });

  it("measures an orthographic view's in its fixed texel", () => {
    const s = state();
    clusterCasterView([0, 0, 0], 0, 0.01, 0, 1, 0, s);
    expect(s.orthographic).toBe(true);
    expect(s.pixelScale).toBeCloseTo(100, 9);
  });
});

describe("VsmClusterPairs (ADR 0782 §4, T25)", () => {
  it("compiles its three kernels, each on the VSM and cluster records and the rules", () => {
    const { modules } = setup();
    const labels = modules.map((m) => m.label);
    expect(labels).toEqual(expect.arrayContaining(["vsm cluster prep", "vsm cluster pairs", "vsm cluster finish", "vsm clusters"]));
    const pairs = modules.find((m) => m.label === "vsm cluster pairs")!.code;
    expect(pairs).toContain("struct ClusterVisible");
    expect(pairs).toContain("struct VsmPair");
    expect(pairs).toContain("fn vsmClusterPairSlot(");
    expect(pairs).toContain("fn vsmBoxBounds(");
    // No more than WebGPU's guaranteed 8 storage buffers a stage.
    for (const m of modules.filter((x) => x.label.startsWith("vsm cluster"))) expect((m.code.match(/var<storage/g) ?? []).length).toBeLessThanOrEqual(8);
  });

  it("records nothing until the cluster buffers are attached", () => {
    const { pairs } = setup();
    const { encoder, log } = computeEncoder();
    pairs.encode(encoder, 0, { still: 0, moving: 16 });
    expect(log).toEqual([]);
  });

  it("records each view's prep, indirect pairs and draws' arguments at its own parameter slot", () => {
    const { pairs } = setup();
    pairs.attach(clusterBuffers());
    const { encoder, log } = computeEncoder();
    pairs.encode(encoder, 0, { still: 32, moving: 48 });
    pairs.encode(encoder, 1, { still: 64, moving: -1 });
    expect(log).toEqual([
      "vsm cluster prep @0",
      "vsm cluster prep 1",
      "vsm cluster pairs @0",
      "vsm cluster pairs indirect vsm cluster pair dispatch +0",
      "vsm cluster finish @0",
      "vsm cluster finish 1",
      "end",
      "vsm cluster prep @256",
      "vsm cluster prep 1",
      "vsm cluster pairs @256",
      "vsm cluster pairs indirect vsm cluster pair dispatch +0",
      "vsm cluster finish @256",
      "vsm cluster finish 1",
      "end",
    ]);
  });

  it("writes a view's bins' places (in words; NONE for a bin it hasn't) and the capacity, only when they change", () => {
    const { pairs, writes } = setup();
    pairs.attach(clusterBuffers());
    const { encoder } = computeEncoder();
    writes.length = 0;
    pairs.encode(encoder, 1, { still: 64, moving: -1 });
    const w = writes.filter((x) => x.label === "vsm cluster pair params");
    expect(w).toHaveLength(1);
    expect(w[0]!.offset).toBe(256);
    expect(w[0]!.words[CLUSTER_PAIR_PARAMS.STILL_ARGS]).toBe(16);
    expect(w[0]!.words[CLUSTER_PAIR_PARAMS.MOVING_ARGS]).toBe(NONE);
    expect(w[0]!.words[CLUSTER_PAIR_PARAMS.CAPACITY]).toBe(64);
    writes.length = 0;
    pairs.encode(encoder, 1, { still: 64, moving: -1 });
    expect(writes).toEqual([]);
    pairs.encode(encoder, 1, { still: 64, moving: 80 });
    expect(writes.map((x) => x.words[CLUSTER_PAIR_PARAMS.MOVING_ARGS])).toEqual([20]);
  });

  it("binds the cluster buffers once, and again only when they are replaced", () => {
    const { pairs, made } = setup();
    pairs.attach(clusterBuffers(1));
    const { encoder } = computeEncoder();
    const before = made.groups;
    pairs.encode(encoder, 0, { still: 0, moving: 16 });
    expect(made.groups - before).toBe(3);
    pairs.encode(encoder, 0, { still: 0, moving: 16 });
    expect(made.groups - before).toBe(3);
    pairs.attach(clusterBuffers(2));
    pairs.encode(encoder, 0, { still: 0, moving: 16 });
    expect(made.groups - before).toBe(6);
  });

  it("has the raster draw each pool's pairs after its bins, from each pool's half, and stop when detached", () => {
    const { pairs, raster, bundles } = setup();
    pairs.attach(clusterBuffers());
    const { encoder } = renderEncoder();
    raster.encode(encoder);
    const [stat, comp] = bundles.slice(-2);
    expect(stat!.slice(-4)).toEqual(["group 0 vsm cluster pairs", "group 1 vsm raster draw @1024", "group 2 vsm cluster vertices", "vsm clusters drawIndirect vsm cluster pair draws +0"]);
    expect(comp!.slice(-4)).toEqual(["group 0 vsm cluster pairs", "group 1 vsm raster draw @1280", "group 2 vsm cluster vertices", "vsm clusters drawIndirect vsm cluster pair draws +16"]);
    pairs.attach(null);
    raster.encode(encoder);
    expect(bundles.slice(-2).every((b) => !b.some((l) => l.includes("vsm clusters")))).toBe(true);
  });

  it("writes each pool's first pair into its draw slot: 0, then half the capacity", () => {
    const { pairs, writes } = setup();
    writes.length = 0;
    pairs.attach(clusterBuffers());
    const slots = writes.filter((w) => w.label === "vsm raster draws").map((w) => [w.offset, w.words[0]]);
    expect(slots).toEqual([
      [1024, 0],
      [1280, 32],
    ]);
  });

  it("records the bundles again when the cluster buffers are replaced, and makes and writes nothing in a steady frame", () => {
    const { pairs, raster, made } = setup();
    let buffers = clusterBuffers(1);
    pairs.attach(buffers);
    const render = renderEncoder();
    const compute = computeEncoder();
    const frame = () => {
      pairs.encode(compute.encoder, 0, { still: 0, moving: 16 });
      raster.encode(render.encoder);
    };
    frame();
    const before = { ...made };
    for (let i = 0; i < 3; i++) frame();
    expect(made).toEqual(before);
    buffers = { ...buffers, version: 2 };
    pairs.attach(buffers);
    frame();
    expect(made.bundles - before.bundles).toBe(2);
  });
});
