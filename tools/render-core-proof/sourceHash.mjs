// The render crates' source hash, by the rule of native/render/build.mjs (which the module embeds, computed by
// crates/render-wasm/source_hash.rs): sha256 over, for each hashed file in ascending key order, the key, a zero byte, the
// length as a little-endian u64 and the contents (CRLF as LF); the first 16 bytes. Duplicated here because build.mjs is a
// script that runs on import. If the rule changes there, this must follow; the scalar swap then refuses every module.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SKIPPED_DIRS = ["target", "vectors", "tests"];
const HASHED_NAMES = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "config.toml"];
const HASHED_ENDINGS = [".rs", ".wgsl"];
const SHARED = ["../common/simd", "../common/wire", "../visibility/Cargo.toml", "../visibility/crates/vis-cull", "../visibility/crates/vis-raster"];

function hashedFiles(base) {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.includes(entry.name)) walk(path, key);
      } else if (entry.isFile() && (HASHED_NAMES.includes(entry.name) || HASHED_ENDINGS.some((e) => entry.name.endsWith(e)))) {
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

/** `contents` with every `\r\n` replaced by `\n`. */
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

/** The source hash of the render crates at `base` (native/render) as 32 lowercase hex digits. */
export function renderSourceHash(base) {
  const hash = createHash("sha256");
  for (const [key, path] of hashedFiles(base)) {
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
