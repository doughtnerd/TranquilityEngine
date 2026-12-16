// Vertex cost of 0781's draws: an indexed draw with vertex buffers against unindexed draws that pull indices and
// positions from storage buffers, and the instanced cluster form (one instance a cluster, 128 triangles, the unused
// tail degenerate). "offscreen" moves the mesh out of the view so only the vertex stage runs.
import { buffer, INDIRECT, shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import { rng } from "../lib/rng.ts";

const TRIS_PER_CLUSTER = 128;

const WGSL = /* wgsl */ `
struct Params { offset: vec4f };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> positions: array<vec4f>;
@group(0) @binding(2) var<storage, read> indices: array<u32>;
@group(0) @binding(3) var<storage, read> clusterTris: array<u32>;

struct VOut { @builtin(position) pos: vec4f, @location(0) h: f32 };
fn place(p: vec4f) -> VOut {
  var o: VOut;
  o.pos = vec4f(p.xy + params.offset.xy, 0.5 + p.z * 0.1, 1.0);
  o.h = p.z;
  return o;
}
@vertex fn vs_indexed(@location(0) p: vec4f) -> VOut { return place(p); }
@vertex fn vs_pulled(@builtin(vertex_index) v: u32) -> VOut { return place(positions[indices[v]]); }
@vertex fn vs_cluster(@builtin(vertex_index) v: u32, @builtin(instance_index) c: u32) -> VOut {
  if (v / 3u >= clusterTris[c]) { var o: VOut; o.pos = vec4f(0.0); return o; } // degenerate tail
  return place(positions[indices[c * ${TRIS_PER_CLUSTER * 3}u + v]]);
}
@fragment fn fs(i: VOut) -> @location(0) vec4f { return vec4f(i.h, 0.5, 0.25, 1.0); }`;

export const clusterDraw: Spike = {
  id: "clusterDraw",
  title: "Vertex-pulled unindexed cluster draws vs indexed draws",
  adr: "0781 S2",
  answers: [
    "0781 S2: vertex cost of unindexed pulled draws against indexed draws",
    "0781 S2: the cost of degenerate triangles in 128-triangle cluster instances",
  ],
  async run(ctx) {
    const { device } = ctx;
    const q = ctx.pick(1024, 128); // quads a side: 2 M triangles full, 32 k smoke
    const [w, h] = ctx.pick([1920, 1080], [480, 270]);
    const tris = q * q * 2;
    const clusters = tris / TRIS_PER_CLUSTER;
    // Positions: a grid over NDC with a small height.
    const r = rng(781);
    const pos = new Float32Array((q + 1) * (q + 1) * 4);
    for (let y = 0; y <= q; y++)
      for (let x = 0; x <= q; x++) pos.set([(x / q) * 1.9 - 0.95, (y / q) * 1.9 - 0.95, r(), 1], (y * (q + 1) + x) * 4);
    // Indices in cluster order: 8 × 8 quads (128 triangles) a cluster.
    const idx = new Uint32Array(tris * 3);
    let k = 0;
    for (let ty = 0; ty < q; ty += 8)
      for (let tx = 0; tx < q; tx += 8)
        for (let y = ty; y < ty + 8; y++)
          for (let x = tx; x < tx + 8; x++) {
            const a = y * (q + 1) + x;
            const b = a + 1;
            const c = a + q + 1;
            const d = c + 1;
            idx.set([a, b, c, b, d, c], k);
            k += 6;
          }
    const fullTris = new Uint32Array(clusters).fill(TRIS_PER_CLUSTER);
    const trimmedTris = new Uint32Array(clusters);
    let trimmedSum = 0;
    for (let i = 0; i < clusters; i++) trimmedSum += trimmedTris[i] = 96 + Math.floor(r() * 33); // 96..128, mean 112
    const posBuf = buffer(device, pos.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX, pos);
    const idxBuf = buffer(device, idx.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX, idx);
    const fullBuf = buffer(device, fullTris.byteLength, GPUBufferUsage.STORAGE, fullTris);
    const trimmedBuf = buffer(device, trimmedTris.byteLength, GPUBufferUsage.STORAGE, trimmedTris);
    const on = buffer(device, 16, GPUBufferUsage.UNIFORM, new Float32Array([0, 0, 0, 0]));
    const off = buffer(device, 16, GPUBufferUsage.UNIFORM, new Float32Array([4, 0, 0, 0]));
    const args = buffer(device, 16, INDIRECT, new Uint32Array([TRIS_PER_CLUSTER * 3, clusters, 0, 0]));
    const module = await shader(device, WGSL, "clusterDraw");
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
      ],
    });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const make = (entryPoint: string, buffers: GPUVertexBufferLayout[] = []) =>
      device.createRenderPipeline({
        layout: pl,
        vertex: { module, entryPoint, buffers },
        fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
      });
    const indexed = make("vs_indexed", [{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }] }]);
    const pulled = make("vs_pulled");
    const cluster = make("vs_cluster");
    const group = (u: GPUBuffer, t: GPUBuffer) =>
      device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: u } },
          { binding: 1, resource: { buffer: posBuf } },
          { binding: 2, resource: { buffer: idxBuf } },
          { binding: 3, resource: { buffer: t } },
        ],
      });
    const color = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
    const depth = device.createTexture({ size: [w, h], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
    ctx.fact("triangles", tris);
    ctx.fact("clusters", clusters);
    ctx.fact("pixelsPerTriangleOnscreen", (w * h * 0.95 * 0.95) / tris);
    ctx.fact("trimmedDegenerateShare", 1 - trimmedSum / tris);

    for (const where of ["offscreen", "onscreen"] as const) {
      const u = where === "onscreen" ? on : off;
      const full = group(u, fullBuf);
      const trimmed = group(u, trimmedBuf);
      const pass = (enc: GPUCommandEncoder, t: { next(l: string): GPUComputePassTimestampWrites | undefined }) =>
        enc.beginRenderPass({
          colorAttachments: [{ view: color, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }],
          depthStencilAttachment: { view: depth, depthLoadOp: "clear", depthClearValue: 1, depthStoreOp: "store" },
          timestampWrites: t.next("raster"),
        });
      const work = { unit: "Mtri", count: tris / 1e6 };
      await ctx.measure({
        name: "indexed",
        params: { where, triangles: tris },
        work,
        encode(enc, t) {
          const p = pass(enc, t);
          p.setPipeline(indexed);
          p.setBindGroup(0, full);
          p.setVertexBuffer(0, posBuf);
          p.setIndexBuffer(idxBuf, "uint32");
          p.drawIndexed(tris * 3);
          p.end();
        },
      });
      await ctx.measure({
        name: "pulled unindexed",
        params: { where, triangles: tris },
        work,
        encode(enc, t) {
          const p = pass(enc, t);
          p.setPipeline(pulled);
          p.setBindGroup(0, full);
          p.draw(tris * 3);
          p.end();
        },
      });
      await ctx.measure({
        name: "pulled clusters, indirect",
        params: { where, clusters, degenerate: 0 },
        work,
        encode(enc, t) {
          const p = pass(enc, t);
          p.setPipeline(cluster);
          p.setBindGroup(0, full);
          p.drawIndirect(args, 0);
          p.end();
        },
      });
      await ctx.measure({
        name: "pulled clusters, indirect",
        params: { where, clusters, degenerate: Number((1 - trimmedSum / tris).toFixed(3)) },
        work: { unit: "Mtri", count: trimmedSum / 1e6 },
        encode(enc, t) {
          const p = pass(enc, t);
          p.setPipeline(cluster);
          p.setBindGroup(0, trimmed);
          p.drawIndirect(args, 0);
          p.end();
        },
      });
    }
    ctx.note("Mtri/ms counts real triangles; the degenerate case's slots cost vertex work without counting.");
  },
};
