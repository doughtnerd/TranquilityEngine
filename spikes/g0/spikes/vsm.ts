// 0782's virtual shadow map steps in raw WebGPU: marking pages from a 1440p depth buffer, allocating them, clearing
// and drawing pages of a 4096² depth32float pool with page-routed instanced draws (clip distances against discard,
// encoded directly and replayed from a bundle over GPU-written arguments), and composing pages by frag_depth.
import { buffer, FULLSCREEN_VS, INDIRECT, shader, STORAGE } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import { range, rng } from "../lib/rng.ts";

const POOL = 4096;
const PAGE = 128;
const PAGES_A_SIDE = POOL / PAGE; // 32 → 1,024 pages
const LEVELS = 14; // clipmap levels 2..15
const ENTRIES = LEVELS * 128 * 128;

const DEPTH_WGSL = /* wgsl */ `${FULLSCREEN_VS}
@fragment fn fs(i: FsOut) -> @builtin(frag_depth) f32 {
  // A street scene: a ground plane receding to the horizon with boxes.
  let y = 1.0 - i.uv.y;
  let ground = select(0.9999, 0.98 + 0.02 * pow(y * 2.0, 0.5), y < 0.5);
  let box = select(1.0, 0.97 + 0.02 * fract(floor(i.uv.x * 24.0) * 0.618), fract(i.uv.x * 24.0) < 0.6 && y < 0.5 + 0.3 * fract(floor(i.uv.x * 24.0) * 0.37));
  return min(ground, box);
}`;

const MARK_WGSL = /* wgsl */ `
struct P { size: vec2f, stride: u32, pad: u32 };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var<storage, read_write> table: array<atomic<u32>>;
@compute @workgroup_size(8, 8) fn mark(@builtin(global_invocation_id) g: vec3u) {
  let px = g.xy * p.stride;
  if (f32(px.x) >= p.size.x || f32(px.y) >= p.size.y) { return; }
  let d = textureLoad(depth, px, 0);
  if (d >= 0.9999) { return; } // sky
  // Perspective, 60° vertical fov, near 0.1: view-space position from depth.
  let ndc = (vec2f(px) + 0.5) / p.size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  let near = 0.1;
  let z = near / max(1.0 - d, 1e-6);
  let t = tan(radians(30.0));
  let view = vec3f(ndc.x * t * p.size.x / p.size.y * z, ndc.y * t * z, -z);
  // The sun's basis (fixed) and the clipmap level whose texel matches the pixel's footprint (ADR 0782 §1).
  let l = normalize(vec3f(0.3, -0.8, -0.5));
  let u = normalize(cross(l, vec3f(0.0, 1.0, 0.0)));
  let v = cross(u, l);
  let ls = vec2f(dot(view, u), dot(view, v));
  let footprint = z * 2.0 * t / p.size.y;
  let level = clamp(i32(ceil(log2(footprint))) + 13, 2, 15);
  let pageWorld = exp2(f32(level) + 1.0) / 128.0;
  let page = vec2i(floor(ls / pageWorld)) & vec2i(127); // toroidal
  let e = u32(level - 2) * 16384u + u32(page.y) * 128u + u32(page.x);
  if ((atomicLoad(&table[e]) & 1u) == 0u) { atomicOr(&table[e], 1u); }
}

@group(0) @binding(0) var<storage, read_write> entries: array<u32>;
@group(0) @binding(1) var<storage, read_write> counters: array<atomic<u32>, 4>;
@group(0) @binding(2) var<storage, read_write> drawList: array<u32>;
@compute @workgroup_size(64) fn allocate(@builtin(global_invocation_id) g: vec3u) {
  let e = g.x;
  if (e >= arrayLength(&entries)) { return; }
  let v = entries[e];
  if ((v & 1u) == 0u) { return; } // not requested
  atomicAdd(&counters[0], 1u);
  if ((v & 2u) != 0u) { return; } // already resident
  let slot = atomicAdd(&counters[1], 1u);
  if (slot >= ${PAGES_A_SIDE * PAGES_A_SIDE}u) { atomicAdd(&counters[2], 1u); return; }
  entries[e] = 3u | (slot << 8u);
  drawList[slot] = e;
}`;

