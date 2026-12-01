// What the e2e web server's editor build reads (scripts/e2e-server.mjs), and a hash of it: the server rebuilds
// dist/editor/ only when the hash changes, so a file missing here means e2e runs against a stale build.
// scripts/e2eBuildInputs.test.mjs checks the list against what the build actually reads.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What `npm run build:editor` reads, as paths from the repository root (folders include everything under them). Tests,
 * docs and native sources are left out, except the native files the editor bundles as text.
 */
export const E2E_BUILD_INPUTS = [
  "src",
  "samples",
  // The pages (vite.editor.config.ts's and vite.player.config.ts's inputs; index.html is the dev server's).
  "editor.html",
  "projects.html",
  "panel-window.html",
  "studio.html",
  "player.html",
  "index.html",
  // The build itself: scripts, dependencies, configs, and the rendezvous bundle build:editor builds first.
  "package.json",
  "package-lock.json",
  "patches",
  "tsconfig.json",
  "tsconfig.engine.json", // the engine's declarations the editor serves (engineTypes)
  "vite.shared.ts",
  "vite.editor.config.ts",
  "vite.player.config.ts",
  "tools/rendezvous",
  "tools/isMainModule.mjs", // the rendezvous bundle's entry imports it
  // Files outside src/ the editor bundles (exportBuild.ts, brand.ts): a desktop export's notices, gamepad module and
  // version, and the debug link's native crates.
  "THIRD_PARTY_NOTICES.md",
  "src-tauri/tauri.conf.json",
  "src-tauri/src/gamepad.rs",
  "native/ws-listener",
  "native/debug-discovery",
  "native/debug-link-tauri",
  "native/tauri-plugin-myco-multicast",
];

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/**
 * A hash of the inputs' contents in the checkout at `cwd`: git's blob ids for clean tracked files, the file contents for
 * changed and untracked (not ignored) ones.
 */
export function e2eInputsHash(cwd = process.cwd()) {
  const h = createHash("sha256");
  h.update(git(cwd, ["ls-files", "-s", "--", ...E2E_BUILD_INPUTS])); // staged blob ids of tracked files
  const changed = git(cwd, ["ls-files", "-m", "-o", "--exclude-standard", "--", ...E2E_BUILD_INPUTS]).split("\n").filter(Boolean).sort();
  for (const file of changed) {
    h.update(`\0${file}\0`);
    const full = join(cwd, file);
    if (existsSync(full)) h.update(readFileSync(full));
  }
  return h.digest("hex");
}
