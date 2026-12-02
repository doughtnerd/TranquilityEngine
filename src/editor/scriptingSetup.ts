// Editing scripts outside the editor (ADR 0030). A project folder gets a `tsconfig.json` and the
// engine's declarations, so VS Code (or any TypeScript editor) types scripts the way the Code
// panel does; the desktop editor watches the project's scripts (anywhere in it, ADR 0669) and reloads what changes, whatever wrote it;
// and a script can be opened in the system's code editor.
import { formatJson } from "../engine/core/jsonText";
import type { FileSystem } from "../engine/platform/FileSystem";
import { hashText } from "./document/patch";
import { isScriptPath, joinPath } from "./projectPaths";
import { projectRelative } from "./projectWatch";
import { SCRIPT_CHECK } from "../scriptCompiler.mjs";

/** Where the engine's declarations go in a project, served to TypeScript as the `"myco"` package. */
const TYPES_DIR = ".myco/types/myco";

/** The `tsconfig.json` a project gets (only if it has none): scripts compiled as the editor compiles them. */
function projectTsconfig(): string {
  const config = {
    compilerOptions: {
      ...SCRIPT_CHECK, // as the Code panel checks scripts and every host compiles them (ADR 0332)
      noEmit: true,
      skipLibCheck: true,
      // "tranquility": the engine's former name (ADR 0037), for scripts written before the rename.
      // "myco/editor": the editor SDK, for plugins' editor halves (ADR 0139).
      paths: { myco: [`./${TYPES_DIR}/index.d.ts`], "myco/editor": [`./${TYPES_DIR}/editor.d.ts`], tranquility: [`./${TYPES_DIR}/index.d.ts`] },
    },
    // Scripts anywhere (ADR 0669), as the editor finds them: not Svelte rune modules (UI code, ADR 0423) or skipped folders.
    include: ["**/*.ts"],
    exclude: ["**/*.svelte.ts", "node_modules", "dist", "target", "test-results", "playwright-report"],
  };
  return formatJson(config);
}

/**
 * Give a project folder what external editors need: a `scripts/` folder, a `tsconfig.json` (left
 * alone if there is one), and the engine's `declarations` (path → `.d.ts` text) under
 * `TYPES_DIR`, rewritten only when they changed (a stamp file holds their hash). Returns what was
 * written.
 */
export async function writeScriptingFiles(fs: FileSystem, root: string, declarations: Readonly<Record<string, string>>): Promise<{ tsconfig: boolean; types: boolean }> {
  await fs.mkdir(joinPath(root, "scripts"));
  const result = { tsconfig: false, types: false };
  if (!(await fs.exists(joinPath(root, "tsconfig.json")))) {
    await fs.writeText(joinPath(root, "tsconfig.json"), projectTsconfig());
    result.tsconfig = true;
  }
  const stamp = hashText(JSON.stringify(declarations));
  const stampPath = joinPath(root, `${TYPES_DIR}/.stamp`);
  const current = (await fs.exists(stampPath)) ? (await fs.readText(stampPath)).trim() : null;
  if (current !== stamp) {
    for (const [path, text] of Object.entries(declarations)) {
      const file = joinPath(root, `${TYPES_DIR}/${path}`);
      await fs.mkdir(file.slice(0, Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"))));
      await fs.writeText(file, text);
    }
    await fs.writeText(joinPath(root, `${TYPES_DIR}/package.json`), formatJson({ name: "myco", types: "index.d.ts" }));
    await fs.writeText(stampPath, `${stamp}\n`);
    result.types = true;
  }
  return result;
}

/**
 * Watch a project folder and call `onChange` when a script changes anywhere in it (ADR 0669; created, edited, renamed
 * or deleted), project plugins' sources included (ADR 0139). Returns a function that stops watching, or null when the
 * file system can't watch (a plain browser).
 */
export async function watchScripts(fs: FileSystem, root: string, onChange: () => void): Promise<(() => void) | null> {
  if (!fs.watch) return null;
  // A script by its project path: not a declaration file, a rune module, a hidden or build folder's file, or the temp
  // file of an atomic write (`X.ts.tmp-…`).
  const changed = (paths: string[]) => {
    if (paths.some((p) => { const path = projectRelative(root, p); return path !== null && isScriptPath(path); })) onChange();
  };
  return fs.watch(root, changed);
}