const RASTER_WGSL = (clip: boolean) => /* wgsl */ `
${clip ? "enable clip_distances;" : ""}
struct Pair { slot: u32, caster: u32 };
struct Caster { center: vec4f }; // xy in page units (-1..1 is the page), z depth, w radius
@group(0) @binding(0) var<storage, read> pairs: array<Pair>;
@group(0) @binding(1) var<storage, read> casters: array<Caster>;
struct VOut {
  @builtin(position) pos: vec4f,
  ${clip ? "@builtin(clip_distances) clip: array<f32, 4>," : ""}
  @location(0) local: vec2f,
};
@vertex fn vs(@location(0) v: vec3f, @builtin(instance_index) i: u32) -> VOut {
  let pair = pairs[i];
  let c = casters[pair.caster].center;
  let local = c.xy + v.xy * c.w;
  let slot = vec2f(f32(pair.slot % ${PAGES_A_SIDE}u), f32(pair.slot / ${PAGES_A_SIDE}u));
  let atlas = (slot + local * 0.5 + 0.5) / ${PAGES_A_SIDE}.0;
  var o: VOut;
  o.pos = vec4f(atlas.x * 2.0 - 1.0, 1.0 - atlas.y * 2.0, clamp(c.z + v.z * c.w * 0.05, 0.0, 1.0), 1.0);
  ${clip ? "o.clip = array<f32, 4>(1.0 - local.x, 1.0 + local.x, 1.0 - local.y, 1.0 + local.y);" : ""}
  o.local = local;
  return o;
}
${clip ? "" : "@fragment fn fs_discard(i: VOut) { if (any(abs(i.local) > vec2f(1.0))) { discard; } }"}`;

const PAGE_QUAD_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> slots: array<u32>;
@group(0) @binding(1) var src: texture_depth_2d;
struct VOut { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) fromSlot: u32 };
fn corner(v: u32) -> vec2f { return array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1), vec2f(0, 1))[v]; }
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  let s = slots[i];
  let a = (vec2f(f32(s % ${PAGES_A_SIDE}u), f32(s / ${PAGES_A_SIDE}u)) + corner(v)) / ${PAGES_A_SIDE}.0;
  var o: VOut;
  o.pos = vec4f(a.x * 2.0 - 1.0, 1.0 - a.y * 2.0, 1.0, 1.0);
  o.fromSlot = 0u;
  return o;
}
// Compose: destination page i of the composite pool, source page slots[i] of the static pool.
@vertex fn vs_compose(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  let a = (vec2f(f32(i % ${PAGES_A_SIDE}u), f32(i / ${PAGES_A_SIDE}u)) + corner(v)) / vec2f(${PAGES_A_SIDE}.0, ${PAGES_A_SIDE / 4}.0);
  var o: VOut;
  o.pos = vec4f(a.x * 2.0 - 1.0, 1.0 - a.y * 2.0, 1.0, 1.0);
  o.fromSlot = slots[i];
  return o;
}
@fragment fn fs_clear() -> @builtin(frag_depth) f32 { return 1.0; }
@fragment fn fs_compose(i: VOut) -> @builtin(frag_depth) f32 {
  // Composite page = min(static page, its movers): the static half read from the other pool.
  let inPage = vec2u(i.pos.xy) % ${PAGE}u;
  let srcPx = vec2u(i.fromSlot % ${PAGES_A_SIDE}u, i.fromSlot / ${PAGES_A_SIDE}u) * ${PAGE}u + inPage;
  return textureLoad(src, srcPx, 0);
}`;

const ARGS_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> args: array<u32, 5>;
@group(0) @binding(1) var<uniform> pairCount: vec4u;
@compute @workgroup_size(1) fn main() { args[1] = pairCount.x; }`;

/** A UV sphere (Babylon-like indexed caster: float32x3 positions, uint16 indices). */
function sphere(segments: number, rings: number): { positions: Float32Array; indices: Uint16Array } {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI;
    for (let s = 0; s <= segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      positions.push(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
    }
  }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s;
      const b = a + segments + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  return { positions: new Float32Array(positions), indices: new Uint16Array(indices) };
}

