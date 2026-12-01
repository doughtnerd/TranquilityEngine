// Tests for tools/build-wiki.mjs's command line (npm run docs:wiki), which empties its --out folder. The page planning
// is tested in wiki-pages.test.mjs. Run: node --test tools/build-wiki.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TOOL = fileURLToPath(new URL("./build-wiki.mjs", import.meta.url));

/** Runs the tool with `args` (the API reference skipped) in a scratch folder holding one file; returns what's left. */
function runIn(args) {
  const dir = mkdtempSync(join(tmpdir(), "build-wiki-"));
  const marker = join(dir, "keep-me.txt");
  writeFileSync(marker, "mine\n");
  try {
    const r = spawnSync(process.execPath, [TOOL, "--no-api", ...args], { cwd: dir, encoding: "utf8" });
    return { status: r.status, output: `${r.stdout}${r.stderr}`, kept: existsSync(marker), files: readdirSync(dir) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("--out without a folder fails and empties nothing (it once emptied the current folder)", () => {
  for (const args of [["--out"], ["--out", "--no-api"]]) {
    const r = runIn(args);
    assert.equal(r.status, 2, r.output);
    assert.ok(r.kept, `${args.join(" ")}: the current folder was emptied`);
    assert.deepEqual(r.files, ["keep-me.txt"], `${args.join(" ")}: nothing was written`);
  }
});

test("--out with a folder writes the wiki there", () => {
  const dir = mkdtempSync(join(tmpdir(), "build-wiki-out-"));
  try {
    const r = spawnSync(process.execPath, [TOOL, "--no-api", "--out", dir], { encoding: "utf8" });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(readdirSync(dir).includes("Home.md"), readdirSync(dir).slice(0, 5).join(", "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
