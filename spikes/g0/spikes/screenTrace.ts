// 0783's screen traces: the depth chain (nearest and farthest view depth, rg32float, 6 levels at internal resolution)
// and a march from every pixel toward a light through it, with the thickness rule (0.05 m growing to 0.25 m along
// the ray before M6). Linear marches at 16/24/32 steps and a hierarchical march that skips empty space on the chain.
// The scene is analytic: a street canyon with 96 boxes (cars, kiosks) and 64 lights.
import { buffer, HASH_WGSL, shader, STORAGE } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import { range, rng } from "../lib/rng.ts";

const LEVELS = 6;
const BOXES = 96;
const LIGHTS = 64;

const COMMON = /* wgsl */ `${HASH_WGSL}
struct Params { size: vec4f, cam: vec4f, counts: vec4u };
// size: width, height, near, far; cam: tan(fov/2), aspect; counts: steps, frame, hierarchical, -
@group(0) @binding(0) var<uniform> p: Params;
fn viewDir(px: vec2f) -> vec3f {
  let ndc = px / p.size.xy * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  return vec3f(ndc.x * p.cam.x * p.cam.y, ndc.y * p.cam.x, -1.0);
}
fn project(v: vec3f) -> vec3f {
  // Screen pixel and view depth of a view-space point.
  let z = -v.z;
  let ndc = vec2f(v.x / (z * p.cam.x * p.cam.y), v.y / (z * p.cam.x));
  return vec3f((ndc * vec2f(0.5, -0.5) + 0.5) * p.size.xy, z);
}`;

const SCENE_WGSL = /* wgsl */ `${COMMON}
@group(0) @binding(1) var<storage, read> boxes: array<vec4f>; // pairs: min, max
@group(0) @binding(2) var depth: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (f32(g.x) >= p.size.x || f32(g.y) >= p.size.y) { return; }
  let d = viewDir(vec2f(g.xy) + 0.5);
  var t = p.size.w;
  if (d.y < 0.0) { t = min(t, -1.7 / d.y); }
  t = min(t, 12.0 / max(abs(d.x), 1e-4));
  for (var i = 0u; i < ${BOXES}u; i++) {
    let lo = boxes[2u * i].xyz;
    let hi = boxes[2u * i + 1u].xyz;
    let a = (lo - vec3f(0.0)) / d;
    let b = (hi - vec3f(0.0)) / d;
    let tn = max(max(min(a.x, b.x), min(a.y, b.y)), min(a.z, b.z));
    let tf = min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z));
    if (tn <= tf && tn > 0.0) { t = min(t, tn); }
  }
  textureStore(depth, g.xy, vec4f(t * -d.z));
}`;

