// Question 3: call cost, nanoseconds per call.
import { loadCore, env } from "./common.js";

const time = (fn, n) => { const t = performance.now(); fn(n); return ((performance.now() - t) * 1e6) / n; };

export async function run({ n = 20_000_000 }) {
  let sink = 0;
  const imports = {
    js0() {}, js4i(a, b, c, d) {}, js8i(a, b, c, d, e, f, g, h) {}, js4f(a, b, c, d) {}, js8f(a, b, c, d, e, f, g, h) {},
  };
  const ex = await loadCore(imports);
  // JS baseline functions of the same shape, called from a JS loop.
  const jsn0 = () => {}, jsn4 = (a, b, c, d) => (a + b + c + d) | 0, jsn8 = (a, b, c, d, e, f, g, h) => (a + b + c + d + e + f + g + h) | 0;
  const jsn4f = (a, b, c, d) => a + b + c + d, jsn8f = (a, b, c, d, e, f, g, h) => a + b + c + d + e + f + g + h;
  const loops = {
    "empty JS loop": (n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + i) | 0; sink += s; },
    "JS->JS 0 args": (n) => { for (let i = 0; i < n; i++) jsn0(); },
    "JS->JS 4 i32": (n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + jsn4(i, 1, 2, 3)) | 0; sink += s; },
    "JS->JS 8 i32": (n) => { let s = 0; for (let i = 0; i < n; i++) s = (s + jsn8(i, 1, 2, 3, 4, 5, 6, 7)) | 0; sink += s; },
    "JS->wasm 0 args": (n) => { const f = ex.nop0; for (let i = 0; i < n; i++) f(); },
    "JS->wasm 0 args, call site sees two functions": (n) => { const fs = [ex.nop0, ex.nop0b]; for (let i = 0; i < n; i++) fs[i & 1](); },
    "JS->wasm 4 i32, call site sees two functions": (n) => { const fs = [ex.nop4i, ex.nop4ib]; let s = 0; for (let i = 0; i < n; i++) s = (s + fs[i & 1](i, 1, 2, 3)) | 0; sink += s; },
    "JS->wasm 4 i32": (n) => { const f = ex.nop4i; let s = 0; for (let i = 0; i < n; i++) s = (s + f(i, 1, 2, 3)) | 0; sink += s; },
    "JS->wasm 8 i32": (n) => { const f = ex.nop8i; let s = 0; for (let i = 0; i < n; i++) s = (s + f(i, 1, 2, 3, 4, 5, 6, 7)) | 0; sink += s; },
    "JS->wasm 4 f64": (n) => { const f = ex.nop4f; let s = 0; for (let i = 0; i < n; i++) s += f(i, 1, 2, 3); sink += s; },
    "JS->wasm 8 f64": (n) => { const f = ex.nop8f; let s = 0; for (let i = 0; i < n; i++) s += f(i, 1, 2, 3, 4, 5, 6, 7); sink += s; },
    "wasm->wasm 0 args (loop in wasm)": (n) => ex.loop_w0(n),
    "wasm->wasm 4 i32 (loop in wasm)": (n) => { sink += ex.loop_w4(n); },
    "wasm->wasm 8 i32 (loop in wasm)": (n) => { sink += ex.loop_w8(n); },
    "wasm->JS 0 args": (n) => ex.loop_js0(n),
    "wasm->JS 4 i32": (n) => ex.loop_js4i(n),
    "wasm->JS 8 i32": (n) => ex.loop_js8i(n),
    "wasm->JS 4 f64": (n) => ex.loop_js4f(n),
    "wasm->JS 8 f64": (n) => ex.loop_js8f(n),
  };
  const res = {};
  for (const [name, fn] of Object.entries(loops)) { time(fn, 1_000_000); time(fn, 1_000_000); res[name] = Math.min(time(fn, n), time(fn, n)); }
  return { n, ns: res, sink, env: env() };
}
