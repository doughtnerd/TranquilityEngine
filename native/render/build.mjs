#!/usr/bin/env node
// `npm run build:render` (ADR 0827; docs/design/0827-render-core/api-and-models.md section 7.4): compiles native/render
// to WebAssembly with simd128, runs wasm-bindgen and `wasm-opt -O3`, and writes the module (myco_render.wasm), its
// wasm-bindgen glue, the kernel modules' texts it loads (myco_render.<module>.wgsl) and hash.json to src/engine/render/core/wasm/, which is committed, so the engine builds without
// Rust. Modelled on native/visibility/build.mjs (toolchain checks, wasm-bindgen pin, source hash); added here: the
// wgpu pin check, wasm-opt, and two modes.
//
//   node native/render/build.mjs            the committed module
//   node native/render/build.mjs --scalar   the same module without +simd128, into test-results/render-core/scalar/
//                                           (never committed; the proof reports every measurement scalar and with SIMD)
//   node native/render/build.mjs --check    compares the committed hash.json with the sources, with the build's tools
//                                           (this script among them) and with the committed module's bytes; exits 1
//                                           when stale. Needs no Rust and no node_modules.
//
// A build needs the toolchain pinned in rust-toolchain.toml, `rustup target add wasm32-unknown-unknown`,
// wasm-bindgen-cli at the version pinned in Cargo.toml, and `npm install` (wasm-opt comes from the binaryen package).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompressSync, constants as zlib } from "node:zlib";
import { configRustflags, wasmBuildEnv } from "../rustflags.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));
const out = fileURLToPath(new URL("../../src/engine/render/core/wasm/", import.meta.url));
const scalarOut = fileURLToPath(new URL("../../test-results/render-core/scalar/", import.meta.url));
const TARGET = "wasm32-unknown-unknown";
const CRATE = "render-wasm";
const OUT_NAME = "myco_render";
// The page-side module (task B18): the views and the queries with no GPU crate, and no glue (it imports nothing).
const PAGE_CRATE = "render-page";
const PAGE_OUT_NAME = "myco_render_page";
// The same module over the null device (seam T15 of docs/plans/2026-12-core-frame.md): what unit tests load to run the
// core and read its draw log. Built with render-wasm's `null-device` feature, in its own target directory.
const NULL_OUT_NAME = "myco_render_null";
const NULL_FEATURE = "null-device";
const SIMD = "+simd128";
/**
 * The modules whose generated kernels' texts ship beside the module as files, `myco_render.<module>.wgsl`, rather than
 * linked into it (render-core/src/kernels/texts.rs); the host loads one when a pass first asks for it.
 */
const TEXT_MODULES = ["vsm", "field", "lights", "gi"];
const textSource = (module) => `${root}crates/render-core/src/kernels/${module}.wgsl`;
const textName = (module) => `${OUT_NAME}.${module}.wgsl`;

/**
 * The wgpu pin (api-and-models.md section 7.3; owner, 2026-12-23): v31.0.1 plus the backport of gfx-rs/wgpu#10438.
 * Cargo.toml's [patch.crates-io] says the same; README.md says how to move it.
 */
const WGPU_REPO = "https://github.com/doughtnerd/wgpu.git";
const WGPU_REV = "572386141d498821ceefde9d134a6e3cc5ba49a7";

/**
 * What wasm-opt may assume of the module: the features rustc's wasm32-unknown-unknown target has on by default at the
 * pinned toolchain, plus simd128 for the committed build. Named one by one (not --all-features), so wasm-opt can
 * neither use a feature the build did not, nor accept a scalar build that holds a vector instruction.
 */
const WASM_FEATURES = ["bulk-memory", "bulk-memory-opt", "mutable-globals", "sign-ext", "nontrapping-float-to-int", "multivalue", "reference-types"];

// ---------------------------------------------------------------------------------------------------------------------
// The source hash, by the rule in crates/render-wasm/source_hash.rs (the module embeds the same hash, computed by its
// build script; src/engine/render/core/wasm/sourceHash.test.ts computes it a third time). It covers what cargo
// compiles; the tools hash below covers the rest of what makes the module.

