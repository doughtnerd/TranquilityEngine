// ADR 0781 §5, "The id pass": the cluster id pass, its resolve to colour and its one-pixel read, driven through
// `ClusterIdPass` with a fake device (as `depthDraw.test.ts`); the resolve's colours through their KSL's JavaScript twin.
import { describe, expect, it, vi } from "vitest";
import { CLUSTER_DEBUG_COLORS, CLUSTER_LEVEL_RAMP, ClusterIdPass, NO_CLUSTER_ID, type ClusterIdDevice, type ClusterIdEncoder, type ClusterIdRenderPass, type ClusterIdSource } from "./idPass";
import type { ClusterDrawBuffers } from "./index";
import { CLUSTER_PACKED, ID_TRIANGLE_BITS } from "./layout";
import type { GpuBuffer } from "../gpuKernels/webgpu";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface FakeBuffer extends GpuBuffer {
  label?: string;
  size: number;
  usage: number;
  destroyed: boolean;
}
interface FakeTexture {
  label: string;
  size: { width: number; height: number };
  format: string;
  usage: number;
  destroyed: boolean;
  createView(): unknown;
  destroy(): void;
}

function fakeDevice(options: { fail?: boolean; pixel?: number } = {}) {
  const modules: { label?: string; code: string }[] = [];
  const pipelines: any[] = [];
  const groups: any[] = [];
  const layouts: any[] = [];
  const buffers: FakeBuffer[] = [];
  const textures: FakeTexture[] = [];
  const writes: { buffer: GpuBuffer; offset: number; words: Uint32Array; floats: Float32Array }[] = [];
  const copies: any[] = [];
  const submits: unknown[][] = [];
  const device: ClusterIdDevice = {
    createBuffer: ({ size, label, usage }) => {
      const b: FakeBuffer = {
        label,
        size,
        usage,
        destroyed: false,
        destroy: () => void (b.destroyed = true),
        mapAsync: async () => {},
        getMappedRange: () => Uint32Array.of(options.pixel ?? NO_CLUSTER_ID).buffer,
        unmap: () => {},
      };
      buffers.push(b);
      return b;
    },
    createTexture: (d: any) => {
      const t: FakeTexture = { ...d, destroyed: false, createView: () => ({ view: d.label, of: t }), destroy: () => void (t.destroyed = true) };
      textures.push(t);
      return t;
    },
    createShaderModule: (d) => (modules.push(d), { code: d.code }),
    createComputePipeline: () => ({}),
    createBindGroup: (d: any) => (groups.push(d), { group: d.label, entries: d.entries }),
    createCommandEncoder: () => ({ copyTextureToBuffer: (...a: any[]) => void copies.push(a), finish: () => "commands" }),
    createBindGroupLayout: (d: any) => (layouts.push(d), { layout: d.label }),
    createPipelineLayout: (d: any) => ({ layout: d.label }),
    createRenderPipelineAsync: async (d: any) => {
      if (options.fail) throw new Error("bad shader\nmore");
      pipelines.push(d);
      return { pipeline: d.label };
    },
    queue: {
      writeBuffer: (buffer, offset, data, from = 0, size?: number) => {
        const bytes = data instanceof ArrayBuffer || data instanceof SharedArrayBuffer ? data : data.buffer;
        const copy = bytes.slice(from, from + (size ?? bytes.byteLength - from));
        writes.push({ buffer, offset, words: new Uint32Array(copy), floats: new Float32Array(copy) });
      },
      submit: (c) => void submits.push(c),
    },
  };
  return { device, modules, pipelines, groups, layouts, buffers, textures, writes, copies, submits };
}

