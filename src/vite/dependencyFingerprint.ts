// The dev server's dependency cache follows the sources' imports. Vite re-bundles its dependencies (node_modules/.vite)
// only when the lockfile or the config changes, never when the sources start importing a module the cache lacks. So
// after a pull or a branch switch, a module first imported by the new code (a Babylon module, `import`ed one by one,
// behind a lazily loaded plugin) was found only when a page asked for it: Vite re-bundled and reloaded every open page,
// once while the editor was booting and again whenever a lazy module loaded. The canvas stayed blank until a reload.
//
// This plugin reads every bare import in the given source folders and puts a hash of them into the config Vite hashes
// for the cache (as an `optimizeDeps.exclude` entry naming no package). A changed set of imports invalidates the cache,
// so the server scans its entries again at start-up, before any page loads, and finds them all.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const SOURCE = /\.(?:[cm]?[jt]sx?|svelte)$/;
/** Tests, specs and stories: the dev server's pages never load them. */
const NOT_SERVED = /(?:\.(?:test|spec|stories|soak)\.|(?:^|[\\/])(?:tests?|node_modules)[\\/])/;
/** `from "x"`, `import "x"`, `import("x")` and `export … from "x"`. */
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"'\n]+)\1/g;
/** Not a package: relative, absolute, virtual, a Node built-in, a project asset. */
const NOT_PACKAGE = /^(?:\.|\/|\\|\0|[a-z]+:)/i;

/** The bare imports in `dirs` (under `root`), sorted, each without its query. */
function bareImports(root: string, dirs: readonly string[]): string[] {
  const found = new Set<string>();
  for (const dir of dirs) {
    const base = join(root, dir);
    if (!existsSync(base)) continue;
    for (const file of readdirSync(base, { recursive: true, encoding: "utf8" })) {
      if (!SOURCE.test(file) || NOT_SERVED.test(file)) continue;
      const text = readFileSync(join(base, file), "utf8");
      for (const m of text.matchAll(IMPORT)) {
        const spec = m[2]!.split("?")[0]!;
        if (spec && !NOT_PACKAGE.test(spec)) found.add(spec);
      }
    }
  }
  return [...found].sort();
}

/** The dependency cache invalidated whenever the bare imports in `dirs` (folders under the config's root) change. */
export function dependencyFingerprint(dirs: readonly string[]): Plugin {
  return {
    name: "myco:dependency-fingerprint",
    apply: "serve",
    config(config) {
      const imports = bareImports(config.root ?? process.cwd(), dirs);
      const hash = createHash("sha256").update(imports.join("\n")).digest("hex").slice(0, 16);
      return { optimizeDeps: { exclude: [`myco-source-imports-${hash}`] } };
    },
  };
}
