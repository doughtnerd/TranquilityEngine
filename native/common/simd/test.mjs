// The wasm half of myco-simd's backend-equality harness: builds wasm-check/ for wasm32 with simd128, instantiates the raw
// module (no wasm-bindgen, no test runner, no dependency) and fails on a non-zero count of failing checks.
//
//   node native/common/simd/test.mjs
//
// The host half is `cargo test` in this folder (sse against scalar). Needs a Rust toolchain with the wasm32 target
// (rust-toolchain.toml installs it) and Node.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const build = spawnSync(
  "cargo",
  ["build", "--release", "--target", "wasm32-unknown-unknown", "-p", "myco-simd-check"],
  {
    cwd: here,
    stdio: "inherit",
    env: { ...process.env, RUSTFLAGS: "-C target-feature=+simd128" },
  },
);
if (build.status !== 0) {
  console.error("[simd] the wasm check crate did not build");
  process.exit(1);
}

const wasmPath = join(here, "target", "wasm32-unknown-unknown", "release", "myco_simd_check.wasm");
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const x = instance.exports;

if (x.subject_is_simd() !== 1) {
  console.error("[simd] the check module was built without simd128: it would compare scalar with scalar");
  process.exit(1);
}

const memory = x.memory;
const name = (i) =>
  new TextDecoder().decode(new Uint8Array(memory.buffer, x.op_name_ptr(i), x.op_name_len(i)));
const hex = (words) => Array.from(words, (w) => w.toString(16).padStart(8, "0")).join(" ");

const ops = x.op_count();
const skipped = [];
for (let i = 0; i < ops; i++) {
  if (x.equality_skipped(i) || x.known_skipped(i)) skipped.push(name(i));
}

const failures = x.run_all();
if (failures !== 0) {
  const w = new Uint32Array(memory.buffer, x.failure_ptr(), 22);
  console.error(
    `[simd] ${failures} failing check(s). First: ${w[0] === 1 ? "equality" : "known answer"} of "${name(w[1])}"\n` +
      `  a        ${hex(w.subarray(2, 6))}\n  b        ${hex(w.subarray(6, 10))}\n` +
      `  c        ${hex(w.subarray(10, 14))}\n  expected ${hex(w.subarray(14, 18))}\n  got      ${hex(w.subarray(18, 22))}`,
  );
  process.exit(1);
}
console.log(
  `[simd] wasm simd128 equals scalar: ${ops - skipped.length} of ${ops} operations checked` +
    (skipped.length ? `; skipped until their leaf merges: ${skipped.join(", ")}` : ""),
);
