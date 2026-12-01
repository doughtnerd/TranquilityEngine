// Tests for tools/isMainModule.mjs. Run: node --test tools/isMainModule.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HELPER = new URL("./isMainModule.mjs", import.meta.url).href;

/** A folder with `real/tool.mjs` (which prints whether it's the main module and imports `real/lib.mjs`, which does too) and `link` → `real`. */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "is-main-"));
  mkdirSync(join(dir, "real"));
  const print = (name) => `import { isMainModule } from ${JSON.stringify(HELPER)};\nconsole.log(${JSON.stringify(name)}, isMainModule(import.meta.url));\n`;
  writeFileSync(join(dir, "real", "lib.mjs"), print("lib"));
  writeFileSync(join(dir, "real", "tool.mjs"), `import "./lib.mjs";\n${print("tool")}`);
  symlinkSync(join(dir, "real"), join(dir, "link"), "junction"); // a junction on Windows needs no admin rights; elsewhere a symlink
  return dir;
}

const run = (script) => spawnSync(process.execPath, [script], { encoding: "utf8" }).stdout.trim().split("\n");

test("the started script is the main module and what it imports isn't", () => {
  const dir = scratch();
  try {
    assert.deepEqual(run(join(dir, "real", "tool.mjs")), ["lib false", "tool true"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a script started through a symlinked folder is still the main module", () => {
  const dir = scratch();
  try {
    assert.deepEqual(run(join(dir, "link", "tool.mjs")), ["lib false", "tool true"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
