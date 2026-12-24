// Question 4: shared memory and a Worker. The page thread writes frames while the Worker consumes (Rust or TS).
import { makePlanes, makeScene, writeMatrix, stepFor, stats, env } from "./common.js";

export async function run({ E, frac, mode, writer = true, frames, warmup }) {
  const out = { env: env(), mode, writer, E, frac };
  if (!self.crossOriginIsolated) return { ...out, error: "not cross-origin isolated" };
  const total = warmup + frames;
  const align = (x, a) => (x + a - 1) & ~(a - 1);
  const need = 64 + E * (64 + 24 + 4 + 4 + 4 + 64) + 96 + (4 << 20);
  const pages = Math.ceil((need + (2 << 20)) / 65536) + 40;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  out.memoryIsSAB = memory.buffer instanceof SharedArrayBuffer;
  const worker = new Worker("/web/worker.js", { type: "module" });
  const msg = () => new Promise((res) => { worker.onmessage = (e) => res(e.data); });
  let p = msg(); worker.postMessage({ type: "init", memory }); const ready = await p;
  if (ready.error) return { ...out, error: "worker could not instantiate the Rust module: " + ready.error };
  out.workerExports = ready.exports; out.heapBase = ready.heapBase;
  let at = align(ready.heapBase, 64);
  const alloc = (b) => { const r = at; at = align(at + b, 64); return r; };
  const ctrlPtr = alloc(64);
  const ptrs = { mats: alloc(E * 64), bounds: alloc(E * 24), mesh: alloc(E * 4), material: alloc(E * 4), flags: alloc(E * 4), planes: alloc(96), out: alloc(E * 64) };
  if (at > memory.buffer.byteLength) return { ...out, error: "layout exceeds memory" };
  const buf = memory.buffer, sc = makeScene(E), k = stepFor(frac);
  const mats = new Float32Array(buf, ptrs.mats, E * 16);
  new Float32Array(buf, ptrs.bounds, E * 6).set(sc.bounds); new Uint32Array(buf, ptrs.flags, E).set(sc.flags);
  new Uint32Array(buf, ptrs.mesh, E).set(sc.mesh); new Uint32Array(buf, ptrs.material, E).set(sc.material);
  new Float32Array(buf, ptrs.planes, 24).set(makePlanes());
  for (let i = 0; i < E; i++) writeMatrix(mats, sc.base, i, -1);
  const ctrl = new Int32Array(buf, ctrlPtr, 16);
  // frame 0's data, then the worker starts consume 0; for each consume i the writer then writes frame i + 1 beside it
  const wsamples = new Float64Array(total);
  const writeFrame = (f) => { const t = performance.now(); for (let i = f % k; i < E; i += k) writeMatrix(mats, sc.base, i, f); wsamples[f] = performance.now() - t; };
  writeFrame(0);
  if (!writer) for (let f = 1; f < total; f++) writeFrame(f); // static data: every frame applied before the Worker starts
  p = msg(); worker.postMessage({ type: "consume", E, ptrs, ctrlPtr, mode, total, warmup, memory });
  if (writer) for (let f = 1; f < total; f++) { while (Atomics.load(ctrl, 1) < f) { /* consume f-1 has started */ } writeFrame(f); }
  Atomics.store(ctrl, 0, 1);
  const res = await p;
  worker.terminate();
  return { ...out, total, warmup, frames, visible: res.visible, checksum: res.checksum, consume: res.consume, write: stats(wsamples.slice(warmup)) };
}