function fakeEncoder() {
  const calls: unknown[][] = [];
  const passes: any[] = [];
  const encoder: ClusterIdEncoder = {
    beginRenderPass: (d: any) => {
      passes.push(structuredClone({ ...d, colorAttachments: d.colorAttachments.map((a: any) => ({ ...a, view: a.view?.view ?? a.view })), depthStencilAttachment: d.depthStencilAttachment && { ...d.depthStencilAttachment, view: d.depthStencilAttachment.view.view } }));
      calls.push(["begin", d.label]);
      const pass: ClusterIdRenderPass = {
        setPipeline: (p) => void calls.push(["pipeline", p]),
        setBindGroup: (i, g) => void calls.push(["group", i, g]),
        setViewport: (...a) => void calls.push(["viewport", ...a]),
        drawIndirect: (b, o) => void calls.push(["drawIndirect", b, o]),
        draw: (n) => void calls.push(["draw", n]),
        end: () => void calls.push(["end"]),
      };
      return pass;
    },
  };
  return { encoder, calls, passes };
}

const buf = (label: string): GpuBuffer => ({ label, destroy: () => {} }) as GpuBuffer;
function sceneBuffers(version = 1): ClusterDrawBuffers & { version: number } {
  return { pool: buf("pool"), clusters: buf("clusters"), instances: buf("instances"), visible: buf("visible"), args: buf("args"), version };
}
const CLIP = Array.from({ length: 16 }, (_, i) => i + 0.5);
function source(buffers = sceneBuffers(), offsets = [16, 48, 64]): ClusterIdSource & { buffers: ReturnType<typeof sceneBuffers> } {
  return { buffers, clip: CLIP, offsets, count: offsets.length };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
async function prepared(options: { fail?: boolean; pixel?: number } = {}, format?: string) {
  const gpu = fakeDevice(options);
  const ids = new ClusterIdPass(gpu.device);
  ids.prepare(format);
  await settle();
  return { gpu, ids };
}

describe("ClusterIdPass: on demand", () => {
  it("makes nothing on the device until asked, and holds no target until it encodes", async () => {
    const gpu = fakeDevice();
    const ids = new ClusterIdPass(gpu.device);
    expect([gpu.buffers.length, gpu.textures.length, gpu.layouts.length, gpu.modules.length]).toEqual([0, 0, 0, 0]);
    expect(ids.targetBytes).toBe(0);
    ids.prepare();
    expect(ids.ready()).toBe(false);
    const { encoder, calls } = fakeEncoder();
    expect(ids.encode(encoder, 64, 32, source())).toBe(false); // the pipeline isn't made yet
    expect(calls).toEqual([]);
    await settle();
    expect(ids.ready()).toBe(true);
    expect(gpu.textures).toEqual([]);
    expect(ids.targetBytes).toBe(0);
  });

  it("sizes its targets to the view, reuses them while the size holds, and drops them on release", async () => {
    const { gpu, ids } = await prepared();
    const { encoder } = fakeEncoder();
    const s = source();
    ids.encode(encoder, 64, 32, s);
    expect(gpu.textures.map((t) => [t.label, t.format, t.size.width, t.size.height])).toEqual([
      ["cluster ids", "r32uint", 64, 32],
      ["cluster id depth", "depth32float", 64, 32],
    ]);
    expect(gpu.textures[0]!.usage & 0x01).toBe(0x01); // COPY_SRC: a pixel can be read back
    expect(gpu.textures[0]!.usage & 0x04).toBe(0x04); // TEXTURE_BINDING: the resolve reads it
    expect(ids.targetBytes).toBe(64 * 32 * 8);
    for (let i = 0; i < 5; i++) ids.encode(encoder, 64, 32, s);
    expect(gpu.textures).toHaveLength(2);

    ids.encode(encoder, 100.7, 50.2, s); // the view was resized
    expect(gpu.textures.slice(0, 2).every((t) => t.destroyed)).toBe(true);
    expect(gpu.textures.slice(2).map((t) => [t.size.width, t.size.height, t.destroyed])).toEqual([
      [100, 50, false],
      [100, 50, false],
    ]);

    ids.release();
    expect(gpu.textures.every((t) => t.destroyed)).toBe(true);
    expect(ids.targetBytes).toBe(0);
    ids.encode(encoder, 100, 50, s);
    expect(gpu.textures).toHaveLength(6);
  });

  it("isn't ready after a compile error, and warns once a pipeline", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { ids } = await prepared({ fail: true }, "bgra8unorm");
    expect(ids.ready()).toBe(false);
    expect(ids.ready("bgra8unorm")).toBe(false);
    expect(ids.encode(fakeEncoder().encoder, 8, 8, source())).toBe(false);
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      "[myco] cluster debug views: the cluster ids pipeline didn't build:\nbad shader",
      "[myco] cluster debug views: the cluster id resolve pipeline didn't build:\nbad shader",
    ]);
    warn.mockRestore();
  });
});

