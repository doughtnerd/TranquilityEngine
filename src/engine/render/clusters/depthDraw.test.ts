import { describe, expect, it, vi } from "vitest";
import { ClusterDepthDraw, type ClusterDepthDevice, type ClusterDepthPass, type ClusterDepthTarget } from "./depthDraw";
import type { ClusterDrawBuffers } from "./index";
import type { GpuBuffer } from "../gpuKernels/webgpu";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface FakeBuffer extends GpuBuffer {
  label?: string;
  size: number;
  destroyed: boolean;
}

function fakeDevice(fail = false) {
  const modules: { label?: string; code: string }[] = [];
  const pipelines: any[] = [];
  const groups: any[] = [];
  const buffers: FakeBuffer[] = [];
  const writes: { buffer: GpuBuffer; offset: number; floats: number[] }[] = [];
  const device: ClusterDepthDevice = {
    createBuffer: ({ size, label }) => {
      const b: FakeBuffer = { label, size, destroyed: false, destroy: () => void (b.destroyed = true) };
      buffers.push(b);
      return b;
    },
    createShaderModule: (d) => (modules.push(d), { code: d.code }),
    createComputePipeline: () => ({}),
    createBindGroup: (d: any) => (groups.push(d), { group: d.label, entries: d.entries }),
    createCommandEncoder: () => ({}),
    createBindGroupLayout: (d: any) => ({ layout: d.label }),
    createPipelineLayout: (d: any) => ({ layout: d.label }),
    createRenderPipelineAsync: async (d: any) => {
      if (fail) throw new Error("bad shader\nmore");
      pipelines.push(d);
      return { pipeline: d.label };
    },
    queue: {
      writeBuffer: (buffer, offset, data, from = 0, size?: number) => {
        const bytes = data instanceof ArrayBuffer || data instanceof SharedArrayBuffer ? data : data.buffer;
        writes.push({ buffer, offset, floats: [...new Float32Array(bytes, from, (size ?? bytes.byteLength - from) / 4)] });
      },
      submit: () => {},
    },
  };
  return { device, modules, pipelines, groups, buffers, writes };
}

function fakePass() {
  const calls: unknown[][] = [];
  const pass: ClusterDepthPass = {
    setPipeline: (p) => void calls.push(["pipeline", p]),
    setBindGroup: (i, g, o) => void calls.push(["group", i, g, o ? [...o] : undefined]),
    drawIndirect: (b, o) => void calls.push(["draw", b, o]),
  };
  return { pass, calls };
}