const CHAIN_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rg32float, write>;
@compute @workgroup_size(8, 8) fn first(@builtin(global_invocation_id) g: vec3u) {
  let size = textureDimensions(dst);
  if (g.x >= size.x || g.y >= size.y) { return; }
  let z = textureLoad(src, g.xy, 0).r;
  textureStore(dst, g.xy, vec4f(z, z, 0.0, 0.0));
}
@compute @workgroup_size(8, 8) fn reduce(@builtin(global_invocation_id) g: vec3u) {
  let size = textureDimensions(dst);
  if (g.x >= size.x || g.y >= size.y) { return; }
  let last = textureDimensions(src) - 1u;
  var near = 1e9;
  var far = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let s = textureLoad(src, min(g.xy * 2u + vec2u(k & 1u, k >> 1u), last), 0).rg;
    near = min(near, s.x);
    far = max(far, s.y);
  }
  textureStore(dst, g.xy, vec4f(near, far, 0.0, 0.0));
}`;

const TRACE_WGSL = /* wgsl */ `${COMMON}
@group(0) @binding(1) var<storage, read> lights: array<vec4f>;
@group(0) @binding(2) var chain: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> outcome: array<atomic<u32>, 4>; // blocked, clear, unknown, steps
var<workgroup> local: array<atomic<u32>, 4>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li < 4u) { atomicStore(&local[li], 0u); }
  workgroupBarrier();
  let inside = f32(g.x) < p.size.x && f32(g.y) < p.size.y;
  var result = 3u; // none
  var steps = 0u;
  if (inside) {
    let z = textureLoad(chain, g.xy, 0).r;
    let d = viewDir(vec2f(g.xy) + 0.5);
    let origin = d * z * 1.0 - normalize(d) * 0.02; // nudged toward the camera (normal offset stand-in)
    let seed = pcg(g.x * 7919u + g.y * 104729u + p.counts.y);
    let light = lights[pcg(seed) % ${LIGHTS}u].xyz;
    let a = project(origin);
    var goal = light;
    if (-goal.z < p.size.z) { // clip the segment at the near plane
      let s = (-p.size.z - origin.z) / (goal.z - origin.z);
      goal = origin + (goal - origin) * s * 0.999;
    }
    let b = project(goal);
    let n = p.counts.x;
    let jitter = rand01(seed);
    result = 1u; // clear unless found otherwise
    if (p.counts.z == 0u) {
      for (var i = 0u; i < n; i++) {
        steps++;
        let t = (f32(i) + jitter) / f32(n);
        let s = mix(a.xy, b.xy, t);
        if (any(s < vec2f(0.0)) || any(s >= p.size.xy)) { result = 2u; break; }
        let rz = 1.0 / mix(1.0 / a.z, 1.0 / b.z, t); // perspective-correct depth
        let sz = textureLoad(chain, vec2u(s), 0).r;
        let thickness = mix(0.05, 0.25, t);
        if (rz > sz + 0.01) {
          if (rz - sz < thickness) { result = 0u; break; }
          result = 2u; break; // passed behind a surface: unknown from here
        }
      }
    } else {
      // Hierarchical: in front of a cell's nearest depth, step to the cell's far edge and go up a level.
      var lvl = 0u;
      var t = jitter / f32(n);
      let segPx = max(length(b.xy - a.xy), 1.0);
      for (var i = 0u; i < n && t < 1.0; i++) {
        steps++;
        let s = mix(a.xy, b.xy, t);
        if (any(s < vec2f(0.0)) || any(s >= p.size.xy)) { result = 2u; break; }
        let rz = 1.0 / mix(1.0 / a.z, 1.0 / b.z, t);
        let cell = exp2(f32(lvl));
        let near = textureLoad(chain, vec2u(s / cell), i32(lvl)).r;
        if (rz < near) {
          t += cell / segPx;
          lvl = min(lvl + 1u, ${LEVELS - 1}u);
        } else if (lvl > 0u) {
          lvl -= 1u;
        } else {
          let thickness = mix(0.05, 0.25, t);
          if (rz - near < thickness) { result = 0u; } else { result = 2u; }
          break;
        }
      }
    }
  }
  if (result < 3u) { atomicAdd(&local[result], 1u); atomicAdd(&local[3], steps); }
  workgroupBarrier();
  if (li < 4u) { atomicAdd(&outcome[li], atomicLoad(&local[li])); }
}`;

export const screenTrace: Spike = {
  id: "screenTrace",
  title: "Screen-space traces on a depth chain",
  adr: "0783 S2",
  answers: [
    "0783 S2: the depth chain at 960p (§9: 0.15 ms) and the march (§9: 0.8 ms before M6), step counts 16/24/32",
    "0783 S2: how many rays the thickness rule answers blocked / clear / unknown on a street scene",
  ],
  async run(ctx) {
    const { device } = ctx;
    const [w, h] = ctx.pick([1707, 960], [427, 240]);
    const r = rng(7832);
    const boxes = new Float32Array(BOXES * 8);
    for (let i = 0; i < BOXES; i++) {
      const x = range(r, -10, 10);
      const z = range(r, -120, -3);
      const sx = range(r, 0.8, 2.5);
      const sy = range(r, 0.8, 3);
      const sz = range(r, 1, 4.5);
      boxes.set([x, -1.7, z, 0, x + sx, -1.7 + sy, z + sz, 0], i * 8);
    }
    const lights = new Float32Array(LIGHTS * 4);
    for (let i = 0; i < LIGHTS; i++) lights.set([range(r, -11, 11), range(r, 0, 6), range(r, -80, -2), 0], i * 4);
    const params = new ArrayBuffer(48);
    new Float32Array(params, 0, 8).set([w, h, 0.1, 200, Math.tan(Math.PI / 6), w / h, 0, 0]);
    const u = buffer(device, 48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, new Uint8Array(params));
    const boxBuf = buffer(device, boxes.byteLength, GPUBufferUsage.STORAGE, boxes);
    const lightBuf = buffer(device, lights.byteLength, GPUBufferUsage.STORAGE, lights);
    const depth = device.createTexture({ size: [w, h], format: "r32float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    const chain = device.createTexture({ size: [w, h], mipLevelCount: LEVELS, format: "rg32float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    const scene = device.createComputePipeline({ layout: "auto", compute: { module: await shader(device, SCENE_WGSL, "screenTrace scene"), entryPoint: "main" } });
    {
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(scene);
      pass.setBindGroup(0, device.createBindGroup({ layout: scene.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: boxBuf } }, { binding: 2, resource: depth.createView() }] }));
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
      pass.end();
      device.queue.submit([enc.finish()]);
    }
    const cm = await shader(device, CHAIN_WGSL, "screenTrace chain");
    const first = device.createComputePipeline({ layout: "auto", compute: { module: cm, entryPoint: "first" } });
    const reduce = device.createComputePipeline({ layout: "auto", compute: { module: cm, entryPoint: "reduce" } });
    const chainSteps = Array.from({ length: LEVELS }, (_, l) => {
      const pipeline = l === 0 ? first : reduce;
      return {
        pipeline,
        group: device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: l === 0 ? depth.createView() : chain.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) },
            { binding: 1, resource: chain.createView({ baseMipLevel: l, mipLevelCount: 1 }) },
          ],
        }),
        x: Math.ceil(Math.max(1, w >> l) / 8),
        y: Math.ceil(Math.max(1, h >> l) / 8),
      };
    });
    let bytes = 0;
    for (let l = 0; l < LEVELS; l++) bytes += Math.max(1, w >> l) * Math.max(1, h >> l) * 8;
    await ctx.measure({
      name: "depth chain",
      params: { internal: `${w}x${h}`, levels: LEVELS, bytes },
      encode(enc, t) {
        const pass = enc.beginComputePass({ timestampWrites: t.next("chain") });
        for (const s of chainSteps) {
          pass.setPipeline(s.pipeline);
          pass.setBindGroup(0, s.group);
          pass.dispatchWorkgroups(s.x, s.y);
        }
        pass.end();
      },
    });
    const trace = device.createComputePipeline({ layout: "auto", compute: { module: await shader(device, TRACE_WGSL, "screenTrace trace"), entryPoint: "main" } });
    const outcome = buffer(device, 16, STORAGE);
    const traceGroup = device.createBindGroup({
      layout: trace.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: u } },
        { binding: 1, resource: { buffer: lightBuf } },
        { binding: 2, resource: chain.createView() },
        { binding: 3, resource: { buffer: outcome } },
      ],
    });
    const cases: [number, boolean][] = [[16, false], [24, false], [32, false], [16, true], [32, true]];
    for (const [steps, hier] of cases) {
      await ctx.measure({
        name: hier ? "trace, hierarchical" : "trace, linear",
        params: { steps, rays: w * h },
        work: { unit: "Mrays", count: (w * h) / 1e6 },
        encode(enc, t) {
          device.queue.writeBuffer(u, 32, new Uint32Array([steps, 0, hier ? 1 : 0, 0]));
          enc.clearBuffer(outcome);
          const pass = enc.beginComputePass({ timestampWrites: t.next("trace") });
          pass.setPipeline(trace);
          pass.setBindGroup(0, traceGroup);
          pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
          pass.end();
        },
        async check() {
          const dst = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
          const enc = device.createCommandEncoder();
          enc.copyBufferToBuffer(outcome, 0, dst, 0, 16);
          device.queue.submit([enc.finish()]);
          await dst.mapAsync(GPUMapMode.READ);
          const [blocked, clear, unknown, total] = new Uint32Array(dst.getMappedRange().slice(0));
          dst.destroy();
          const rays = blocked + clear + unknown;
          return { blocked: blocked / rays, clear: clear / rays, unknown: unknown / rays, meanSteps: total / rays };
        },
      });
    }
    ctx.note("One ray per internal pixel (0783 `medium` traces one ray per pixel). Leak and false-shadow captures in the night city need integration.");
  },
};
