#!/usr/bin/env node
// `npm run test:render` (ADR 0827; api-and-models.md section 7.4): the render core's own tests.
//   1. `cargo test` in native/render for the host (every crate; render-null's draw log among them), and one test of a build
//      whose kernels' texts are files that come later, as the browser's are.
//   2. The committed module is the one these sources build (`build.mjs --check`), so step 3 tests this code.
//   3. The built module in Node: the frame's contract (tests/smoke.test.mjs) and the device exports against stand-ins of
//      the browser's GPU objects (tests/device.test.mjs).
// Run from native/render, so rustup takes the toolchain rust-toolchain.toml pins.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

function step(name, cmd, args) {
  console.log(`[test:render] ${name}`);
  try {
    execFileSync(cmd, args, { cwd: root, stdio: "inherit" });
  } catch {
    console.error(`[test:render] ${name} failed; the output above says why.`);
    process.exit(1);
  }
}

step("cargo test (host)", "cargo", ["test", "--locked"]);
step("the kernels' texts as the browser has them", "cargo", ["test", "--locked", "-p", "render-core", "--features", "kernel-texts-beside", "--test", "kernel_texts_beside"]);
step("the committed module matches the sources", process.execPath, ["build.mjs", "--check"]);
step("the built module in Node", process.execPath, ["--test", "tests/smoke.test.mjs", "tests/device.test.mjs", "crates/render-page/tests/parity.test.mjs"]);