describe("ClusterIdPass: the id pass", () => {
  it("draws every bin of the view indirectly into a cleared id target, with its own depth", async () => {
    const { gpu, ids } = await prepared();
    const { encoder, calls, passes } = fakeEncoder();
    const s = source();
    expect(ids.encode(encoder, 64, 32, s)).toBe(true);
    expect(passes[0].colorAttachments).toEqual([{ view: "cluster ids", clearValue: [NO_CLUSTER_ID, 0, 0, 0], loadOp: "clear", storeOp: "store" }]);
    expect(passes[0].depthStencilAttachment).toEqual({ view: "cluster id depth", depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" });
    expect(calls[1]).toEqual(["pipeline", { pipeline: "cluster ids" }]);
    expect(calls.filter((c) => c[0] === "drawIndirect")).toEqual([
      ["drawIndirect", s.buffers.args, 16],
      ["drawIndirect", s.buffers.args, 48],
      ["drawIndirect", s.buffers.args, 64],
    ]);
    expect(calls.at(-1)).toEqual(["end"]);
    // Group 0: the pull's buffers, as every cluster draw binds them; group 1: the clip, written before the pass.
    const group0 = calls.find((c) => c[0] === "group" && c[1] === 0)![2] as any;
    expect(group0.entries.map((e: any) => [e.binding, e.resource.buffer.label])).toEqual([[0, "pool"], [1, "clusters"], [2, "instances"], [3, "visible"]]);
    const clipWrite = gpu.writes.find((w) => (w.buffer as FakeBuffer).label === "cluster id clip")!;
    expect([...clipWrite.floats]).toEqual(CLIP);

    // Only the bins counted are drawn.
    const fewer = fakeEncoder();
    ids.encode(fewer.encoder, 64, 32, { ...s, count: 1 });
    expect(fewer.calls.filter((c) => c[0] === "drawIndirect")).toEqual([["drawIndirect", s.buffers.args, 16]]);
  });

  it("writes slot << 7 | triangle from pulled vertices, depth-tested, every face drawn", async () => {
    const { gpu } = await prepared();
    const p = gpu.pipelines.find((d) => d.label === "cluster ids");
    expect(p.fragment.targets).toEqual([{ format: "r32uint" }]);
    expect(p.depthStencil).toEqual({ format: "depth32float", depthWriteEnabled: true, depthCompare: "less" });
    expect(p.primitive).toEqual({ topology: "triangle-list", cullMode: "none" });
    expect(ID_TRIANGLE_BITS).toBe(7);
    const code = gpu.modules.find((m) => m.label === "cluster ids")!.code;
    expect(code).toContain("clusterPull(vertexIndex, instanceIndex);");
    expect(code).toContain("output.position = clusterIdClip * (clusterPulled.world * vec4f(clusterPulled.position, 1.0));");
    expect(code).toContain("output.id = (instanceIndex << CLUSTER_ID_TRIANGLE_BITS) | (vertexIndex / 3u);");
    expect(code).toContain("@location(0) @interpolate(flat) id: u32");
    expect(code).toContain("@fragment fn fragmentMain(input: ClusterIdVarying) -> @location(0) u32");
  });

  it("remakes its buffers' group only when the scene's buffers change", async () => {
    const { gpu, ids } = await prepared();
    const { encoder } = fakeEncoder();
    const s = source(sceneBuffers(3));
    ids.encode(encoder, 8, 8, s);
    const made = gpu.groups.length;
    ids.encode(encoder, 8, 8, s);
    expect(gpu.groups.length).toBe(made);
    s.buffers.version = 4;
    ids.encode(encoder, 8, 8, s);
    expect(gpu.groups.length).toBe(made + 1);
  });
});

describe("ClusterIdPass: the resolve", () => {
  const FORMAT = "bgra8unorm";
  const output = { view: "canvas view", format: FORMAT, x: 10, y: 20 };

  it("draws nothing before an id pass, or before its pipeline for the target's format is made", async () => {
    const { ids } = await prepared({}, FORMAT);
    const { encoder, calls } = fakeEncoder();
    expect(ids.resolve(encoder, output, "clusters", sceneBuffers())).toBe(false);
    ids.encode(encoder, 8, 8, source());
    calls.length = 0;
    expect(ids.resolve(encoder, { ...output, format: "rgba8unorm" }, "clusters", sceneBuffers())).toBe(false);
    expect(calls).toEqual([]);
    expect(ids.ready("rgba8unorm")).toBe(false);
  });

  it("covers the view's rectangle of the target, loading what is there and blending over it", async () => {
    const { gpu, ids } = await prepared({}, FORMAT);
    const { encoder, calls, passes } = fakeEncoder();
    const s = source();
    ids.encode(encoder, 64, 32, s);
    calls.length = 0;
    expect(ids.resolve(encoder, output, "clusters", s.buffers)).toBe(true);
    expect(passes[1].colorAttachments).toEqual([{ view: "canvas view", loadOp: "load", storeOp: "store" }]);
    expect(calls).toEqual([["begin", "cluster id resolve"], ["pipeline", { pipeline: "cluster id resolve" }], ["group", 0, expect.anything()], ["viewport", 10, 20, 64, 32, 0, 1], ["draw", 3], ["end"]]);
    const group = calls[2]![2] as any;
    expect(group.entries.map((e: any) => e.resource.buffer?.label ?? e.resource.view)).toEqual(["cluster ids", "visible", "clusters", "cluster id resolve"]);
    const p = gpu.pipelines.find((d) => d.label === "cluster id resolve");
    expect(p.fragment.targets[0].format).toBe(FORMAT);
    expect(p.fragment.targets[0].blend.color).toEqual({ srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" });
  });

  it("tells the shader where the rectangle starts and which view it shows", async () => {
    const { gpu, ids } = await prepared({}, FORMAT);
    const { encoder } = fakeEncoder();
    const s = source();
    ids.encode(encoder, 64, 32, s);
    const params = () => [...gpu.writes.filter((w) => (w.buffer as FakeBuffer).label === "cluster id resolve").at(-1)!.words];
    ids.resolve(encoder, output, "clusters", s.buffers);
    expect(params()).toEqual([10, 20, 0, 0]);
    ids.resolve(encoder, { ...output, x: 0.6, y: 3.2 }, "triangles", s.buffers);
    expect(params()).toEqual([0, 3, 1, 0]);
    ids.resolve(encoder, output, "levels", s.buffers);
    expect(params()).toEqual([10, 20, 2, 0]);
    const code = gpu.modules.find((m) => m.label === "cluster id resolve")!.code;
    expect(code).toContain("textureLoad(clusterIds, vec2u(at.xy) - clusterResolve.origin, 0).x");
    expect(code).toContain("let visible = clusterVisible[id >> CLUSTER_ID_TRIANGLE_BITS];");
    expect(code).toContain("clusterDebugColor(clusterResolve.mode, visible.instance, visible.cluster, triangle, clusterRecords[visible.cluster].packed)");
    expect(code).toContain(`if (id == ${NO_CLUSTER_ID}u) {\n    return vec4f(0.0, 0.0, 0.0, 0.65);`); // no cluster: the scene darkened
    expect(code).toContain(CLUSTER_DEBUG_COLORS.text("wgsl"));
  });

  it("remakes its group when the target or the scene's buffers change, not each frame", async () => {
    const { gpu, ids } = await prepared({}, FORMAT);
    const { encoder } = fakeEncoder();
    const s = source(sceneBuffers(1));
    ids.encode(encoder, 64, 32, s);
    ids.resolve(encoder, output, "clusters", s.buffers);
    const made = gpu.groups.length;
    ids.encode(encoder, 64, 32, s);
    ids.resolve(encoder, output, "levels", s.buffers);
    expect(gpu.groups.length).toBe(made);
    ids.encode(encoder, 65, 32, s); // a new target
    ids.resolve(encoder, output, "levels", s.buffers);
    expect(gpu.groups.length).toBe(made + 1);
    s.buffers.version = 2;
    ids.encode(encoder, 65, 32, s);
    ids.resolve(encoder, output, "levels", s.buffers);
    expect(gpu.groups.length).toBe(made + 3); // the id pass's buffers group and the resolve's
  });
});

describe("ClusterIdPass: the resolve's colours (KSL)", () => {
  const program = CLUSTER_DEBUG_COLORS.js();
  const color = program.fn("clusterDebugColor") as unknown as (mode: number, instance: number, cluster: number, triangle: number, bits: number) => number[];
  const hash = program.fn("clusterIdHash") as unknown as (x: number) => number;
  const CLUSTERS = 0, TRIANGLES = 1, LEVELS = 2;
  const level = (l: number) => (l << CLUSTER_PACKED.LEVEL_SHIFT) | 37 | (3 << CLUSTER_PACKED.SURFACE_SHIFT) | CLUSTER_PACKED.FINER_RESIDENT;
  const ramp = (c: number) => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];

  it("hashes as PCG does", () => {
    // Jarzynski and Olano 2020, `pcg`: state = x * 747796405 + 2891336453; word = ((state >> ((state >> 28) + 4)) ^ state) * 277803737.
    const pcg = (x: number) => {
      const s = (Math.imul(x, 747796405) + 2891336453) >>> 0;
      const w = Math.imul((s >>> ((s >>> 28) + 4)) ^ s, 277803737) >>> 0;
      return ((w >>> 22) ^ w) >>> 0;
    };
    for (const x of [0, 1, 2, 12345, 0xffffffff, 1 << 31]) expect(hash(x)).toBe(pcg(x));
  });

  it("gives each cluster its own colour, the same in every frame, and never black", () => {
    const a = color(CLUSTERS, 4, 100, 0, 0);
    expect(color(CLUSTERS, 4, 100, 77, level(3))).toEqual(a); // the triangle and the level don't change it
    expect(color(CLUSTERS, 4, 101, 0, 0)).not.toEqual(a);
    expect(color(CLUSTERS, 5, 100, 0, 0)).not.toEqual(a); // another instance of the same mesh
    const seen = new Set<string>();
    for (let c = 0; c < 256; c++) {
      const rgb = color(CLUSTERS, 0, c, 0, 0);
      for (const v of rgb) expect(v).toBeGreaterThanOrEqual(0.2 - 1e-9);
      seen.add(rgb.map((v) => v.toFixed(3)).join());
    }
    expect(seen.size).toBeGreaterThan(250);
  });

  it("gives each triangle of a cluster its own colour", () => {
    const t = Array.from({ length: 128 }, (_, i) => color(TRIANGLES, 4, 100, i, 0).join());
    expect(new Set(t).size).toBeGreaterThan(125);
    expect(color(TRIANGLES, 4, 100, 9, 0)).toEqual(color(TRIANGLES, 4, 100, 9, level(2)));
    expect(color(TRIANGLES, 4, 101, 9, 0)).not.toEqual(color(TRIANGLES, 4, 100, 9, 0));
  });

  it("colours a cluster by its DAG level on the fixed ramp, the last past its end", () => {
    for (let l = 0; l < CLUSTER_LEVEL_RAMP.length; l++) {
      const got = color(LEVELS, 4, 100 + l, 5, level(l));
      ramp(CLUSTER_LEVEL_RAMP[l]!).forEach((v, i) => expect(got[i]).toBeCloseTo(v, 6));
    }
    const last = ramp(CLUSTER_LEVEL_RAMP.at(-1)!);
    color(LEVELS, 0, 0, 0, level(CLUSTER_PACKED.LEVEL_MASK)).forEach((v, i) => expect(v).toBeCloseTo(last[i]!, 6));
    expect(color(LEVELS, 1, 2, 3, level(1))).toEqual(color(LEVELS, 9, 8, 7, level(1))); // the level alone decides
  });

  it("translates to GLSL too (no name WebGL2 reserves)", () => {
    expect(() => CLUSTER_DEBUG_COLORS.text("glsl")).not.toThrow();
    expect(CLUSTER_DEBUG_COLORS.text("glsl")).toContain("vec3 clusterDebugColor(uint mode, uint instance, uint cluster, uint triangle, uint bits)");
  });
});

describe("ClusterIdPass: reading a pixel", () => {
  it("copies the pixel 1 × 1 into a staging buffer, reads it back and frees it", async () => {
    const id = (1234 << ID_TRIANGLE_BITS) | 99;
    const { gpu, ids } = await prepared({ pixel: id });
    ids.encode(fakeEncoder().encoder, 64, 32, source());
    await expect(ids.readId(10.6, 20.2)).resolves.toEqual({ slot: 1234, triangle: 99 });
    expect(gpu.copies).toHaveLength(1);
    const [from, to, size] = gpu.copies[0]!;
    expect(from.texture).toBe(gpu.textures[0]);
    expect(from.origin).toEqual({ x: 10, y: 20, z: 0 });
    expect(size).toEqual({ width: 1, height: 1, depthOrArrayLayers: 1 });
    expect(to.buffer.size).toBe(4);
    expect(to.buffer.destroyed).toBe(true);
    expect(gpu.submits).toEqual([["commands"]]);
  });

  it("reads null where no cluster drew, outside the target, and with no target", async () => {
    const { gpu, ids } = await prepared({ pixel: NO_CLUSTER_ID });
    await expect(ids.readId(0, 0)).resolves.toBeNull(); // nothing encoded yet
    ids.encode(fakeEncoder().encoder, 64, 32, source());
    await expect(ids.readId(1, 1)).resolves.toBeNull();
    expect(gpu.copies).toHaveLength(1);
    for (const [x, y] of [[-1, 0], [64, 0], [0, 32], [Number.NaN, 0]]) await expect(ids.readId(x!, y!)).resolves.toBeNull();
    expect(gpu.copies).toHaveLength(1);
    ids.release();
    await expect(ids.readId(1, 1)).resolves.toBeNull();
  });
});

describe("ClusterIdPass: per frame", () => {
  it("allocates nothing per frame once its groups are made", async () => {
    const { ids } = await prepared({}, "bgra8unorm");
    const pass: ClusterIdRenderPass = { setPipeline: () => {}, setBindGroup: () => {}, setViewport: () => {}, drawIndirect: () => {}, draw: () => {}, end: () => {} };
    const encoder: ClusterIdEncoder = { beginRenderPass: () => pass };
    const s = source();
    const output = { view: 1, format: "bgra8unorm", x: 0, y: 0 };
    ids.encode(encoder, 64, 32, s);
    ids.resolve(encoder, output, "clusters", s.buffers);
    const sets = vi.spyOn(Map.prototype, "set");
    const maps = vi.spyOn(Array.prototype, "map");
    for (let i = 0; i < 100; i++) {
      ids.encode(encoder, 64, 32, s);
      ids.resolve(encoder, output, i & 1 ? "levels" : "triangles", s.buffers);
    }
    expect(sets).not.toHaveBeenCalled();
    expect(maps).not.toHaveBeenCalled();
    sets.mockRestore();
    maps.mockRestore();
  });

  it("destroys its buffers and targets when disposed", async () => {
    const { gpu, ids } = await prepared();
    ids.encode(fakeEncoder().encoder, 8, 8, source());
    ids.dispose();
    expect(gpu.buffers.every((b) => b.destroyed)).toBe(true);
    expect(gpu.textures.every((t) => t.destroyed)).toBe(true);
  });
});
