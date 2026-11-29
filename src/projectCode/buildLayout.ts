// Where a game build's code goes (ADR 0041, 0507): the compiled scripts under `code/`, the engine module `myco.js` at
// the build's root, and relative specifiers between build files. The project code linker's build target writes this
// layout; the exporter's build format (`export/format.ts`) holds the rest of the build. Pure: no imports.

/** The folder compiled scripts (and the JSON modules they import) go in. */
export const CODE_DIR = "code";
/** The engine module scripts import as `"myco"` (or `"tranquility"`), at the build's root. */
export const ENGINE_FILE = "myco.js";

/**
 * Where a compiled script, or a JSON file's module, goes in the build. A Svelte rune module keeps its `.ts`
 * (`ui/hud.svelte.ts` → `code/ui/hud.svelte.ts.js`), so it never lands on a component beside it (`ui/hud.svelte`, ADR 0423).
 */
export function modulePath(projectPath: string): string {
  return `${CODE_DIR}/${projectPath.endsWith(".ts") && !projectPath.endsWith(".svelte.ts") ? projectPath.slice(0, -3) : projectPath}.js`;
}

/** A relative module specifier from build file `from` to build file `to` (both "/"-separated paths from the root). */
export function relativeSpecifier(from: string, to: string): string {
  const fromDirs = from.split("/").slice(0, -1);
  const toParts = to.split("/");
  let common = 0;
  while (common < fromDirs.length && common < toParts.length - 1 && fromDirs[common] === toParts[common]) common++;
  const up = fromDirs.length - common;
  const rest = toParts.slice(common).map(encodeURIComponent).join("/"); // a specifier is a URL: "#" or "?" in a name would cut it short
  return up === 0 ? `./${rest}` : `${"../".repeat(up)}${rest}`;
}