/** Directories never descended into, at any depth. */
const SKIPPED_DIRS = ["target", "vectors", "tests"];
/** File names hashed whatever their extension. */
const HASHED_NAMES = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "config.toml"];
/** File name endings hashed. */
const HASHED_ENDINGS = [".rs", ".wgsl", ".bin"];
/** What the module is built from outside native/render, relative to it; an entry that does not exist adds nothing. */
const SHARED = ["../common/simd", "../common/wire", "../visibility/Cargo.toml", "../visibility/crates/vis-cull", "../visibility/crates/vis-raster"];

/** The hashed files as `[key, path]`, sorted by key in ascending byte order. */
function hashedFiles(base) {
  const files = [];
  const walk = (dir, prefix) => {
    // withFileTypes reports symlinks as symlinks, so they are neither followed nor hashed.
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.includes(entry.name)) walk(path, key);
      } else if (entry.isFile() && (HASHED_NAMES.includes(entry.name) || HASHED_ENDINGS.some((ending) => entry.name.endsWith(ending)))) {
        files.push([key, path]);
      }
    }
  };
  walk(base, "");
  for (const shared of SHARED) {
    const path = join(base, ...shared.split("/"));
    if (!existsSync(path)) continue;
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, shared);
    else if (stat.isFile()) files.push([shared, path]);
  }
  return files.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
}

/** `contents` with every `\r\n` replaced by `\n`, byte for byte as the Rust side does it. */
function normalise(contents) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < contents.length - 1; i++) {
    if (contents[i] === 0x0d && contents[i + 1] === 0x0a) {
      parts.push(contents.subarray(start, i), Buffer.from([0x0a]));
      i++;
      start = i + 1;
    }
  }
  parts.push(contents.subarray(start));
  return Buffer.concat(parts);
}

/**
 * The digest of `entries` (`[key, contents]`, already in order) as 32 lowercase hex digits: for each, the key, a zero
 * byte, the contents' length as a little-endian u64, then the contents; the SHA-256's first 16 bytes.
 */
function digest(entries) {
  const hash = createHash("sha256");
  for (const [key, contents] of entries) {
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(contents.length));
    hash.update(Buffer.from(key, "utf8"));
    hash.update(Buffer.from([0]));
    hash.update(length);
    hash.update(contents);
  }
  return hash.digest().subarray(0, 16).toString("hex");
}

/** The source hash of `base` as 32 lowercase hex digits. */
function sourceHash(base) {
  return digest(hashedFiles(base).map(([key, path]) => [key, normalise(readFileSync(path))]));
}

// ---------------------------------------------------------------------------------------------------------------------
// The tools hash: what turns those sources into the module and is not a source cargo sees, so the source hash (which
// the module embeds, computed by its Rust build script) cannot cover it. Recorded beside it in hash.json; recomputed by
// `--check` and by sourceHash.test.ts, by the same rule.
//
// The rule: the files of TOOL_FILES (keys as listed, relative to native/render, contents with `\r\n` as `\n`) and one
// entry `npm:binaryen` whose contents are the version package-lock.json resolves the binaryen package to (wasm-opt
// rewrites the module, so another version gives other bytes); in ascending byte order of their keys, fed to the digest
// as the source hash's files are. A build stops unless the installed binaryen is that version.
//
// Not hashed, because the build checks them against something that is: the Rust toolchain (rust-toolchain.toml),
// wasm-bindgen-cli (pinned in Cargo.toml, compared in `checkToolchain`) and the wgpu revision (Cargo.lock, compared in
// `checkWgpuPin`). Not hashed, because they do not change the module: Node's version (wasm-opt is binaryen's own
// build, run by Node), package.json's script lines, test.mjs, README.md and every directory named `tests`.

/** The scripts a build runs: this one, the rustflags and path remapping it imports, and the rustc wrapper those set. */
const TOOL_FILES = ["build.mjs", "../rustflags.mjs", "../rustc-wrapper.mjs", "../rustc-wrapper.cmd"];
/** The key of the binaryen version's entry. */
const BINARYEN_KEY = "npm:binaryen";

/** The binaryen version package-lock.json resolves to. */
function lockedBinaryen() {
  const version = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8")).packages?.["node_modules/binaryen"]?.version;
  if (typeof version !== "string") fail("package-lock.json resolves no binaryen package (it is a dev dependency: wasm-opt comes from it).");
  return version;
}

