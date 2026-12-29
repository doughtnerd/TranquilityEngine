// The recorder against a stand-in WebGPU: classes with the methods it wraps, each counting its own calls. That a browser's
// own objects take the wrapped prototypes is what the first real run checks (README.md, "What the first run confirms").
import assert from "node:assert/strict";
import { test } from "node:test";
import { REQUIRED, installRecorder } from "./recorder.mjs";

const INDIRECT = 0x100, STORAGE = 0x80, COPY_DST = 0x08;

/** A page with WebGPU's classes and a clock that moves 1 ms at each reading. */
function page() {
  const calls = [];
  const said = (name) => function (...args) {
    calls.push([name, ...args]);
  };
  class GPURenderPassEncoder {}
  class GPUComputePassEncoder {}
  class GPURenderBundleEncoder {}
  for (const n of ["draw", "drawIndexed", "drawIndirect", "drawIndexedIndirect"]) {
    GPURenderPassEncoder.prototype[n] = said(n);
    GPURenderBundleEncoder.prototype[n] = said(`bundle ${n}`);
  }
  GPURenderPassEncoder.prototype.executeBundles = said("executeBundles");
  GPURenderBundleEncoder.prototype.finish = () => ({ bundle: true });
  GPUComputePassEncoder.prototype.dispatchWorkgroups = said("dispatchWorkgroups");
  GPUComputePassEncoder.prototype.dispatchWorkgroupsIndirect = said("dispatchWorkgroupsIndirect");
  class GPUCommandEncoder {
    beginRenderPass() {
      return new GPURenderPassEncoder();
    }
    beginComputePass() {
      return new GPUComputePassEncoder();
    }
    copyBufferToBuffer(...args) {
      calls.push(["copy", ...args]);
    }
    clearBuffer() {}
    finish() {
      return { commands: true };
    }
  }
  class GPUQueue {}
  GPUQueue.prototype.submit = said("submit");
  GPUQueue.prototype.writeBuffer = said("writeBuffer");
  class GPUDevice {
    queue = new GPUQueue();
    createBuffer(d) {
      return { size: d.size };
    }
    createBindGroup() {
      return {};
    }
    createCommandEncoder() {
      return new GPUCommandEncoder();
    }
  }
  let t = 0;
  const g = { GPUDevice, GPUCommandEncoder, GPURenderPassEncoder, GPUComputePassEncoder, GPURenderBundleEncoder, GPUQueue, performance: { now: () => ++t } };
  return { g, calls, device: () => new GPUDevice(), bundleEncoder: () => new GPURenderBundleEncoder() };
}

const installed = () => {
  const p = page();
  new Function(`return (${installRecorder})`)()(p.g); // as the page gets it: source text
  return { ...p, rec: p.g.__mycoProfile, gpu: p.device() };
};
const args = (...words) => new Uint32Array(words);

test("a page without WebGPU: nothing wrapped, and it says so", () => {
  const g = {};
  installRecorder(g);
  assert.deepEqual(g.__mycoProfile, { supported: false, wrapped: [] });
});

test("every method the profile needs is wrapped; one that is not there is not claimed", () => {
  assert.deepEqual([...installed().rec.wrapped].sort(), [...REQUIRED].sort());
  const p = page();
  delete p.g.GPURenderPassEncoder.prototype.executeBundles;
  installRecorder(p.g);
  assert.ok(!p.g.__mycoProfile.wrapped.includes("GPURenderPassEncoder.executeBundles"));
});

test("a full frame: encoders and submits in time, passes by label with their draws", () => {
  const { rec, gpu, calls } = installed();
  rec.begin(true);
  const e = gpu.createCommandEncoder({ label: "gbuffer/draw/scene" });
  const pass = e.beginRenderPass({ label: "gbuffer/draw/scene" });
  pass.drawIndexed(36, 5, 0, 0, 0);
  pass.drawIndexed(36, 5, 72, 0, 0);
  pass.draw(3);
  const again = e.beginRenderPass({ label: "gbuffer/draw/scene" });
  again.drawIndexed(36);
  const c = e.beginComputePass({ label: "cull" });
  c.dispatchWorkgroups(1, 2, 3);
  c.dispatchWorkgroupsIndirect({}, 0);
  gpu.queue.submit([e.finish()]);
  const f = rec.end();
  assert.deepEqual(f.encoders, [{ label: "gbuffer/draw/scene", from: 1, to: 2 }]);
  assert.deepEqual(f.submits, [{ from: 3, to: 4 }]);
  assert.deepEqual([f.draws, f.indirect, f.dispatches], [4, 0, 2]);
  assert.deepEqual(f.passes, [
    { label: "gbuffer/draw/scene", kind: "render", count: 2, draws: 4, indirect: 0, read: 0, gpu: 0, unseen: 0, dispatches: 0, list: [[1, 36, 5, 2], [0, 3, 1, 1], [1, 36, 1, 1]] },
    { label: "cull", kind: "compute", count: 1, draws: 0, indirect: 0, read: 0, gpu: 0, unseen: 0, dispatches: 2, list: [] },
  ]);
  assert.deepEqual(calls[0], ["drawIndexed", 36, 5, 0, 0, 0], "the call goes on as it was made");
  assert.equal(rec.end(), null);
});

test("a frame that is not full counts its draws and lists none; nothing is recorded outside a frame", () => {
  const { rec, gpu } = installed();
  const draw = () => {
    const e = gpu.createCommandEncoder();
    e.beginRenderPass({}).drawIndexed(6, 1);
    gpu.queue.submit([e.finish()]);
  };
  draw();
  rec.begin(false);
  draw();
  const f = rec.end();
  draw();
  assert.equal(rec.end(), null, "what was drawn outside a frame opened none");
  assert.deepEqual([f.draws, f.encoders.length, f.submits.length, f.passes], [1, 1, 1, null]);
});

