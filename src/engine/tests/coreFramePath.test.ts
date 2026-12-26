// ADR 0834 (`docs/design/0827-render-core/core-frame.md` §2): a World on the core frame draws with the render core alone,
// so nothing on its code path may import Babylon.js or the Babylon backend (`render/babylon/`). Two checks:
// - every module under `render/core/` (the core frame's `frame/` folder included) names neither, in any import;
// - every module the core frame's surface loads, statically or on demand, followed from `core/frame/CoreSurface.ts`
//   (what `createRenderSurface` makes with `Graphics.renderCore.frame` on), names neither in a value import.
// Modeled on `babylonImports.test.ts`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url)); // src/
const rel = (file: string) => relative(root, file).split("\\").join("/");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    // Tests and benchmarks may drive the Babylon backend beside the core; they aren't on a World's path.
    return /\.(ts|tsx|mts)$/.test(name) && !/\.(test|bench)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Source text without comments, so an import written in a comment (`hooks.ts`' registration examples) isn't one. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

interface Import {
  readonly specifier: string;
  /** `import type` / `export type`: erased, loads nothing. */
  readonly typeOnly: boolean;
}

/** Every import and re-export of `file`: static, bare and dynamic. */
function importsOf(file: string): Import[] {
  const text = code(file);
  const out: Import[] = [];
  for (const m of text.matchAll(/\b(?:import|export)\s+(type\s+)?[\w*{}\s,$]*?\s*from\s*["']([^"']+)["']/g)) out.push({ specifier: m[2]!, typeOnly: m[1] !== undefined });
  for (const m of text.matchAll(/\bimport\s*["']([^"']+)["']/g)) out.push({ specifier: m[1]!, typeOnly: false });
  for (const m of text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push({ specifier: m[1]!, typeOnly: false });
  return out;
}

/** The file a relative specifier names, or null for a package (or an asset this scan doesn't read). */
function resolveImport(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(from), specifier.replace(/\?.*$/, ""));
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return null;
}

/** What the rule forbids: a Babylon package, or a module of the Babylon backend. */
function forbidden(from: string, specifier: string): boolean {
  if (specifier.startsWith("@babylonjs/")) return true;
  const target = resolveImport(from, specifier);
  return target !== null && rel(target).startsWith("engine/render/babylon/");
}

describe("the core frame's code path (ADR 0834)", () => {
  it("no module under render/core/ imports Babylon or the Babylon backend", () => {
    const files = sources(join(root, "engine/render/core"));
    expect(files.some((f) => rel(f) === "engine/render/core/frame/CoreSurface.ts")).toBe(true); // the scan finds the folder
    const offenders = files.flatMap((file) => importsOf(file).filter((i) => forbidden(file, i.specifier)).map((i) => `${rel(file)} -> ${i.specifier}`));
    expect(offenders).toEqual([]);
  });

  it("nothing the core frame's surface loads, statically or on demand, imports Babylon or the Babylon backend", () => {
    const entry = join(root, "engine/render/core/frame/CoreSurface.ts");
    const seen = new Set<string>([entry]);
    const queue = [entry];
    const offenders: string[] = [];
    while (queue.length) {
      const file = queue.pop()!;
      if (!/\.(ts|tsx|mts)$/.test(file)) continue; // the module's generated glue: no imports of the engine
      for (const i of importsOf(file)) {
        if (i.typeOnly) continue;
        if (forbidden(file, i.specifier)) offenders.push(`${rel(file)} -> ${i.specifier}`);
        const target = resolveImport(file, i.specifier);
        if (target && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    // The walk reaches what the surface loads on demand: the core's host and module, the device's owner, the hooks.
    for (const module of ["engine/render/core/CoreHost.ts", "engine/render/core/CoreMemory.ts", "engine/render/core/gpu/DeviceOwner.ts", "engine/render/core/frame/hooks.ts"]) {
      expect([...seen].map(rel)).toContain(module);
    }
    expect(offenders).toEqual([]);
  });

  it("nothing a plugin's render feature loads, which the core frame builds from its render host, imports Babylon or the Babylon backend", () => {
    // The core frame builds every registered render feature (`core/frame/coreFeatures.ts`): each registration's `load`
    // and `loadWarm` import the feature's module on demand, and that module and all it loads are on the core frame's path.
    const entries = sources(join(root, "plugins")).flatMap((file) => {
      const text = code(file);
      if (!text.includes("registerRenderFeature(")) return [];
      return [...text.matchAll(/\bload(?:Warm)?\s*:\s*\(\)\s*=>\s*import\(\s*["']([^"']+)["']\s*\)/g)].map((m) => resolveImport(file, m[1]!)).filter((f): f is string => f !== null);
    });
    expect(entries.map(rel)).toEqual(expect.arrayContaining(["plugins/meshes/runtime/meshesFeature.ts", "plugins/terrain/runtime/terrainFeature.ts", "plugins/ui/runtime/uiFeature.ts"]));
    const seen = new Set<string>(entries);
    const queue = [...entries];
    const offenders: string[] = [];
    while (queue.length) {
      const file = queue.pop()!;
      if (!/\.(ts|tsx|mts)$/.test(file)) continue;
      for (const i of importsOf(file)) {
        if (i.typeOnly) continue;
        if (forbidden(file, i.specifier)) offenders.push(`${rel(file)} -> ${i.specifier}`);
        const target = resolveImport(file, i.specifier);
        if (target && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the scan sees a Babylon import where there is one", () => {
    const babylonSurface = join(root, "engine/render/babylon/BabylonSurface.ts");
    expect(importsOf(babylonSurface).some((i) => forbidden(babylonSurface, i.specifier))).toBe(true);
    const createRenderSurface = join(root, "engine/render/createRenderSurface.ts");
    expect(importsOf(createRenderSurface).some((i) => forbidden(createRenderSurface, i.specifier))).toBe(true);
  });

  it("loads the core's null-device build only on demand (a dynamic import), never in a static one", () => {
    const uses = sources(join(root, "engine")).flatMap((file) => {
      const text = code(file);
      if (!text.includes("myco_render_null")) return [];
      const statics = [...text.matchAll(/\b(?:import|export)\s+(?!type\b)[\w*{}\s,$]*?\s*from\s*["']([^"']*myco_render_null[^"']*)["']|\bimport\s*["']([^"']*myco_render_null[^"']*)["']/g)];
      return [{ file: rel(file), statics: statics.length, dynamic: /\bimport\s*\(\s*["'][^"']*myco_render_null\.js["']\s*\)/.test(text) }];
    });
    expect(uses).toEqual([{ file: "engine/render/core/CoreMemory.ts", statics: 0, dynamic: true }]);
  });
});
