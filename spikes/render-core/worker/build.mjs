#!/usr/bin/env node
// Builds what the worker proof's page needs (README.md) into dist/, which is not committed:
//   node spikes/render-core/worker/build.mjs
//
//   dist/index.html, page.js, worker.js, stats.js   the page (web/)
//   dist/pkg/worker_proof.js, worker_proof_bg.wasm  the proof's own module (proof/), through wasm-bindgen
//   dist/web/*, dist/build/shared.wasm              the shared-memory spike's consumer (../shared-memory/), as that
//                                                   spike's own runner lays it out: a Worker reading columns the page
//                                                   writes into a shared WebAssembly.Memory
//
// dist/ is what both hosts serve: the runner's own server for Edge, and Tauri's custom protocol, which embeds it in the
// app at build time (src-tauri/tauri.proof.conf.json: `frontendDist`).
//
// Needs what `npm run build:render` needs: the pinned Rust toolchain (taken from native/render/rust-toolchain.toml by
// running cargo there), the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.130.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const shared = fileURLToPath(new URL("../shared-memory/", import.meta.url));
/** Where cargo runs, so rustup takes the render core's pinned toolchain. */
const toolchainDir = join(repo, "native", "render");
export const DIST = join(here, "dist");
const TARGET = "wasm32-unknown-unknown";

function run(cmd, args, options = {}) {
  console.log(`[worker proof] ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { cwd: toolchainDir, stdio: "inherit", ...options });
}

/** Builds everything and lays dist/ out. Returns the size of the proof's module in bytes. */
export function build() {
  // The proof's module. Its own target directory: the render core's build passes other flags (path remapping, a rustc
  // wrapper), and sharing a directory would make each build throw the other's away. simd128 as the product has it.
  const target = join(here, "proof", "target");
  run("cargo", ["build", "--release", "--locked", "--target", TARGET, "--manifest-path", join(here, "proof", "Cargo.toml"), "--target-dir", target], {
    env: { ...process.env, RUSTFLAGS: "-C target-feature=+simd128" },
  });
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(join(DIST, "pkg"), { recursive: true });
  run("wasm-bindgen", ["--target", "web", "--out-dir", join(DIST, "pkg"), "--out-name", "worker_proof", join(target, TARGET, "release", "worker_proof.wasm")]);

  // The shared-memory spike's consumer, built as that spike's runner builds it (no_std, atomics, an imported shared
  // memory, on the stable toolchain).
  const sharedTarget = join(here, "proof", "target-shared");
  run("cargo", ["build", "--release", "--target", TARGET, "--manifest-path", join(shared, "rust", "shared", "Cargo.toml"), "--target-dir", sharedTarget], {
    env: {
      ...process.env,
      RUSTFLAGS: "-C target-feature=+atomics,+bulk-memory,+mutable-globals -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--max-memory=4294967296 -C link-arg=--export=__heap_base",
    },
  });
  mkdirSync(join(DIST, "build"), { recursive: true });
  copyFileSync(join(sharedTarget, TARGET, "release", "spike_shared.wasm"), join(DIST, "build", "shared.wasm"));
  // Its page and scripts, unchanged: they ask for /web/... and /build/shared.wasm.
  mkdirSync(join(DIST, "web"), { recursive: true });
  for (const file of ["page.html", "threads.js", "worker.js", "common.js"]) copyFileSync(join(shared, "web", file), join(DIST, "web", file));

  // The proof's own page.
  cpSync(join(here, "web"), DIST, { recursive: true });

  const wasm = join(DIST, "pkg", "worker_proof_bg.wasm");
  if (!existsSync(wasm)) throw new Error(`the build wrote no ${wasm}`);
  const bytes = statSync(wasm).size;
  console.log(`[worker proof] wrote ${DIST} (worker_proof_bg.wasm: ${bytes} bytes)`);
  return bytes;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) build();