/** The tools hash of `base` with binaryen at `binaryen`, as 32 lowercase hex digits. */
function toolsHash(base, binaryen) {
  const entries = TOOL_FILES.map((key) => [key, normalise(readFileSync(join(base, ...key.split("/"))))]);
  entries.push([BINARYEN_KEY, Buffer.from(binaryen, "utf8")]);
  return digest(entries.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8"))));
}

/** The SHA-256 of the file at `path` as 64 lowercase hex digits. */
function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// ---------------------------------------------------------------------------------------------------------------------

function fail(message) {
  console.error(`[build:render] ${message}`);
  process.exit(1);
}

/** The environment of host tools (cargo metadata, wasm-bindgen): RUSTFLAGS are dropped, so nothing but the configs applies. */
function hostEnv() {
  const env = { ...process.env };
  delete env.RUSTFLAGS;
  delete env.CARGO_ENCODED_RUSTFLAGS;
  delete env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS;
  return env;
}

/** Runs `cmd args` in native/render with inherited stdio, in `env` (the host tools' by default). */
function run(cmd, args, env = hostEnv()) {
  try {
    execFileSync(cmd, args, { cwd: root, stdio: "inherit", env });
  } catch {
    fail(`\`${cmd} ${args.join(" ")}\` failed; the output above says why.`);
  }
}

/** Fails with a fix-it message unless cargo runs, the wasm32 target is installed and wasm-bindgen-cli matches the pin. */
function checkToolchain() {
  try {
    execFileSync("cargo", ["--version"], { cwd: root, stdio: "ignore" });
  } catch {
    fail("cargo is not on PATH. Install Rust via rustup (https://rustup.rs), then reopen the shell.");
  }
  let installed = null;
  try {
    // run in native/render, so rustup answers for the toolchain rust-toolchain.toml pins
    installed = execFileSync("rustup", ["target", "list", "--installed"], { cwd: root, encoding: "utf8" });
  } catch {
    // rustup is absent (a non-rustup toolchain): cargo reports any gap.
  }
  if (installed !== null && !installed.split(/\r?\n/).map((line) => line.trim()).includes(TARGET)) {
    fail(`the ${TARGET} target is not installed. Run in native/render: rustup target add ${TARGET}`);
  }
  const pinned = /wasm-bindgen = "=([\d.]+)"/.exec(readFileSync(new URL("Cargo.toml", import.meta.url), "utf8"))?.[1];
  let bindgen = "";
  try {
    bindgen = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim().split(" ")[1];
  } catch {
    // reported below
  }
  if (bindgen !== pinned) {
    fail(`wasm-bindgen-cli ${pinned} is needed (found ${bindgen || "none"}): cargo install wasm-bindgen-cli --version ${pinned} --locked`);
  }
  if (!existsSync(wasmOptScript())) {
    fail("wasm-opt is missing: run `npm install` (it comes from the binaryen dev dependency).");
  }
  // The tools hash records the version package-lock.json resolves to, so that is the version that must run.
  const locked = lockedBinaryen();
  const binaryen = JSON.parse(readFileSync(join(repo, "node_modules", "binaryen", "package.json"), "utf8")).version;
  if (binaryen !== locked) {
    fail(`binaryen ${locked} is needed (package-lock.json), ${binaryen} is installed: run \`npm install\`.`);
  }
  console.log("[build:render] toolchain ok");
}

/**
 * Fails unless every wgpu and naga crate of the dependency graph resolves to the pinned revision of the pinned
 * repository (api-and-models.md section 7.3). `--locked`: Cargo.lock is committed, and a build never rewrites it.
 */
function checkWgpuPin() {
  let metadata;
  try {
    metadata = JSON.parse(
      execFileSync("cargo", ["metadata", "--format-version", "1", "--locked"], { cwd: root, encoding: "utf8", env: hostEnv(), maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] }),
    );
  } catch {
    fail("`cargo metadata --locked` failed; the output above says why (a Cargo.lock that no longer matches the manifests is one cause).");
  }
  const expected = `git+${WGPU_REPO}?rev=${WGPU_REV}#${WGPU_REV}`;
  const family = metadata.packages.filter((p) => /^(wgpu|naga)(-|$)/.test(p.name));
  const wrong = family.filter((p) => p.source !== expected);
  for (const name of ["wgpu", "wgpu-types"]) {
    if (!family.some((p) => p.name === name)) fail(`the dependency graph has no \`${name}\` crate; the wgpu pin cannot be checked.`);
  }
  if (wrong.length > 0) {
    fail(
      `wgpu is not at the pinned revision ${WGPU_REV} of ${WGPU_REPO}:\n` +
        wrong.map((p) => `[build:render]   ${p.name} ${p.version} resolves to ${p.source ?? "a local path"}`).join("\n") +
        "\n[build:render] Fix [patch.crates-io] in native/render/Cargo.toml and Cargo.lock; moving the pin is the owner's decision (native/render/README.md).",
    );
  }
  console.log(`[build:render] wgpu pin ok: ${family.length} crates at ${WGPU_REV.slice(0, 12)} (wgpu ${family.find((p) => p.name === "wgpu").version})`);
}

