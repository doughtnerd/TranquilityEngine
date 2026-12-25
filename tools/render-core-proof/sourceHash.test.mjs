// Tests for sourceHash.mjs: the render crates' source hash, by the rule of native/render/build.mjs, on a temporary tree.
// Run: node --test tools/render-core-proof/sourceHash.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderSourceHash } from "./sourceHash.mjs";

function tree(files) {
  const base = mkdtempSync(join(tmpdir(), "core-hash-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(base, ...name.split("/").slice(0, -1)), { recursive: true });
    writeFileSync(join(base, ...name.split("/")), text);
  }
  return base;
}

test("a hash is 32 hex digits and changes with a hashed source", () => {
  const a = renderSourceHash(tree({ "Cargo.toml": "x", "crates/a/src/lib.rs": "fn a() {}" }));
  const b = renderSourceHash(tree({ "Cargo.toml": "x", "crates/a/src/lib.rs": "fn b() {}" }));
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

test("CRLF and LF sources hash alike; files the rule skips (tests/, target/, other endings) do not count", () => {
  const lf = renderSourceHash(tree({ "Cargo.toml": "x", "a.rs": "1\n2\n" }));
  const crlf = renderSourceHash(tree({ "Cargo.toml": "x", "a.rs": "1\r\n2\r\n", "tests/t.rs": "z", "target/o.rs": "z", "README.md": "z" }));
  assert.equal(lf, crlf);
});

test("a shared crate outside the folder (../common/simd) is hashed when it exists", () => {
  const parent = mkdtempSync(join(tmpdir(), "core-hash-"));
  mkdirSync(join(parent, "render"), { recursive: true });
  mkdirSync(join(parent, "common", "simd"), { recursive: true });
  writeFileSync(join(parent, "render", "Cargo.toml"), "x");
  const without = renderSourceHash(join(parent, "render"));
  writeFileSync(join(parent, "common", "simd", "lib.rs"), "fn s() {}");
  assert.notEqual(renderSourceHash(join(parent, "render")), without);
});
