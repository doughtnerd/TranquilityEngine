// The HZB (farthest-depth pyramid) build from a depth buffer: a full chain from half resolution, and the engine's
// existing 512 × 256 pyramid (PYRAMID_KERNEL) for comparison. One compute dispatch a level.
import { FULLSCREEN_VS, shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";

const DEPTH_WGSL = /* wgsl */ `${FULLSCREEN_VS}
@fragment fn fs(i: FsOut) -> @builtin(frag_depth) f32 {
  let p = i.uv * 40.0;
  return clamp(0.3 + 0.3 * fract(floor(p.x) * 0.37 + floor(p.y) * 0.71) + 0.1 * sin(p.x), 0.0, 1.0);
}`;

const REDUCE_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let size = textureDimensions(dst);
  if (g.x >= size.x || g.y >= size.y) { return; }
  // Each texel takes the farthest of the source texels it covers (ratio may be non-integer at the first level).
  let s = vec2f(textureDimensions(src)) / vec2f(size);
  let lo = vec2u(floor(vec2f(g.xy) * s));
  let hi = max(lo, vec2u(ceil(vec2f(g.xy + 1u) * s)) - 1u);
  let last = textureDimensions(src) - 1u;
  var m = 0.0;
  for (var y = lo.y; y <= min(hi.y, last.y); y++) {
    for (var x = lo.x; x <= min(hi.x, last.x); x++) { m = max(m, textureLoad(src, vec2u(x, y), 0).r); }
  }
  textureStore(dst, g.xy, vec4f(m));
}`;

const COPY_WGSL = REDUCE_WGSL.replace("texture_2d<f32>", "texture_depth_2d").replace("textureLoad(src, vec2u(x, y), 0).r", "textureLoad(src, vec2u(x, y), 0)");

export const hzb: Spike = {
  id: "hzb",
  title: "HZB build cost",
  adr: "0781 S2",
  answers: ["0781 S2: the pyramid's size and build cost (§4 budgets 0.3 ms for both builds) — full chain vs the existing 512 × 256"],
  async run(ctx) {
    const { device } = ctx;
    const depthModule = await shader(device, DEPTH_WGSL, "hzb depth");
    const reduce = device.createComputePipeline({ layout: "auto", compute: { module: await shader(device, REDUCE_WGSL, "hzb reduce"), entryPoint: "main" } });
    const first = device.createComputePipeline({ layout: "auto", compute: { module: await shader(device, COPY_WGSL, "hzb first"), entryPoint: "main" } });
    const fill = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: depthModule, entryPoint: "vs_fullscreen" },
      fragment: { module: depthModule, entryPoint: "fs", targets: [] },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
    });
    const sizes: [string, number, number][] = ctx.pick(
      [["1080p", 1920, 1080], ["1440p", 2560, 1440], ["960p internal", 1707, 960]],
      [["270p", 480, 270]],
    );
    for (const [name, w, h] of sizes) {
      const depth = device.createTexture({ size: [w, h], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      const enc = device.createCommandEncoder();
      const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthLoadOp: "clear", depthClearValue: 1, depthStoreOp: "store" } });
      p.setPipeline(fill);
      p.draw(3);
      p.end();
      device.queue.submit([enc.finish()]);
      for (const variant of ["full chain", "512 × 256"] as const) {
        const [bw, bh] = variant === "full chain" ? [Math.ceil(w / 2), Math.ceil(h / 2)] : [512, 256];
        const levels = Math.floor(Math.log2(Math.max(bw, bh))) + 1;
        const pyramid = device.createTexture({ size: [bw, bh], mipLevelCount: levels, format: "r32float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
        const steps: { pipeline: GPUComputePipeline; group: GPUBindGroup; x: number; y: number }[] = [];
        let bytes = 0;
        for (let l = 0; l < levels; l++) {
          const lw = Math.max(1, bw >> l);
          const lh = Math.max(1, bh >> l);
          bytes += lw * lh * 4;
          const src = l === 0 ? depth.createView() : pyramid.createView({ baseMipLevel: l - 1, mipLevelCount: 1 });
          const pipeline = l === 0 ? first : reduce;
          const group = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: src },
              { binding: 1, resource: pyramid.createView({ baseMipLevel: l, mipLevelCount: 1 }) },
            ],
          });
          steps.push({ pipeline, group, x: Math.ceil(lw / 8), y: Math.ceil(lh / 8) });
        }
        await ctx.measure({
          name: variant,
          params: { depth: name, base: `${bw}x${bh}`, levels, bytes },
          encode(e, t) {
            const pass = e.beginComputePass({ timestampWrites: t.next("hzb") });
            for (const s of steps) {
              pass.setPipeline(s.pipeline);
              pass.setBindGroup(0, s.group);
              pass.dispatchWorkgroups(s.x, s.y);
            }
            pass.end();
          },
        });
      }
    }
    ctx.note("One pass, one dispatch a level (no single-pass downsampler). 0781 §4: the pyramid is built twice a frame.");
  },
};