/** The binaryen package's wasm-opt (a Node script). */
function wasmOptScript() {
  return join(repo, "node_modules", "binaryen", "bin", "wasm-opt");
}

/** `flags` without simd128: the scalar build's rustflags. */
function withoutSimd(flags) {
  const kept = [];
  for (let i = 0; i < flags.length; i++) {
    const next = flags[i + 1];
    if (flags[i] === "-C" && next?.startsWith("target-feature=")) {
      const features = next.slice("target-feature=".length).split(",").filter((f) => f !== SIMD);
      if (features.length > 0) kept.push("-C", `target-feature=${features.join(",")}`);
      i++;
    } else {
      kept.push(flags[i]);
    }
  }
  return kept;
}

/**
 * Builds render-wasm for wasm32 in release, runs wasm-bindgen and wasm-opt, and writes myco_render.wasm with its glue
 * into `dir`. Returns the wasm's path.
 *
 * The function-name and producers sections are dropped (nothing at run time); set MYCO_RENDER_KEEP_NAMES=1 to keep the
 * names for a profile. That build isn't for committing.
 */
function buildWasm(dir, { scalar }) {
  // .cargo/config.toml's +simd128, and the paths remapped so any checkout builds the same bytes (ADR 0432).
  const config = configRustflags(root);
  if (!config.join(" ").includes(SIMD)) fail(`.cargo/config.toml no longer sets ${SIMD} for ${TARGET} (api-and-models.md section 7.2).`);
  const flags = scalar ? withoutSimd(config) : config;
  // The scalar build has its own target directory, so neither build throws the other's cache away.
  const targetDir = scalar ? "target/scalar" : (process.env.CARGO_TARGET_DIR ?? "target");
  const cargo = ["build", "-p", CRATE, "-p", PAGE_CRATE, "--target", TARGET, "--release", "--locked", "--target-dir", targetDir];
  // The scalar build needs no cargo feature: without +simd128, myco-simd selects its array backend by itself (seam S3).
  const started = performance.now();
  run("cargo", cargo, wasmBuildEnv(flags));
  console.log(`[build:render] cargo build: ${((performance.now() - started) / 1000).toFixed(1)} s`);

  const keepNames = process.env.MYCO_RENDER_KEEP_NAMES === "1";
  mkdirSync(dir, { recursive: true });
  const features = [...WASM_FEATURES, ...(scalar ? [] : ["simd"])].map((f) => `--enable-${f}`);
  const wasm = bindgenAndOptimise(dir, targetDir, OUT_NAME, features, keepNames);
  if (!scalar) {
    // The null build: its own target directory, so neither build throws the other's cache away.
    const nullDir = `${targetDir}/null`;
    const nullStarted = performance.now();
    run("cargo", ["build", "-p", CRATE, "--features", NULL_FEATURE, "--target", TARGET, "--release", "--locked", "--target-dir", nullDir], wasmBuildEnv(flags));
    console.log(`[build:render] cargo build (${NULL_FEATURE}): ${((performance.now() - nullStarted) / 1000).toFixed(1)} s`);
    bindgenAndOptimise(dir, nullDir, NULL_OUT_NAME, features, keepNames);
  }
  // The page-side module has no wasm-bindgen glue: cargo's output goes straight to wasm-opt.
  run(process.execPath, [wasmOptScript(), "-O3", ...features, ...(keepNames ? ["-g"] : ["--strip-debug", "--strip-producers"]), `${targetDir}/${TARGET}/release/${PAGE_CRATE.replace(/-/g, "_")}.wasm`, "-o", `${dir}${PAGE_OUT_NAME}.wasm`]);
  return wasm;
}

/**
 * Runs wasm-bindgen and wasm-opt on render-wasm's output in `targetDir` and writes `<name>.wasm` with its glue into
 * `dir`. Returns the wasm's path.
 */
