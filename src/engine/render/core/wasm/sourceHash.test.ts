// ADR 0827 (api-and-models.md section 7.4; after 0543, 0370 and 0157): the committed myco_render.wasm must match its Rust
// sources. This test recomputes the source hash of native/render/ and of its path dependencies with node:crypto, by the
// rule in native/render/crates/render-wasm/source_hash.rs, and compares it with hash.json and with the hash the wasm
// embeds (read through its glue's `source_hash`). Skipped when native/render is absent (an exported project, a package).
//
// The source hash covers what cargo compiles. What else makes the module (the build script, the rustflags and rustc
// wrapper it uses, and the binaryen version, whose wasm-opt rewrites the module) is hashed by the rule in
// native/render/build.mjs ("the tools hash"), which this test recomputes too; and the committed module's own SHA-256
// is in hash.json, so a module of another build is noticed even at the same size.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { initSync, source_hash } from "./myco_render.js";

const nativeRender = fileURLToPath(new URL("../../../../../native/render/", import.meta.url));
const wasmDir = fileURLToPath(new URL("./", import.meta.url));
const WASM = "myco_render.wasm";
const REBUILD = "run `npm run build:render` (node native/render/build.mjs)";

/** Directories never descended into, at any depth. */
const SKIPPED_DIRS: readonly string[] = ["target", "vectors", "tests"];
/** File names hashed whatever their extension. */
const HASHED_NAMES: readonly string[] = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "config.toml"];
/** File name endings hashed: Rust sources, and the shaders the passes include. */
const HASHED_ENDINGS: readonly string[] = [".rs", ".wgsl", ".bin"];
/** What the module is built from outside its root, relative to it; an entry that does not exist adds nothing. */
const SHARED: readonly string[] = ["../common/simd", "../common/wire", "../visibility/Cargo.toml", "../visibility/crates/vis-cull", "../visibility/crates/vis-raster"];
/** The digest of the fixture both this test and render-wasm's tests/source_hash.rs check. */
const FIXTURE_HASH = "21bd467580976565457fec2282f773b3";
/** The digest of the fixture's root alone, with nothing beside it (OWN_HASH in tests/source_hash.rs). */
const OWN_HASH = "1b6c1475235390860fcb378bb2b00600";

/** The hashed files of `root` and of what it shares as `[key, absolutePath]`, sorted by key in ascending byte order. */
function hashedFiles(root: string): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string, prefix: string): void => {
    // withFileTypes reports symlinks as symlinks, so they are neither followed nor hashed.
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.includes(entry.name)) walk(path, key);
      } else if (entry.isFile() && (HASHED_NAMES.includes(entry.name) || HASHED_ENDINGS.some((ending) => entry.name.endsWith(ending)))) {
        out.push([key, path]);
      }
    }
  };
  walk(root, "");
  for (const shared of SHARED) {
    const path = join(root, ...shared.split("/"));
    if (!existsSync(path)) continue;
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, shared);
    else if (stat.isFile()) out.push([shared, path]);
  }
  return out.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
}

