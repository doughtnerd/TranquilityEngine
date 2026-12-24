// Consumer in a Worker over shared memory: Rust (shared.wasm, imported shared memory) or TypeScript.
import { makePlanes, cullTS, checksumTS, stats } from "./common.js";

self.onmessage = async (ev) => {
  const m = ev.data;
  if (m.type === "init") {
    const bytes = await (await fetch("/build/shared.wasm")).arrayBuffer();
    try {
      const { instance } = await WebAssembly.instantiate(bytes, { env: { memory: m.memory } });
      self.ex = instance.exports;
      self.postMessage({ type: "ready", heapBase: instance.exports.__heap_base.value, exports: Object.keys(instance.exports) });
    } catch (e) { self.postMessage({ type: "ready", error: String(e.message ?? e) }); }
  } else if (m.type === "consume") {
    const { E, ptrs, ctrlPtr, mode, total, warmup, memory } = m;
    const buf = memory.buffer, ctrl = new Int32Array(buf, ctrlPtr, 16);
    const fl = (p, n) => new Float32Array(buf, p, n), u32 = (p, n) => new Uint32Array(buf, p, n);
    const mats = fl(ptrs.mats, E * 16), bounds = fl(ptrs.bounds, E * 6), flags = u32(ptrs.flags, E), planes = fl(ptrs.planes, 24), out = fl(ptrs.out, E * 16);
    const run = mode === "rust" ? () => self.ex.cull(ptrs.mats, ptrs.bounds, ptrs.flags, E, ptrs.planes, ptrs.out) : () => cullTS(mats, bounds, flags, E, planes, out);
    const samples = new Float64Array(total - warmup);
    for (let f = 0; f < total; f++) {
      Atomics.store(ctrl, 1, f + 1); Atomics.notify(ctrl, 1);
      const t0 = performance.now(); run(); const t1 = performance.now();
      if (f >= warmup) samples[f - warmup] = t1 - t0;
    }
    while (Atomics.load(ctrl, 0) === 0) { /* spin: the writer is done after its last frame */ }
    const visible = run();
    const sum = mode === "rust" ? self.ex.checksum(ptrs.out, visible) >>> 0 : checksumTS(new Uint32Array(buf, ptrs.out, E * 16), visible);
    self.postMessage({ type: "done", consume: stats(samples), visible, checksum: sum });
  }
};