function bindgenAndOptimise(dir, targetDir, name, features, keepNames) {
  const staging = resolve(root, targetDir, "bindgen");
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  run("wasm-bindgen", [
    `${targetDir}/${TARGET}/release/${CRATE.replace(/-/g, "_")}.wasm`,
    "--target",
    "web",
    "--out-dir",
    staging,
    "--out-name",
    name,
    "--omit-default-module-path",
    // The glue can make a new instance of the module in place of one that threw or trapped (`__wbg_reset_state`; task
    // FX13, `CoreMemory.load`): a closure of the instance before then throws rather than run in the new one's memory.
    // The flag changes the glue only; the module's bytes are the same with and without it.
    "--experimental-reset-state-function",
    ...(keepNames ? [] : ["--remove-name-section", "--remove-producers-section"]),
  ]);
  const wasm = `${dir}${name}.wasm`;
  run(process.execPath, [wasmOptScript(), "-O3", ...features, ...(keepNames ? ["-g"] : ["--strip-debug", "--strip-producers"]), join(staging, `${name}_bg.wasm`), "-o", wasm]);
  // The glue names no wasm file (--omit-default-module-path): the host passes the module, so the design's name is free.
  copyFileSync(join(staging, `${name}.js`), `${dir}${name}.js`);
  copyFileSync(join(staging, `${name}.d.ts`), `${dir}${name}.d.ts`);
  copyFileSync(join(staging, `${name}_bg.wasm.d.ts`), `${dir}${name}.wasm.d.ts`);
  return wasm;
}

/** Prints a built file's raw and brotli sizes under `name`; returns the raw size. */
function report(path, name = `${OUT_NAME}.wasm`) {
  const bytes = readFileSync(path);
  const brotli = brotliCompressSync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: zlib.BROTLI_MAX_QUALITY, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  const kb = (n) => (n / 1024).toFixed(1);
  console.log(`[build:render] ${name}: ${bytes.length} bytes raw (${kb(bytes.length)} KB), ${brotli.length} bytes brotli (${kb(brotli.length)} KB)`);
  return bytes.length;
}

/** Loads the built module through its glue and returns the source hash it embeds. */
async function readSourceHash(dir, wasm, name = OUT_NAME) {
  // the query makes a second build in one process load the new glue, not the cached one
  const glue = await import(`${pathToFileURL(`${dir}${name}.js`).href}?t=${Date.now()}`);
  glue.initSync({ module: readFileSync(wasm) });
  return glue.source_hash();
}