const buf = (label: string): GpuBuffer => ({ label, destroy: () => {} }) as GpuBuffer;
function sceneBuffers(version = 1): ClusterDrawBuffers & { version: number } {
  return { pool: buf("pool"), clusters: buf("clusters"), instances: buf("instances"), visible: buf("visible"), args: buf("args"), version };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const PCF: ClusterDepthTarget = { format: "depth32float", depthClamp: true, reverseDepth: false };
const PLAIN: ClusterDepthTarget = { format: "depth24plus", depthClamp: false, reverseDepth: false };
const REVERSED: ClusterDepthTarget = { format: "depth32float", depthClamp: true, reverseDepth: true };
/** A point light's cube face (Poisson: a float colour target holding the distance metric). */
const DISTANCE: ClusterDepthTarget = { format: "depth24plus", depthClamp: false, reverseDepth: false, distance: "r32float" };

async function prepared(target: ClusterDepthTarget, fail = false) {
  const gpu = fakeDevice(fail);
  const draw = new ClusterDepthDraw(gpu.device, 4);
  draw.prepare(target);
  await settle();
  return { gpu, draw };
}

const codeOf = (gpu: ReturnType<typeof fakeDevice>, cutout: boolean) => gpu.modules.find((m) => m.label === (cutout ? "cluster depth cutout" : "cluster depth"))!.code;

describe("ClusterDepthDraw", () => {
  it("makes an opaque and a cutout pipeline per target, once, with no colour targets and every face drawn", async () => {
    const { gpu, draw } = await prepared(PCF);
    expect(draw.ready(PCF)).toBe(true);
    expect(draw.ready(PLAIN)).toBe(false);
    draw.prepare(PCF);
    await settle();
    expect(gpu.pipelines).toHaveLength(2);
    for (const p of gpu.pipelines) {
      expect(p.primitive).toEqual({ topology: "triangle-list", cullMode: "none" });
      expect(p.depthStencil).toEqual({ format: "depth32float", depthWriteEnabled: true, depthCompare: "less-equal" });
      expect(p.fragment.targets).toEqual([]);
    }
  });

  it("isn't ready until its pipelines are made, nor ever after they fail", async () => {
    const gpu = fakeDevice();
    const draw = new ClusterDepthDraw(gpu.device, 1);
    draw.prepare(PCF);
    expect(draw.ready(PCF)).toBe(false);
    const { pass, calls } = fakePass();
    expect(draw.draw(pass, PCF, 0, sceneBuffers(), 0)).toBe(false);
    expect(calls).toEqual([]);
    await settle();
    expect(draw.ready(PCF)).toBe(true);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = await prepared(PCF, true);
    expect(failed.draw.ready(PCF)).toBe(false);
    expect(failed.draw.draw(pass, PCF, 0, sceneBuffers(), 0)).toBe(false);
    expect(warn.mock.calls[0]![0]).toMatch(/cast their classic levels:\nbad shader\nbad shader$/);
    warn.mockRestore();
  });

  it("writes the depth as Babylon's shadow map does, for each target", async () => {
    // Clamped (a cascaded PCF map): the vertex keeps z for the fragment, which writes it with the depth values and bias.
    const clamped = codeOf((await prepared(PCF)).gpu, false);
    expect(clamped).toContain("position.z = position.z + clusterDepthView.bias.x * position.w * 0.5;");
    expect(clamped).toContain("output.zSM = position.z;\n  position.z = 0.0;");
    expect(clamped).toContain("-> @builtin(frag_depth) f32");
    expect(clamped).toContain("let d = clamp((input.zSM + clusterDepthView.bias.z) / clusterDepthView.bias.w + clusterDepthView.bias.x, 0.0, 1.0);\n  return d;");
    expect(clamped).toContain("worldPos.xyz - normal * (clusterDepthView.bias.y * sinNL)");

    // Not clamped: the rasterised z is the depth; the opaque pipeline has no fragment stage.
    const { gpu: plainGpu } = await prepared(PLAIN);
    const plain = codeOf(plainGpu, false);
    expect(plain).not.toContain("position.z = 0.0;");
    expect(plain).not.toContain("fragmentMain");
    expect(plainGpu.pipelines.find((p) => p.label === "cluster depth").fragment).toBeUndefined();
    expect(codeOf(plainGpu, true)).not.toContain("frag_depth");

    // Reversed: the bias goes the other way, the fragment writes one minus the depth, and nearer is greater.
    const { gpu: reversedGpu } = await prepared(REVERSED);
    const reversed = codeOf(reversedGpu, false);
    expect(reversed).toContain("position.z = position.z - clusterDepthView.bias.x * position.w * 0.5;");
    expect(reversed).toContain("clamp((-input.zSM + clusterDepthView.bias.z)");
    expect(reversed).toContain("return clamp(1.0 - d, 0.0, 1.0);");
    expect(reversedGpu.pipelines[0].depthStencil.depthCompare).toBe("greater-equal");
  });

  it("leans the normal bias toward a light's position for spot and point lights, as Babylon does without a direction in its light data", async () => {
    const { gpu, draw } = await prepared(PLAIN);
    const code = codeOf(gpu, false);
    expect(code).toContain("let toLight = normalize(select(-light.xyz, light.xyz - worldPos.xyz, light.w > 0.5));");
    draw.setSlot(0, { viewProjection: new Float32Array(16), lightDirection: [1, 5, 2], lightPosition: true, bias: 0, normalBias: 0, depthValues: [0, 1] });
    expect(gpu.writes.at(-1)!.floats.slice(16, 20)).toEqual([1, 5, 2, 1]);
    draw.setSlot(0, { viewProjection: new Float32Array(16), lightDirection: [0, -1, 0], bias: 0, normalBias: 0, depthValues: [0, 1] });
    expect(gpu.writes.at(-1)!.floats.slice(16, 20)).toEqual([0, -1, 0, 0]);
  });

  it("writes a point light's distance metric into a float colour target beside the depth, with no depth bias (Babylon's SM_USEDISTANCE)", async () => {
    const { gpu, draw } = await prepared(DISTANCE);
    expect(draw.ready(DISTANCE)).toBe(true);
    expect(draw.ready(PLAIN)).toBe(false);
    for (const p of gpu.pipelines) {
      expect(p.fragment.targets).toEqual([{ format: "r32float" }]);
      expect(p.depthStencil).toEqual({ format: "depth24plus", depthWriteEnabled: true, depthCompare: "less-equal" });
    }
    for (const cutout of [false, true]) {
      const code = codeOf(gpu, cutout);
      expect(code).toContain("output.worldSM = worldPos.xyz;");
      expect(code).not.toContain("clusterDepthView.bias.x * position.w");
      expect(code).not.toContain("frag_depth");
      expect(code).toContain("-> @location(0) vec4f");
      expect(code).toContain("let d = (length(input.worldSM - clusterDepthView.lightDirection.xyz) + clusterDepthView.bias.z) / clusterDepthView.bias.w + clusterDepthView.bias.x;\n  return vec4f(d, 1.0, 1.0, 1.0);");
    }
    expect(codeOf(gpu, true)).toContain("discard");
  });

  it("blends a kept cube face's movers by the minimum: a pipeline set of its own (ADR 0711 §2)", async () => {
    const MIN: ClusterDepthTarget = { ...DISTANCE, minBlend: true };
    const { gpu, draw } = await prepared(MIN);
    expect(draw.ready(MIN)).toBe(true);
    expect(draw.ready(DISTANCE)).toBe(false);
    expect(gpu.pipelines).toHaveLength(2);
    const min = { operation: "min", srcFactor: "one", dstFactor: "one" };
    for (const p of gpu.pipelines) expect(p.fragment.targets).toEqual([{ format: "r32float", blend: { color: min, alpha: min } }]);
    draw.prepare(DISTANCE);
    await settle();
    expect(draw.ready(DISTANCE)).toBe(true);
    expect(gpu.pipelines.slice(2).map((p) => p.fragment.targets)).toEqual([[{ format: "r32float" }], [{ format: "r32float" }]]);
    // A depth-only target has no colour to blend: the same pipelines with the flag or without.
    const plain = await prepared({ ...PLAIN, minBlend: true });
    expect(plain.draw.ready(PLAIN)).toBe(true);
  });

  it("runs the alpha clip in the cutout pipeline only", async () => {
    const { gpu } = await prepared(PLAIN);
    const cutout = codeOf(gpu, true);
    expect(cutout).toContain("if (textureSample(clusterAlphaTexture, clusterAlphaSampler, input.uv).a < clusterDepthCutout.cutoff.x) {\n    discard;\n  }");
    expect(cutout).toContain("output.uv = (clusterDepthCutout.uvMatrix * vec4f(clusterPulled.uv, 1.0, 0.0)).xy;");
    expect(codeOf(gpu, false)).not.toContain("discard");
    expect(codeOf(gpu, false)).not.toContain("clusterAlphaTexture");
  });

  it("draws a bin indirectly, with its slot's offset, and remakes the buffers' group only when they change", async () => {
    const { gpu, draw } = await prepared(PCF);
    const { pass, calls } = fakePass();
    const buffers = sceneBuffers(3);
    const groupsBefore = gpu.groups.length;
    expect(draw.draw(pass, PCF, 2, buffers, 48)).toBe(true);
    expect(draw.draw(pass, PCF, 1, buffers, 64)).toBe(true);
    expect(gpu.groups.length).toBe(groupsBefore + 1);
    const made = gpu.groups.at(-1);
    expect(made.entries.map((e: any) => [e.binding, e.resource.buffer.label])).toEqual([[0, "pool"], [1, "clusters"], [2, "instances"], [3, "visible"]]);
    expect(calls[0]).toEqual(["pipeline", { pipeline: "cluster depth" }]);
    expect(calls[2]).toEqual(["group", 1, expect.anything(), [512]]);
    expect(calls[3]).toEqual(["draw", buffers.args, 48]);
    expect(calls[6]).toEqual(["group", 1, expect.anything(), [256]]);
    expect(calls[7]).toEqual(["draw", buffers.args, 64]);

    buffers.version = 4;
    draw.draw(pass, PCF, 0, buffers, 0);
    expect(gpu.groups.length).toBe(groupsBefore + 2);
  });

  it("writes a slot's values at its offset: the matrix, the light, bias, normal bias, depth values", async () => {
    const { gpu, draw } = await prepared(PCF);
    const viewProjection = Array.from({ length: 16 }, (_, i) => i + 1);
    draw.setSlot(3, { viewProjection, lightDirection: [0.5, -1, 0.25], bias: 0.01, normalBias: 0.02, depthValues: [-10, 90] });
    const w = gpu.writes.at(-1)!;
    expect(w.offset).toBe(768);
    expect(w.buffer).toBe(gpu.buffers.find((b) => b.label === "cluster depth views"));
    expect(w.floats).toEqual([...viewProjection, 0.5, -1, 0.25, 0, Math.fround(0.01), Math.fround(0.02), -10, 90]);
  });

  it("binds a cutout material's group, made once, and writes its values only when they change", async () => {
    const { gpu, draw } = await prepared(PCF);
    const { pass, calls } = fakePass();
    const buffers = sceneBuffers();
    const material = {};
    const uvMatrix = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0.5, 0, 0, 1];
    const cutout = { view: "alpha view", sampler: "alpha sampler", uvMatrix, cutoff: 0.4 };
    draw.draw(pass, PCF, 0, buffers, 0, material, cutout);
    expect(calls[0]).toEqual(["pipeline", { pipeline: "cluster depth cutout" }]);
    const group = calls[3]!;
    expect(group[0]).toBe("group");
    expect(group[1]).toBe(2);
    expect((group[2] as any).entries.map((e: any) => e.resource)).toEqual(["alpha view", "alpha sampler", { buffer: expect.anything() }]);
    expect(gpu.writes.at(-1)!.floats.slice(0, 17)).toEqual([...uvMatrix, Math.fround(0.4)]);

    const writes = gpu.writes.length, groups = gpu.groups.length;
    draw.draw(pass, PCF, 0, buffers, 0, material, cutout);
    expect([gpu.writes.length, gpu.groups.length]).toEqual([writes, groups]);
    draw.draw(pass, PCF, 0, buffers, 0, material, { ...cutout, cutoff: 0.6 });
    expect(gpu.writes.length).toBe(writes + 1);
    expect(gpu.groups.length).toBe(groups);
    draw.draw(pass, PCF, 0, buffers, 0, material, { ...cutout, view: "another view" });
    expect(gpu.groups.length).toBe(groups + 1);

    const cutoutBuffer = gpu.buffers.find((b) => b.label === "cluster depth cutout")!;
    draw.forget(material);
    expect(cutoutBuffer.destroyed).toBe(true);
  });

  it("allocates nothing per draw once its groups are made", async () => {
    const { draw } = await prepared(PCF);
    const pass: ClusterDepthPass = { setPipeline: () => {}, setBindGroup: () => {}, drawIndirect: () => {} };
    const buffers = sceneBuffers();
    const material = {};
    const cutout = { view: 1, sampler: 2, uvMatrix: new Float32Array(16), cutoff: 0.5 };
    const state = { viewProjection: new Float32Array(16), lightDirection: new Float32Array(3), bias: 0, normalBias: 0, depthValues: new Float32Array(2) };
    draw.draw(pass, PCF, 0, buffers, 0, material, cutout);
    const sets = vi.spyOn(Map.prototype, "set");
    const arrays = vi.spyOn(Array.prototype, "map");
    for (let i = 0; i < 100; i++) {
      draw.setSlot(i & 3, state);
      draw.draw(pass, PCF, i & 3, buffers, 0);
      draw.draw(pass, PCF, i & 3, buffers, 0, material, cutout);
    }
    expect(sets).not.toHaveBeenCalled();
    expect(arrays).not.toHaveBeenCalled();
    sets.mockRestore();
    arrays.mockRestore();
  });

  it("destroys its buffers when disposed", async () => {
    const { gpu, draw } = await prepared(PCF);
    draw.draw(fakePass().pass, PCF, 0, sceneBuffers(), 0, {}, { view: 1, sampler: 2, uvMatrix: new Float32Array(16), cutoff: 0.5 });
    draw.dispose();
    expect(gpu.buffers.every((b) => b.destroyed)).toBe(true);
  });
});
