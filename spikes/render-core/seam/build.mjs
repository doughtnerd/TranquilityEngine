#!/usr/bin/env node
// Builds the seam proof's own module (proof/, see README.md) into out/, which is not committed:
//   node spikes/render-core/seam/build.mjs
// Needs what `npm run build:render` needs: the pinned Rust toolchain, the wasm32-unknown-unknown target and
// wasm-bindgen-cli 0.2.130. It compiles into native/render/target/, beside the render core's own build, so the two
// share one copy of wgpu's build output.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const target = join(repo, "native", "render", "target");

function run(cmd, args) {
  console.log(`[seam proof] ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { cwd: repo, stdio: "inherit" });
}

run("cargo", ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown", "--manifest-path", join(here, "proof", "Cargo.toml"), "--target-dir", target]);
run("wasm-bindgen", ["--target", "web", "--out-dir", join(here, "out"), "--out-name", "seam_proof", join(target, "wasm32-unknown-unknown", "release", "seam_proof.wasm")]);
console.log(`[seam proof] wrote ${join(here, "out")}`);
