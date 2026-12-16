// 0784 S2: rays a millisecond through four camera clipmaps of N³ r8unorm (N = 256, 192, 128), each with a quarter-
// resolution coarse field for skipping empty space (mip 2's role), on an analytic city (ground and buildings):
//   0783's shadow rays (one per 960p pixel, 64 and 32 steps, any hit, cone soft shadow);
//   radiance rays of 16 m (screen probes) and 205 m (world probes);
//   and dense against sparse: the same field read through a brick page table (one more load a step).
import { buffer, HASH_WGSL, shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import type { Value } from "../lib/report.ts";

const CLIPMAPS = 4;
const EXTENT0 = 51.2;

const CITY_WGSL = /* wgsl */ `${HASH_WGSL}
fn sdBox(p: vec3f, c: vec3f, h: vec3f) -> f32 {
  let q = abs(p - c) - h;
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}
fn cityDist(p: vec3f) -> f32 {
  var d = p.y;
  let cell = vec2i(floor(p.xz / 40.0));
  for (var dz = -1; dz <= 1; dz++) {
    for (var dx = -1; dx <= 1; dx++) {
      let c = cell + vec2i(dx, dz);
      let h = pcg((u32(c.x + 4096) * 73856093u) ^ (u32(c.y + 4096) * 19349663u));
      let r1 = f32(h & 255u) / 255.0;
      let r2 = f32((h >> 8u) & 255u) / 255.0;
      let r3 = f32((h >> 16u) & 255u) / 255.0;
      let half = vec3f(5.0 + 10.0 * r1, 4.0 + 30.0 * r2 * r2, 5.0 + 10.0 * r3);
      let centre = vec3f((f32(c.x) + 0.5) * 40.0, half.y, (f32(c.y) + 0.5) * 40.0);
      d = min(d, sdBox(p, centre, half));
    }
  }
  return d;
}`;

const FILL_WGSL = /* wgsl */ `${CITY_WGSL}
struct Fill { n: u32, bytesPerRow: u32, extent: f32, range: f32, origin: vec4f };
@group(0) @binding(0) var<uniform> f: Fill;
@group(0) @binding(1) var<storage, read_write> staging: array<u32>;
@compute @workgroup_size(4, 8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let x0 = g.x * 4u;
  if (x0 >= f.n || g.y >= f.n || g.z >= f.n) { return; }
  let voxel = f.extent / f32(f.n);
  var packed = 0u;
  for (var i = 0u; i < 4u; i++) {
    let p = f.origin.xyz + (vec3f(f32(x0 + i), f32(g.y), f32(g.z)) + 0.5) * voxel;
    let v = clamp(cityDist(p) / (f.range * voxel), -1.0, 1.0) * 0.5 + 0.5;
    packed |= u32(round(v * 255.0)) << (8u * i);
  }
  staging[(g.z * f.n * f.bytesPerRow + g.y * f.bytesPerRow + x0) / 4u] = packed;
}
@group(0) @binding(2) var table: texture_storage_3d<r32uint, write>;
@compute @workgroup_size(4, 4, 4) fn pages(@builtin(global_invocation_id) g: vec3u) {
  let nb = f.n / 8u;
  if (any(g >= vec3u(nb))) { return; }
  let brick = f.extent / f32(nb);
  let c = f.origin.xyz + (vec3f(g) + 0.5) * brick;
  textureStore(table, g, vec4u(select(1u, 0u, abs(cityDist(c)) > brick)));
}`;

const TRACE_WGSL = /* wgsl */ `${HASH_WGSL}
struct Params { cam: vec4f, counts: vec4u, extents: vec4f, misc: vec4f };
// cam: camera position; counts: rays, max steps, kind (0 shadow, 1 radiance), sparse; extents: clipmap widths (m);
// misc: x n (voxels a side), y max radiance distance, z rays a row
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var f0: texture_3d<f32>;
@group(0) @binding(3) var f1: texture_3d<f32>;
@group(0) @binding(4) var f2: texture_3d<f32>;
@group(0) @binding(5) var f3: texture_3d<f32>;
@group(0) @binding(6) var c0: texture_3d<f32>;
@group(0) @binding(7) var c1: texture_3d<f32>;
@group(0) @binding(8) var c2: texture_3d<f32>;
@group(0) @binding(9) var c3: texture_3d<f32>;
@group(0) @binding(10) var t0: texture_3d<u32>;
@group(0) @binding(11) var t1: texture_3d<u32>;
@group(0) @binding(12) var t2: texture_3d<u32>;
@group(0) @binding(13) var t3: texture_3d<u32>;
@group(0) @binding(14) var<storage, read_write> out: array<atomic<u32>, 4>; // blocked/hit, clear/miss, unknown, steps
var<workgroup> local: array<atomic<u32>, 4>;

fn clipFor(q: vec3f) -> u32 {
  let a = abs(q - p.cam.xyz);
  let m = max(a.x, max(a.y, a.z));
  for (var k = 0u; k < ${CLIPMAPS}u; k++) { if (m < p.extents[k] * 0.48) { return k; } }
  return ${CLIPMAPS}u;
}
fn uvw(k: u32, q: vec3f) -> vec3f { return (q - p.cam.xyz) / p.extents[k] + 0.5; }
fn fine(k: u32, q: vec3f) -> f32 {
  let u = uvw(k, q);
  var v = 0.0;
  switch k {
    case 0u: { v = textureSampleLevel(f0, samp, u, 0.0).r; }
    case 1u: { v = textureSampleLevel(f1, samp, u, 0.0).r; }
    case 2u: { v = textureSampleLevel(f2, samp, u, 0.0).r; }
    default: { v = textureSampleLevel(f3, samp, u, 0.0).r; }
  }
  return (v * 2.0 - 1.0) * 4.0 * p.extents[k] / p.misc.x;
}
fn coarse(k: u32, q: vec3f) -> f32 {
  let u = uvw(k, q);
  var v = 0.0;
  switch k {
    case 0u: { v = textureSampleLevel(c0, samp, u, 0.0).r; }
    case 1u: { v = textureSampleLevel(c1, samp, u, 0.0).r; }
    case 2u: { v = textureSampleLevel(c2, samp, u, 0.0).r; }
    default: { v = textureSampleLevel(c3, samp, u, 0.0).r; }
  }
  return (v * 2.0 - 1.0) * 16.0 * p.extents[k] / p.misc.x; // ±4 coarse voxels of 4 fine
}
fn page(k: u32, q: vec3f) -> u32 {
  let nb = u32(p.misc.x) / 8u;
  let b = min(vec3u(uvw(k, q) * f32(nb)), vec3u(nb - 1u));
  switch k {
    case 0u: { return textureLoad(t0, b, 0).r; }
    case 1u: { return textureLoad(t1, b, 0).r; }
    case 2u: { return textureLoad(t2, b, 0).r; }
    default: { return textureLoad(t3, b, 0).r; }
  }
}

// One step's distance: the coarse field far from surfaces, the fine one near them; through the page table if sparse.
fn distanceAt(k: u32, q: vec3f) -> f32 {
  let voxel = p.extents[k] / p.misc.x;
  let dc = coarse(k, q);
  if (dc > 8.0 * voxel) { return dc - 4.0 * voxel; }
  if (p.counts.w == 1u && page(k, q) == 0u) { return max(dc - 4.0 * voxel, voxel); }
  return fine(k, q);
}

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li < 4u) { atomicStore(&local[li], 0u); }
  workgroupBarrier();
  let ray = g.x + g.y * u32(p.misc.z);
  var result = 3u;
  var steps = 0u;
  if (ray < p.counts.x) {
    let s = pcg(ray * 2654435761u + 17u);
    var origin: vec3f;
    var dir: vec3f;
    var maxT: f32;
    if (p.counts.z == 0u) {
      // Shadow ray: a ground point within 20 m of the camera to a light within 20 m of it.
      origin = p.cam.xyz + vec3f(rand01(s) * 40.0 - 20.0, -1.65, rand01(s + 1u) * 40.0 - 20.0);
      let goal = origin + vec3f(rand01(s + 2u) * 30.0 - 15.0, 2.0 + rand01(s + 3u) * 6.0, rand01(s + 4u) * 30.0 - 15.0);
      dir = normalize(goal - origin);
      maxT = length(goal - origin);
    } else {
      // Radiance ray: from a ground point (16 m) or a world probe on a grid around the camera (205 m).
      let spread = select(20.0, 200.0, p.misc.y > 100.0);
      origin = p.cam.xyz + vec3f(rand01(s) * 2.0 * spread - spread, -1.0 + rand01(s + 5u) * 4.0, rand01(s + 1u) * 2.0 * spread - spread);
      let u = rand01(s + 2u) * 2.0 - 1.0;
      let phi = rand01(s + 3u) * 6.2831853;
      let r = sqrt(max(1.0 - u * u, 0.0));
      dir = vec3f(r * cos(phi), abs(u), r * sin(phi));
      maxT = p.misc.y;
    }
    var t = 0.1;
    var vis = 1.0;
    result = 1u;
    for (var i = 0u; i < p.counts.y; i++) {
      steps++;
      let q = origin + dir * t;
      let k = clipFor(q);
      if (k == ${CLIPMAPS}u) { result = 2u; break; }
      let voxel = p.extents[k] / p.misc.x;
      let d = distanceAt(k, q);
      let expand = min(0.5 * voxel, t * 0.1); // grows from zero at the origin (Lumen's rule)
      if (d < expand) { result = 0u; break; }
      if (p.counts.z == 0u) { vis = min(vis, d / (0.05 * t)); }
      t += max(d, 0.5 * voxel);
      if (t >= maxT) { break; }
    }
    if (result == 1u && t < maxT && steps >= p.counts.y) { result = 2u; } // ran out of steps: unknown
  }
  if (result < 3u) { atomicAdd(&local[result], 1u); atomicAdd(&local[3], steps); }
  workgroupBarrier();
  if (li < 4u) { atomicAdd(&out[li], atomicLoad(&local[li])); }
}`;

export const fieldRays: Spike = {
  id: "fieldRays",
  title: "Rays per millisecond through the global distance field",
  adr: "0784 S2 (and S1's dense vs sparse)",
  answers: [
    "0784 S2: rays a millisecond for 0783's shadow rays (1.6 M, 64 and 32 steps): §3's 1.2–2.4 ms estimate",
    "0784 S2: 16 m and 205 m radiance rays, at 256³, 192³ and 128³",
    "0784 S1: dense against sparse sampling (a page-table read at every step)",
  ],
  async run(ctx) {
    const { device } = ctx;
    const sizes = ctx.pick([256, 192, 128], [64, 32]);
    const shadowRays = ctx.pick(1707 * 960, 65536);
    const probeRays = ctx.pick(205000, 16384);
    const worldRays = ctx.pick(65536, 4096);
    const cam = [3, 1.7, 5];
    const fill = await shader(device, FILL_WGSL, "fieldRays fill");
    const fillPipe = device.createComputePipeline({ layout: "auto", compute: { module: fill, entryPoint: "main" } });
    const pagePipe = device.createComputePipeline({ layout: "auto", compute: { module: fill, entryPoint: "pages" } });
    const traceModule = await shader(device, TRACE_WGSL, "fieldRays trace");
    const trace = device.createComputePipeline({ layout: "auto", compute: { module: traceModule, entryPoint: "main" } });
    const samp = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    const out = buffer(device, 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    const extents = Array.from({ length: CLIPMAPS }, (_, k) => EXTENT0 * 2 ** k);
    ctx.fact("clipmapExtentsM", extents.join(", "));

    for (const n of sizes) {
      if (ctx.timeLeftMs() < 0) break;
      // Build the four clipmaps (fine and coarse) through a staging buffer, and the page tables.
      const textures: GPUTexture[] = [];
      const coarseTex: GPUTexture[] = [];
      const tables: GPUTexture[] = [];
      const make = (size: number) => device.createTexture({ size: [size, size, size], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const enc = device.createCommandEncoder();
      const temp: GPUBuffer[] = [];
      for (let k = 0; k < CLIPMAPS; k++) {
        const origin = cam.map((c) => c - extents[k] / 2);
        for (const [size, range, list] of [[n, 4, textures], [n / 4, 4, coarseTex]] as const) {
          const tex = make(size);
          list.push(tex);
          const bytesPerRow = Math.ceil(size / 256) * 256;
          const staging = buffer(device, bytesPerRow * size * size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
          temp.push(staging);
          const u = new ArrayBuffer(32);
          new Uint32Array(u, 0, 2).set([size, bytesPerRow]);
          new Float32Array(u, 8, 6).set([extents[k], range, origin[0], origin[1], origin[2], 0]);
          const ub = buffer(device, 32, GPUBufferUsage.UNIFORM, new Uint8Array(u));
          temp.push(ub);
          const pass = enc.beginComputePass();
          pass.setPipeline(fillPipe);
          pass.setBindGroup(0, device.createBindGroup({ layout: fillPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: { buffer: staging } }] }));
          pass.dispatchWorkgroups(Math.ceil(size / 16), Math.ceil(size / 8), Math.ceil(size / 8));
          pass.end();
          enc.copyBufferToTexture({ buffer: staging, bytesPerRow, rowsPerImage: size }, { texture: tex }, [size, size, size]);
          if (size === n) {
            const nb = n / 8;
            const table = device.createTexture({ size: [nb, nb, nb], dimension: "3d", format: "r32uint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
            tables.push(table);
            const tp = enc.beginComputePass();
            tp.setPipeline(pagePipe);
            tp.setBindGroup(0, device.createBindGroup({ layout: pagePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 2, resource: table.createView() }] }));
            tp.dispatchWorkgroups(Math.ceil(nb / 4), Math.ceil(nb / 4), Math.ceil(nb / 4));
            tp.end();
          }
        }
      }
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      temp.forEach((b) => b.destroy());
      const params = buffer(device, 64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
      const group = device.createBindGroup({
        layout: trace.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: params } },
          { binding: 1, resource: samp },
          ...textures.map((t, k) => ({ binding: 2 + k, resource: t.createView() })),
          ...coarseTex.map((t, k) => ({ binding: 6 + k, resource: t.createView() })),
          ...tables.map((t, k) => ({ binding: 10 + k, resource: t.createView() })),
          { binding: 14, resource: { buffer: out } },
        ],
      });
      const fieldBytes = CLIPMAPS * (n ** 3 + (n / 4) ** 3);
      const kinds: { name: string; kind: 0 | 1; rays: number; steps: number; maxT: number; sparse: boolean }[] = [
        { name: "shadow rays", kind: 0, rays: shadowRays, steps: 64, maxT: 0, sparse: false },
        { name: "shadow rays", kind: 0, rays: shadowRays, steps: 32, maxT: 0, sparse: false },
        { name: "radiance 16 m", kind: 1, rays: probeRays, steps: 64, maxT: 16, sparse: false },
        { name: "radiance 205 m", kind: 1, rays: worldRays, steps: 64, maxT: 205, sparse: false },
      ];
      if (n === sizes[0]) kinds.push({ name: "shadow rays, sparse", kind: 0, rays: shadowRays, steps: 64, maxT: 0, sparse: true });
      for (const k of kinds) {
        const perRow = 65535 * 64;
        const groupsX = Math.min(Math.ceil(k.rays / 64), 65535);
        const groupsY = Math.ceil(k.rays / (groupsX * 64));
        const data = new ArrayBuffer(64);
        new Float32Array(data, 0, 4).set([cam[0], cam[1], cam[2], 0]);
        new Uint32Array(data, 16, 4).set([k.rays, k.steps, k.kind, k.sparse ? 1 : 0]);
        new Float32Array(data, 32, 8).set([...extents, n, k.maxT, groupsX * 64, perRow]);
        await ctx.measure({
          name: k.name,
          params: { field: `${n}^3`, rays: k.rays, maxSteps: k.steps, ...(k.maxT ? { lengthM: k.maxT } : {}), fieldBytes },
          work: { unit: "Mrays", count: k.rays / 1e6 },
          encode(enc, t) {
            device.queue.writeBuffer(params, 0, data);
            enc.clearBuffer(out);
            const pass = enc.beginComputePass({ timestampWrites: t.next("trace") });
            pass.setPipeline(trace);
            pass.setBindGroup(0, group);
            pass.dispatchWorkgroups(groupsX, groupsY);
            pass.end();
          },
          derive(gpu): Record<string, Value> {
            // 0783's 1.6 M shadow rays at this rate.
            return k.kind === 0 && gpu ? { "ms per 1.6M rays": (gpu * 1.6e6) / k.rays } : {};
          },
          async check() {
            const dst = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
            const e = device.createCommandEncoder();
            e.copyBufferToBuffer(out, 0, dst, 0, 16);
            device.queue.submit([e.finish()]);
            await dst.mapAsync(GPUMapMode.READ);
            const [hit, clear, unknown, steps] = new Uint32Array(dst.getMappedRange().slice(0));
            dst.destroy();
            const total = hit + clear + unknown;
            return { hit: hit / total, clear: clear / total, unknown: unknown / total, meanSteps: steps / total };
          },
        });
      }
      [...textures, ...coarseTex, ...tables].forEach((t) => t.destroy());
    }
    ctx.note("Clipmaps keep Lumen's extents (51.2 m × 2^k); a smaller N means coarser voxels, not a smaller field.");
    ctx.note("Sparse = the dense data read through a brick page table, empty bricks answered by the coarse field: the indirection's cost, not sparse memory.");
  },
};
