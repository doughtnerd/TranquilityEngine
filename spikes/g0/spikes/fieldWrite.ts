// 0784 S1: writing and merging an r8unorm 3D distance field (one 256³ clipmap) the three ways §2 names:
//   storage — compute textureStore into r8unorm (needs texture-formats-tier1);
//   buffer  — compute into a staging buffer, then copyBufferToTexture (one copy per dirty region);
//   render  — a render pass per z slice into the 3D texture, scissored to the dirty bricks.
// Each voxel takes the minimum over its brick's instances of a mesh field (a 64³ r8unorm atlas sampled trilinearly),
// bounded below by the distance to the instance's box (Lumen's rule). Scenarios: a camera cut (every brick), a scroll
// step (one slab of bricks) and 40 movers (stash read + the movers over it).
import { buffer, shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import { range, rng } from "../lib/rng.ts";

const BRICK = 8;
const REGION_STRIDE = 256;

const COMMON = /* wgsl */ `
struct Region { origin: vec4u, size: vec4u, mode: vec4u };
// origin, size: in bricks; mode: x 0 merge / 1 movers, y region index, z bytesPerRow, w staging base (u32 index)
struct Field { voxel: f32, n: u32, bricks: u32, pad: u32 };
struct Inst { center: vec4f, half: vec4f };
@group(0) @binding(0) var<uniform> region: Region;
@group(0) @binding(1) var<uniform> field: Field;
@group(0) @binding(2) var<storage, read> instances: array<Inst>;
@group(0) @binding(3) var<storage, read> brickLists: array<vec2u>;
@group(0) @binding(4) var<storage, read> listPool: array<u32>;
@group(0) @binding(5) var atlas: texture_3d<f32>;
@group(0) @binding(6) var samp: sampler;
@group(0) @binding(7) var stash: texture_3d<f32>;
@group(0) @binding(8) var<storage, read> movers: array<Inst>;

fn instDist(inst: Inst, p: vec3f) -> f32 {
  let q = (p - inst.center.xyz) / inst.half.xyz;
  let uvw = clamp(q * 0.5 + 0.5, vec3f(0.0), vec3f(1.0));
  let h = min(min(inst.half.x, inst.half.y), inst.half.z);
  let fieldD = (textureSampleLevel(atlas, samp, uvw, 0.0).r * 2.0 - 1.0) * h;
  let boxD = length(max(abs(p - inst.center.xyz) - inst.half.xyz, vec3f(0.0)));
  return max(fieldD, boxD);
}
fn voxelValue(v: vec3u) -> f32 {
  let p = (vec3f(v) + 0.5) * field.voxel;
  var d = 4.0 * field.voxel;
  if (region.mode.x == 0u) {
    let b = v / ${BRICK}u;
    let l = brickLists[b.x + b.y * field.bricks + b.z * field.bricks * field.bricks];
    for (var k = 0u; k < l.y; k++) { d = min(d, instDist(instances[listPool[l.x + k]], p)); }
  } else {
    d = (textureLoad(stash, v, 0).r * 8.0 - 4.0) * field.voxel;
    for (var k = 0u; k < 2u; k++) { d = min(d, instDist(movers[region.mode.y * 2u + k], p)); }
  }
  return clamp(d / field.voxel, -4.0, 4.0) / 8.0 + 0.5;
}`;

const STORAGE_WGSL = /* wgsl */ `${COMMON}
@group(0) @binding(9) var out: texture_storage_3d<r8unorm, write>;
@compute @workgroup_size(2, 8, 8) fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) l: vec3u) {
  let base = (region.origin.xyz + wg) * ${BRICK}u + vec3u(l.x * 4u, l.y, l.z);
  for (var i = 0u; i < 4u; i++) { let v = base + vec3u(i, 0u, 0u); textureStore(out, v, vec4f(voxelValue(v))); }
}`;

const BUFFER_WGSL = /* wgsl */ `${COMMON}
@group(0) @binding(9) var<storage, read_write> staging: array<u32>;
@compute @workgroup_size(2, 8, 8) fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_id) l: vec3u) {
  let local = wg * ${BRICK}u + vec3u(l.x * 4u, l.y, l.z);
  let base = region.origin.xyz * ${BRICK}u + local;
  var packed = 0u;
  for (var i = 0u; i < 4u; i++) { packed |= u32(round(voxelValue(base + vec3u(i, 0u, 0u)) * 255.0)) << (8u * i); }
  let rows = region.size.y * ${BRICK}u;
  let byteOffset = local.z * region.mode.z * rows + local.y * region.mode.z + local.x;
  staging[region.mode.w + byteOffset / 4u] = packed;
}`;

const RENDER_WGSL = /* wgsl */ `${COMMON}
struct VOut { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) z: u32 };
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) z: u32) -> VOut {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VOut;
  o.pos = vec4f(q * 2.0 - 1.0, 0.0, 1.0);
  o.z = z;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f { return vec4f(voxelValue(vec3u(vec2u(i.pos.xy), i.z))); }`;

interface Region {
  origin: [number, number, number];
  size: [number, number, number];
  mode: 0 | 1;
}

export const fieldWrite: Spike = {
  id: "fieldWrite",
  title: "r8unorm 3D field: three ways to write it, and merges",
  adr: "0784 S1",
  answers: [
    "0784 S1: the three ways to write r8unorm 3D (compute storage with texture-formats-tier1, render passes into slices, staging buffer + copyBufferToTexture)",
    "0784 S1: the merge at a scroll step, 40 movers and a camera cut (§10: 0.3 ms walking, ≤ 1.0 ms a frame on a cut)",
  ],
  async run(ctx) {
    const { device } = ctx;
    const n = ctx.pick(256, 64);
    const bricks = n / BRICK;
    const voxel = 51.2 / n; // clipmap 0: 51.2 m across (0.2 m voxels at 256³)
    const r = rng(784);
    // Instances: a dense block of buildings, props and cars inside clipmap 0.
    const instCount = ctx.pick(2000, 300);
    const inst = new Float32Array(instCount * 8);
    for (let i = 0; i < instCount; i++) {
      const hx = range(r, 0.3, 4);
      const hy = range(r, 0.3, 6);
      const hz = range(r, 0.3, 4);
      inst.set([range(r, 0, 51.2), range(r, 0, 20), range(r, 0, 51.2), 1, hx, hy, hz, 0], i * 8);
    }
    // Brick lists: instances whose box (grown by 4 voxels) overlaps the brick; at most 16 a brick.
    const lists: number[][] = Array.from({ length: bricks ** 3 }, () => []);
    const brickSize = BRICK * voxel;
    const margin = 4 * voxel;
    for (let i = 0; i < instCount; i++) {
      const c = inst.subarray(i * 8, i * 8 + 3);
      const hh = inst.subarray(i * 8 + 4, i * 8 + 7);
      const lo = [0, 1, 2].map((k) => Math.max(0, Math.floor((c[k] - hh[k] - margin) / brickSize)));
      const hi = [0, 1, 2].map((k) => Math.min(bricks - 1, Math.floor((c[k] + hh[k] + margin) / brickSize)));
      for (let z = lo[2]; z <= hi[2]; z++)
        for (let y = lo[1]; y <= hi[1]; y++)
          for (let x = lo[0]; x <= hi[0]; x++) {
            const l = lists[x + y * bricks + z * bricks * bricks];
            if (l.length < 16) l.push(i);
          }
    }
    const offsets = new Uint32Array(bricks ** 3 * 2);
    const poolData: number[] = [];
    lists.forEach((l, b) => {
      offsets[b * 2] = poolData.length;
      offsets[b * 2 + 1] = l.length;
      poolData.push(...l);
    });
    const meanPerBrick = poolData.length / lists.length;
    ctx.fact("field", `${n}^3 r8unorm, ${voxel.toFixed(3)} m voxels`);
    ctx.fact("instances", instCount);
    ctx.fact("meanInstancesPerBrick", Number(meanPerBrick.toFixed(2)));
    // A 64³ mesh-field atlas: a rounded box, −1..1 over its half-size.
    const A = 64;
    const atlasData = new Uint8Array(A * A * A);
    for (let z = 0; z < A; z++)
      for (let y = 0; y < A; y++)
        for (let x = 0; x < A; x++) {
          const q = [x, y, z].map((v) => Math.abs(((v + 0.5) / A) * 2 - 1) - 0.8);
          const outside = Math.hypot(...q.map((v) => Math.max(v, 0)));
          const d = outside + Math.min(Math.max(q[0], q[1], q[2]), 0) - 0.1;
          atlasData[x + y * A + z * A * A] = Math.round(Math.min(Math.max(d * 0.5 + 0.5, 0), 1) * 255);
        }
    const atlas = device.createTexture({ size: [A, A, A], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: atlas }, atlasData, { bytesPerRow: A, rowsPerImage: A }, [A, A, A]);
    const fieldUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
    const hasStorage = ctx.features.has("texture-formats-tier1");
    const target = device.createTexture({ size: [n, n, n], dimension: "3d", format: "r8unorm", usage: fieldUsage | (hasStorage ? GPUTextureUsage.STORAGE_BINDING : 0) });
    const stash = device.createTexture({ size: [n, n, n], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const movers = new Float32Array(80 * 8);
    // Regions: the cut (everything), a scroll slab (one brick layer), and 40 movers of 2 × 2 × 2 bricks.
    const scenarios: { name: string; regions: Region[] }[] = [
      { name: "camera cut", regions: [{ origin: [0, 0, 0], size: [bricks, bricks, bricks], mode: 0 }] },
      { name: "scroll step", regions: [{ origin: [0, 0, bricks - 1], size: [bricks, bricks, 1], mode: 0 }] },
      { name: "40 movers", regions: [] },
    ];
    for (let m = 0; m < 40; m++) {
      const o: [number, number, number] = [Math.floor(r() * (bricks - 2)), 0, Math.floor(r() * (bricks - 2))];
      scenarios[2].regions.push({ origin: o, size: [2, 2, 2], mode: 1 });
      for (let k = 0; k < 2; k++) movers.set([(o[0] + 1) * brickSize, range(r, 0.5, 1.5), (o[2] + 1) * brickSize, 1, 2.2, 0.8, 1, 0], (m * 2 + k) * 8);
    }
    const allRegions = scenarios.flatMap((s) => s.regions);
    const regionData = new Uint32Array((allRegions.length * REGION_STRIDE) / 4);
    let stagingBytes = 0;
    const stagingBase: number[] = [];
    allRegions.forEach((reg, i) => {
      const bytesPerRow = Math.ceil((reg.size[0] * BRICK) / 256) * 256;
      const size = bytesPerRow * reg.size[1] * BRICK * reg.size[2] * BRICK;
      stagingBase.push(stagingBytes);
      const moverIndex = scenarios[2].regions.indexOf(reg);
      regionData.set([...reg.origin, 0, ...reg.size, 0, reg.mode, Math.max(moverIndex, 0), bytesPerRow, stagingBytes / 4], (i * REGION_STRIDE) / 4);
      stagingBytes += size;
    });
    const regionBuf = buffer(device, regionData.byteLength, GPUBufferUsage.UNIFORM, regionData);
    const fieldBuf = buffer(device, 16, GPUBufferUsage.UNIFORM, new Uint32Array([0, n, bricks, 0]));
    device.queue.writeBuffer(fieldBuf, 0, new Float32Array([voxel]));
    const instBuf = buffer(device, inst.byteLength, GPUBufferUsage.STORAGE, inst);
    const listBuf = buffer(device, offsets.byteLength, GPUBufferUsage.STORAGE, offsets);
    const poolBuf = buffer(device, Math.max(4, poolData.length * 4), GPUBufferUsage.STORAGE, new Uint32Array(poolData.length ? poolData : [0]));
    const moverBuf = buffer(device, movers.byteLength, GPUBufferUsage.STORAGE, movers);
    const staging = buffer(device, stagingBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    ctx.fact("stagingBytes", stagingBytes);
    const samp = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    const vis = GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT;
    const common: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: vis, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 48 } },
      { binding: 1, visibility: vis, buffer: { type: "uniform" } },
      { binding: 2, visibility: vis, buffer: { type: "read-only-storage" } },
      { binding: 3, visibility: vis, buffer: { type: "read-only-storage" } },
      { binding: 4, visibility: vis, buffer: { type: "read-only-storage" } },
      { binding: 5, visibility: vis, texture: { viewDimension: "3d" } },
      { binding: 6, visibility: vis, sampler: {} },
      { binding: 7, visibility: vis, texture: { viewDimension: "3d" } },
      { binding: 8, visibility: vis, buffer: { type: "read-only-storage" } },
    ];
    const commonResources: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: regionBuf, size: 48 } },
      { binding: 1, resource: { buffer: fieldBuf } },
      { binding: 2, resource: { buffer: instBuf } },
      { binding: 3, resource: { buffer: listBuf } },
      { binding: 4, resource: { buffer: poolBuf } },
      { binding: 5, resource: atlas.createView() },
      { binding: 6, resource: samp },
      { binding: 7, resource: stash.createView() },
      { binding: 8, resource: { buffer: moverBuf } },
    ];
    const writers: { name: string; available: boolean | string; make(): Promise<(enc: GPUCommandEncoder, t: { next(l: string): GPUComputePassTimestampWrites | undefined }, regions: number[]) => void> }[] = [
      {
        name: "storage",
        available: hasStorage || "texture-formats-tier1 not exposed (no r8unorm storage writes)",
        async make() {
          const layout = device.createBindGroupLayout({ entries: [...common, { binding: 9, visibility: GPUShaderStage.COMPUTE, storageTexture: { format: "r8unorm", access: "write-only", viewDimension: "3d" } }] });
          const pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module: await shader(device, STORAGE_WGSL, "field storage"), entryPoint: "main" } });
          const group = device.createBindGroup({ layout, entries: [...commonResources, { binding: 9, resource: target.createView() }] });
          return (enc, t, regions) => {
            const pass = enc.beginComputePass({ timestampWrites: t.next("merge") });
            pass.setPipeline(pipeline);
            for (const i of regions) {
              pass.setBindGroup(0, group, [i * REGION_STRIDE]);
              pass.dispatchWorkgroups(...allRegions[i].size);
            }
            pass.end();
          };
        },
      },
      {
        name: "buffer + copy",
        available: true,
        async make() {
          const layout = device.createBindGroupLayout({ entries: [...common, { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } }] });
          const pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module: await shader(device, BUFFER_WGSL, "field buffer"), entryPoint: "main" } });
          const group = device.createBindGroup({ layout, entries: [...commonResources, { binding: 9, resource: { buffer: staging } }] });
          return (enc, t, regions) => {
            const pass = enc.beginComputePass({ timestampWrites: t.next("merge") });
            pass.setPipeline(pipeline);
            for (const i of regions) {
              pass.setBindGroup(0, group, [i * REGION_STRIDE]);
              pass.dispatchWorkgroups(...allRegions[i].size);
            }
            pass.end();
            for (const i of regions) {
              const reg = allRegions[i];
              const bytesPerRow = Math.ceil((reg.size[0] * BRICK) / 256) * 256;
              enc.copyBufferToTexture(
                { buffer: staging, offset: stagingBase[i], bytesPerRow, rowsPerImage: reg.size[1] * BRICK },
                { texture: target, origin: reg.origin.map((v) => v * BRICK) as [number, number, number] },
                reg.size.map((v) => v * BRICK) as [number, number, number],
              );
            }
          };
        },
      },
      {
        name: "render slices",
        available: true,
        async make() {
          const layout = device.createBindGroupLayout({ entries: common });
          const module = await shader(device, RENDER_WGSL, "field render");
          const pipeline = device.createRenderPipeline({
            layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
            vertex: { module, entryPoint: "vs" },
            fragment: { module, entryPoint: "fs", targets: [{ format: "r8unorm" }] },
          });
          const group = device.createBindGroup({ layout, entries: commonResources });
          const view = target.createView();
          return (enc, t, regions) => {
            for (const i of regions) {
              const reg = allRegions[i];
              for (let z = reg.origin[2] * BRICK; z < (reg.origin[2] + reg.size[2]) * BRICK; z++) {
                const pass = enc.beginRenderPass({ colorAttachments: [{ view, depthSlice: z, loadOp: "load", storeOp: "store" }], timestampWrites: t.next("merge") });
                pass.setPipeline(pipeline);
                pass.setBindGroup(0, group, [i * REGION_STRIDE]);
                pass.setScissorRect(reg.origin[0] * BRICK, reg.origin[1] * BRICK, reg.size[0] * BRICK, reg.size[1] * BRICK);
                pass.draw(3, 1, 0, z);
                pass.end();
              }
            }
          };
        },
      },
    ];
    let index = 0;
    const regionIndex = scenarios.map((s) => s.regions.map(() => index++));
    for (const writer of writers) {
      if (writer.available !== true) {
        ctx.skip(`${writer.name}`, String(writer.available));
        continue;
      }
      let encodeWriter: Awaited<ReturnType<typeof writer.make>>;
      try {
        encodeWriter = await writer.make();
      } catch (e) {
        ctx.skip(writer.name, `setup failed: ${(e as Error).message}`);
        continue;
      }
      for (const [si, s] of scenarios.entries()) {
        const voxels = s.regions.reduce((sum, reg) => sum + reg.size[0] * reg.size[1] * reg.size[2] * BRICK ** 3, 0);
        await ctx.measure({
          name: `${s.name} (${writer.name})`,
          params: { field: `${n}^3`, regions: s.regions.length, voxels },
          work: { unit: "Mvoxels", count: voxels / 1e6 },
          encode: (enc, t) => encodeWriter(enc, t, regionIndex[si]),
        });
      }
    }
    ctx.note("buffer + copy: GPU time covers the compute pass only (copies run outside passes); compare its cpuMs to the others'.");
    ctx.note("Instances are boxes sampling one 64³ rounded-box field; a real merge reads per-mesh atlas boxes (same cost shape).");
  },
};
