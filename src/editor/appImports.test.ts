// ADR 0513: the editor's views (src/editor/ui/) depend on its app modules (models, actions, the session), and the app
// modules at src/editor/'s root never import a view. Where an action or the session needs a view (a dialog, the play
// view's tools) it asks through a model (`confirm.ts`, `newScriptRequest.ts`, `dialogState.ts`) or is handed the view
// by the entry. The wiring files that put views and app modules together are listed; stylesheets and images under ui/
// aren't modules and don't count. Tests and stories are exempt.
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const editor = fileURLToPath(new URL("./", import.meta.url)); // src/editor/

/** The files that wire views in: the entry, the built-in panels' and asset kinds' registrations, the test harness. */
const WIRING = ["main.tsx", "corePanels.ts", "assetKinds.builtin.ts", "testing.ts"];

/** The source files directly in src/editor/ (not tests or stories). */
function rootSources(): string[] {
  return readdirSync(editor, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|tsx)$/.test(e.name) && !/\.(test|stories)\.tsx?$/.test(e.name))
    .map((e) => e.name);
}

/** Each relative module a root file imports (static, side-effect, re-export or dynamic), resolved against src/editor/. */
function importsOf(file: string): string[] {
  const text = readFileSync(join(editor, file), "utf8");
  const pattern = /^\s*(?:import|export)\b[^"'`]*?\bfrom\s*["'](\.[^"']+)["']|^\s*import\s*["'](\.[^"']+)["']|\bimport\(\s*["'](\.[^"']+)["']\s*\)/gm;
  return [...text.matchAll(pattern)].map((m) => posix.normalize(m[1] ?? m[2] ?? m[3]));
}

/** A module under ui/: a script, not a stylesheet or an image. */
const isView = (target: string) => target.startsWith("ui/") && !/\.(css|webp|png|svg|jpe?g|woff2?)$/.test(target);

describe("the editor's app modules and views (ADR 0513)", () => {
  it("keeps the root app modules off the views in ui/, except the wiring files", () => {
    const sources = rootSources();
    expect(sources.length).toBeGreaterThan(100);
    const offending = sources.filter((f) => !WIRING.includes(f)).flatMap((f) => importsOf(f).filter(isView).map((t) => `${f} -> ${t}`));
    expect(offending).toEqual([]);
  });

  it("lists only wiring files that exist", () => {
    const sources = rootSources();
    expect(WIRING.filter((f) => !sources.includes(f))).toEqual([]);
  });
});
