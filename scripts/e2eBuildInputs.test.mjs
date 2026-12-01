// Tests for scripts/e2eBuildInputs.mjs. Run: node --test scripts/e2eBuildInputs.test.mjs (or `npm run test:tools`).
// The guard walks what `npm run build:editor` reads (its configs, the pages, and every module, glob and `new URL` file
// the pages' scripts reach) and fails on a file outside E2E_BUILD_INPUTS: e2e would keep serving a build made before
// that file changed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { moduleReferences } from "../tools/depmap/specifiers.mjs";
import { E2E_BUILD_INPUTS, e2eInputsHash } from "./e2eBuildInputs.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const isFile = (rel) => existsSync(join(ROOT, rel)) && statSync(join(ROOT, rel)).isFile();
const covered = (rel) => E2E_BUILD_INPUTS.some((input) => rel === input || rel.startsWith(`${input}/`));
/** Build output and caches the build writes, not reads. */
const generated = (rel) => rel === "" || rel === "." || /^(dist|node_modules)(\/|$)/.test(rel);

const ALIASES = { myco: "src/myco.ts", tranquility: "src/myco.ts", "myco/editor": "src/editor/sdk/index.ts" };
const CODE = /\.(ts|tsx|mts|mjs|js|svelte)$/;

/** The repository file a specifier names from `from`, or null for a package or a file that isn't there. */
function resolveSpecifier(from, spec) {
  const bare = spec.replace(/\?.*$/, "");
  const base = ALIASES[bare] ?? (bare.startsWith(".") ? posix.join(posix.dirname(from), bare) : null);
  if (base === null) return null;
  for (const candidate of [base, ...[".ts", ".tsx", ".mjs", ".js", ".svelte"].map((e) => base + e), base.replace(/\.m?js$/, ".ts"), `${base}/index.ts`, `${base}/index.tsx`]) if (isFile(candidate)) return candidate;
  return null;
}

/** `a/{b,c}/d` → `a/b/d`, `a/c/d`. */
const expandBraces = (pattern) => {
  const m = /\{([^{}]*)\}/.exec(pattern);
  return m ? m[1].split(",").flatMap((alt) => expandBraces(pattern.slice(0, m.index) + alt + pattern.slice(m.index + m[0].length))) : [pattern];
};

/** Every repository path the editor build reads, with what reads it. */
function buildReads() {
  const reads = new Map();
  const note = (rel, by) => reads.has(rel) || reads.set(rel, by);
  const queue = [];
  const visit = (rel, by) => {
    if (generated(rel) || reads.has(rel)) return;
    note(rel, by);
    if (CODE.test(rel) && !rel.endsWith(".d.ts")) queue.push(rel);
  };
  // build:editor's chain: each `vite build --config X` and what its config names.
  const scripts = JSON.parse(read("package.json")).scripts;
  const chain = (name) => scripts[name].split("&&").flatMap((step) => (/^npm run (\S+)$/.exec(step.trim()) ? chain(/^npm run (\S+)$/.exec(step.trim())[1]) : [step.trim()]));
  for (const step of chain("build:editor")) {
    const config = /--config (\S+)/.exec(step)?.[1];
    if (!config) continue;
    visit(config, "package.json build:editor");
    for (const m of read(config).matchAll(/\bssr: "([^"]+)"/g)) visit(m[1], config); // the rendezvous bundle's entry
  }
  while (queue.length > 0) {
    const file = queue.shift();
    const refs = moduleReferences(file, read(file));
    for (const spec of refs.specifiers) {
      const target = resolveSpecifier(file, spec);
      if (target) visit(target, file);
    }
    for (const url of refs.urls) {
      const target = posix.join(posix.dirname(file), url).replace(/\/$/, "");
      if (target.endsWith(".html") && isFile(target)) {
        visit(target, file);
        // A page's module scripts, by path from the repository root.
        for (const m of read(target).matchAll(/<script[^>]*\bsrc="\/([^"]+)"/g)) visit(m[1], target);
      } else note(target, file);
    }
    for (const pattern of refs.globs) {
      for (const one of expandBraces(pattern)) {
        const prefix = posix.join(posix.dirname(file), one.split(/[*?[]/)[0]);
        note(prefix.replace(/\/$/, ""), `${file} (import.meta.glob)`);
      }
    }
  }
  return reads;
}

test("every file the editor build reads is an e2e build input", () => {
  const reads = buildReads();
  // The walk reaches the pages and their scripts, or it proves nothing.
  for (const expected of ["editor.html", "studio.html", "src/editor/main.tsx", "src/player/main.ts", "tools/rendezvous/main.ts", "tsconfig.engine.json"]) assert.ok(reads.has(expected), `the walk reaches ${expected}`);
  const missing = [...reads].filter(([rel]) => !generated(rel) && !covered(rel)).map(([rel, by]) => `${rel} (read by ${by})`);
  assert.deepEqual(missing, [], "add these to E2E_BUILD_INPUTS in scripts/e2eBuildInputs.mjs");
});

test("the hash follows a changed, an added and a removed input, and nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "e2e-inputs-"));
  try {
    const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, `git ${args.join(" ")}`);
    git("init", "-q");
    const write = (rel, text) => {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    write("src/a.ts", "export const a = 1;\n");
    write("docs/notes.md", "notes\n");
    git("add", ".");
    const first = e2eInputsHash(dir);
    write("docs/notes.md", "more notes\n");
    assert.equal(e2eInputsHash(dir), first, "a file outside the inputs doesn't change it");
    write("src/a.ts", "export const a = 2;\n");
    const changed = e2eInputsHash(dir);
    assert.notEqual(changed, first, "a changed tracked input changes it");
    write("studio.html", "<!doctype html>\n");
    const added = e2eInputsHash(dir);
    assert.notEqual(added, changed, "an untracked input changes it");
    rmSync(join(dir, "studio.html"));
    assert.equal(e2eInputsHash(dir), changed, "removing it again restores it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

