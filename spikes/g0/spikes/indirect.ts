// The cost of one indirect draw and one indirect dispatch against their direct forms, on the GPU (the browser's
// indirect validation included) and on the CPU (encoding). Each draw is one tiny triangle into a small target, so
// the number is the per-command overhead 0781 pays per bin.
import { buffer, INDIRECT, shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import type { Value } from "../lib/report.ts";

const WGSL = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f {
  let cell = vec2f(f32(inst % 64u), f32((inst / 64u) % 64u)) / 32.0 - 1.0;
  let corner = vec2f(f32(v & 1u), f32(v >> 1u)) / 32.0;
  return vec4f(cell + corner, 0.5, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.5, 0.25, 1.0); }

@group(0) @binding(0) var<storage, read_write> sink: array<atomic<u32>, 4>;
@compute @workgroup_size(64) fn cs(@builtin(local_invocation_index) i: u32) {
  if (i == 0u) { atomicAdd(&sink[0], 1u); }
}`;

export const indirect: Spike = {
  id: "indirect",
  title: "Indirect draws and dispatches: cost per command",
  adr: "0781 S2",
  answers: [
    "0781 S2: cost per indirect draw and dispatch (count × the browser's indirect validation)",
    "0781 S2: the cost of an empty bin (instanceCount 0), and multi-draw indirect where exposed",
  ],
  async run(ctx) {
    const { device } = ctx;
    const module = await shader(device, WGSL, "indirect");
    const target = device.createTexture({ size: [256, 256], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const view = target.createView();
    const pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });
    const compute = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "cs" } });
    const sink = buffer(device, 16, GPUBufferUsage.STORAGE);
    const cbg = device.createBindGroup({ layout: compute.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: sink } }] });
    const firstInstance = ctx.features.has("indirect-first-instance");
    const maxN = 8192;
    const drawArgs = new Uint32Array(maxN * 4);
    const emptyArgs = new Uint32Array(maxN * 4);
    const indexedArgs = new Uint32Array(maxN * 5);
    const dispatchArgs = new Uint32Array(maxN * 3);
    for (let i = 0; i < maxN; i++) {
      drawArgs.set([3, 1, 0, firstInstance ? i : 0], i * 4);
      emptyArgs.set([3, 0, 0, 0], i * 4);
      indexedArgs.set([3, 1, 0, 0, firstInstance ? i : 0], i * 5);
      dispatchArgs.set([1, 1, 1], i * 3);
    }
    const drawBuf = buffer(device, drawArgs.byteLength, INDIRECT, drawArgs);
    const emptyBuf = buffer(device, emptyArgs.byteLength, INDIRECT, emptyArgs);
    const indexedBuf = buffer(device, indexedArgs.byteLength, INDIRECT, indexedArgs);
    const dispatchBuf = buffer(device, dispatchArgs.byteLength, INDIRECT, dispatchArgs);
    const indexBuf = buffer(device, 16, GPUBufferUsage.INDEX, new Uint32Array([0, 1, 2, 0]));
    ctx.fact("indirectFirstInstance", firstInstance);

    const counts = ctx.pick([100, 1000, 4000, 8192], [100, 1000]);
    const perDraw = (n: number) => (gpu: number | undefined): Record<string, Value> => (gpu ? { "µs/command": (gpu * 1000) / n } : {});
    const renderPass = (enc: GPUCommandEncoder, label: string, t: { next(l: string): GPUComputePassTimestampWrites | undefined }) => {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }], timestampWrites: t.next(label) });
      pass.setPipeline(pipeline);
      return pass;
    };
    for (const n of counts) {
      await ctx.measure({
        name: "draw direct",
        params: { draws: n },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = renderPass(enc, "draw", t);
          for (let i = 0; i < n; i++) pass.draw(3, 1, 0, i);
          pass.end();
        },
      });
      await ctx.measure({
        name: "drawIndirect",
        params: { draws: n, firstInstance },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = renderPass(enc, "draw", t);
          for (let i = 0; i < n; i++) pass.drawIndirect(drawBuf, i * 16);
          pass.end();
        },
      });
      await ctx.measure({
        name: "drawIndirect empty",
        params: { draws: n, instanceCount: 0 },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = renderPass(enc, "draw", t);
          for (let i = 0; i < n; i++) pass.drawIndirect(emptyBuf, i * 16);
          pass.end();
        },
      });
      await ctx.measure({
        name: "drawIndexedIndirect",
        params: { draws: n, firstInstance },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = renderPass(enc, "draw", t);
          pass.setIndexBuffer(indexBuf, "uint32");
          for (let i = 0; i < n; i++) pass.drawIndexedIndirect(indexedBuf, i * 20);
          pass.end();
        },
      });
      await ctx.measure({
        name: "dispatch direct",
        params: { dispatches: n },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = enc.beginComputePass({ timestampWrites: t.next("dispatch") });
          pass.setPipeline(compute);
          pass.setBindGroup(0, cbg);
          for (let i = 0; i < n; i++) pass.dispatchWorkgroups(1);
          pass.end();
        },
      });
      await ctx.measure({
        name: "dispatchIndirect",
        params: { dispatches: n },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = enc.beginComputePass({ timestampWrites: t.next("dispatch") });
          pass.setPipeline(compute);
          pass.setBindGroup(0, cbg);
          for (let i = 0; i < n; i++) pass.dispatchWorkgroupsIndirect(dispatchBuf, i * 12);
          pass.end();
        },
      });
      // Bundles: the replayed form 0781's bins and 0782's pages use.
      const bundleEnc = device.createRenderBundleEncoder({ colorFormats: ["rgba8unorm"] });
      bundleEnc.setPipeline(pipeline);
      for (let i = 0; i < n; i++) bundleEnc.drawIndirect(drawBuf, i * 16);
      const bundle = bundleEnc.finish();
      await ctx.measure({
        name: "drawIndirect in bundle",
        params: { draws: n },
        derive: perDraw(n),
        encode(enc, t) {
          const pass = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }], timestampWrites: t.next("draw") });
          pass.executeBundles([bundle]);
          pass.end();
        },
      });
      const mdi = (GPURenderPassEncoder.prototype as unknown as Record<string, unknown>).multiDrawIndirect;
      if (ctx.features.has("chromium-experimental-multi-draw-indirect") && typeof mdi === "function") {
        await ctx.measure({
          name: "multiDrawIndirect",
          params: { draws: n },
          derive: perDraw(n),
          encode(enc, t) {
            const pass = renderPass(enc, "draw", t) as GPURenderPassEncoder & { multiDrawIndirect(b: GPUBuffer, o: number, c: number): void };
            pass.multiDrawIndirect(drawBuf, 0, n);
            pass.end();
          },
        });
      } else if (n === counts[0]) ctx.skip("multiDrawIndirect", "chromium-experimental-multi-draw-indirect not exposed");
    }
  },
};
