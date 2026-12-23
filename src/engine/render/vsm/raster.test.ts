// ADR 0782 §4 (wave 2, T11): the page raster on a fake device. The programs only run in a browser (every variant's WGSL
// is validated with naga, and `spikes/vsm-buffers/` ran the same placement on SwiftShader); here: the pools, the
// programs each clip mode compiles, one pipeline per program and vertex layout, the bundles each pool replays (the
// clear or compose quads over `quadArgs`, then each bin of that pool over its GPU-written `drawArgs`), the per-bin
// uniforms, recording again only when a bin changes, and nothing made on the device in a steady frame.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { VIRTUAL_SHADOW_TIERS, type VirtualShadowTier } from "../lights/virtualShadowRules";
import { createVirtualShadows, type VsmCapacities } from "./index";
import { VsmRaster, type VsmRasterBin, type VsmRenderEncoder } from "./raster";

interface FakeBuffer extends GpuBuffer {
  label: string;
  size: number;
  bytes: Uint8Array;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A device that keeps its buffers' bytes, counts what it makes, and logs what each render bundle records. */
function fakeDevice() {
  const made = { buffers: 0, textures: 0, modules: 0, renderPipelines: 0, groups: 0, bundles: 0 };
  const modules: { label: string; code: string }[] = [];
  const pipelines: any[] = [];
  const textures: any[] = [];
  const buffers: FakeBuffer[] = [];
  const bundles: string[][] = [];
  const device = {
    createBuffer: ({ size, label }: { size: number; label: string }) => {
      made.buffers++;
      const b: FakeBuffer = { label, size, bytes: new Uint8Array(size), destroy: () => {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(size), unmap: () => {} };
      buffers.push(b);
      return b;
    },
    createTexture: (d: any) => {
      made.textures++;
      const t = { ...d, destroy: () => {}, createView: (v: any) => ({ ...v, texture: d.label }) };
      textures.push(t);
      return t;
    },
    createShaderModule: (d: { label: string; code: string }) => (made.modules++, modules.push(d), { label: d.label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createComputePipeline: (d: any) => d,
    createRenderPipeline: (d: any) => (made.renderPipelines++, pipelines.push(d), d),
    createBindGroup: (d: any) => (made.groups++, d),
    createRenderBundleEncoder: () => {
      made.bundles++;
      const log: string[] = [];
      let pipeline = "";
      return {
        setPipeline: (p: { label: string }) => void (pipeline = p.label),
        setBindGroup: (i: number, g: { label: string }, offsets?: number[]) => void log.push(`group ${i} ${g.label}${offsets ? ` @${offsets[0]}` : ""}`),
        setVertexBuffer: (slot: number, b: { label: string }, offset = 0) => void log.push(`vertex ${slot} ${b.label} +${offset}`),
        setIndexBuffer: (b: { label: string }, format: string) => void log.push(`index ${b.label} ${format}`),
        drawIndirect: (b: FakeBuffer, offset: number) => void log.push(`${pipeline} drawIndirect ${b.label} +${offset}`),
        drawIndexedIndirect: (b: FakeBuffer, offset: number) => void log.push(`${pipeline} drawIndexedIndirect ${b.label} +${offset}`),
        finish: () => (bundles.push(log), log),
      };
    },
    createCommandEncoder: () => ({}),
    queue: {
      writeBuffer: (b: FakeBuffer, offset: number, data: ArrayBufferView | ArrayBufferLike) =>
        b.bytes.set(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data as ArrayBuffer), offset),
      submit: () => {},
    },
    lost: new Promise<unknown>(() => {}),
  } as unknown as GpuDevice;
  return { device, made, modules, pipelines, textures, buffers, bundles };
}

/** An encoder logging each render pass: its attachment and the bundles it replays. */
function renderEncoder() {
  const passes: { descriptor: any; bundles: readonly unknown[] }[] = [];
  const encoder: VsmRenderEncoder = {
    beginRenderPass: (descriptor) => {
      const pass = { descriptor, bundles: [] as readonly unknown[] };
      passes.push(pass);
      return { executeBundles: (b) => void (pass.bundles = b), end: () => {} };
    },
  };
  return { encoder, passes };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const commands = (): GpuCommands => ({ record: (work) => work({} as GpuEncoder), write: () => {}, submitted: (done) => done() });
const CAPACITIES: VsmCapacities = { localLights: 0, casters: 64, dirty: 16, bins: 8, views: 1, tiles: 100 };

function setup(tier: VirtualShadowTier = VIRTUAL_SHADOW_TIERS.high, clipDistances = false) {
  const fake = fakeDevice();
  const shadows = createVirtualShadows(fake.device, commands(), { tier, capacities: CAPACITIES });
  const before = { ...fake.made };
  const raster = new VsmRaster(fake.device, shadows, { tier, bins: CAPACITIES.bins, clipDistances });
  return { ...fake, shadows, raster, before };
}

/** WGSL's reserved words (the specification's list, "Reserved Words"): none may be declared as a name. */
const WGSL_RESERVED = new Set(
  "NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent noncopyable noperspective null nullptr of operator package packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std subroutine super target template this thread_local throw trait try type typedef typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield".split(
    " ",
  ),
);

const buffer = (label: string) => ({ label }) as unknown as GpuBuffer;
const stream = (label: string, stride: number, offset = 0, format: "float32x3" | "float32x2" = "float32x3") => ({ buffer: buffer(label), stride, offset, format });
const opaque = (pool: "static" | "composite", label = "box", stride = 12): VsmRasterBin => ({ pool, kind: "opaque", position: stream(label, stride), index: { buffer: buffer(`${label} indices`), format: "uint16" } });
const skinned: VsmRasterBin = { pool: "composite", kind: "skinned", position: stream("skin", 48), index: { buffer: buffer("skin indices"), format: "uint32" } };
const cutout = (pool: "static" | "composite"): VsmRasterBin => ({
  pool,
  kind: "cutout",
  position: stream("leaves", 32),
  uv: stream("leaves", 32, 24, "float32x2"),
  index: { buffer: buffer("leaves indices"), format: "uint32" },
  alpha: { view: { label: "bark" }, sampler: { label: "linear" }, channel: 3, cutoff: 0.4, transform: [2, 3, 0.5, 0.25] },
});

describe("VsmRaster (ADR 0782 §4)", () => {
  it("makes the static and composite depth pools at the tier's sizes, 128-texel pages in rows", () => {
    const tier = VIRTUAL_SHADOW_TIERS.high;
    const { raster, textures } = setup(tier);
    expect(textures.map((t) => [t.label, t.format, t.size[0], t.size[1], t.usage])).toEqual([
      ["vsm static pool", "depth32float", tier.staticPool.width, tier.staticPool.height, 0x10 | 0x04],
      ["vsm composite pool", "depth32float", tier.compositePool.width, tier.compositePool.height, 0x10 | 0x04],
    ]);
    expect(raster.staticPool.columns).toBe(tier.staticPool.width / 128);
    expect(raster.compositePool.columns * (raster.compositePool.height / 128)).toBeGreaterThanOrEqual(tier.compositePages);
  });

  it("compiles the clear, the compose, and the opaque and cutout casters clipped by discard (D34)", async () => {
    const { raster, modules, pipelines } = setup();
    expect(raster.clip).toBe("discard");
    expect(modules.map((m) => m.label)).toEqual(expect.arrayContaining(["vsm raster clear", "vsm raster compose", "vsm opaque", "vsm cutout"]));
    expect(await raster.compiled).toEqual([]);
    const code = (label: string) => modules.find((m) => m.label === label)!.code;
    for (const label of ["vsm opaque", "vsm cutout"]) {
      expect(code(label)).not.toContain("clip_distances");
      expect(code(label)).toContain("if (vsmOutside(o.position, o.rect)) { discard; }");
    }
    // Alpha is sampled before either discard (implicit derivatives need uniform control flow).
    const c = code("vsm cutout");
    expect(c.indexOf("textureSample(alphaTexture")).toBeLessThan(c.indexOf("discard"));
    // The clear writes far depth with no fragment stage; the compose copies the static page by frag_depth.
    const clear = pipelines.find((p) => p.label === "vsm raster clear");
    expect([clear.fragment, clear.depthStencil.depthCompare]).toEqual([undefined, "always"]);
    expect(code("vsm raster clear")).toContain("raster.staticColumns, 1.0)");
    expect(code("vsm raster compose")).toContain("-> @builtin(frag_depth) f32");
    expect(code("vsm raster compose")).toContain("textureLoad(staticPool");
  });

  it("clips by clip distances, with no fragment stage for opaque casters, only when the tier asks and the device has them", () => {
    const tier = { ...VIRTUAL_SHADOW_TIERS.high, rasterClip: "clipDistances" as const };
    expect(setup(tier, false).raster.clip).toBe("discard");
    const { raster, modules, pipelines } = setup(tier, true);
    expect(raster.clip).toBe("clipDistances");
    const code = (label: string) => modules.find((m) => m.label === label)!.code;
    expect(code("vsm opaque clipped")).toMatch(/^enable clip_distances;/);
    expect(code("vsm opaque clipped")).not.toContain("@fragment");
    expect(code("vsm cutout clipped")).not.toContain("vsmOutside(o.position");
    raster.setBin(0, opaque("static"));
    raster.setBin(1, cutout("static"));
    expect(pipelines.find((p) => p.label.startsWith("opaque|")).fragment).toBeUndefined();
    expect(pipelines.find((p) => p.label.startsWith("cutout|")).fragment.entryPoint).toBe("fs");
  });

  it("makes one pipeline per program and vertex layout: a skinned caster is the opaque program over the skin buffer's stride", () => {
    const { raster, pipelines } = setup();
    raster.setBin(0, opaque("static", "box"));
    raster.setBin(1, opaque("composite", "crate"));
    expect(raster.pipelineCount).toBe(1);
    raster.setBin(2, skinned);
    raster.setBin(3, cutout("static"));
    raster.setBin(4, cutout("composite"));
    expect(raster.pipelineCount).toBe(3);
    const casters = pipelines.filter((p) => p.label.includes("|"));
    expect(casters.map((p) => p.vertex.buffers.map((b: { arrayStride: number; attributes: { offset: number; format: string }[] }) => [b.arrayStride, b.attributes[0]!.offset, b.attributes[0]!.format]))).toEqual([
      [[12, 0, "float32x3"]],
      [[48, 0, "float32x3"]],
      [
        [32, 0, "float32x3"],
        [32, 0, "float32x2"],
      ],
    ]);
    for (const p of casters) expect([p.primitive.cullMode, p.depthStencil.depthCompare, p.depthStencil.format]).toEqual(["none", "less", "depth32float"]);
    expect(casters[2].layout.bindGroupLayouts).toHaveLength(3);
  });

  it("writes each bin's uniform at its 256-byte slot: bin, alpha channel, cutoff and UV transform", () => {
    const { raster, buffers } = setup();
    raster.setBin(0, opaque("static"));
    raster.setBin(5, cutout("static"));
    const draws = buffers.find((b) => b.label === "vsm raster draws")!;
    // Two more slots: the cluster pairs' draws, one per pool (T25).
    expect(draws.size).toBe((CAPACITIES.bins + 2) * 256);
    const at = (bin: number) => [...new Uint32Array(draws.bytes.buffer, bin * 256, 2), ...new Float32Array(draws.bytes.buffer, bin * 256 + 8, 1), ...new Float32Array(draws.bytes.buffer, bin * 256 + 16, 4)];
    expect(at(0)).toEqual([0, 3, 0, 1, 1, 0, 0]);
    expect(at(5)).toEqual([5, 3, expect.closeTo(0.4, 6), 2, 3, 0.5, 0.25]);
  });

  it("records each pool's bundle: clear or compose quads over quadArgs, then that pool's bins over their drawArgs", () => {
    const { raster, shadows, bundles } = setup();
    raster.setBin(0, opaque("static"));
    raster.setBin(1, skinned);
    raster.setBin(2, cutout("static"));
    const { encoder, passes } = renderEncoder();
    raster.encode(encoder);
    expect(passes.map((p) => p.descriptor.depthStencilAttachment.view.texture)).toEqual(["vsm static pool", "vsm composite pool"]);
    expect(passes.map((p) => [p.descriptor.depthStencilAttachment.depthLoadOp, p.descriptor.colorAttachments.length])).toEqual([
      ["load", 0],
      ["load", 0],
    ]);
    const [still, movers] = bundles;
    expect(still).toEqual([
      "group 0 vsm raster clear",
      "vsm raster clear drawIndirect vsm quad args +0",
      "group 0 vsm casters",
      "group 1 vsm raster draw @0",
      "vertex 0 box +0",
      "index box indices uint16",
      `opaque|false|12|float32x3| drawIndexedIndirect vsm draw args +${shadows.argsOffset(0)}`,
      "group 1 vsm raster draw @512",
      "group 2 vsm alpha",
      "vertex 0 leaves +0",
      "vertex 1 leaves +24",
      "index leaves indices uint32",
      `cutout|false|32|float32x3|32|float32x2 drawIndexedIndirect vsm draw args +${shadows.argsOffset(2)}`,
    ]);
    expect(movers).toEqual([
      "group 0 vsm raster compose",
      "vsm raster compose drawIndirect vsm quad args +16",
      "group 0 vsm casters",
      "group 1 vsm raster draw @256",
      "vertex 0 skin +0",
      "index skin indices uint32",
      `opaque|false|48|float32x3| drawIndexedIndirect vsm draw args +${shadows.argsOffset(1)}`,
    ]);
    expect(passes.map((p) => p.bundles)).toEqual([[still], [movers]]);
  });

  it("replays the same bundles every frame and makes nothing on the device; a changed bin records them again", () => {
    const { raster, made, bundles } = setup();
    raster.setBin(0, opaque("static"));
    raster.setBin(1, opaque("composite"));
    const { encoder, passes } = renderEncoder();
    raster.encode(encoder);
    const after = { ...made };
    for (let f = 0; f < 3; f++) raster.encode(encoder);
    expect(made).toEqual(after);
    expect(passes[6]!.descriptor).toBe(passes[0]!.descriptor);
    expect(passes[7]!.bundles).toBe(passes[1]!.bundles);
    raster.setBin(1, null);
    raster.encode(encoder);
    expect(bundles).toHaveLength(4);
    expect(bundles[3]!.some((l) => l.includes("drawIndexedIndirect"))).toBe(false);
  });

  it("lifts a heightfield bin's vertices to its heights before the caster's world places them (ADR 0823)", () => {
    const { raster, shadows, modules, pipelines, buffers, bundles } = setup();
    const toField = Array.from({ length: 16 }, (_, k) => k + 1);
    const terrain: VsmRasterBin = { pool: "static", kind: "heightfield", position: stream("patch", 12), index: { buffer: buffer("patch indices"), format: "uint16" }, field: { view: { label: "heights" }, size: [1024, 512, 200, 1025], toField } };
    raster.setBin(0, opaque("static"));
    raster.setBin(3, terrain);
    // Its own program over the same vertex layout as an opaque caster: another pipeline, with the heights as group 2,
    // read in the vertex stage.
    expect(raster.pipelineCount).toBe(2);
    const pipeline = pipelines.find((p) => p.label.startsWith("heightfield|"));
    expect(pipeline.vertex.buffers).toHaveLength(1);
    expect(pipeline.layout.bindGroupLayouts).toHaveLength(3);
    expect(pipeline.layout.bindGroupLayouts[2].entries).toEqual([{ binding: 0, visibility: 0x1, texture: { sampleType: "float" } }]);
    expect([pipeline.primitive.cullMode, pipeline.depthStencil.depthCompare]).toEqual(["none", "less"]);
    // The field's size and the world-to-field matrix follow the uniform every bin has; an opaque bin's are zero.
    const draws = buffers.find((b) => b.label === "vsm raster draws")!;
    expect([...new Float32Array(draws.bytes.buffer, 3 * 256 + 32, 20)]).toEqual([1024, 512, 200, 1025, ...toField]);
    expect([...new Float32Array(draws.bytes.buffer, 32, 20)]).toEqual(new Array(20).fill(0));
    // The program: the sample nearest the vertex in the field, loaded unfiltered and clamped to the field; a skirt
    // vertex hangs the patch's y scale below it; the caster's world places the lifted vertex.
    const code = modules.find((m) => m.label === "vsm heightfield")!.code;
    expect(code).toContain("let inField = draw.toField * world;");
    expect(code).toContain("textureLoad(fieldHeights, vec2i(clamp(g, vec2f(0.0), vec2f(draw.field.w - 1.0))), 0)");
    expect(code).toContain("(t.r * 65280.0 + t.g * 255.0) / 65535.0 * draw.field.z");
    expect(code).toContain("select(0.0, 1.0, position.y < -0.5)");
    expect(code).toContain("world * vsmFieldLift(position, world)");
    expect(modules.find((m) => m.label === "vsm opaque")!.code).not.toContain("fieldHeights");
    // Drawn with the static pool's other bins, over the arguments the culling writes.
    raster.encode(renderEncoder().encoder);
    expect(bundles[0]!.slice(-5)).toEqual(["group 1 vsm raster draw @768", "group 2 vsm heights", "vertex 0 patch +0", "index patch indices uint16", `heightfield|false|12|float32x3| drawIndexedIndirect vsm draw args +${shadows.argsOffset(3)}`]);
  });

  it("declares no name that WGSL reserves (a browser rejects the module; the fake device compiles anything)", () => {
    const { modules } = setup();
    const { modules: clipped } = setup(VIRTUAL_SHADOW_TIERS.high, true);
    const declared = /\b(?:let|var(?:<[^>]*>)?|const|fn|struct|alias)\s+([A-Za-z_]\w*)/g;
    const found: string[] = [];
    for (const m of [...modules, ...clipped]) for (const match of m.code.matchAll(declared)) if (WGSL_RESERVED.has(match[1]!)) found.push(`${m.label}: ${match[1]}`);
    expect(found).toEqual([]);
    expect(modules.length).toBeGreaterThan(5);
  });

  it("makes its device objects once: two pools, two uniform buffers, seven modules (the heightfield casters', the cluster casters' and the page merge's among them), and no compute work", () => {
    const { made, before } = setup();
    expect(made.textures - before.textures).toBe(2);
    expect(made.buffers - before.buffers).toBe(2);
    expect(made.renderPipelines - before.renderPipelines).toBe(2);
    expect(made.modules - before.modules).toBe(7);
  });

  it("merges the page draws' slots last in the composite pool, over the compose list's quads (T26); none once taken away", () => {
    const { raster, bundles, made } = setup();
    raster.setBin(1, opaque("composite"));
    const { encoder } = renderEncoder();
    const pages = { table: buffer("vsm page slots"), scratch: { label: "scratch" } };
    raster.setPageDraws(pages);
    raster.encode(encoder);
    const [still, movers] = bundles.slice(-2);
    expect(still!.some((l) => l.includes("merge"))).toBe(false);
    expect(movers!.slice(-2)).toEqual(["group 0 vsm page merge", "vsm page merge drawIndirect vsm quad args +16"]);
    const after = { ...made };
    raster.setPageDraws({ ...pages }); // the same table and atlas: nothing again
    raster.encode(encoder);
    expect(made).toEqual(after);
    raster.setPageDraws(null);
    raster.encode(encoder);
    expect(bundles.at(-1)!.some((l) => l.includes("merge"))).toBe(false);
  });
});
