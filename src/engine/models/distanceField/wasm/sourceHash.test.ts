// ADR 0784 §1 (the rule of ADR 0543 over two roots): the committed myco_meshsdf_bg.wasm must match its Rust sources,
// native/meshsdf/ and the lightmap baker's lb-core, whose BVH it links. This test recomputes the source hash with
// node:crypto, by the rule in native/meshsdf/crates/msdf-wasm/source_hash.rs, and compares it with hash.json and with
// the hash the wasm embeds. Skipped when native/meshsdf is absent (an exported project, a package).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { initSync, source_hash } from "./myco_meshsdf.js";

const nativeMeshSdf = fileURLToPath(new URL("../../../../../native/meshsdf/", import.meta.url));
const lbCore = fileURLToPath(new URL("../../../../../native/lightbake/crates/lb-core/", import.meta.url));
const wasmDir = fileURLToPath(new URL("./", import.meta.url));
const REBUILD = "run `npm run build:meshsdf` (node native/meshsdf/build.mjs)";

/** Directories never descended into, at any depth. */
const SKIPPED_DIRS: readonly string[] = ["target", "vectors", "tests"];
/** File names hashed besides `*.rs`. */
const HASHED_NAMES: readonly string[] = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "config.toml"];

/** The hashed files under each `[prefix, root]` as `[key, absolutePath]`, sorted by key in ascending byte order. */
function hashedFiles(roots: readonly (readonly [string, string])[]): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.includes(entry.name)) walk(path, key);
      } else if (entry.isFile() && (entry.name.endsWith(".rs") || HASHED_NAMES.includes(entry.name))) {
        out.push([key, path]);
      }
    }
  };
  for (const [prefix, root] of roots) walk(root, prefix);
  return out.sort((a, b) => Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8")));
}

/** `contents` with every `\r\n` replaced by `\n`. */
const normalise = (contents: Buffer): Buffer => Buffer.from(contents.toString("latin1").replace(/\r\n/g, "\n"), "latin1");

/** The source hash of the two roots as 32 lowercase hex digits. */
function sourceHash(): string {
  const hash = createHash("sha256");
  for (const [key, path] of hashedFiles([["", nativeMeshSdf], ["lb-core", lbCore]])) {
    const contents = normalise(readFileSync(path));
    const length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(contents.length));
    hash.update(Buffer.from(key, "utf8"));
    hash.update(Buffer.from([0]));
    hash.update(length);
    hash.update(contents);
  }
  return hash.digest().subarray(0, 16).toString("hex");
}

describe.skipIf(!existsSync(nativeMeshSdf))("the committed mesh-field builder", () => {
  const hashFile = join(wasmDir, "hash.json");
  const wasmFile = join(wasmDir, "myco_meshsdf_bg.wasm");
  const recorded = () => (JSON.parse(readFileSync(hashFile, "utf8")) as { sourceHash: string }).sourceHash;

  it("hashes lb-core's files under their prefix, and skips build output and tests", () => {
    const keys = hashedFiles([["", nativeMeshSdf], ["lb-core", lbCore]]).map(([k]) => k);
    expect(keys).toContain("lb-core/src/bvh.rs");
    expect(keys).toContain("crates/msdf-core/src/build.rs");
    expect(keys.some((k) => k.split("/").some((part) => SKIPPED_DIRS.includes(part)))).toBe(false);
  });

  it(`matches hash.json (else: ${REBUILD})`, () => {
    expect(sourceHash(), `hash.json is stale: ${REBUILD}`).toBe(recorded());
  });

  it("matches the hash the wasm embeds", () => {
    initSync({ module: readFileSync(wasmFile) });
    expect(source_hash(), `myco_meshsdf_bg.wasm embeds a stale hash: ${REBUILD}`).toBe(recorded());
  });
});
