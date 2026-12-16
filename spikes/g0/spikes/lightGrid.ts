// 0783's light grid and per-pixel stochastic sampling at 520, 1,000 and 4,000 lights, 960p internal:
//   coarse: lights into an 8× coarser grid (workgroup scan keeps indices ascending);
//   grid:   each 32-px × slice cell tests its coarse cell's lights, writes an ascending list into one pool;
//   sample: one pixel of each 2 × 2 weighs its tile's visible list and every N-th light of its cell, two reservoirs
//           (unlisted clamped to 20 %), 4 samples;
//   lists:  each 8 × 8 tile builds next frame's ascending visible list by 16 rounds of workgroup atomicMin.
// The G-buffer is analytic (a street canyon: ground and two facades), so no textures are needed.
import { buffer, HASH_WGSL, shader, STORAGE } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";
import { range, rng } from "../lib/rng.ts";

const TILE = 32;
const SLICES = 32;
const COARSE = 8;
const COARSE_CAP = 4096;
const POOL_CAP = 1 << 20;
const LIST = 16;

const WGSL = /* wgsl */ `${HASH_WGSL}
const TILE = ${TILE}u;
const SLICES = ${SLICES}u;
const COARSE = ${COARSE}u;
const CAP = ${COARSE_CAP}u;
const LIST = ${LIST}u;
struct Params { size: vec4f, cam: vec4f, counts: vec4u, tiles: vec4u };
// size: width, height, near, far; cam: tan(fov/2), aspect; counts: lights, frame, pool capacity, grid lights weighed;
// tiles: fine tiles x, y, coarse tiles x, y.
struct Light { p: vec4f, c: vec4f };
struct Box { lo: vec3f, hi: vec3f };
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read_write> coarseList: array<u32>;
@group(0) @binding(3) var<storage, read_write> coarseCount: array<u32>;
@group(0) @binding(4) var<storage, read_write> cells: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> pool: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: array<atomic<u32>, 4>;
@group(0) @binding(7) var<storage, read_write> samples: array<vec2u>;
@group(0) @binding(8) var<storage, read_write> lists: array<u32>;

fn sliceZ(k: u32) -> f32 { return p.size.z * pow(p.size.w / p.size.z, f32(k) / f32(SLICES)); }
fn cellBox(tile: vec2u, tilePx: f32, s0: u32, s1: u32) -> Box {
  let a = vec2f(tile) * tilePx;
  let b = min(a + tilePx, p.size.xy);
  let n0 = vec2f(a.x / p.size.x * 2.0 - 1.0, 1.0 - b.y / p.size.y * 2.0);
  let n1 = vec2f(b.x / p.size.x * 2.0 - 1.0, 1.0 - a.y / p.size.y * 2.0);
  let k = vec2f(p.cam.x * p.cam.y, p.cam.x);
  let z0 = sliceZ(s0);
  let z1 = sliceZ(s1);
  let c0 = n0 * k;
  let c1 = n1 * k;
  let lo = min(min(c0 * z0, c0 * z1), min(c1 * z0, c1 * z1));
  let hi = max(max(c0 * z0, c0 * z1), max(c1 * z0, c1 * z1));
  return Box(vec3f(lo, -z1), vec3f(hi, -z0));
}
fn hits(l: vec4f, b: Box) -> bool {
  let d = l.xyz - clamp(l.xyz, b.lo, b.hi);
  return dot(d, d) <= l.w * l.w;
}

var<workgroup> scan: array<u32, 64>;
fn inclusiveScan(li: u32, v: u32) -> u32 {
  scan[li] = v;
  workgroupBarrier();
  for (var o = 1u; o < 64u; o <<= 1u) {
    var add = 0u;
    if (li >= o) { add = scan[li - o]; }
    workgroupBarrier();
    scan[li] += add;
    workgroupBarrier();
  }
  return scan[li];
}

var<workgroup> wBase: u32;
@compute @workgroup_size(64) fn coarse(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let cell = wg.x + wg.y * p.tiles.z + wg.z * p.tiles.z * p.tiles.w;
  let box = cellBox(wg.xy, f32(TILE * COARSE), wg.z * COARSE, wg.z * COARSE + COARSE);
  let n = p.counts.x;
  var written = 0u;
  for (var start = 0u; start < n; start += 64u) {
    let i = start + li;
    var flag = 0u;
    if (i < n && hits(lights[i].p, box)) { flag = 1u; }
    let inc = inclusiveScan(li, flag);
    let total = scan[63];
    if (flag == 1u && written + inc - 1u < CAP) { coarseList[cell * CAP + written + inc - 1u] = i; }
    written += total;
    workgroupBarrier();
  }
  if (li == 0u) { coarseCount[cell] = min(written, CAP); }
}

var<workgroup> wCount: atomic<u32>;
var<workgroup> wN: u32;
var<workgroup> wOff: u32;
var<workgroup> wKeep: u32;
@compute @workgroup_size(64) fn grid(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let cell = wg.x + wg.y * p.tiles.x + wg.z * p.tiles.x * p.tiles.y;
  let cc = wg.x / COARSE + (wg.y / COARSE) * p.tiles.z + (wg.z / COARSE) * p.tiles.z * p.tiles.w;
  let box = cellBox(wg.xy, f32(TILE), wg.z, wg.z + 1u);
  if (li == 0u) { wN = coarseCount[cc]; atomicStore(&wCount, 0u); }
  let n = workgroupUniformLoad(&wN);
  var mine = 0u;
  for (var j = li; j < n; j += 64u) { if (hits(lights[coarseList[cc * CAP + j]].p, box)) { mine++; } }
  atomicAdd(&wCount, mine);
  workgroupBarrier();
  if (li == 0u) {
    let c = atomicLoad(&wCount);
    let off = atomicAdd(&counters[0], c);
    var keep = c;
    if (off + c > p.counts.z) {
      keep = select(0u, p.counts.z - off, off < p.counts.z);
      atomicAdd(&counters[1], 1u);
    }
    wOff = off;
    wKeep = keep;
    cells[cell] = vec2u(off, keep);
  }
  let off = workgroupUniformLoad(&wOff);
  let keep = workgroupUniformLoad(&wKeep);
  var written = 0u;
  for (var start = 0u; start < n; start += 64u) {
    let j = start + li;
    var flag = 0u;
    var light = 0u;
    if (j < n) {
      light = coarseList[cc * CAP + j];
      if (hits(lights[light].p, box)) { flag = 1u; }
    }
    let inc = inclusiveScan(li, flag);
    let total = scan[63];
    if (flag == 1u && written + inc - 1u < keep) { pool[off + written + inc - 1u] = light; }
    written += total;
    workgroupBarrier();
  }
}

struct Surface { pos: vec3f, n: vec3f, z: f32 };
fn surface(px: vec2u) -> Surface {
  let ndc = (vec2f(px) + 0.5) / p.size.xy * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0);
  let dir = normalize(vec3f(ndc.x * p.cam.x * p.cam.y, ndc.y * p.cam.x, -1.0));
  var t = p.size.w;
  var n = vec3f(0.0, 0.0, 1.0);
  if (dir.y < 0.0) { let tg = -1.7 / dir.y; if (tg < t) { t = tg; n = vec3f(0.0, 1.0, 0.0); } }
  let tw = 12.0 / max(abs(dir.x), 1e-4);
  if (tw < t) { t = tw; n = vec3f(-sign(dir.x), 0.0, 0.0); }
  let pos = dir * t;
  return Surface(pos, n, -pos.z);
}
fn weigh(i: u32, s: Surface) -> f32 {
  let l = lights[i];
  let d = l.p.xyz - s.pos;
  let dist2 = dot(d, d);
  let ndl = max(dot(s.n, d * inverseSqrt(max(dist2, 1e-6))), 0.0);
  let f = saturate(1.0 - pow(dist2 / (l.p.w * l.p.w), 2.0));
  let lum = l.c.w * ndl * f * f / (dist2 + 0.01) * 100.0;
  return max(log2(max(lum, 1e-8)) + 1.0, 0.0);
}

@compute @workgroup_size(8, 8) fn sample(@builtin(global_invocation_id) g: vec3u) {
  let half = vec2u(ceil(p.size.xy * 0.5));
  if (g.x >= half.x || g.y >= half.y) { return; }
  let rot = (p.counts.y + (g.x ^ g.y)) % 4u;
  let px = min(g.xy * 2u + vec2u(rot & 1u, rot >> 1u), vec2u(p.size.xy) - 1u);
  let s = surface(px);
  let slice = min(u32(max(log(s.z / p.size.z) / log(p.size.w / p.size.z), 0.0) * f32(SLICES)), SLICES - 1u);
  let tile = px / TILE;
  let c = cells[tile.x + tile.y * p.tiles.x + slice * p.tiles.x * p.tiles.y];
  var cand: array<u32, 32>;
  var wt: array<f32, 32>;
  var nc = 0u;
  var sumL = 0.0;
  var sumU = 0.0;
  let listTiles = (u32(p.size.x) + 7u) / 8u;
  let lt = (px.x / 8u + (px.y / 8u) * listTiles) * (LIST + 1u);
  let lc = min(lists[lt], LIST);
  for (var k = 0u; k < lc; k++) {
    let i = lists[lt + 1u + k];
    let w = weigh(i, s);
    if (w > 0.0) { cand[nc] = i; wt[nc] = w; nc++; sumL += w; }
  }
  let listed = nc;
  let seed = pcg(px.x * 9781u + px.y * 6271u + p.counts.y * 26699u);
  let stride = max(1u, (c.y + p.counts.w - 1u) / p.counts.w);
  var lp = 0u;
  var taken = 0u;
  for (var j = seed % stride; j < c.y && taken < p.counts.w; j += stride) {
    let i = pool[c.x + j];
    while (lp < listed && cand[lp] < i) { lp++; }
    if (lp < listed && cand[lp] == i) { continue; }
    taken++;
    let w = weigh(i, s);
    if (w > 0.0 && nc < 32u) { cand[nc] = i; wt[nc] = w; nc++; sumU += w; }
  }
  // Unlisted lights take at most 20 % of the total (ADR 0783 §3).
  var scaleU = 1.0;
  if (sumL > 0.0 && sumU > 0.25 * sumL) { scaleU = 0.25 * sumL / sumU; }
  let total = sumL + sumU * scaleU;
  let base = (g.x + g.y * half.x) * 4u;
  for (var smp = 0u; smp < 4u; smp++) {
    var pick = 0xffffffffu;
    var pdf = 0.0;
    if (total > 0.0) {
      let goal = (f32(smp) + rand01(seed + smp * 7919u)) * 0.25 * total;
      var acc = 0.0;
      for (var k = 0u; k < nc; k++) {
        let w = select(wt[k] * scaleU, wt[k], k < listed);
        acc += w;
        if (acc >= goal) { pick = cand[k]; pdf = w / total; break; }
      }
    }
    samples[base + smp] = vec2u(pick, bitcast<u32>(pdf));
  }
}

var<workgroup> best: atomic<u32>;
var<workgroup> chosen: u32;
@compute @workgroup_size(64) fn buildLists(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let half = vec2u(ceil(p.size.xy * 0.5));
  let sp = wg.xy * 4u + vec2u(li % 4u, (li / 4u) % 4u);
  let smp = li / 16u;
  var cand = 0xffffffffu;
  if (sp.x < half.x && sp.y < half.y) {
    let s = samples[(sp.x + sp.y * half.x) * 4u + smp];
    // Traced visibility stands in as a hash: 70 % of samples see their light.
    if (s.x != 0xffffffffu && rand01(s.x * 31u + p.counts.y) < 0.7) { cand = s.x; }
  }
  let listTiles = (u32(p.size.x) + 7u) / 8u;
  let lt = (wg.x + wg.y * listTiles) * (LIST + 1u);
  var prev = 0u;
  var count = 0u;
  for (var round = 0u; round < LIST; round++) {
    if (li == 0u) { atomicStore(&best, 0xffffffffu); }
    workgroupBarrier();
    if (cand != 0xffffffffu && (round == 0u || cand > prev)) { atomicMin(&best, cand); }
    workgroupBarrier();
    if (li == 0u) { chosen = atomicLoad(&best); }
    let c = workgroupUniformLoad(&chosen);
    if (c == 0xffffffffu) { break; }
    if (li == 0u) { lists[lt + 1u + round] = c; }
    prev = c;
    count = round + 1u;
  }
  if (li == 0u) { lists[lt] = count; }
}`;

