// ADR 0827 stage (a), task A10 (plan finding G4): no file under `src/plugins/` imports `@babylonjs/*` or anything under
// `src/engine/render/babylon/`, tests and editor code included. A plugin draws through the render interface
// (`engine/render/feature`) and the backend is the renderer's alone. The scan walks the whole folder, so a plugin added
// tomorrow is covered the day it is added.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pluginsDir = fileURLToPath(new URL("../../plugins/", import.meta.url));
const babylonDir = fileURLToPath(new URL("../render/babylon/", import.meta.url));

/** Path prefixes (from `src/plugins/`, forward slashes) still allowed to import the backend: the audio plugin's Babylon audio engine. Until E6. */
const ALLOWED_UNTIL_E6 = ["audio/"];

/** Every `.ts` and `.tsx` file under `dir`, tests included. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** `text` without its comments (a comment may name `render/babylon/`, which is fine). */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Every module specifier a file names: imports, re-exports, side-effect and dynamic imports, and mocks of a module. */
function specifiers(text: string): string[] {
  const code = withoutComments(text);
  return [
    ...[...code.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!),
    ...[...code.matchAll(/\bvi\.(?:mock|doMock|importActual)\(\s*["']([^"']+)["']/g)].map((m) => m[1]!),
  ];
}

/** The imports of `file` that reach a backend: `@babylonjs/*`, or a relative path into `render/babylon/`. */
function backendImports(file: string): string[] {
  return specifiers(readFileSync(file, "utf8")).filter((s) => s.startsWith("@babylonjs/") || (s.startsWith(".") && (resolve(dirname(file), s) + sep).startsWith(babylonDir)));
}

/** Every `file -> import` under `dir` that reaches a backend, leaving out the allowed prefixes. */
function offenders(dir: string, allowed: readonly string[]): string[] {
  return sources(dir)
    .map((file) => ({ file, name: relative(dir, file).split(sep).join("/") }))
    .filter(({ name }) => !allowed.some((prefix) => name.startsWith(prefix)))
    .flatMap(({ file, name }) => backendImports(file).map((s) => `plugins/${name} -> ${s}`));
}

describe("no plugin imports the render backend (ADR 0827 stage (a), A10)", () => {
  it("no file under src/plugins/, tests included, imports Babylon or render/babylon (the audio plugin's, until E6, excepted)", () => {
    expect(offenders(pluginsDir, ALLOWED_UNTIL_E6)).toEqual([]);
  });

  it("scans every plugin folder, not a list of names (the scan works)", () => {
    const names = sources(pluginsDir).map((f) => relative(pluginsDir, f).split(sep).join("/"));
    expect(names.length).toBeGreaterThan(100);
    expect(names).toContain("ui/runtime/uiWarm.ts");
    expect(names.some((n) => n.startsWith("audio/"))).toBe(true);
  });

  it("the audio allowance names only files that still import the backend (it shrinks, never lingers)", () => {
    const stillImporting = sources(join(pluginsDir, "audio")).some((f) => backendImports(f).length > 0);
    expect(stillImporting).toBe(true); // when E6 empties it, delete ALLOWED_UNTIL_E6 and this case
  });

  it("reads imports, re-exports, dynamic imports and mocks, and not comments (the guard bites)", () => {
    const dir = mkdtempSync(join(tmpdir(), "a10-guard-"));
    try {
      const plugin = join(dir, "newplugin", "runtime");
      mkdirSync(plugin, { recursive: true });
      const write = (name: string, text: string) => writeFileSync(join(plugin, name), text);
      write("static.ts", 'import type { Scene } from "@babylonjs/core/scene.js";\n');
      write("viewTsx.tsx", 'export { x } from "@babylonjs/core/Maths/math.vector.js";\n');
      write("dynamic.ts", 'export const load = () => import("@babylonjs/core/scene.js");\n');
      write("mock.test.ts", 'vi.mock("@babylonjs/core/scene.js", () => ({}));\n');
      const toBackend = relative(plugin, join(babylonDir, "features")).split(sep).join("/");
      write("relative.ts", `import { PROBES_SPEC } from "${toBackend}";\n`);
      write("comment.ts", '// see render/babylon/ and import { a } from "@babylonjs/core/scene.js"\n/* import { b } from "@babylonjs/core/scene.js"; */\n/**\n * import("@babylonjs/core/scene.js")\n */\nexport const ok = 1;\n');
      write("clean.ts", 'import { a } from "../../other/runtime";\nexport const url = "https://example.com/render/babylon/";\n');

      expect(toBackend.startsWith(".")).toBe(true); // the temporary folder shares a drive with the repository
      expect(offenders(dir, []).sort()).toEqual(
        [
          `plugins/newplugin/runtime/relative.ts -> ${toBackend}`,
          "plugins/newplugin/runtime/dynamic.ts -> @babylonjs/core/scene.js",
          "plugins/newplugin/runtime/mock.test.ts -> @babylonjs/core/scene.js",
          "plugins/newplugin/runtime/static.ts -> @babylonjs/core/scene.js",
          "plugins/newplugin/runtime/viewTsx.tsx -> @babylonjs/core/Maths/math.vector.js",
        ].sort(),
      );
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
