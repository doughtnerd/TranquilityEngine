// ADR 0510: the plugin SDK (src/editor/sdk/, `myco/editor`) is a one-way facade over the editor. The SDK imports the
// editor's modules; the modules it re-exports or wraps never import it back, so no editor module sits in a cycle with
// it. Only three places may import the SDK: the editor app's UI folder (src/editor/ui/, which the SDK never imports,
// ADR 0506), the editor's plugin modules (src/editor/plugins/, which drive the SDK's plugin activation) and the SDK itself.
// The plugins' side (they import the editor only through the SDK) is checked in src/plugins/plugins.test.ts.
// Stories and tests are exempt: they build harnesses from the SDK like a plugin does.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const editor = fileURLToPath(new URL("../", import.meta.url)); // src/editor/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|svelte)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Each relative import (static, re-export or dynamic) of the editor's files, resolved to a path relative to src/editor/. */
function editorImports(): { file: string; target: string }[] {
  return sources(editor).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    const from = relative(editor, file).split("\\").join("/");
    return [...text.matchAll(/^\s*(?:import|export)\b[^"'`]*?\bfrom\s*["'](\.[^"']+)["']|^\s*import\s*["'](\.[^"']+)["']|\bimport\(\s*["'](\.[^"']+)["']\s*\)/gm)].map((m) => ({
      file: from,
      target: relative(editor, join(dirname(file), m[1] ?? m[2] ?? m[3])).split("\\").join("/"),
    }));
  });
}

const inSdk = (path: string) => path === "sdk" || path.startsWith("sdk/");
/** Folders whose modules may import the SDK: none of them is imported by it. */
const SDK_USERS = ["sdk/", "ui/", "plugins/"];

describe("the plugin SDK is a one-way facade (ADR 0510)", () => {
  const imports = editorImports();

  it("finds the SDK's own imports (the scan works)", () => {
    expect(imports.filter((i) => inSdk(i.file) && !inSdk(i.target)).length).toBeGreaterThan(20);
  });

  it("lets only the UI folder and the editor's plugin modules import the SDK; the editor modules it builds on never do", () => {
    const bad = imports.filter((i) => inSdk(i.target) && !SDK_USERS.some((f) => i.file.startsWith(f))).map((i) => `${i.file} -> ${i.target}`);
    expect(bad).toEqual([]);
  });

  it("keeps the SDK off the folders that may import it, so those imports stay one way", () => {
    const bad = imports.filter((i) => inSdk(i.file) && SDK_USERS.some((f) => f !== "sdk/" && i.target.startsWith(f))).map((i) => `${i.file} -> ${i.target}`);
    expect(bad).toEqual([]);
  });
});