export const lightGrid: Spike = {
  id: "lightGrid",
  title: "Light grid build and per-pixel stochastic sampling",
  adr: "0783 S1",
  answers: [
    "0783 S1: table, grid and the two-reservoir pick at 520, 1,000 and 4,000 lights at 960p (§9: grid 0.3 ms, sampling 0.7, lists 0.1)",
    "0783 S1: visible lists without subgroups (16 rounds of workgroup atomicMin)",
  ],
  async run(ctx) {
    const { device } = ctx;
    const [w, h] = ctx.pick([1707, 960], [427, 240]);
    const tiles = [Math.ceil(w / TILE), Math.ceil(h / TILE)];
    const coarseTiles = [Math.ceil(tiles[0] / COARSE), Math.ceil(tiles[1] / COARSE)];
    const cellCount = tiles[0] * tiles[1] * SLICES;
    const coarseCells = coarseTiles[0] * coarseTiles[1] * (SLICES / COARSE);
    const listTiles = Math.ceil(w / 8) * Math.ceil(h / 8);
    const sampleCount = Math.ceil(w / 2) * Math.ceil(h / 2) * 4;
    const module = await shader(device, WGSL, "lightGrid");
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        ...[2, 3, 4, 5, 6, 7, 8].map((binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" as const } })),
      ],
    });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const pipe = (entryPoint: string) => device.createComputePipeline({ layout: pl, compute: { module, entryPoint } });
    const coarse = pipe("coarse");
    const grid = pipe("grid");
    const sample = pipe("sample");
    const lists = pipe("buildLists");
    const coarseList = buffer(device, coarseCells * COARSE_CAP * 4, STORAGE);
    const coarseCount = buffer(device, coarseCells * 4, STORAGE);
    const cells = buffer(device, cellCount * 8, STORAGE);
    const pool = buffer(device, POOL_CAP * 4, STORAGE);
    const counters = buffer(device, 16, STORAGE);
    const samples = buffer(device, sampleCount * 8, STORAGE);
    const listBuf = buffer(device, listTiles * (LIST + 1) * 4, STORAGE);
    ctx.fact("internal", `${w}x${h}`);
    ctx.fact("cells", cellCount);
    ctx.fact("coarseCells", coarseCells);
    const counts = [520, 1000, 4000];
    for (const n of counts) {
      const r = rng(783 + n);
      const data = new Float32Array(n * 8);
      for (let i = 0; i < n; i++) data.set([range(r, -30, 30), range(r, -1.5, 8), range(r, -150, -1), range(r, 3, 15), 1, 1, 1, range(r, 1, 50)], i * 8);
      const lightBuf = buffer(device, data.byteLength, GPUBufferUsage.STORAGE, data);
      const params = new ArrayBuffer(64);
      new Float32Array(params, 0, 8).set([w, h, 0.1, 200, Math.tan(Math.PI / 6), w / h, 0, 0]);
      new Uint32Array(params, 32, 8).set([n, 0, POOL_CAP, 16, tiles[0], tiles[1], coarseTiles[0], coarseTiles[1]]);
      const u = buffer(device, 64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, new Uint8Array(params));
      const group = device.createBindGroup({
        layout,
        entries: [u, lightBuf, coarseList, coarseCount, cells, pool, counters, samples, listBuf].map((b, binding) => ({ binding, resource: { buffer: b } })),
      });
      let frame = 0;
      await ctx.measure({
        name: "grid + sampling + lists",
        params: { lights: n, internal: `${w}x${h}`, samplesPerPixel: "4 per 2x2", gridLightsWeighed: 16 },
        encode(enc, t) {
          device.queue.writeBuffer(u, 36, new Uint32Array([frame++]));
          enc.clearBuffer(counters);
          const steps: [string, GPUComputePipeline, number, number, number][] = [
            ["coarse", coarse, coarseTiles[0], coarseTiles[1], SLICES / COARSE],
            ["grid", grid, tiles[0], tiles[1], SLICES],
            ["sampling", sample, Math.ceil(w / 16), Math.ceil(h / 16), 1],
            ["lists", lists, Math.ceil(w / 8), Math.ceil(h / 8), 1],
          ];
          for (const [label, pipeline, x, y, z] of steps) {
            const pass = enc.beginComputePass({ timestampWrites: t.next(label) });
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, group);
            pass.dispatchWorkgroups(x, y, z);
            pass.end();
          }
        },
        async check() {
          const dst = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
          const enc = device.createCommandEncoder();
          enc.copyBufferToBuffer(counters, 0, dst, 0, 16);
          device.queue.submit([enc.finish()]);
          await dst.mapAsync(GPUMapMode.READ);
          const c = new Uint32Array(dst.getMappedRange().slice(0));
          dst.destroy();
          return { gridIndices: c[0], meanLightsPerCell: c[0] / cellCount, overflowCells: c[1] };
        },
      });
    }
    ctx.note("Visibility in the lists pass is a 70 % hash (no traces here; screenTrace and fieldRays time those). Cells behind the depth chain aren't skipped.");
  },
};
