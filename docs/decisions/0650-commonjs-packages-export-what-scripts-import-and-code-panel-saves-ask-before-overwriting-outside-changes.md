# 0650. CommonJS packages export the names scripts import, and Code panel saves ask before overwriting outside changes

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0030, 0125, 0308, 0329, 0341, 0423, 0432

## Context

The wave 33 second look at the script toolchain found four bugs:

- **CommonJS named imports didn't link.** 0125 bundles each package specifier as one esbuild entry, ES module output, and said "esbuild handles CommonJS interop". It does inside a bundle, but an ES module *entry* built from a CommonJS module exports only `default` (`export default require_main()`). So `import { debounce } from "lodash"` (or any CommonJS-only package's named import) failed to load: "does not provide an export named …". Only `import x from` worked.
- **A TypeScript rune module's compile error had the wrong line.** `*.svelte.ts` is transpiled by TypeScript, then compiled by Svelte. Svelte's error line was a line of the emitted JavaScript, where interfaces and type aliases are gone, so every later line moved up.
- **Package declarations weren't read again after `npm install`.** The Code panel's package types were cached by project and imported specifiers only. A package imported before it was installed got a shorthand `declare module` and stayed `any`.
- **A Code panel save overwrote outside changes silently.** A buffer with unsaved text keeps it when the file changes on disk (another app, git, 0341), and saving wrote over that change with no warning.

## Decision

- **Named exports for CommonJS entries.** The linker collects, for each package specifier, the names scripts import from it by name (`ImportSite.names` from `importSites`: `import { a, b as c }` and `export { a } from` give `a` and `b`; `default` is never in the list). `bundlePackages(specifiers, source, named?)` turns on esbuild's metafile. When an entry's module is CommonJS (`inputs[entryPoint].format === "cjs"`) and scripts import names from it, it bundles a second time. That build swaps the entry for a generated module: `const m = require(spec); export default m; export { m.a as a, … }`, written as destructured locals. Only identifier names are exported. The default stays `module.exports`, as it was. `packagesKey(specifiers, source, named?)` includes the names, so importing one more name builds the bundle again. Namespace imports (`import * as ns`) and dynamic imports of CommonJS packages still see only `default`, since their names aren't known statically.
- **Rune module errors map back.** `transpileTS(…, "separate")` returns the source map's `mappings` beside the code (no inline map). `compileUI` maps Svelte's error line back through it with `originalPosition`. The VLQ reader moves from `editor/code/sourceMaps.ts` to `projectCode/sourceMaps.ts`, so the linker and the Code panel's Svelte check (`editor/code/svelteCheck.ts`) share one generic module.
- **The package types key is `packagesKey`**: project, mode, specifiers and npm's lock (`node_modules/.package-lock.json`, else `package.json`), the same key the bundle cache uses.
- **Code buffers remember what they were edited from.** For each unsaved buffer, `codeBuffers.ts` keeps the disk text it was edited from. `changedUnderBuffer(path)` is true when the disk no longer holds that text. `saveBuffer(path, write, overwrite?)` writes only if nothing changed underneath, or if `overwrite()` says yes. It resolves to whether it wrote. The Code panel's Ctrl/Cmd+S asks ("Overwrite <file>?", danger). The base moves to the disk's text after a save and after a project-wide edit (0302) that wrote the file and then followed it into the buffer. It moves along with buffer moves.

## Alternatives considered

- **Rewrite scripts' named imports of CommonJS packages into destructures of the default** (Vite's dev interop). Each import declaration would need its clause rewritten in two targets. A generated entry leaves the scripts untouched.
- **Read CommonJS export names with `cjs-module-lexer`** (Node's approach). That is a new dependency, and the result is heuristic. The names scripts actually import are known and exact.
- **Always export everything through `export *`.** esbuild can't give a CommonJS module static names this way either.
- **Mark conflicts from the file watch** (0341's `rereadFiles` results). Scripts have their own watch (`scriptingSetup.ts`), so there would be two paths to keep in step. Comparing against the base text covers every way the disk can change.

## Consequences

**Positive**
- `import { x } from "<commonjs package>"` works in the editor, the server and game builds.
- Rune module errors point at the right line. Package types follow `npm install`. Outside edits aren't lost to a save without a question.

**Negative / costs**
- A bundle with a CommonJS entry that scripts import names from runs esbuild twice.
- A project-wide edit that follows into a buffer whose file had also changed outside forgets that outside change (the base moves to the disk's text).

## Deprecates

`packageSpecifiers` in `linker.ts` (replaced by `packageImports`). The path `editor/code/sourceMaps.ts` (moved to `projectCode/sourceMaps.ts`).

## Open questions

Showing the "changed on disk" state on the tab before saving, and an option to reload the disk's text.

## References

`src/projectCode/packages.ts`, `linker.ts`, `moduleImports.ts`, `compile.ts`, `compileUI.ts`, `sourceMaps.ts`; `src/editor/scriptCheck.ts`; `src/editor/code/codeBuffers.ts`; `src/editor/ui/CodePanel.tsx`. Tests: `packages.test.ts` (CommonJS named imports, key), `compileUI.test.ts`, `scriptCheckPackages.test.ts`, `codeBuffers.test.ts`.
