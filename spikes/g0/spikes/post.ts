// 0785 S4 (and 6.10's estimate): post effects and the decal buffer as raw full-screen and instanced passes.
//   finish with and without film grain (procedural value noise at three sizes) at 1440p output;
//   Panini projection with a bilinear read against a 9-tap Catmull-Rom read;
//   screen-space lens flare (threshold, ghosts and halo, two streak blur passes, composite) at quarter and half res;
//   lens flare occlusion (64 flares × 16 depth reads) and the draw (64 flares × 6 elements, additive);
//   DBuffer: 600 decals covering a third of a 960p frame twice over into four rgba8 targets, and the resolve pass.
import { FULLSCREEN_VS, HASH_WGSL, buffer, shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import { range, rng } from "../lib/rng.ts";

const HDR = "rgba16float" as const;

const SCENE_WGSL = /* wgsl */ `${FULLSCREEN_VS}
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let g = fract(i.uv * vec2f(16.0, 9.0));
  var c = vec3f(0.05 + 0.2 * i.uv.x, 0.08, 0.1 + 0.1 * i.uv.y) * (0.5 + 0.5 * step(0.5, g.x));
  let spot = fract(i.uv * 7.0) - 0.5;
  c += vec3f(30.0, 20.0, 12.0) * step(dot(spot, spot), 0.0004); // bright lamps for flares and bloom-like ghosts
  return vec4f(c, 1.0);
}
@fragment fn fs_depth(i: FsOut) -> @builtin(frag_depth) f32 { return 0.5 + 0.4 * fract(i.uv.x * 5.0 + i.uv.y * 3.0); }`;

const FINISH_WGSL = /* wgsl */ `${FULLSCREEN_VS}${HASH_WGSL}
struct P { size: vec2f, frame: f32, grain: f32 };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
fn aces(x: vec3f) -> vec3f { return saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)); }
fn valueNoise(q: vec2f, seed: u32) -> f32 {
  let i = vec2u(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let a = rand01(i.x * 1973u + i.y * 9277u + seed);
  let b = rand01((i.x + 1u) * 1973u + i.y * 9277u + seed);
  let c = rand01(i.x * 1973u + (i.y + 1u) * 9277u + seed);
  let d = rand01((i.x + 1u) * 1973u + (i.y + 1u) * 9277u + seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
@fragment fn finish(i: FsOut) -> @location(0) vec4f {
  var c = aces(textureSampleLevel(src, samp, i.uv, 0.0).rgb);
  if (p.grain > 0.0) {
    let px = i.uv * p.size;
    let seed = u32(p.frame) * 7919u;
    let g = (valueNoise(px / 1.0, seed) + valueNoise(px / 1.5, seed + 1u) + valueNoise(px / 2.5, seed + 2u)) / 3.0;
    let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
    c += c * (g - 0.5) * 2.0 * p.grain * mix(1.0, 1.0 - sqrt(luma), 0.8);
  }
  return vec4f(pow(c, vec3f(1.0 / 2.2)), 1.0);
}
fn paniniUv(uv: vec2f) -> vec2f {
  // Panini (d = 1, s = 0) for a 90° view: screen point to the rectilinear source uv.
  let view = (uv * 2.0 - 1.0) * vec2f(p.size.x / p.size.y, 1.0);
  let d = 1.0;
  let k = view.x * view.x / ((d + 1.0) * (d + 1.0));
  let dscr = k * k * d * d - (k + 1.0) * (k * d * d - 1.0);
  let cosPhi = (-k * d + sqrt(max(dscr, 0.0))) / (k + 1.0);
  let s = cosPhi / (cosPhi + d);
  let dir = vec2f(view.x / max(s * (d + 1.0) / (d + cosPhi), 1e-4) * (cosPhi + d) / (d + 1.0) * s, view.y);
  return clamp((dir / vec2f(p.size.x / p.size.y, 1.0)) * 0.5 + 0.5, vec2f(0.0), vec2f(1.0));
}
@fragment fn panini_bilinear(i: FsOut) -> @location(0) vec4f { return textureSampleLevel(src, samp, paniniUv(i.uv), 0.0); }
@fragment fn panini_catmull(i: FsOut) -> @location(0) vec4f {
  // 9-tap Catmull-Rom from bilinear taps (Jimenez's filtering trick, as TAA resolves use).
  let texel = 1.0 / p.size;
  let pos = paniniUv(i.uv) * p.size;
  let c = floor(pos - 0.5) + 0.5;
  let f = pos - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let t0 = (c - 1.0) * texel;
  let t3 = (c + 2.0) * texel;
  let t12 = (c + w2 / w12) * texel;
  var r = vec4f(0.0);
  r += textureSampleLevel(src, samp, vec2f(t0.x, t0.y), 0.0) * w0.x * w0.y;
  r += textureSampleLevel(src, samp, vec2f(t12.x, t0.y), 0.0) * w12.x * w0.y;
  r += textureSampleLevel(src, samp, vec2f(t3.x, t0.y), 0.0) * w3.x * w0.y;
  r += textureSampleLevel(src, samp, vec2f(t0.x, t12.y), 0.0) * w0.x * w12.y;
  r += textureSampleLevel(src, samp, vec2f(t12.x, t12.y), 0.0) * w12.x * w12.y;
  r += textureSampleLevel(src, samp, vec2f(t3.x, t12.y), 0.0) * w3.x * w12.y;
  r += textureSampleLevel(src, samp, vec2f(t0.x, t3.y), 0.0) * w0.x * w3.y;
  r += textureSampleLevel(src, samp, vec2f(t12.x, t3.y), 0.0) * w12.x * w3.y;
  r += textureSampleLevel(src, samp, vec2f(t3.x, t3.y), 0.0) * w3.x * w3.y;
  return max(r, vec4f(0.0));
}
@fragment fn threshold(i: FsOut) -> @location(0) vec4f {
  let c = textureSampleLevel(src, samp, i.uv, 0.0).rgb;
  return vec4f(max(c - 1.0, vec3f(0.0)), 1.0);
}
@fragment fn ghosts(i: FsOut) -> @location(0) vec4f {
  let flip = 1.0 - i.uv;
  let v = (vec2f(0.5) - flip) * 0.35;
  var c = vec3f(0.0);
  for (var k = 0; k < 4; k++) { c += textureSampleLevel(src, samp, fract(flip + v * f32(k)), 0.0).rgb * (1.0 - f32(k) * 0.2); }
  let halo = normalize(vec2f(0.5) - flip + 1e-4) * 0.45;
  c += textureSampleLevel(src, samp, flip + halo, 0.0).rgb * 0.5;
  return vec4f(c, 1.0);
}
@fragment fn streak(i: FsOut) -> @location(0) vec4f {
  let dir = select(vec2f(0.0, 1.0), vec2f(1.0, 0.25), p.frame < 0.5) / p.size * 3.0;
  var c = vec3f(0.0);
  for (var k = -4; k < 4; k++) { c += textureSampleLevel(src, samp, i.uv + dir * (f32(k) + 0.5), 0.0).rgb; }
  return vec4f(c / 8.0, 1.0);
}
@fragment fn composite(i: FsOut) -> @location(0) vec4f { return vec4f(textureSampleLevel(src, samp, i.uv, 0.0).rgb * 0.3, 1.0); }`;

const FLARE_WGSL = /* wgsl */ `${HASH_WGSL}
@group(0) @binding(0) var<storage, read> flares: array<vec4f>; // screen uv, radius
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var<storage, read_write> occlusion: array<f32>;
@group(0) @binding(3) var<storage, read> occlusionRead: array<f32>;
@compute @workgroup_size(16) fn occlude(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let f = flares[wg.x];
  let size = vec2f(textureDimensions(depth));
  let a = f32(li) * 2.39996;
  let o = vec2f(cos(a), sin(a)) * sqrt(f32(li) / 16.0) * f.z;
  let d = textureLoad(depth, vec2u(clamp((f.xy + o) * size, vec2f(0.0), size - 1.0)), 0);
  let visible = select(0.0, 1.0 / 16.0, d > f.w);
  occlusion[wg.x * 16u + li] = visible;
}
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) tint: vec3f };
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) inst: u32) -> VOut {
  let f = flares[inst / 6u];
  let e = inst % 6u;
  var vis = 0.0;
  for (var k = 0u; k < 16u; k++) { vis += occlusionRead[(inst / 6u) * 16u + k]; }
  let axis = vec2f(0.5) - f.xy;
  let centre = f.xy + axis * (f32(e) * 0.4);
  let corner = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, 1))[v];
  let size = 0.04 + 0.03 * f32(e);
  let q = centre + corner * vec2f(size * 9.0 / 16.0, size);
  var o: VOut;
  o.pos = vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0);
  o.uv = corner;
  o.tint = vec3f(1.0, 0.6 + 0.1 * f32(e), 0.3) * vis;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let r = length(i.uv);
  return vec4f(i.tint * saturate(1.0 - r) * (0.5 + 0.5 * cos(r * 12.0)), 0.0);
}`;

const DECAL_WGSL = /* wgsl */ `${FULLSCREEN_VS}
@group(0) @binding(0) var<storage, read> decals: array<vec4f>; // screen rect: x, y, w, h (uv)
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var normals: texture_2d<f32>;
@group(0) @binding(3) var atlas: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) id: u32 };
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) id: u32) -> VOut {
  let r = decals[id];
  let corner = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1), vec2f(0, 1))[v];
  let q = r.xy + corner * r.zw;
  var o: VOut;
  o.pos = vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0);
  o.local = corner;
  o.id = id;
  return o;
}
struct DOut { @location(0) albedo: vec4f, @location(1) normal: vec4f, @location(2) material: vec4f, @location(3) emissive: vec4f };
@fragment fn fs(i: VOut) -> DOut {
  let px = vec2u(i.pos.xy);
  let z = textureLoad(depth, px, 0).r;
  let n = textureLoad(normals, px, 0).xyz * 2.0 - 1.0;
  // Decal-space position from depth (projected box), faded by the angle to the decal's axis.
  let local = vec3f(i.local * 2.0 - 1.0, z * 2.0 - 1.0);
  if (any(abs(local) > vec3f(1.0))) { discard; }
  let fade = saturate(dot(n, vec3f(0.0, 0.0, 1.0)) * 2.0);
  let tile = vec2f(f32(i.id % 8u), f32((i.id / 8u) % 8u)) / 8.0;
  let s = textureSampleLevel(atlas, samp, tile + i.local / 8.0, 0.0);
  let a = s.a * fade;
  var o: DOut;
  o.albedo = vec4f(s.rgb, a);
  o.normal = vec4f(n * 0.5 + 0.5, a);
  o.material = vec4f(0.5, 0.2, 0.0, a);
  o.emissive = vec4f(0.0, 0.0, 0.0, a);
  return o;
}
@group(0) @binding(0) var dA: texture_2d<f32>;
@group(0) @binding(1) var dN: texture_2d<f32>;
@group(0) @binding(2) var dM: texture_2d<f32>;
@group(0) @binding(3) var dE: texture_2d<f32>;
@group(0) @binding(4) var gA: texture_2d<f32>;
@group(0) @binding(5) var gN: texture_2d<f32>;
@group(0) @binding(6) var gM: texture_2d<f32>;
@fragment fn resolve(i: FsOut) -> DOut {
  let px = vec2u(i.pos.xy);
  let a = textureLoad(dA, px, 0);
  let n = textureLoad(dN, px, 0);
  let m = textureLoad(dM, px, 0);
  let e = textureLoad(dE, px, 0);
  var o: DOut;
  o.albedo = mix(textureLoad(gA, px, 0), vec4f(a.rgb, 1.0), a.a);
  o.normal = vec4f(normalize(mix(textureLoad(gN, px, 0).xyz, n.xyz, n.a)), 1.0);
  o.material = mix(textureLoad(gM, px, 0), m, m.a);
  o.emissive = e;
  return o;
}`;

export const post: Spike = {
  id: "post",
  title: "Post effects and the decal buffer",
  adr: "0785 S4, 6.10",
  answers: [
    "0785 S4: film grain, Panini (Catmull-Rom vs bilinear), SSLF at quarter and half resolution, flare occlusion and draw at 1440p output (4.x: 0.05–0.3, 0.15, 0.1 ms)",
    "0785 6.10: DBuffer draw (≈0.25 ms) and resolve (≈0.15 ms) for 600 decals at 960p, raw-WebGPU stand-in",
  ],
  async run(ctx) {
    const { device } = ctx;
    const [w, h] = ctx.pick([2560, 1440], [640, 360]);
    const [iw, ih] = ctx.pick([1707, 960], [427, 240]);
    const tex = (width: number, height: number, format: GPUTextureFormat, extra = 0) =>
      device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | extra });
    const samp = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    const sceneModule = await shader(device, SCENE_WGSL, "post scene");
    const hdr = tex(w, h, HDR);
    const depth = tex(w, h, "depth32float");
    {
      const enc = device.createCommandEncoder();
      const colour = device.createRenderPipeline({ layout: "auto", vertex: { module: sceneModule, entryPoint: "vs_fullscreen" }, fragment: { module: sceneModule, entryPoint: "fs", targets: [{ format: HDR }] } });
      const dp = device.createRenderPipeline({
        layout: "auto",
        vertex: { module: sceneModule, entryPoint: "vs_fullscreen" },
        fragment: { module: sceneModule, entryPoint: "fs_depth", targets: [] },
        depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
      });
      const a = enc.beginRenderPass({ colorAttachments: [{ view: hdr.createView(), loadOp: "clear", storeOp: "store" }] });
      a.setPipeline(colour);
      a.draw(3);
      a.end();
      const b = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthLoadOp: "clear", depthClearValue: 1, depthStoreOp: "store" } });
      b.setPipeline(dp);
      b.draw(3);
      b.end();
      device.queue.submit([enc.finish()]);
    }
    const fm = await shader(device, FINISH_WGSL, "post finish");
    const finishLayout = device.createPipelineLayout({
      bindGroupLayouts: [
        device.createBindGroupLayout({
          entries: [
            { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
            { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
            { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
          ],
        }),
      ],
    });
    const fullscreen = (entryPoint: string, format: GPUTextureFormat, blend?: GPUBlendState) =>
      device.createRenderPipeline({ layout: finishLayout, vertex: { module: fm, entryPoint: "vs_fullscreen" }, fragment: { module: fm, entryPoint, targets: [{ format, blend }] } });
    const uniform = (data: number[]) => buffer(device, 16, GPUBufferUsage.UNIFORM, new Float32Array(data));
    const bind = (pipeline: GPURenderPipeline, u: GPUBuffer, src: GPUTexture) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: u } },
          { binding: 1, resource: src.createView() },
          { binding: 2, resource: samp },
        ],
      });
    const ldr = tex(w, h, "rgba8unorm");
    const hdrOut = tex(w, h, HDR);
    const draw = (enc: GPUCommandEncoder, t: { next(l: string): GPUComputePassTimestampWrites | undefined }, label: string, pipeline: GPURenderPipeline, group: GPUBindGroup, target: GPUTexture, load: GPULoadOp = "clear") => {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: load, storeOp: "store" }], timestampWrites: t.next(label) });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    };
    const finish = fullscreen("finish", "rgba8unorm");
    for (const grain of [0, 0.3]) {
      const g = bind(finish, uniform([w, h, 1, grain]), hdr);
      await ctx.measure({ name: grain ? "finish + film grain" : "finish (tone map only)", params: { output: `${w}x${h}` }, encode: (enc, t) => draw(enc, t, "finish", finish, g, ldr) });
    }
    for (const kind of ["bilinear", "catmull"] as const) {
      const pipe = fullscreen(`panini_${kind}`, HDR);
      const g = bind(pipe, uniform([w, h, 0, 0]), hdr);
      await ctx.measure({ name: `panini, ${kind === "catmull" ? "Catmull-Rom" : "bilinear"}`, params: { output: `${w}x${h}` }, encode: (enc, t) => draw(enc, t, "panini", pipe, g, hdrOut) });
    }
    // Screen-space lens flare.
    const thresholdP = fullscreen("threshold", HDR);
    const ghostsP = fullscreen("ghosts", HDR);
    const streakP = fullscreen("streak", HDR);
    const compositeP = fullscreen("composite", HDR, { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "one", dstFactor: "one" } });
    for (const [label, div] of [["quarter", 4], ["half", 2]] as const) {
      const rw = Math.ceil(w / div);
      const rh = Math.ceil(h / div);
      const a = tex(rw, rh, HDR);
      const b = tex(rw, rh, HDR);
      const u = uniform([rw, rh, 0, 0]);
      const u2 = uniform([rw, rh, 1, 0]);
      const gThreshold = bind(thresholdP, uniform([w, h, 0, 0]), hdr);
      const gGhosts = bind(ghostsP, u, a);
      const gStreak1 = bind(streakP, u, b);
      const gStreak2 = bind(streakP, u2, a);
      const gComposite = bind(compositeP, uniform([w, h, 0, 0]), b);
      await ctx.measure({
        name: "SSLF",
        params: { resolution: label, size: `${rw}x${rh}`, output: `${w}x${h}` },
        encode(enc, t) {
          draw(enc, t, "threshold", thresholdP, gThreshold, a);
          draw(enc, t, "ghosts", ghostsP, gGhosts, b);
          draw(enc, t, "streak", streakP, gStreak1, a);
          draw(enc, t, "streak", streakP, gStreak2, b);
          draw(enc, t, "composite", compositeP, gComposite, hdrOut, "load");
        },
      });
    }
    // Lens flares: occlusion then the draw.
    const r = rng(785);
    const flares = new Float32Array(64 * 4);
    for (let i = 0; i < 64; i++) flares.set([range(r, 0.05, 0.95), range(r, 0.05, 0.95), 0.01, range(r, 0.3, 0.9)], i * 4);
    const flareBuf = buffer(device, flares.byteLength, GPUBufferUsage.STORAGE, flares);
    const occlusion = buffer(device, 64 * 16 * 4, GPUBufferUsage.STORAGE);
    const flm = await shader(device, FLARE_WGSL, "post flares");
    const occlude = device.createComputePipeline({ layout: "auto", compute: { module: flm, entryPoint: "occlude" } });
    const flareDraw = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: flm, entryPoint: "vs" },
      fragment: { module: flm, entryPoint: "fs", targets: [{ format: HDR, blend: { color: { srcFactor: "one", dstFactor: "one" }, alpha: { srcFactor: "one", dstFactor: "one" } } }] },
    });
    const occGroup = device.createBindGroup({
      layout: occlude.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: flareBuf } },
        { binding: 1, resource: depth.createView() },
        { binding: 2, resource: { buffer: occlusion } },
      ],
    });
    const drawGroup = device.createBindGroup({
      layout: flareDraw.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: flareBuf } },
        { binding: 3, resource: { buffer: occlusion } },
      ],
    });
    await ctx.measure({
      name: "lens flares (occlusion + draw)",
      params: { flares: 64, elements: 6, output: `${w}x${h}` },
      encode(enc, t) {
        const c = enc.beginComputePass({ timestampWrites: t.next("occlusion") });
        c.setPipeline(occlude);
        c.setBindGroup(0, occGroup);
        c.dispatchWorkgroups(64);
        c.end();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: hdrOut.createView(), loadOp: "load", storeOp: "store" }], timestampWrites: t.next("draw") });
        pass.setPipeline(flareDraw);
        pass.setBindGroup(0, drawGroup);
        pass.draw(6, 64 * 6);
        pass.end();
      },
    });

    // DBuffer: 600 decals, a third of the frame covered, overlap 2 (6.10's scene), then the resolve.
    const dm = await shader(device, DECAL_WGSL, "post decals");
    const gDepth = tex(iw, ih, "r32float");
    const gNormal = tex(iw, ih, "rgba8unorm");
    const gAlbedo = tex(iw, ih, "rgba8unorm");
    const gMaterial = tex(iw, ih, "rgba8unorm");
    {
      const enc = device.createCommandEncoder();
      for (const [t, v] of [[gDepth, [0.5, 0, 0, 0]], [gNormal, [0.5, 0.5, 1, 1]], [gAlbedo, [0.6, 0.6, 0.6, 1]], [gMaterial, [0.5, 0.5, 0, 1]]] as const) {
        enc.beginRenderPass({ colorAttachments: [{ view: t.createView(), loadOp: "clear", clearValue: v as unknown as number[], storeOp: "store" }] }).end();
      }
      device.queue.submit([enc.finish()]);
    }
    const atlasData = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < 256 * 256; i++) atlasData.set([(i * 7) & 255, (i * 13) & 255, (i * 29) & 255, i % 3 === 0 ? 0 : 200], i * 4);
    const atlas = device.createTexture({ size: [256, 256], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: atlas }, atlasData, { bytesPerRow: 1024 }, [256, 256]);
    const decalCount = 600;
    const side = Math.sqrt((2 / 3) / decalCount); // area per decal in uv² so the total is 2 × 1/3 of the frame
    const decals = new Float32Array(decalCount * 4);
    for (let i = 0; i < decalCount; i++) {
      const sw = side * range(r, 0.6, 1.4);
      const sh = (side * side) / sw;
      decals.set([range(r, 0, 1 - sw), range(r, 0, 1 - sh), sw, sh], i * 4);
    }
    const decalBuf = buffer(device, decals.byteLength, GPUBufferUsage.STORAGE, decals);
    const planes = [0, 1, 2, 3].map(() => tex(iw, ih, "rgba8unorm"));
    const outs = [0, 1, 2, 3].map(() => tex(iw, ih, "rgba8unorm"));
    const alphaBlend: GPUBlendState = { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
    const decalPipe = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: dm, entryPoint: "vs" },
      fragment: { module: dm, entryPoint: "fs", targets: planes.map(() => ({ format: "rgba8unorm" as const, blend: alphaBlend })) },
    });
    const resolvePipe = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: dm, entryPoint: "vs_fullscreen" },
      fragment: { module: dm, entryPoint: "resolve", targets: outs.map(() => ({ format: "rgba8unorm" as const })) },
    });
    const decalGroup = device.createBindGroup({
      layout: decalPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: decalBuf } },
        { binding: 1, resource: gDepth.createView() },
        { binding: 2, resource: gNormal.createView() },
        { binding: 3, resource: atlas.createView() },
        { binding: 4, resource: samp },
      ],
    });
    const resolveGroup = device.createBindGroup({
      layout: resolvePipe.getBindGroupLayout(0),
      entries: [...planes, gAlbedo, gNormal, gMaterial].map((t, binding) => ({ binding, resource: t.createView() })),
    });
    const fragments = Math.round(decals.reduce((s, _, i) => (i % 4 === 2 ? s + decals[i] * decals[i + 1] : s), 0) * iw * ih);
    await ctx.measure({
      name: "DBuffer draw",
      params: { decals: decalCount, internal: `${iw}x${ih}`, fragments },
      encode(enc, t) {
        const pass = enc.beginRenderPass({ colorAttachments: planes.map((p) => ({ view: p.createView(), loadOp: "clear" as const, storeOp: "store" as const })), timestampWrites: t.next("dbuffer") });
        pass.setPipeline(decalPipe);
        pass.setBindGroup(0, decalGroup);
        pass.draw(6, decalCount);
        pass.end();
      },
    });
    await ctx.measure({
      name: "DBuffer resolve",
      params: { internal: `${iw}x${ih}`, reads: 7, writes: 4 },
      encode(enc, t) {
        const pass = enc.beginRenderPass({ colorAttachments: outs.map((p) => ({ view: p.createView(), loadOp: "clear" as const, storeOp: "store" as const })), timestampWrites: t.next("resolve") });
        pass.setPipeline(resolvePipe);
        pass.setBindGroup(0, resolveGroup);
        pass.draw(3);
        pass.end();
      },
    });
    ctx.note("Grain's cost is the difference between the two finish rows. The DBuffer rows stand in for 6.10's estimate; the Babylon geometry configuration and PBR read need integration (S1).");
  },
};
