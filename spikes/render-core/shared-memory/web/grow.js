// Question 2: memory growth.
import { loadCore, env } from "./common.js";

const MB = 1 << 20;

export async function run() {
  const out = { env: env() };
  // 1. The failure.
  {
    const ex = await loadCore();
    const p = ex.mem_alloc(1024);
    const before = ex.memory.buffer;
    const view = new Float32Array(before, p, 16);
    view[3] = 42;
    const pagesBefore = before.byteLength / 65536;
    ex.mem_alloc(256 * MB); // the allocator calls memory.grow
    const after = ex.memory.buffer;
    out.failure = {
      pagesBefore, pagesAfter: after.byteLength / 65536, bufferReplaced: before !== after,
      oldBufferByteLength: before.byteLength, oldBufferDetached: before.detached, viewLength: view.length, viewByteLength: view.byteLength, viewRead: view[3],
      writeThrows: (() => { try { view[3] = 7; return false; } catch (e) { return String(e); } })(),
      constructOnDetachedThrows: (() => { try { new Float32Array(before, p, 16); return false; } catch (e) { return String(e.message); } })(),
      freshViewRead: new Float32Array(after, p, 16)[3],
    };
  }
  // 2. Patterns and their per-access cost (sum of 4M f32 elements, repeated).
  {
    const ex = await loadCore();
    const N = 4 * MB, p = ex.mem_alloc(N * 4);
    const mem = ex.memory;
    const raw = new Float32Array(mem.buffer, p, N);
    for (let i = 0; i < N; i++) raw[i] = i & 255;
    class Cols { // pattern 1: re-make the view when memory.buffer changed
      constructor(mem, p, n) { this.mem = mem; this.p = p; this.n = n; this.buf = null; this.v = null; }
      view() { const b = this.mem.buffer; if (b !== this.buf) { this.buf = b; this.v = new Float32Array(b, this.p, this.n); } return this.v; }
    }
    const cols = new Cols(mem, p, N);
    const REP = 20;
    const bench = (name, fn) => { fn(); fn(); const ts = []; for (let r = 0; r < 5; r++) { const t = performance.now(); for (let k = 0; k < REP; k++) fn(); ts.push(((performance.now() - t) * 1e6) / (REP * N)); } out.access ??= {}; out.access[name] = Math.min(...ts); };
    let sink = 0;
    bench("cached view (valid until growth)", () => { let s = 0; for (let i = 0; i < N; i++) s += raw[i]; sink += s; });
    bench("check buffer per frame, then cached view", () => { const v = cols.view(); let s = 0; for (let i = 0; i < N; i++) s += v[i]; sink += s; });
    bench("check buffer on every element (cols.view()[i])", () => { let s = 0; for (let i = 0; i < N; i++) s += cols.view()[i]; sink += s; });
    bench("check mem.buffer identity on every element, inline", () => { let s = 0, v = raw, b = mem.buffer; for (let i = 0; i < N; i++) { const nb = mem.buffer; if (nb !== b) { b = nb; v = new Float32Array(b, p, N); } s += v[i]; } sink += s; });
    // 100k fresh views per timing: the anti-pattern of making a view per access
    { const R = 200_000; const t = performance.now(); let s = 0; for (let i = 0; i < R; i++) s += new Float32Array(mem.buffer, p + (i & 1023) * 4, 16)[0]; out.access["new Float32Array(memory.buffer, ptr, n) per access"] = ((performance.now() - t) * 1e6) / R; sink += s; }
    { const t = performance.now(); const R = 2_000_000; let s = 0; for (let i = 0; i < R; i++) s += mem.buffer.byteLength; out.access["memory.buffer getter alone"] = ((performance.now() - t) * 1e6) / R; sink += s; }
    out.sink = sink;
    // Pattern 1 survives growth: data kept, view re-made once.
    const t0 = performance.now(); ex.mem_alloc(512 * MB); const tg = performance.now() - t0;
    const v2 = cols.view();
    out.survives = { viewReplaced: v2 !== raw, rawLength: raw.length, newLength: v2.length, dataKept: v2[1000], expected: 1000 & 255, allocAfterGrowMs: tg };
  }
  // 3. Pattern 2: reserve up front. Growth cost of a bare Memory, with a page touched first.
  {
    out.growCost = {};
    for (const mb of [16, 64, 256, 1024]) {
      const m = new WebAssembly.Memory({ initial: 16, maximum: 65536 });
      new Uint8Array(m.buffer)[100] = 7;
      const t = performance.now(); m.grow((mb * MB) / 65536); const dt = performance.now() - t;
      out.growCost[mb + " MB"] = { ms: dt, preserved: new Uint8Array(m.buffer)[100] === 7 };
    }
    // reserving the maximum at creation: time to create with initial = N
    out.createCost = {};
    for (const mb of [256, 1024, 2048]) { const t = performance.now(); const m = new WebAssembly.Memory({ initial: (mb * MB) / 65536 }); out.createCost[mb + " MB"] = performance.now() - t; m.buffer; }
  }
  // 4. Limits: how far grow goes, and a shared memory's declared maximum.
  {
    const lim = {};
    try { const m = new WebAssembly.Memory({ initial: 1, maximum: 65536 }); let pages = 1; const step = 4096; // 256 MB steps
      try { for (;;) { m.grow(step > 65536 - pages ? 65536 - pages : step); pages = m.buffer.byteLength / 65536; if (pages >= 65536) break; } } catch (e) { lim.growError = String(e.message); }
      lim.maxPagesReached = m.buffer.byteLength / 65536; lim.maxBytes = m.buffer.byteLength; lim.byteLengthMaxOfArrayBuffer = m.buffer.byteLength;
    } catch (e) { lim.error = String(e.message); }
    try { const s = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true }); lim.shared4GBMaxDeclared = true; s.grow(16384); lim.sharedGrewTo = s.buffer.byteLength; lim.sharedBufferIsSAB = s.buffer instanceof SharedArrayBuffer; } catch (e) { lim.sharedError = String(e.message); }
    // Does the old buffer of a shared memory stay valid after grow?
    try { const s = new WebAssembly.Memory({ initial: 1, maximum: 100, shared: true }); const b1 = s.buffer; s.grow(1); lim.sharedOldBufferLenAfterGrow = b1.byteLength; lim.sharedNewBufferLen = s.buffer.byteLength; lim.sharedBufferSameObject = b1 === s.buffer; } catch (e) { lim.sharedGrowErr = String(e.message); }
    try { const big = new WebAssembly.Memory({ initial: 65537 }); lim.over4GB = "accepted"; } catch (e) { lim.over4GB = String(e.message); }
    out.limits = lim;
  }
  return out;
}
