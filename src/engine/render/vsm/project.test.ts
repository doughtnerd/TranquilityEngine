// ADR 0782 §5 (wave 2, T14): the projection on a fake device. Its kernels only run in a browser (both are validated with
// naga); here: what each binds, the parameters a view writes (its packing, the tier's level bias and levels, the
// normal biases, the pools' columns), the two dispatches, the mask a view gets and makes again only at a new size, and
// nothing made on the device in a steady frame.
import { describe, expect, it } from "vitest";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { createVirtualShadows } from "./index";
import { VsmProjection, VSM_MAX_CONE_DEGREES, VSM_MAX_LOCAL_CONE_DEGREES, VSM_NORMAL_BIAS, type VsmProjectView } from "./project";
import { VsmRaster } from "./raster";

interface FakeBuffer extends GpuBuffer {
  label: string;
  size: number;
  bytes: Uint8Array;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeDevice() {
  const made = { buffers: 0, textures: 0, groups: 0, pipelines: 0 };
  const modules: { label: string; code: string }[] = [];
  const groups: any[] = [];
  const textures: any[] = [];
  const buffers: FakeBuffer[] = [];
  const device = {
    createBuffer: ({ size, label }: { size: number; label: string }) => {
      made.buffers++;
      const b: FakeBuffer = { label, size, bytes: new Uint8Array(size), destroy: () => {}, mapAsync: async () => {}, getMappedRange: () => new ArrayBuffer(size), unmap: () => {} };
      buffers.push(b);
      return b;
    },
    createTexture: (d: any) => {
      made.textures++;
      const t = { ...d, destroyed: false, destroy: () => void (t.destroyed = true), createView: () => ({ label: `${d.label} view`, texture: t }) };
      textures.push(t);
      return t;
    },
    createShaderModule: (d: { label: string; code: string }) => (modules.push(d), { label: d.label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createComputePipeline: (d: any) => (made.pipelines++, d),
    createRenderPipeline: (d: any) => d,
    createBindGroup: (d: any) => (made.groups++, groups.push(d), d),
    createRenderBundleEncoder: () => ({}),
    queue: {
      writeBuffer: (b: FakeBuffer, offset: number, data: ArrayBufferView | ArrayBufferLike) =>
        b.bytes.set(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data as ArrayBuffer), offset),
      submit: () => {},
    },
    lost: new Promise<unknown>(() => {}),
  } as unknown as GpuDevice;
  return { device, made, modules, groups, textures, buffers };
}

function encoder() {
  const log: string[] = [];
  const enc = {
    beginComputePass: () => {
      let pipeline = "";
      log.push("pass");
      return {
        setPipeline: (p: { label: string }) => void (pipeline = p.label),
        setBindGroup: (i: number, g: { label: string }, offsets?: number[]) => void log.push(`  ${i} ${g.label}${offsets ? ` @${offsets[0]}` : ""}`),
        dispatchWorkgroups: (x: number, y = 1) => void log.push(`  ${pipeline} ${x}x${y}`),
        end: () => void log.push("end"),
      };
    },
  } as unknown as GpuEncoder;
  return { enc, log };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const commands = (): GpuCommands => ({ record: (work) => work({} as GpuEncoder), write: () => {}, submitted: (done) => done() });
const tier = VIRTUAL_SHADOW_TIERS.high;

function setup() {
  const fake = fakeDevice();
  const shadows = createVirtualShadows(fake.device, commands(), { tier, capacities: { localLights: 0, casters: 16, dirty: 8, bins: 4, views: 2, tiles: 100 } });
  const raster = new VsmRaster(fake.device, shadows, { tier, bins: 4, clipDistances: false });
  const projection = new VsmProjection(fake.device, shadows, raster, { tier, views: 2 });
  return { ...fake, shadows, raster, projection };
}

const DEPTH_A = { label: "depth A" };
const TO_WORLD = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 4, 5, 6, 1];
const view = (over: Partial<VsmProjectView> = {}): VsmProjectView => ({
  depth: DEPTH_A,
  depthWidth: 330,
  depthHeight: 250,
  viewport: [0, 10, 321, 240],
  toWorld: TO_WORLD,
  rayX: [0, 1, 0, 0],
  rayY: [0, 0.75, 0, 0],
  far: 1000,
  footprint: 0.002,
  footprintBase: 0,
  slotCount: 0,
  ...over,
});

describe("VsmProjection (ADR 0782 §5)", () => {
  it("binds the core's lists, items, page table and maps, the min/max buffers and both pools", async () => {
    const { projection, groups, shadows, raster, buffers } = setup();
    expect(await projection.compiled).toEqual([]);
    const b = shadows.buffers;
    const minmax = groups.find((g) => g.label === "vsm min max");
    const project = groups.find((g) => g.label === "vsm project");
    const res = (g: { entries: { resource: { buffer?: unknown } }[] }) => g.entries.map((e) => e.resource.buffer ?? e.resource);
    const staticMinMax = buffers.find((x) => x.label === "vsm static min max")!;
    const compositeMinMax = buffers.find((x) => x.label === "vsm composite min max")!;
    expect(res(minmax).slice(1)).toEqual([b.lists, b.items, b.pageTable, staticMinMax, compositeMinMax, raster.staticPool.view, raster.compositePool.view]);
    // Wave 4: the view's slot rows and marking's tile masks for the local lights (8 storage buffers, WebGPU's guarantee).
    expect(res(project).slice(1)).toEqual([b.lists, b.items, b.pageTable, b.maps, staticMinMax, compositeMinMax, raster.staticPool.view, raster.compositePool.view, b.lights, b.tileMasks]);
    // One vec2f per 4 × 4 block of every page.
    expect(staticMinMax.size).toBe(tier.staticPages * 32 * 32 * 8);
    expect(compositeMinMax.size).toBe(tier.compositePages * 32 * 32 * 8);
  });

  it("makes a view's rgba8unorm mask at the depth's size, again only when the size changes", () => {
    const { projection, textures } = setup();
    const a = projection.mask(0, 330, 250);
    expect([a.width, a.height, (a.texture as { format: string }).format, (a.texture as { usage: number }).usage]).toEqual([330, 250, "rgba8unorm", 0x08 | 0x04]);
    expect(projection.mask(0, 330, 250)).toBe(a);
    const b = projection.mask(0, 660, 500);
    expect(b).not.toBe(a);
    expect(textures.find((t) => t === a.texture).destroyed).toBe(true);
    expect(projection.mask(1, 10, 10)).not.toBe(b);
  });

  it("makes a view's rg32uint local mask beside it, bound at group 1, made and destroyed with it (wave 4, T23)", () => {
    const { projection, textures, groups } = setup();
    const a = projection.mask(0, 330, 250);
    expect([(a.local as { format: string }).format, (a.local as { size: number[] }).size, (a.local as { usage: number }).usage]).toEqual(["rg32uint", [330, 250], 0x08 | 0x04]);
    projection.encode(encoder().enc, 0, view(), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    const group = groups.find((g) => g.label === "vsm project view");
    expect(group.entries.map((e: { resource: unknown }) => e.resource)).toEqual([DEPTH_A, a.view, a.localView]);
    projection.mask(0, 100, 100);
    expect(textures.find((t) => t === a.local).destroyed).toBe(true);
  });

  it("writes the local lights' mip bias, SMRT counts, the view's slot rows and its tiles a row (wave 4, T23)", () => {
    const { device, shadows, raster, buffers } = setup();
    const pressed = Object.create(shadows, { lodBias: { value: 0.5 } }) as typeof shadows;
    const ultra = VIRTUAL_SHADOW_TIERS.ultra;
    const projection = new VsmProjection(device, pressed, raster, { tier: ultra, views: 2 });
    projection.mask(1, 330, 250);
    projection.encode(encoder().enc, 1, view({ slotCount: 5 }), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    const bytes = buffers.filter((b) => b.label === "vsm project").at(-1)!.bytes.buffer;
    const f = new Float32Array(bytes, 256, 56);
    const u = new Uint32Array(bytes, 256, 56);
    expect([f[48], u[49], u[50], u[51], u[52], u[53]]).toEqual([ultra.localLodBias + 0.5, ultra.localRays, ultra.localSteps, 16, 5, Math.ceil(321 / 8)]);
    expect(f[54]).toBeCloseTo(Math.tan((VSM_MAX_LOCAL_CONE_DEGREES * Math.PI) / 360), 6);
    // More slots than a view has are cut at 16.
    projection.encode(encoder().enc, 1, view({ slotCount: 40 }), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    expect(new Uint32Array(buffers.filter((b) => b.label === "vsm project").at(-1)!.bytes.buffer, 256, 56)[52]).toBe(16);
  });

  it("projects each slot of the pixel's tile into its 4 bits of the local mask, lit where it has none (wave 4, T23)", () => {
    const { modules } = setup();
    const code = modules.find((m) => m.label === "vsm project")!.code;
    expect(code).toContain("var local = vec2u(0xffffffffu);");
    expect(code).toContain("tileMasks[(id.y / 8u) * params.tilesX + id.x / 8u]");
    expect(code).toContain("vsmLocalShadow(slot, world, normal, footprint, f32(px), f32(py))");
    expect(code).toContain("local.x = vsmLocalPack(local.x, slot, v)");
    expect(code).toContain("textureStore(localMask, vec2i(px, py), vec4u(local, 0u, 0u));");
    // A point light's face from the direction, the footprint's mip and coarser, SMRT when the light has a sphere.
    expect(code).toContain("vsmLocalMap(i32(light.firstMap), i32(light.kind), w - light.position)");
    expect(code).toContain("vsmLocalMip(footprint, w0, maps[m0].texel, params.localBias)");
    expect(code).toContain("if (vsmTraces(params.localRays, tanHalf)) { return vsmLocalSmrt(");
  });

  it("records the min/max over both lists' capacities, then a thread a pixel of the internal viewport", () => {
    const { projection } = setup();
    const { enc, log } = encoder();
    projection.mask(1, 330, 250);
    projection.encode(enc, 1, view(), { normalBias: 0.02, filter: "pcf", softness: 0, frame: 0 });
    expect(log).toEqual([
      "pass",
      "  0 vsm min max @256",
      `  vsm min max ${Math.max(tier.pagesPerFrame, tier.compositePages)}x2`,
      "  0 vsm project @256",
      "  1 vsm project view",
      "  vsm project 41x30",
      "end",
    ]);
  });

  it("writes the view packing, the tier's level bias and levels, the normal biases and the pools' columns", () => {
    const { projection, buffers, raster } = setup();
    const { enc } = encoder();
    projection.mask(1, 330, 250);
    projection.encode(enc, 1, view(), { normalBias: 0.02, filter: "pcf", softness: 0, frame: 0 });
    const bytes = buffers.find((b) => b.label === "vsm project")!.bytes.buffer;
    const f = new Float32Array(bytes, 256, 48);
    const u = new Uint32Array(bytes, 256, 48);
    expect([...f.subarray(0, 16)]).toEqual(TO_WORLD);
    expect([...f.subarray(16, 24)]).toEqual([0, 1, 0, 0, 0, 0.75, 0, 0]);
    expect([...u.subarray(24, 28)]).toEqual([0, 10, 321, 240]);
    expect([f[28], f[29], f[30], f[31]]).toEqual([1000, expect.closeTo(0.002, 6), 0, tier.lodBias]);
    expect([u[32], u[33]]).toEqual([0, tier.lastLevel - tier.firstLevel + 1]);
    expect([f[34], f[35]]).toEqual([VSM_NORMAL_BIAS, expect.closeTo(0.02, 6)]);
    expect([u[36], u[37], u[38], u[39]]).toEqual([raster.staticPool.columns, raster.compositePool.columns, tier.staticPages, tier.compositePages]);
    expect([f[40], f[41], f[42]]).toEqual([4, 5, 6]);
  });

  it("looks up at marking's level: the tier's bias plus the core's pool-pressure offset (ADR 0782 §3 step 4)", () => {
    const { device, shadows, raster, buffers } = setup();
    const pressed = Object.create(shadows, { lodBias: { value: 0.5 } }) as typeof shadows;
    const projection = new VsmProjection(device, pressed, raster, { tier, views: 2 });
    const { enc } = encoder();
    projection.mask(0, 330, 250);
    projection.encode(enc, 0, view(), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    const bytes = buffers.filter((b) => b.label === "vsm project").at(-1)!.bytes.buffer;
    expect(new Float32Array(bytes, 0, 48)[31]).toBe(tier.lodBias + 0.5);
  });

  it("makes nothing in a steady frame; a new depth texture or mask makes only the view's group again", () => {
    const { projection, made } = setup();
    const { enc } = encoder();
    projection.mask(0, 330, 250);
    projection.encode(enc, 0, view(), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    const after = { ...made };
    for (let i = 0; i < 3; i++) projection.encode(enc, 0, view(), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    expect(made).toEqual(after);
    projection.encode(enc, 0, view({ depth: { label: "depth B" } }), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    expect(made.groups).toBe(after.groups + 1);
    projection.mask(0, 100, 100);
    projection.encode(enc, 0, view({ depth: { label: "depth B" }, viewport: [0, 0, 100, 100] }), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    expect(made.groups).toBe(after.groups + 2);
  });

  it("records nothing for a view without a mask", () => {
    const { projection } = setup();
    const { enc, log } = encoder();
    projection.encode(enc, 0, view(), { normalBias: 0, filter: "pcf", softness: 0, frame: 0 });
    expect(log).toEqual([]);
  });

  it("reads the composite page only when this view's compose list holds the entry, and only allocated, valid pages", () => {
    const { modules } = setup();
    const code = modules.find((m) => m.label === "vsm project")!.code;
    expect(code).toContain("items[lists[VSM_LIST_COMPOSE].first + c].entry == entry");
    expect(code).toContain("(word & (VSM_ALLOCATED | VSM_VALID)) != (VSM_ALLOCATED | VSM_VALID)");
    // PCF: the min/max skip before the 4 × 4 loads, and taps clamped inside the page.
    expect(code.indexOf("if (o.depth <= range.x) { return 1.0; }")).toBeLessThan(code.indexOf("vsmPoolDepth(o, base + vec2i(i, j))"));
    expect(code).toContain("clamp(t, vec2i(0), vec2i(127))");
  });

  const smrtWords = (sun: { filter: "pcf" | "pcss"; softness: number; frame: number }, t = tier) => {
    const fake = fakeDevice();
    const shadows = createVirtualShadows(fake.device, commands(), { tier: t, capacities: { localLights: 0, casters: 16, dirty: 8, bins: 4, views: 2, tiles: 100 } });
    const raster = new VsmRaster(fake.device, shadows, { tier: t, bins: 4, clipDistances: false });
    const projection = new VsmProjection(fake.device, shadows, raster, { tier: t, views: 2 });
    projection.mask(0, 330, 250);
    projection.encode(encoder().enc, 0, view(), { normalBias: 0, ...sun });
    const bytes = fake.buffers.filter((b) => b.label === "vsm project").at(-1)!.bytes.buffer;
    const u = new Uint32Array(bytes, 0, 48);
    return { rays: u[44], steps: u[45], tanHalf: new Float32Array(bytes, 0, 48)[46], frame: u[47] };
  };

  it("traces the tier's SMRT rays and steps through the sun's cone for pcss; none for pcf or a hard sun (T16)", () => {
    const soft = smrtWords({ filter: "pcss", softness: 2, frame: 77 });
    expect(soft).toEqual({ rays: tier.sunRays, steps: tier.sunSteps, tanHalf: expect.closeTo(Math.tan(Math.PI / 180), 6), frame: 77 });
    expect(smrtWords({ filter: "pcf", softness: 2, frame: 77 })).toMatchObject({ rays: 0, tanHalf: 0 });
    expect(smrtWords({ filter: "pcss", softness: 0, frame: 1 })).toMatchObject({ rays: 0, tanHalf: 0 });
    // The cone is clamped: a sun wider than VSM_MAX_CONE_DEGREES traces the widest cone.
    expect(smrtWords({ filter: "pcss", softness: 90, frame: 1 }).tanHalf).toBeCloseTo(Math.tan((VSM_MAX_CONE_DEGREES * Math.PI) / 360), 6);
    // Each tier's counts (ADR 0782 §9's defaults, to tune on a GPU).
    const ultra = VIRTUAL_SHADOW_TIERS.ultra;
    expect(smrtWords({ filter: "pcss", softness: 1, frame: 0 }, ultra)).toMatchObject({ rays: ultra.sunRays, steps: ultra.sunSteps });
  });

  it("chooses SMRT or the hard filter per frame from the rays, and writes the share of rays that ran to the mask's g", () => {
    const { modules } = setup();
    const code = modules.find((m) => m.label === "vsm project")!.code;
    expect(code).toContain("if (vsmTraces(params.rays, params.tanHalf))");
    expect(code).toContain("vsmSmrt(");
    expect(code).toContain("vsmPcf(");
    expect(code).toMatch(/textureStore\(mask, [^;]*vec4f\(sun, ran, level, code\)\)/);
  });

  it("stops the sun's and the local lights' rays where the first agree, and reports the share shot (ADR 0821 gap 28)", () => {
    const { modules } = setup();
    const code = modules.find((m) => m.label === "vsm project")!.code;
    expect(code).toContain("if (vsmRaysSettled(shot, blocked, params.rays)) { break; }");
    expect(code).toContain("if (vsmRaysSettled(shot, blocked, params.localRays)) { break; }");
    expect(code).toContain("vsmRayOrder(k, params.rays)");
    expect(code).toContain("vsmRayOrder(k, params.localRays)");
    expect(code).toContain("return vec2f(vsmRaysLit(blocked, shot), f32(shot) / f32(max(params.rays, 1u)));");
    expect(code).toContain("return vsmRaysLit(blocked, shot);");
  });

  it("writes the level read and the page's cache state and hash for the debug views (T18)", () => {
    const { modules } = setup();
    const code = modules.find((m) => m.label === "vsm project")!.code;
    expect(code).toContain("level = f32(o.level - vsmFirstLevel() + 1) / 255.0;");
    expect(code).toContain("code = f32(vsmDebugCode(vsmCacheState(o.word, o.composite), o.page)) / 255.0;");
    expect(code).toContain("(*o).word = word;");
  });
});
