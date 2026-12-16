#!/usr/bin/env node
// `npm run build:meshsdf` (ADR 0784 §1): compiles native/meshsdf's msdf-wasm to WebAssembly with simd128 and writes the
// module, its wasm-bindgen glue and hash.json to src/engine/models/distanceField/wasm/, which is committed, so the
// editor builds without Rust. Editor and export only: games never load it (they read stored fields). Modelled on
// native/lightbake/build.mjs (wasm-bindgen pin, source hash, size gate). The source hash covers native/meshsdf/ and the
// lightmap baker's lb-core, whose BVH it links (crates/msdf-wasm/source_hash.rs).
// Needs the toolchain pinned in rust-toolchain.toml, `rustup target add wasm32-unknown-unknown`, and wasm-bindgen-cli at
// the version pinned in Cargo.toml.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { configRustflags, wasmBuildEnv } from "../rustflags.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const out = fileURLToPath(new URL("../../src/engine/models/distanceField/wasm/", import.meta.url));
const TARGET = "wasm32-unknown-unknown";
const CRATE = "msdf-wasm";
const OUT_NAME = "myco_meshsdf";
/**
 * The module's size tripwire (ADR 0784 §1): a guard against accidental growth, not a design limit (CLAUDE.md). Set from
 * the first build plus 20%, rounded up to the KB: M6 W1 (2026-12-16) built 44,473 bytes (the BVH, the closest-point
 * walk, the sign rays, the far fill, the packed result and the boundary), + 20% = 53,368 B -> 53 KB. Raise it with a line
 * in the M6 build log saying why; never cut a feature to stay under it.
 */
const SIZE_LIMIT = 53 * 1024;

/** The environment of host tools (wasm-bindgen): RUSTFLAGS are dropped, so nothing but the configs applies. */
function hostEnv() {
  const env = { ...process.env };
  delete env.RUSTFLAGS;
  delete env.CARGO_ENCODED_RUSTFLAGS;
  delete env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS;
  return env;
}

/** Runs `cmd args` in native/meshsdf with inherited stdio, in `env` (the host tools' by default). */
function run(cmd, args, env = hostEnv()) {
  try {
    execFileSync(cmd, args, { cwd: root, stdio: "inherit", env });
  } catch {
    console.error(`[build:meshsdf] \`${cmd} ${args.join(" ")}\` failed; the output above says why.`);
    process.exit(1);
  }
}

/** Fails with a fix-it message unless cargo runs, the wasm32 target is installed and wasm-bindgen-cli matches the pin. */
function checkToolchain() {
  try {
    execFileSync("cargo", ["--version"], { cwd: root, stdio: "ignore" });
  } catch {
    console.error("[build:meshsdf] cargo is not on PATH. Install Rust via rustup (https://rustup.rs), then reopen the shell.");
    process.exit(1);
  }
  let installed = null;
  try {
    installed = execFileSync("rustup", ["target", "list", "--installed"], { cwd: root, encoding: "utf8" });
  } catch {
    // rustup is absent (a non-rustup toolchain): cargo reports any gap.
  }
  if (installed !== null && !installed.split(/\r?\n/).map((line) => line.trim()).includes(TARGET)) {
    console.error(`[build:meshsdf] the ${TARGET} target is not installed. Run: rustup target add ${TARGET}`);
    process.exit(1);
  }
  const pinned = /wasm-bindgen = "=([\d.]+)"/.exec(readFileSync(new URL("Cargo.toml", import.meta.url), "utf8"))?.[1];
  let bindgen = "";
  try {
    bindgen = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim().split(" ")[1];
  } catch {
    // reported below
  }
  if (bindgen !== pinned) {
    console.error(`[build:meshsdf] wasm-bindgen-cli ${pinned} is needed (found ${bindgen || "none"}): cargo install wasm-bindgen-cli --version ${pinned} --locked`);
    process.exit(1);
  }
  console.log("[build:meshsdf] toolchain ok");
}

/**
 * Builds msdf-wasm for wasm32 in release (+simd128 from .cargo/config.toml, paths remapped by ../rustflags.mjs) and runs
 * wasm-bindgen into the output folder. The function-name and producers sections are dropped; set
 * MYCO_MESHSDF_KEEP_NAMES=1 to keep the names for a profile. That build isn't for committing.
 */
function buildWasm() {
  run("cargo", ["build", "-p", CRATE, "--target", TARGET, "--release"], wasmBuildEnv(configRustflags(root)));
  mkdirSync(out, { recursive: true });
  const strip = process.env.MYCO_MESHSDF_KEEP_NAMES === "1" ? [] : ["--remove-name-section", "--remove-producers-section"];
  const target = process.env.CARGO_TARGET_DIR ? `${process.env.CARGO_TARGET_DIR}/${TARGET}` : `target/${TARGET}`;
  run("wasm-bindgen", [`${target}/release/${CRATE.replace(/-/g, "_")}.wasm`, "--target", "web", "--out-dir", out, "--out-name", OUT_NAME, "--omit-default-module-path", ...strip]);
  return `${out}${OUT_NAME}_bg.wasm`;
}

/** Fails the build when the wasm passes SIZE_LIMIT; returns its size. */
function gate(path) {
  const bytes = statSync(path).size;
  const kb = (bytes / 1024).toFixed(1);
  if (SIZE_LIMIT > 0 && bytes > SIZE_LIMIT) {
    console.error(
      `[build:meshsdf] ${OUT_NAME}_bg.wasm is ${bytes} bytes (${kb} KB), over its ${SIZE_LIMIT / 1024} KB size gate.\n` +
        "[build:meshsdf] The gate is a tripwire against accidental growth, not a design limit (CLAUDE.md): look for bloat first;\n" +
        "[build:meshsdf] if the growth is wanted, raise SIZE_LIMIT in native/meshsdf/build.mjs and record why in the M6 build log.",
    );
    process.exit(1);
  }
  console.log(`[build:meshsdf] ${OUT_NAME}_bg.wasm: ${bytes} bytes (${kb} KB), gate ${SIZE_LIMIT / 1024} KB`);
  return bytes;
}

/** Loads the built module through its glue and returns the source hash it embeds. */
async function readSourceHash(path) {
  const glue = await import(pathToFileURL(`${out}${OUT_NAME}.js`).href);
  glue.initSync({ module: readFileSync(path) });
  return glue.source_hash();
}

async function main() {
  checkToolchain();
  const wasm = buildWasm();
  const bytes = gate(wasm);
  const sourceHash = await readSourceHash(wasm);
  writeFileSync(`${out}hash.json`, JSON.stringify({ sourceHash, bytes: { [`${OUT_NAME}_bg.wasm`]: bytes } }, null, 2) + "\n");
  console.log(`[build:meshsdf] source hash ${sourceHash}; wrote ${out}`);
}

await main();