export const vsm: Spike = {
  id: "vsm",
  title: "Virtual shadow maps: marking, allocation, page-routed raster and compose",
  adr: "0782 S2",
  answers: [
    "0782 S2: marking at 1440p (§9 budgets 0.15 ms) and pages requested by a street view (will 1,024 pages hold it?)",
    "0782 S2: page-routed instanced draws into a 4096² depth32float pool; clip distances against discard",
    "0782 S2: bundle replay over GPU-written arguments; compose by frag_depth; pages a frame (64/256/512)",
  ],
  async run(ctx) {
    const { device } = ctx;
    const [w, h] = ctx.pick([2560, 1440], [640, 360]);
    const r = rng(782);
    // --- Marking and allocation ---
    const depth = device.createTexture({ size: [w, h], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const dm = await shader(device, DEPTH_WGSL, "vsm depth");
    const fill = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: dm, entryPoint: "vs_fullscreen" },
      fragment: { module: dm, entryPoint: "fs", targets: [] },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
    });
    {
      const enc = device.createCommandEncoder();
      const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthLoadOp: "clear", depthClearValue: 1, depthStoreOp: "store" } });
      p.setPipeline(fill);
      p.draw(3);
      p.end();
      device.queue.submit([enc.finish()]);
    }
    const mm = await shader(device, MARK_WGSL, "vsm mark");
    const mark = device.createComputePipeline({ layout: "auto", compute: { module: mm, entryPoint: "mark" } });
    const allocate = device.createComputePipeline({ layout: "auto", compute: { module: mm, entryPoint: "allocate" } });
    const table = buffer(device, ENTRIES * 4, STORAGE);
    const counters = buffer(device, 16, STORAGE);
    const drawList = buffer(device, 1024 * 4, STORAGE);
    const allocGroup = device.createBindGroup({
      layout: allocate.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: table } },
        { binding: 1, resource: { buffer: counters } },
        { binding: 2, resource: { buffer: drawList } },
      ],
    });
    const readCounters = async () => {
      const dst = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(counters, 0, dst, 0, 16);
      device.queue.submit([enc.finish()]);
      await dst.mapAsync(GPUMapMode.READ);
      const c = new Uint32Array(dst.getMappedRange().slice(0));
      dst.destroy();
      return { pagesRequested: c[0], pagesAllocated: Math.min(c[1], 1024), allocationFailures: c[2] };
    };
    for (const stride of [1, 2]) {
      const u = buffer(device, 16, GPUBufferUsage.UNIFORM, new Uint32Array([0, 0, stride, 0]));
      device.queue.writeBuffer(u, 0, new Float32Array([w, h]));
      const markGroup = device.createBindGroup({
        layout: mark.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: u } },
          { binding: 1, resource: depth.createView() },
          { binding: 2, resource: { buffer: table } },
        ],
      });
      for (const state of ["cold", "warm"] as const) {
        await ctx.measure({
          name: `mark + allocate, ${state}`,
          params: { width: w, height: h, markStride: stride, entries: ENTRIES },
          encode(enc, t) {
            if (state === "cold") enc.clearBuffer(table);
            enc.clearBuffer(counters);
            const pass = enc.beginComputePass({ timestampWrites: t.next("mark") });
            pass.setPipeline(mark);
            pass.setBindGroup(0, markGroup);
            pass.dispatchWorkgroups(Math.ceil(w / stride / 8), Math.ceil(h / stride / 8));
            pass.end();
            const alloc = enc.beginComputePass({ timestampWrites: t.next("allocate") });
            alloc.setPipeline(allocate);
            alloc.setBindGroup(0, allocGroup);
            alloc.dispatchWorkgroups(Math.ceil(ENTRIES / 64));
            alloc.end();
          },
          check: readCounters,
        });
      }
    }

    // --- Raster into the pool ---
    const pool = device.createTexture({ size: [POOL, POOL], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const poolView = pool.createView();
    const composite = device.createTexture({ size: [POOL, POOL / 4], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT });
    ctx.fact("poolBytes", POOL * POOL * 4);
    const mesh = sphere(16, 12);
    const vb = buffer(device, mesh.positions.byteLength, GPUBufferUsage.VERTEX, mesh.positions);
    const ib = buffer(device, mesh.indices.byteLength, GPUBufferUsage.INDEX, mesh.indices);
    const casterCount = 4096;
    const casters = new Float32Array(casterCount * 4);
    for (let i = 0; i < casterCount; i++) casters.set([range(r, -1.3, 1.3), range(r, -1.3, 1.3), range(r, 0.05, 0.95), range(r, 0.1, 0.6)], i * 4);
    const casterBuf = buffer(device, casters.byteLength, GPUBufferUsage.STORAGE, casters);
    const perPage = 8;
    const maxPages = 512;
    const pairs = new Uint32Array(maxPages * perPage * 2);
    for (let i = 0; i < maxPages * perPage; i++) pairs.set([((Math.floor(i / perPage) * 7) % 1024) >>> 0, Math.floor(r() * casterCount)], i * 2);
    const pairBuf = buffer(device, pairs.byteLength, GPUBufferUsage.STORAGE, pairs);
    const slots = new Uint32Array(maxPages);
    for (let i = 0; i < maxPages; i++) slots[i] = (i * 7) % 1024;
    const slotBuf = buffer(device, slots.byteLength, GPUBufferUsage.STORAGE, slots);
    const args = buffer(device, 20, INDIRECT, new Uint32Array([mesh.indices.length, 0, 0, 0, 0]));
    const argsModule = await shader(device, ARGS_WGSL, "vsm args");
    const argsPipeline = device.createComputePipeline({ layout: "auto", compute: { module: argsModule, entryPoint: "main" } });
    const quad = await shader(device, PAGE_QUAD_WGSL, "vsm page quads");
    const clear = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: quad, entryPoint: "vs" },
      fragment: { module: quad, entryPoint: "fs_clear", targets: [] },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
    });
    const compose = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: quad, entryPoint: "vs_compose" },
      fragment: { module: quad, entryPoint: "fs_compose", targets: [] },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
    });
    const clearGroup = device.createBindGroup({ layout: clear.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: slotBuf } }] });
    const composeGroup = device.createBindGroup({
      layout: compose.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: slotBuf } },
        { binding: 1, resource: poolView },
      ],
    });
    const hasClip = ctx.features.has("clip-distances");
    ctx.fact("clipDistances", hasClip);
    const variants: { name: string; clip: boolean }[] = [{ name: "discard", clip: false }];
    if (hasClip) variants.unshift({ name: "clip distances", clip: true });
    else ctx.skip("raster (clip distances)", "clip-distances not exposed");
    const raster = new Map<string, GPURenderPipeline>();
    for (const v of variants) {
      const m = await shader(device, RASTER_WGSL(v.clip), `vsm raster ${v.name}`);
      raster.set(
        v.name,
        device.createRenderPipeline({
          layout: "auto",
          vertex: { module: m, entryPoint: "vs", buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
          fragment: v.clip ? undefined : { module: m, entryPoint: "fs_discard", targets: [] },
          primitive: { topology: "triangle-list", cullMode: "none" },
          depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
        }),
      );
    }
    const pageCounts = ctx.pick([64, 256, 512], [16, 64]);
    for (const pages of pageCounts) {
      const count = buffer(device, 16, GPUBufferUsage.UNIFORM, new Uint32Array([pages * perPage, 0, 0, 0]));
      const argsGroup = device.createBindGroup({
        layout: argsPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: args } },
          { binding: 1, resource: { buffer: count } },
        ],
      });
      const writeArgs = (enc: GPUCommandEncoder) => {
        const p = enc.beginComputePass();
        p.setPipeline(argsPipeline);
        p.setBindGroup(0, argsGroup);
        p.dispatchWorkgroups(1);
        p.end();
      };
      for (const v of variants) {
        const pipeline = raster.get(v.name)!;
        const group = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: pairBuf } },
            { binding: 1, resource: { buffer: casterBuf } },
          ],
        });
        const bundleEnc = device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: "depth32float" });
        bundleEnc.setPipeline(pipeline);
        bundleEnc.setBindGroup(0, group);
        bundleEnc.setVertexBuffer(0, vb);
        bundleEnc.setIndexBuffer(ib, "uint16");
        bundleEnc.drawIndexedIndirect(args, 0);
        const bundle = bundleEnc.finish();
        for (const mode of ["encoded", "bundle"] as const) {
          await ctx.measure({
            name: `clear + raster pages (${v.name}, ${mode})`,
            params: { pages, castersPerPage: perPage, trianglesPerCaster: mesh.indices.length / 3 },
            work: { unit: "pages", count: pages },
            encode(enc, t) {
              writeArgs(enc);
              const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: poolView, depthLoadOp: "load", depthStoreOp: "store" }, timestampWrites: t.next("clear") });
              pass.setPipeline(clear);
              pass.setBindGroup(0, clearGroup);
              pass.draw(6, pages);
              pass.end();
              const rp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: poolView, depthLoadOp: "load", depthStoreOp: "store" }, timestampWrites: t.next("raster") });
              if (mode === "bundle") rp.executeBundles([bundle]);
              else {
                rp.setPipeline(pipeline);
                rp.setBindGroup(0, group);
                rp.setVertexBuffer(0, vb);
                rp.setIndexBuffer(ib, "uint16");
                rp.drawIndexedIndirect(args, 0);
              }
              rp.end();
            },
          });
        }
      }
      const compView = composite.createView();
      await ctx.measure({
        name: "compose pages by frag_depth",
        params: { pages: Math.min(pages, 256) },
        work: { unit: "pages", count: Math.min(pages, 256) },
        encode(enc, t) {
          const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: compView, depthLoadOp: "load", depthStoreOp: "store" }, timestampWrites: t.next("compose") });
          pass.setPipeline(compose);
          pass.setBindGroup(0, composeGroup);
          pass.draw(6, Math.min(pages, 256));
          pass.end();
        },
      });
    }
    ctx.note("Casters are generated spheres in Babylon's layout (float32x3 + uint16), not Babylon's own buffers (that half of S2 needs integration).");
    ctx.note("Compose copies static pages into a 4096 × 1024 composite pool (256 pages, High's size) through frag_depth; movers aren't drawn over them.");
  },
};