/** `contents` with every `\r\n` replaced by `\n`, byte for byte as the Rust side does it. */
function normalise(contents: Buffer): Buffer {
  const parts: Buffer[] = [];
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
function digest(entries: [string, Buffer][]): string {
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

/** The source hash of `root` as 32 lowercase hex digits. */
function sourceHash(root: string): string {
  return digest(hashedFiles(root).map(([key, path]) => [key, normalise(readFileSync(path))]));
}

/** The scripts a build runs, relative to the root (build.mjs's TOOL_FILES). */
const TOOL_FILES: readonly string[] = ["build.mjs", "../rustflags.mjs", "../rustc-wrapper.mjs", "../rustc-wrapper.cmd"];
/** The key of the binaryen version's entry. */
const BINARYEN_KEY = "npm:binaryen";

/** The tools hash of `root` with binaryen at version `binaryen`, by the rule in native/render/build.mjs. */
function toolsHash(root: string, binaryen: string): string {
  const entries = TOOL_FILES.map((key): [string, Buffer] => [key, normalise(readFileSync(join(root, ...key.split("/"))))]);
  entries.push([BINARYEN_KEY, Buffer.from(binaryen, "utf8")]);
  return digest(entries.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8"))));
}

/** The binaryen version package-lock.json resolves to. */
function lockedBinaryen(): string {
  const lock = JSON.parse(readFileSync(join(nativeRender, "..", "..", "package-lock.json"), "utf8")) as { packages?: Record<string, { version?: string }> };
  const version = lock.packages?.["node_modules/binaryen"]?.version;
  if (version === undefined) throw new Error("package-lock.json resolves no binaryen package");
  return version;
}

/** What hash.json records. */
interface Recorded {
  sourceHash: string;
  toolsHash: string;
  bytes: Record<string, number>;
  sha256: Record<string, string>;
}

const OWN_KEYS = [
  ".cargo/config.toml",
  "Cargo.lock",
  "Cargo.toml",
  "crates/a/Cargo.toml",
  "crates/a/src/lib.rs",
  "crates/b/src/lib.rs",
  "rust-toolchain.toml",
  "shaders/caster.wgsl",
];
const SHARED_KEYS = [
  "../common/wire/Cargo.toml",
  "../common/wire/src/lib.rs",
  "../visibility/Cargo.toml",
  "../visibility/crates/vis-cull/src/lib.rs",
  "../visibility/crates/vis-raster/Cargo.toml",
];

/**
 * Runs `body` on the fixture (the same files as render-wasm's tests/source_hash.rs): a `native/` in a temp dir, removed
 * afterwards, with the root (`render/`) and, unless `alone`, what sits beside it.
 */
function withFixture(body: (root: string) => void, options: { lf?: boolean; alone?: boolean } = {}): void {
  const base = process.env.TEMP ?? process.env.TMPDIR ?? "/tmp";
  const native = mkdtempSync(join(base, "myco-render-source-hash-"));
  try {
    const fix = (s: string) => (options.lf ? s.replace(/\r\n/g, "\n") : s);
    const own: [string, string][] = [
      ["render/Cargo.toml", fix('[workspace]\r\nmembers = ["crates/*"]\r\n')],
      ["render/rust-toolchain.toml", '[toolchain]\nchannel = "1.99.1"\n'],
      ["render/Cargo.lock", "# lock\n"],
      ["render/.cargo/config.toml", "[target.wasm32-unknown-unknown]\n"],
      ["render/crates/a/Cargo.toml", '[package]\nname = "a"\n'],
      ["render/crates/a/src/lib.rs", fix("pub fn a() {}\r\n")],
      ["render/crates/b/src/lib.rs", "pub fn b() {}\n"],
      ["render/shaders/caster.wgsl", fix("@vertex\r\nfn main() {}\r\n")],
      // Left out: skipped directories at any depth, and other file types.
      ["render/crates/a/tests/t.rs", "fn t() {}\n"],
      ["render/target/debug/x.rs", "fn x() {}\n"],
      ["render/vectors/core.json", "{}\n"],
      ["render/README.md", "# render\n"],
      ["render/build.mjs", "export {};\n"],
    ];
    const shared: [string, string][] = [
      ["common/wire/Cargo.toml", '[package]\nname = "myco-wire"\n'],
      ["common/wire/src/lib.rs", "pub fn wire() {}\n"],
      ["visibility/Cargo.toml", "[workspace]\n"],
      ["visibility/crates/vis-cull/src/lib.rs", "pub fn cull() {}\n"],
      ["visibility/crates/vis-raster/Cargo.toml", '[package]\nname = "vis-raster"\n'],
      // The build's tools beside the root: in the tools hash, never in the source hash.
      ["rustflags.mjs", "export const flags = [];\n"],
      ["rustc-wrapper.mjs", "export {};\n"],
      ["rustc-wrapper.cmd", fix("@echo off\r\nnode wrapper\r\n")],
      // Left out: skipped directories, what is not a listed dependency, and (absent) common/simd.
      ["common/wire/tests/t.rs", "fn t() {}\n"],
      ["common/wire/target/x.rs", "fn x() {}\n"],
      ["common/other/src/lib.rs", "pub fn other() {}\n"],
      ["visibility/Cargo.lock", "# lock\n"],
      ["visibility/crates/vis-wasm/src/lib.rs", "pub fn w() {}\n"],
    ];
    for (const [rel, contents] of options.alone ? own : [...own, ...shared]) {
      const path = join(native, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
    }
    body(join(native, "render"));
  } finally {
    rmSync(native, { recursive: true, force: true });
  }
}

describe.skipIf(!existsSync(nativeRender))("render core source hash", () => {
  it("hashes the fixture to the digest Rust computes", () => {
    withFixture((root) => {
      expect(sourceHash(root)).toBe(FIXTURE_HASH);
    });
  });

  it("hashes path dependencies under their relative path, and leaves out skipped directories and other file types", () => {
    withFixture((root) => {
      expect(hashedFiles(root).map(([key]) => key)).toEqual([...SHARED_KEYS, ...OWN_KEYS]);
    });
  });

  it("hashes a root with nothing beside it as its own files", () => {
    withFixture(
      (root) => {
        expect(hashedFiles(root).map(([key]) => key)).toEqual(OWN_KEYS);
        expect(sourceHash(root)).toBe(OWN_HASH);
      },
      { alone: true },
    );
  });

  it("hashes CRLF and LF checkouts the same", () => {
    let lf = "";
    withFixture(
      (root) => {
        lf = sourceHash(root);
      },
      { lf: true },
    );
    expect(lf).toBe(FIXTURE_HASH);
  });

  it("hashes the build's tools: a line more in any of its scripts, or another binaryen, is another hash", () => {
    withFixture((root) => {
      const before = toolsHash(root, "134.0.0");
      expect(toolsHash(root, "134.0.1")).not.toBe(before);
      let last = before;
      for (const tool of TOOL_FILES) {
        appendFileSync(join(root, ...tool.split("/")), "// one more line\n");
        const now = toolsHash(root, "134.0.0");
        expect(now, tool).not.toBe(last);
        expect(now, tool).not.toBe(before);
        last = now;
      }
      // The tools are no part of the source hash, which is the one the module embeds.
      expect(sourceHash(root)).toBe(FIXTURE_HASH);
    });
  });

  it("hashes the tools of CRLF and LF checkouts the same", () => {
    const hashes: string[] = [];
    for (const lf of [false, true]) {
      withFixture(
        (root) => {
          hashes.push(toolsHash(root, "134.0.0"));
        },
        { lf },
      );
    }
    expect(hashes[1]).toBe(hashes[0]);
  });

  const hashFile = join(wasmDir, "hash.json");
  const wasmFile = join(wasmDir, WASM);
  /** hash.json, or an error that says how to make it. */
  const recorded = (): Recorded => {
    if (!existsSync(hashFile) || !existsSync(wasmFile)) throw new Error(`${hashFile} or ${WASM} is missing: ${REBUILD}`);
    return JSON.parse(readFileSync(hashFile, "utf8")) as Recorded;
  };

  it(`matches the module's hash.json (else: ${REBUILD})`, () => {
    expect(sourceHash(nativeRender), `hash.json is stale: ${REBUILD}`).toBe(recorded().sourceHash);
  });

  it(`matches the tools hash in hash.json: the build script, its helpers and binaryen (else: ${REBUILD})`, () => {
    expect(toolsHash(nativeRender, lockedBinaryen()), `hash.json is stale: ${REBUILD}`).toBe(recorded().toolsHash);
  });

  it(`matches the hash ${WASM} embeds`, () => {
    const { sourceHash: source } = recorded();
    initSync({ module: readFileSync(wasmFile) });
    expect(source_hash(), `${WASM} embeds a stale hash: ${REBUILD}`).toBe(source);
  });

  it(`finds ${WASM} to be the bytes hash.json records`, () => {
    const { bytes, sha256 } = recorded();
    const module = readFileSync(wasmFile);
    expect(module.length, `${WASM} and hash.json are not of one build: ${REBUILD}`).toBe(bytes[WASM]);
    expect(createHash("sha256").update(module).digest("hex"), `${WASM} and hash.json are not of one build: ${REBUILD}`).toBe(sha256[WASM]);
  });

  it.each(["vsm", "field", "lights", "gi"])("finds the %s kernels' text beside the module to be its source, as hash.json records", (kernels) => {
    const { bytes, sha256 } = recorded();
    const name = `myco_render.${kernels}.wgsl`;
    const file = readFileSync(join(wasmDir, name));
    expect(file.length, `${name} and hash.json are not of one build: ${REBUILD}`).toBe(bytes[name]);
    expect(createHash("sha256").update(file).digest("hex"), `${name} and hash.json are not of one build: ${REBUILD}`).toBe(sha256[name]);
    const source = readFileSync(join(nativeRender, "crates/render-core/src/kernels", `${kernels}.wgsl`));
    expect(normalise(file).equals(normalise(source)), `${name} is stale: ${REBUILD}`).toBe(true);
  });
});
