// ADR 0506: the editor's component library (src/editor/widgets/) depends on nothing app-level, and the plugin SDK
// (src/editor/sdk/) never imports the editor app's UI folder (src/editor/ui/). Stories and tests are exempt: a story
// may build its harness from the editor's state (ADR 0219, 0235).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const editor = fileURLToPath(new URL("../", import.meta.url)); // src/editor/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Each relative import of the files under `folder`, resolved to a path relative to src/editor/. */
function importsOf(folder: string): { file: string; target: string }[] {
  return sources(join(editor, folder)).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    const from = relative(editor, file).split("\\").join("/");
    return [...text.matchAll(/^\s*(?:import|export)\b[^"'`]*?\bfrom\s*["'](\.[^"']+)["']|^\s*import\s*["'](\.[^"']+)["']/gm)].map((m) => ({
      file: from,
      target: relative(editor, join(dirname(file), m[1] ?? m[2])).split("\\").join("/"),
    }));
  });
}

/** Leaf modules of the editor the widgets may use: pure helpers with no app state (the open project, the scene, the session). */
const BUILDING_BLOCKS = ["projectPath", "fieldValues", "panelHistory", "editHistory", "preferences", "selectMode", "colorMath"];

describe("the component library's boundary (ADR 0506)", () => {
  it("keeps the plugin SDK off the editor app's UI folder", () => {
    const imports = importsOf("sdk");
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((i) => i.target.startsWith("ui/"))).toEqual([]);
  });

  it("lets the widgets import only widgets, the engine, the editor windows and the listed building blocks", () => {
    const allowed = (t: string) => t.startsWith("widgets/") || t === "../engine" || t.startsWith("../engine/") || t.startsWith("windows/") || BUILDING_BLOCKS.includes(t);
    expect(importsOf("widgets").filter((i) => !allowed(i.target))).toEqual([]);
  });
});