/** `--check`: the committed hash.json against the sources, the build's tools and the committed module. */
function check() {
  const hashFile = `${out}hash.json`;
  const wasm = `${out}${OUT_NAME}.wasm`;
  const rebuild = "run `npm run build:render` and commit src/engine/render/core/wasm/";
  const pageWasm = `${out}${PAGE_OUT_NAME}.wasm`;
  if (!existsSync(hashFile) || !existsSync(wasm)) fail(`${existsSync(hashFile) ? wasm : hashFile} is missing: ${rebuild}.`);
  if (!existsSync(pageWasm)) fail(`${pageWasm} is missing: ${rebuild}.`);
  const nullWasm = `${out}${NULL_OUT_NAME}.wasm`;
  if (!existsSync(nullWasm)) fail(`${nullWasm} is missing: ${rebuild}.`);
  const texts = TEXT_MODULES.map((module) => [textName(module), `${out}${textName(module)}`]);
  for (const [, path] of texts) if (!existsSync(path)) fail(`${path} is missing: ${rebuild}.`);
  const recorded = JSON.parse(readFileSync(hashFile, "utf8"));
  const live = sourceHash(root);
  if (recorded.sourceHash !== live) {
    fail(`the committed module is stale: hash.json records ${recorded.sourceHash}, the sources hash to ${live}; ${rebuild}.`);
  }
  const tools = toolsHash(root, lockedBinaryen());
  if (recorded.toolsHash !== tools) {
    fail(
      `the committed module is stale: hash.json records tools hash ${recorded.toolsHash}, the build's tools hash to ${tools} ` +
        `(native/render/build.mjs, native/rustflags.mjs, native/rustc-wrapper.* or the binaryen version changed); ${rebuild}.`,
    );
  }
  const bytes = statSync(wasm).size;
  const moduleSha = sha256(wasm);
  const modules = [[OUT_NAME, wasm], [PAGE_OUT_NAME, pageWasm], [NULL_OUT_NAME, nullWasm]].map(([name, path]) => [`${name}.wasm`, path]);
  for (const [name, path] of [...modules, ...texts]) {
    const size = statSync(path).size;
    if (recorded.bytes?.[name] !== size) {
      fail(`${name} is ${size} bytes, hash.json records ${recorded.bytes?.[name]}: they are not of one build; ${rebuild}.`);
    }
    const sha = sha256(path);
    if (recorded.sha256?.[name] !== sha) {
      fail(`${name} has SHA-256 ${sha}, hash.json records ${recorded.sha256?.[name]}: they are not of one build; ${rebuild}.`);
    }
  }
  console.log(`[build:render] hash ok: sources ${live}, tools ${tools} (${OUT_NAME}.wasm, ${bytes} bytes, SHA-256 ${moduleSha})`);
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => !["--scalar", "--check"].includes(arg));
  if (unknown.length > 0 || args.length > 1) fail(`usage: node native/render/build.mjs [--scalar | --check] (got: ${args.join(" ")})`);
  if (args[0] === "--check") return check();

  const scalar = args[0] === "--scalar";
  checkToolchain();
  checkWgpuPin();
  const dir = scalar ? scalarOut : out;
  const wasm = buildWasm(dir, { scalar });
  const bytes = report(wasm);
  const pageWasm = `${dir}${PAGE_OUT_NAME}.wasm`;
  const pageBytes = report(pageWasm, `${PAGE_OUT_NAME}.wasm`);

  // The module's own hash (its build script's) must be the one this script computes: the two rules are one rule.
  const embedded = await readSourceHash(dir, wasm);
  const live = sourceHash(root);
  if (embedded !== live) {
    fail(`the module embeds source hash ${embedded}, this script computes ${live}: source_hash.rs and build.mjs no longer follow one rule, or a source changed during the build.`);
  }
  if (scalar) {
    console.log(`[build:render] scalar build (no ${SIMD}), source hash ${embedded}; wrote ${dir} (not for committing)`);
    return;
  }
  // The TypeScript side of the boundary, from the same declarations the module was just built from (api-and-models.md
  // section 7.4). render-abi's tests/generated.rs fails when the committed file differs (`npm run test:render`).
  run("cargo", ["run", "--quiet", "--locked", "-p", "render-abi", "--bin", "render-abi-gen"]);
  // The C side, for native hosts (task C14): native/render/include/render.h, committed; tests/c_header.rs fails when
  // the committed file differs.
  run("cargo", ["run", "--quiet", "--locked", "-p", "render-abi", "--bin", "render-abi-gen", "--", "--c-header"]);
  const nullWasm = `${dir}${NULL_OUT_NAME}.wasm`;
  const nullBytes = report(nullWasm, `${NULL_OUT_NAME}.wasm`);
  const nullEmbedded = await readSourceHash(dir, nullWasm, NULL_OUT_NAME);
  if (nullEmbedded !== live) fail(`${NULL_OUT_NAME}.wasm embeds source hash ${nullEmbedded}, this script computes ${live}: the two modules are not of one source.`);
  const tools = toolsHash(root, lockedBinaryen());
  const moduleSha = sha256(wasm);
  const texts = TEXT_MODULES.map((module) => {
    const path = `${dir}${textName(module)}`;
    // As the compiler read it, byte for byte: the module refuses a file that is not the one its ranges were made of.
    copyFileSync(textSource(module), path);
    report(path, textName(module));
    return [textName(module), path];
  });
  const record = {
    sourceHash: embedded,
    toolsHash: tools,
    bytes: { [`${OUT_NAME}.wasm`]: bytes, [`${PAGE_OUT_NAME}.wasm`]: pageBytes, [`${NULL_OUT_NAME}.wasm`]: nullBytes, ...Object.fromEntries(texts.map(([name, path]) => [name, statSync(path).size])) },
    sha256: { [`${OUT_NAME}.wasm`]: moduleSha, [`${PAGE_OUT_NAME}.wasm`]: sha256(pageWasm), [`${NULL_OUT_NAME}.wasm`]: sha256(nullWasm), ...Object.fromEntries(texts.map(([name, path]) => [name, sha256(path)])) },
  };
  writeFileSync(`${dir}hash.json`, JSON.stringify(record, null, 2) + "\n");
  console.log(`[build:render] source hash ${embedded}, tools hash ${tools}, SHA-256 ${moduleSha}; wrote ${dir}`);
}

await main();
