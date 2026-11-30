# 0605. One rule decides which file changes reload the project's code

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0030, 0139, 0329, 0332, 0423

## Context

The project code linker (0329) loads more than scripts: project plugin sources and manifests (0139), Svelte components and rune modules with the `.css` they import (0423), and the JSON scripts import. Six editor actions change project files and each decided by itself whether to reload: the Code panel's save (`codeFiles.ts`) knew every case; creating an asset (`assetKindHost.ts`) knew Svelte sources; moving, copying, deleting and importing (`assetOps.ts`, `assetDelete.ts`, `assetImportFiles.ts`) knew only scripts. So moving a component left its old path compiled and served the new path as text (a `UIView` pointing at it broke), deleting one left it compiled, and a dropped-in component didn't compile until the next reload.

The wave 23 review of the script toolchain also found: New Script accepted names its template uses (`GameBehavior` failed to load, `Number` loaded with its field untyped) and names differing from an existing script only in case (one file on Windows and macOS); and folder imports (`./ai/`, `.`, `..`), which the Code panel's checker accepts, didn't resolve when loading.

## Decision

We will ask one rule, `changesProjectCode(project, paths)` in `src/editor/projectCodeChanges.ts`, before reloading after any file change:

```ts
export type ProjectCodeFiles = Pick<EditorProject, "files" | "scripts" | "textOf">;
/** Files, or folders with everything in them; asked before a move or delete, after a write, copy or import. */
export function changesProjectCode(project: ProjectCodeFiles, paths: readonly string[]): boolean;
```

True for a script or plugin source, a Svelte component or rune module, a plugin manifest, a JSON file a script mentions, and a `.css` file a Svelte source mentions. Save, create, move, follow-move, copy, delete and import all call it; none keeps its own test.

Alongside: `whyNotScriptName` takes the script's kind and refuses the names that kind's template refers to, and compares file paths ignoring case; `relativeImportCandidates` (scriptCompiler.mjs, 0332) treats a target ending in `/` as a folder (only its `index.ts`), and `resolveScript` passes `./ai/`, `.` and `..` that way.

## Alternatives considered

- **Reload after every file change** — simple, but recompiling for each image moved or deleted costs seconds and rebuilds the open scene.
- **Make the project report linked-code changes itself** — the project (projects.ts) writes files but doesn't know the linker's inputs; the editor's code policy belongs beside the other script tooling.

## Consequences

**Positive**
- Moving, deleting, copying or importing Svelte UI, plugin manifests or JSON a script imports reloads the code, like a save does. A new kind of linked file is added in one place.
- New Script can't make a script that doesn't load or registers an untyped field, or overwrite another on a case-insensitive disk.
- Folder imports load as they type-check.

**Negative / costs**
- Deleting or moving a JSON file a script mentions now reloads, which reports the script's broken import at once (before, it showed at the next reload).

## Deprecates

The per-action checks (`movedScripts`, `hadScript`, the import's `scripts` flag, the save's inline condition), removed.

## Open questions

None.

## As built

`src/editor/projectCodeChanges.ts` (+ test); callers `codeFiles.ts`, `assetKindHost.ts`, `assetOps.ts`, `assetDelete.ts`, `assetImportFiles.ts`. Tests: `assetOps.test.ts` "project code", `assetImportFiles.test.ts` (an imported component compiles), `newScript.test.ts` (template names, case, every odd name loads iff allowed), `projectCode/linker.test.ts` (folder imports).

## References

Wave 23 review of the script toolchain.
