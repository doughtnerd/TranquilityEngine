// ADR 0827 §2 (stage (a)): the plugin-facing render interface, `src/engine/render/feature/`, imports no backend. Nothing
// under it imports Babylon or anything in `render/babylon/`, directly or through the modules it imports (a type taken from
// a module that names Babylon types would carry them into every plugin). A backend adapts to the interface
// (`render/babylon/featureHost.ts`); the interface never reaches into a backend.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("../../", import.meta.url));
const featureDir = fileURLToPath(new URL("../render/feature/", import.meta.url));
const babylonDir = fileURLToPath(new URL("../render/babylon/", import.meta.url));

/** `src`-relative path with forward slashes, for messages. */
const rel = (file: string) => relative(srcDir, file).split(sep).join("/");

/** Every module specifier a source file names: static and type imports, re-exports, side-effect and dynamic imports. */
function specifiers(text: string): string[] {
  return [
    ...[...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!),
  ];
}

/** The file a relative specifier names (`.ts`, `.tsx`, `.js` written for `.ts`, or a folder's `index.ts`), or null. */
function resolve(from: string, specifier: string): string | null {
  const base = join(dirname(from), specifier);
  for (const candidate of [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** The interface's own source files (tests and stories aside). */
function featureFiles(dir = featureDir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return featureFiles(path);
    return /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/**
 * Walk the imports from the interface's files through every source module they reach (`wasm/` glue and data files
 * aside), and list each way out to a backend: an import of Babylon, or a file under `render/babylon/`, with the chain
 * that led there.
 */
function walk(): { found: string[]; reached: Set<string> } {
  const found: string[] = [];
  const seen = new Set<string>();
  const queue: { file: string; chain: string[] }[] = featureFiles().map((file) => ({ file, chain: [rel(file)] }));
  while (queue.length) {
    const { file, chain } = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const s of specifiers(readFileSync(file, "utf8"))) {
      if (s.startsWith("@babylonjs/")) {
        found.push(`${chain.join(" -> ")} -> ${s}`);
        continue;
      }
      if (!s.startsWith(".")) continue; // a package that is no backend
      const target = resolve(file, s);
      if (!target) continue; // a data file or generated glue: not TypeScript
      if (target.startsWith(babylonDir)) found.push(`${chain.join(" -> ")} -> ${rel(target)}`);
      else if (/\.tsx?$/.test(target)) queue.push({ file: target, chain: [...chain, rel(target)] });
    }
  }
  return { found, reached: new Set([...seen].map(rel)) };
}

describe("the render interface imports no backend (ADR 0827 §2)", () => {
  it("finds the interface's files and walks past them (the scan works)", () => {
    const names = featureFiles().map(rel);
    for (const file of ["engine/render/feature/host.ts", "engine/render/feature/ids.ts", "engine/render/feature/view.ts", "engine/render/feature/passes.ts", "engine/render/feature/arena.ts"]) {
      expect(names).toContain(file);
    }
    expect(specifiers(readFileSync(join(featureDir, "host.ts"), "utf8"))).toContain("../../core/World");
    const { reached } = walk();
    expect(reached).toContain("engine/core/World.ts"); // through host.ts
    expect(reached).toContain("engine/core/Component.ts"); // through World.ts: the walk goes on past the interface
  });

  it("reaches neither Babylon nor render/babylon, directly or through what it imports", () => {
    expect(walk().found).toEqual([]);
  });
});
