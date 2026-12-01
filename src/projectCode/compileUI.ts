// Compiling a project's Svelte UI code (ADR 0423) in the project code linker: components (`*.svelte`)
// with the engine's custom renderer and external CSS, rune modules (`*.svelte.ts`/`.svelte.js`), and plain
// `.css` files components import. Every host links through here, so the editor (dev: template locations)
// and the export (dev: false) emit the same code. CSS is parsed into the cascade's rule data now and written
// into the module (games ship no CSS parser). `svelte/compiler` and the parser load on first use, so only
// projects with Svelte UI pay for them, and they never reach a game build.
import { importSites, typescript } from "./moduleImports";
import { transpileTS, type CompiledScript, type ScriptProblem } from "./compile";
import { isRuneModulePath, isSvelteComponentPath } from "./uiModules";
import { decodeMappings, originalPosition } from "./sourceMaps";

type Compiler = typeof import("../plugins/ui/svelte/compile.mjs");
type Parser = typeof import("../engine/ui/document/stylesheet");

let tools: Promise<{ compiler: Compiler; parser: Parser }> | null = null;

function loadTools(): Promise<{ compiler: Compiler; parser: Parser }> {
  tools ??= Promise.all([import("../plugins/ui/svelte/compile.mjs"), import("../engine/ui/document/stylesheet")]).then(
    ([compiler, parser]) => ({ compiler, parser }),
    (err: unknown) => {
      tools = null;
      throw err;
    },
  );
  return tools;
}

/**
 * What a compile error says, with its line when Svelte gives one. `lineOf` maps the line Svelte reports (1-based, with its
 * 0-based column) to the file's: a TypeScript rune module compiles from the JavaScript TypeScript emitted, whose lines
 * aren't the module's (types are gone).
 */
function problemOf(path: string, err: unknown, lineOf: (line: number, column: number) => number = (line) => line): ScriptProblem {
  const e = err as { message?: string; start?: { line?: number; column?: number }; code?: string };
  const text = String(e?.message ?? err).split("\n")[0].replace(/^[^:]*?\(\d+:\d+\):\s*/, "");
  return { path, message: e?.start?.line ? `line ${lineOf(e.start.line, e.start.column ?? 0)}: ${text}` : text };
}

/**
 * Compile one UI source: a component, a rune module, or a `.css` file a component imports. `dev` compiles
 * components with template locations (the editor). Compile errors are problems; Svelte's warnings aren't.
 */
export async function compileUI(path: string, source: string, options: { dev: boolean }): Promise<CompiledScript | ScriptProblem> {
  const ts = await typescript();
  let code: string;
  let lineOf: ((line: number, column: number) => number) | undefined;
  try {
    const { compiler, parser } = await loadTools();
    const styles = (css: string, file: string) => parser.parseStylesheet(css, file);
    if (isSvelteComponentPath(path)) code = compiler.compileSvelteUI(source, { filename: path, dev: options.dev, styles }).code;
    else if (path.endsWith(".css")) code = compiler.compileSvelteUIStyles(source, { filename: path, styles }).code;
    else if (isRuneModulePath(path)) {
      let js = source;
      if (path.endsWith(".ts")) {
        const out = transpileTS(ts, path, source, "separate");
        if ("message" in out) return out;
        js = out.code;
        const mappings = out.mappings;
        if (mappings) lineOf = (line, column) => (originalPosition(decodeMappings(mappings), line - 1, column)?.line ?? line - 1) + 1;
      }
      code = compiler.compileSvelteUIModule(js, { filename: path, dev: options.dev }).code;
    } else return { path, message: "isn't Svelte UI code (a .svelte component, a .svelte.ts rune module or a .css file a component imports)" };
  } catch (err) {
    return problemOf(path, err, lineOf);
  }
  return { path, code, imports: importSites(ts, code) };
}
