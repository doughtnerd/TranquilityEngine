// Question 5: GPUQueue.writeBuffer from a view over wasm memory.
import { loadCore, env } from "./common.js";
const MB = 1 << 20;
const pct = (a, q) => { const s = Float64Array.from(a).sort(); return s[Math.min(s.length - 1, Math.ceil(q * (s.length - 1)))]; };

export async function run({ iters = 40 }) {
  const out = { env: env() };
  if (!navigator.gpu) return { ...out, error: "no navigator.gpu" };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { ...out, error: "no adapter" };
  const info = adapter.info ?? {};
  out.adapter = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: adapter.isFallbackAdapter ?? null, maxBufferSize: adapter.limits.maxBufferSize };
  const device = await adapter.requestDevice({ requiredLimits: { maxBufferSize: Math.min(adapter.limits.maxBufferSize, 256 * MB) } });
  const ex = await loadCore();
  const sizes = [1, 8, 64];
  const biggest = 64 * MB;
  const p = ex.mem_alloc(biggest);
  const wasmBytes = new Uint8Array(ex.memory.buffer, p, biggest);
  for (let i = 0; i < biggest; i += 4096) wasmBytes[i] = i >> 12;
  const plain = new Uint8Array(biggest); plain.set(wasmBytes);
  let shared = null;
  try { const sm = new WebAssembly.Memory({ initial: (80 * MB) / 65536, maximum: (80 * MB) / 65536, shared: true }); shared = new Uint8Array(sm.buffer, 0, biggest); for (let i = 0; i < biggest; i += 4096) shared[i] = i >> 12; } catch (e) { out.sharedMemoryError = String(e.message); }
  const sources = { "view over wasm memory": wasmBytes, "plain ArrayBuffer view (baseline)": plain };
  if (shared) sources["view over shared WebAssembly.Memory"] = shared;
  out.results = {};
  for (const [name, src] of Object.entries(sources)) {
    for (const mb of sizes) {
      const bytes = mb * MB;
      const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE });
      const call = [], done = [];
      let error = null;
      try {
        device.pushErrorScope("validation");
        for (let r = 0; r < iters + 5; r++) {
          const t0 = performance.now();
          device.queue.writeBuffer(buf, 0, src, 0, bytes);
          const t1 = performance.now();
          await device.queue.onSubmittedWorkDone();
          const t2 = performance.now();
          if (r >= 5) { call.push(t1 - t0); done.push(t2 - t0); }
        }
        const ve = await device.popErrorScope(); if (ve) error = "validation: " + ve.message;
      } catch (e) { error = String(e.message ?? e); }
      buf.destroy();
      out.results[`${name} | ${mb} MB`] = error ? { error } : { callMs: { p50: pct(call, 0.5), p99: pct(call, 0.99), max: pct(call, 1) }, untilDoneMs: { p50: pct(done, 0.5), p99: pct(done, 0.99), max: pct(done, 1) }, GBps: bytes / (1 << 30) / (pct(done, 0.5) / 1000) };
    }
  }
  return out;
}
