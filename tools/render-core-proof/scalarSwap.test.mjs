// Tests for scalarSwap.mjs: which files of an export the scalar module replaces, and the swap itself on a temporary folder.
// Run: node --test tools/render-core-proof/scalarSwap.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyScalarSwap, listFiles, planScalarSwap, shippedCoreModule } from "./scalarSwap.mjs";

const EXPORT = ["index.html", "game.json", "myco.js", "assets/player-abc123.js", "assets/myco_visibility_bg-9f8e7d.wasm", "assets/myco_render-Dx3_9aQ.wasm", "project/project.json"];

test("the scalar module replaces the hashed core module of the export, and no other wasm", () => {
  const plan = planScalarSwap(EXPORT, ["myco_render.wasm", "myco_render.js"]);
  assert.deepEqual(plan.replace, [{ from: "myco_render.wasm", to: "assets/myco_render-Dx3_9aQ.wasm" }]);
  assert.equal(plan.shipped, true);
  assert.deepEqual(plan.problems, []);
});

test("an unhashed module name matches too, and the scalar folder's .js and .d.ts are never copied", () => {
  const plan = planScalarSwap(["wasm/myco_render.wasm"], ["myco_render.wasm", "myco_render.d.ts", "myco_render.wasm.d.ts", "myco_render.js"]);
  assert.deepEqual(plan.replace, [{ from: "myco_render.wasm", to: "wasm/myco_render.wasm" }]);
});

test("an export without the core's module says so (nothing loads it today) and replaces nothing", () => {
  const plan = planScalarSwap(EXPORT.filter((f) => !f.includes("myco_render")), ["myco_render.wasm"]);
  assert.equal(plan.shipped, false);
  assert.deepEqual(plan.replace, []);
  assert.match(plan.problems[0], /nothing loads the core's module yet/);
});

test("a missing or ambiguous scalar folder is a problem", () => {
  assert.match(planScalarSwap(EXPORT, []).problems[0], /build\.mjs --scalar/);
  assert.match(planScalarSwap(EXPORT, ["a/myco_render.wasm", "b/myco_render.wasm"]).problems[0], /several modules/);
});

test("applyScalarSwap copies the scalar bytes over the export's module and reports both hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-swap-"));
  const exported = join(dir, "export"), scalar = join(dir, "scalar");
  mkdirSync(join(exported, "assets"), { recursive: true });
  mkdirSync(scalar);
  writeFileSync(join(exported, "assets", "myco_render-abc.wasm"), "simd bytes");
  writeFileSync(join(exported, "assets", "other-abc.wasm"), "other");
  writeFileSync(join(scalar, "myco_render.wasm"), "scalar bytes");
  const before = shippedCoreModule(exported);
  const r = applyScalarSwap(exported, scalar);
  assert.deepEqual(r.problems, []);
  assert.equal(r.replaced.length, 1);
  assert.equal(r.replaced[0].file, "assets/myco_render-abc.wasm");
  assert.notEqual(r.replaced[0].before, r.replaced[0].after);
  assert.equal(r.replaced[0].before, before.sha256);
  assert.equal(readFileSync(join(exported, "assets", "myco_render-abc.wasm"), "utf8"), "scalar bytes");
  assert.equal(readFileSync(join(exported, "assets", "other-abc.wasm"), "utf8"), "other");
  assert.equal(shippedCoreModule(exported).bytes, "scalar bytes".length);
  assert.deepEqual(listFiles(exported), ["assets/myco_render-abc.wasm", "assets/other-abc.wasm"]);
});

// The module embeds the sources' hash as 16 raw bytes (render-wasm's build.rs); the swap looks for the live hash's bytes.
const LIVE = "c0ac4db6893467375d5f1d3a88d31f88";
const STALE = "11111111111111111111111111111111";
const moduleWith = (hex) => Buffer.concat([Buffer.from("\0asm junk"), Buffer.from(hex, "hex"), Buffer.from("more junk")]);

function swapFolders(scalarBytes) {
  const dir = mkdtempSync(join(tmpdir(), "core-swap-"));
  const exported = join(dir, "export"), scalar = join(dir, "scalar");
  mkdirSync(join(exported, "assets"), { recursive: true });
  mkdirSync(scalar);
  writeFileSync(join(exported, "assets", "myco_render-abc.wasm"), "simd bytes");
  writeFileSync(join(scalar, "myco_render.wasm"), scalarBytes);
  return { exported, scalar };
}

test("a scalar module built from other sources is refused: nothing is swapped, and the message says how to rebuild", () => {
  const { exported, scalar } = swapFolders(moduleWith(STALE));
  const r = applyScalarSwap(exported, scalar, { sourceHash: LIVE });
  assert.deepEqual(r.replaced, []);
  assert.equal(readFileSync(join(exported, "assets", "myco_render-abc.wasm"), "utf8"), "simd bytes");
  assert.match(r.problems.join(" "), /node native\/render\/build\.mjs --scalar/);
  assert.match(r.problems.join(" "), new RegExp(LIVE));
});

test("a scalar module that embeds the current sources' hash is swapped in", () => {
  const { exported, scalar } = swapFolders(moduleWith(LIVE));
  const r = applyScalarSwap(exported, scalar, { sourceHash: LIVE });
  assert.deepEqual(r.problems, []);
  assert.equal(r.replaced.length, 1);
});

test("applyScalarSwap changes nothing for an export without the module", () => {
  const dir = mkdtempSync(join(tmpdir(), "core-swap-"));
  mkdirSync(join(dir, "export"));
  mkdirSync(join(dir, "scalar"));
  writeFileSync(join(dir, "scalar", "myco_render.wasm"), "scalar");
  const r = applyScalarSwap(join(dir, "export"), join(dir, "scalar"));
  assert.equal(r.shipped, false);
  assert.deepEqual(r.replaced, []);
  assert.equal(shippedCoreModule(join(dir, "export")), null);
});