test("an indirect draw's arguments are what the CPU last wrote before the submit; the GPU's are never guessed", () => {
  const { rec, gpu } = installed();
  const cpu = gpu.createBuffer({ size: 40, usage: INDIRECT | COPY_DST });
  const shader = gpu.createBuffer({ size: 20, usage: INDIRECT | STORAGE | COPY_DST });
  const copied = gpu.createBuffer({ size: 20, usage: INDIRECT | COPY_DST });
  const unwritten = gpu.createBuffer({ size: 20, usage: INDIRECT | STORAGE });
  gpu.queue.writeBuffer(cpu, 20, args(9, 9, 36, 2, 0, 0, 0).buffer, 8, 20); // an ArrayBuffer: bytes
  gpu.queue.writeBuffer(shader, 0, args(0, 90, 7, 0, 0, 0), 1); // a typed array: elements
  gpu.queue.writeBuffer(copied, 0, new Uint8Array(args(60, 3, 0, 0, 0).buffer));
  gpu.createBindGroup({ entries: [{ binding: 0, resource: { buffer: shader } }] });
  rec.begin(true);
  const e = gpu.createCommandEncoder();
  const pass = e.beginRenderPass({ label: "a" });
  for (const [b, at] of [[cpu, 20], [shader, 0], [copied, 0], [unwritten, 0]]) pass.drawIndexedIndirect(b, at);
  pass.drawIndirect(cpu, 20);
  gpu.queue.writeBuffer(cpu, 20, args(36, 5)); // still before the submit: what the GPU will read
  e.copyBufferToBuffer({}, 0, copied, 4, 4);
  gpu.queue.submit([e.finish()]);
  gpu.queue.writeBuffer(cpu, 20, args(36, 99)); // after it
  const f = rec.end();
  assert.deepEqual([f.draws, f.indirect], [5, 5]);
  assert.deepEqual(f.passes[0].list, [[1, 36, 5, 1], [1, 90, null, 1], [1, 60, null, 1], [1, null, null, 1], [0, 36, 5, 1]]);
});

test("STORAGE usage alone does not make the arguments the GPU's: Babylon's own buffer has it, and is bound to nothing", () => {
  const { rec, gpu } = installed();
  const usage = INDIRECT | STORAGE | COPY_DST; // as webgpuDrawContext.js makes `IndirectDrawBuffer`
  const [own, bound, plain, cleared, silent] = Array.from({ length: 5 }, () => gpu.createBuffer({ size: 20, usage }));
  for (const b of [own, bound, plain, cleared]) gpu.queue.writeBuffer(b, 0, args(36, 2, 0, 0, 0));
  gpu.createBindGroup({ entries: [{ binding: 0, resource: { buffer: bound } }, { binding: 1, resource: plain }, { binding: 2, resource: {} }] });
  rec.begin(true);
  const e = gpu.createCommandEncoder();
  e.clearBuffer(cleared);
  const pass = e.beginRenderPass({ label: "a" });
  for (const b of [own, bound, plain, cleared, silent, { made: "before the recorder" }]) pass.drawIndexedIndirect(b, 0);
  gpu.queue.submit([e.finish()]);
  const [p] = rec.end().passes;
  assert.deepEqual(p.list, [[1, 36, 2, 1], [1, 36, null, 3], [1, null, null, 2]]);
  assert.deepEqual([p.indirect, p.read, p.gpu, p.unseen], [6, 1, 3, 2], "read, the GPU's, and those nothing was seen to write");
});

test("the short form of copyBufferToBuffer names its destination second", () => {
  const { rec, gpu } = installed();
  const b = gpu.createBuffer({ size: 20, usage: INDIRECT | COPY_DST });
  gpu.queue.writeBuffer(b, 0, args(36, 2, 0, 0, 0));
  rec.begin(true);
  const e = gpu.createCommandEncoder();
  e.copyBufferToBuffer({}, b, 20);
  e.beginRenderPass({}).drawIndexedIndirect(b, 0);
  gpu.queue.submit([e.finish()]);
  assert.deepEqual(rec.end().passes[0].list, [[1, 36, null, 1]]);
});

test("a bundle made in one frame counts in each pass it is played into, its indirect draws read at that frame", () => {
  const { rec, gpu, bundleEncoder, calls } = installed();
  const b = gpu.createBuffer({ size: 20, usage: INDIRECT | COPY_DST });
  gpu.queue.writeBuffer(b, 0, args(36, 2, 0, 0, 0));
  const make = bundleEncoder();
  make.drawIndexed(12, 1);
  make.draw(3);
  make.drawIndexedIndirect(b, 0);
  make.drawIndirect(b, 0);
  const bundle = make.finish();
  const play = (full) => {
    rec.begin(full);
    const e = gpu.createCommandEncoder();
    e.beginRenderPass({ label: "main" }).executeBundles([bundle, bundle]);
    gpu.queue.submit([e.finish()]);
    return rec.end();
  };
  const f = play(true);
  assert.deepEqual([f.draws, f.indirect, f.passes[0].draws, f.passes[0].indirect], [8, 4, 8, 4]);
  assert.deepEqual(f.passes[0].list, [[1, 12, 1, 2], [0, 3, 1, 2], [1, 36, 2, 2], [0, 36, 2, 2]]);
  gpu.queue.writeBuffer(b, 4, args(6));
  assert.deepEqual(play(true).passes[0].list[2], [1, 36, 6, 2]);
  assert.deepEqual([play(false).draws, calls.filter((c) => c[0] === "executeBundles").length], [8, 3]);
});
