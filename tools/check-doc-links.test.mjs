// Tests for tools/check-doc-links.mjs (npm run check:links), through its command line, on Markdown files in a temporary
// folder. Run: node --test tools/check-doc-links.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TOOL = fileURLToPath(new URL("./check-doc-links.mjs", import.meta.url));

/** Runs the checker on a folder of `files` (name → Markdown); returns its exit code and output. */
function check(files) {
  const dir = mkdtempSync(join(tmpdir(), "doc-links-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const r = spawnSync(process.execPath, [TOOL, dir], { encoding: "utf8" });
    return { status: r.status, output: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a heading's literal underscores stay in its anchor; emphasis markers don't", () => {
  const target = "# Opcodes\n\n## 4.1 PLAY and SET_PARAMS\n\n## The `audio_core` crate\n\n## An _emphasised_ word\n";
  const ok = check({ "target.md": target, "index.md": "[a](target.md#41-play-and-set_params) [b](target.md#the-audio_core-crate) [c](target.md#an-emphasised-word)\n" });
  assert.equal(ok.status, 0, ok.output);
  const bad = check({ "target.md": target, "index.md": "[a](target.md#41-play-and-setparams)\n" });
  assert.equal(bad.status, 1, bad.output);
  assert.match(bad.output, /no heading "#41-play-and-setparams"/);
});

// On a case-insensitive filesystem (Windows, macOS) `existsSync` found `Target.md` for `target.md`, so the link passed
// there and broke on GitHub; the checker compares each name with its folder's listing.
test("a link whose file name's case differs is broken", () => {
  const r = check({ "target.md": "# Target\n", "index.md": "[a](Target.md)\n" });
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /Target\.md \(no such file/);
});

test("a stray %-escape is reported, not a crash", () => {
  const r = check({ "index.md": "[a](100%25%.md)\n" });
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /bad %-escape/);
});

test("a path from / is from the repository root, as on GitHub", () => {
  const r = check({ "index.md": "[readme](/CLAUDE.md) [gone](/no-such-file.md)\n" });
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\/no-such-file\.md \(no such file\)/);
  assert.doesNotMatch(r.output, /CLAUDE\.md/);
});
