# 0507. The apps and tools at the top of `src/` depend one way: shared pieces live in neutral modules

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0041, 0059, 0125, 0254, 0297, 0329, 0351, 0380, 0466, 0467

## Context

The folders at the top of `src/` are apps (the editor, the Studio, the Projects window), tools (the project code
compiler and linker `projectCode/`, the exporter `export/`, the dedicated server `server/`) and the runtime (`engine/`,
`plugins/`). Measured on the file import graph (tests and stories excluded), nine pairs depended on each other:
`editor <-> projectCode` (14/14), `editor <-> export` (9/3), `editor <-> studio` (3/517), `export <-> projectCode`
(7/2), `export <-> plugins` (12/1), `plugins <-> server` (1/3), `plugins <-> projectCode` (1/4), `editor <-> plugins`
and `myco.ts <-> plugins`. The causes were pieces sitting in the wrong home:

- the compiler library imported the editor app for its import parser (`moduleImports.ts`), npm package bundling
  (`packages.ts`, `packageResolver.ts`) and `isScriptPath`;
- the exporter imported the editor (`joinPath`, `pickMainScene`, the `PackageSource` type) and the dedicated server
  (the command-line parser, the Node project reader, the Node package source);
- the audio runtime plugin imported the exporter's build format for its media table's type;
- the compiler imported the exporter's format for the build's code layout (`modulePath`, `relativeSpecifier`);
- the editor's `launcher/main.tsx`, the Projects window page, imported the Studio's start screens.

## Decision

We will keep dependencies between the top-level apps and tools pointing one way (apps → tools → runtime), with a
piece two of them share living in a neutral module both import:

- **`src/projectCode/` owns what compiles and links code**: `moduleImports.ts` (TypeScript import sites, rewriting),
  `packages.ts` and `packageResolver.ts` (npm packages, ADR 0125) move there from the editor, and `buildLayout.ts`
  (`CODE_DIR`, `ENGINE_FILE`, `modulePath`, `relativeSpecifier`) moves out of `export/format.ts`. The editor, the
  exporter and the server import them; `projectCode` imports neither.
- **`src/node/` holds what the Node commands share** (the server, `npm run export`, the nav bake CLI):
  `commandLine.ts` (ADR 0297), `packages.ts` (the Node package and UI runtime sources, with `esbuildPrewarm.cjs`) and
  `projectFolder.ts` (`readProject` → `ProjectFolder`, throwing `ProjectFolderError`). `server/project.ts` keeps
  loading the scripts (`loadProjectCode`, `scriptExports`) and adds `readServerProject`, which turns a
  `ProjectFolderError` into the server's `ServerError`, so the server's messages and errors stay the same.
- **Project-file rules stay in the engine's pure modules**: `isScriptPath` joins `engine/scene/projectFiles.ts`,
  `pickMainScene` joins `engine/scene/scenePath.ts`, `joinPath` joins `engine/platform/FileSystem.ts` (it joins onto
  that file system's folder paths). `editor/projectPaths.ts` re-exports `joinPath` and `isScriptPath` for the editor's
  callers, as `editor/projectPath.ts` re-exports `engine/core/projectPath.ts`.
- **The audio plugin owns its media table's shape**: `AudioManifest`, `AudioManifestPackage`, `AudioMediaEntry` move to
  `plugins/audio/runtime/media/manifest.ts`; `export/format.ts`'s `GameManifest` refers to it.
- **The Projects window is its own app, `src/launcher/`**: the page (`main.tsx`), `FoxfireScreen`, its CSS,
  `actions.ts`, `editorWindowStart.ts` and `windowSize.ts` move there. It composes the editor's and the Studio's
  projects screens, so it imports both and neither imports it. The editor keeps its window's side of the hand-off in
  `editor/launcher/` (`handoff.ts`, `editorWindow.ts`, `studioWindow.ts`), which the editor and the Studio use.

## Alternatives considered

- **A Studio contribution the launcher receives** (the Studio registers its stage, take drops and take opening) —
  the launcher would still need a composition root that imports the Studio; making the page itself that root says the
  same with less machinery.
- **Put the Node pieces in `server/` and let the exporter import it** — the exporter would keep loading the server's
  engine instance and link target with `readProject`; a neutral folder keeps each command to what it uses.
- **Move `joinPath` and `isScriptPath` to a new top-level folder** — the engine's pure path modules are already the
  shared home of the project-file rules (ADR 0254, 0466, 0467) and import nothing.

## Consequences

**Positive**
- Mutual top-level pairs: 9 → 3 (left: `editor <-> plugins`, the editor hosting plugins, 24/226; `myco.ts <-> plugins`;
  `plugins <-> projectCode`, 1/4). Gone: `editor <-> projectCode`, `editor <-> export`, `editor <-> studio`,
  `export <-> projectCode`, `export <-> plugins`, `plugins <-> server`.
- `projectCode` and `export` no longer import the editor; `export` no longer imports the server.

**Negative / costs**
- Behaviour change: `npm run export` and the nav bake CLI report a bad project folder as a `ProjectFolderError`
  (same message); `export/node.ts` re-exports `ProjectFolderError` instead of `ServerError`.
- `plugins/audio/runtime/capture/realScenes.soak.ts` (a soak harness, test-like) still imports the Node project reader;
  left as is.

## Deprecates

`src/editor/moduleImports.ts`, `src/editor/packages.ts`, `src/editor/packageResolver.ts`, `src/server/commandLine.ts`,
`src/server/packages.ts`, `src/server/esbuildPrewarm.cjs`, `readProject`/`ServerProject` in `src/server/project.ts`,
`pickMainScene` in `src/editor/projects.ts`, the code layout and media table types in `src/export/format.ts`, and the
launcher page files in `src/editor/launcher/`: moved, no copies kept.

## Open questions

- `plugins <-> projectCode`: the linker knows the Svelte UI plugin (its compiler, its runtime modules), and the plugin
  reads the linker's list of UI runtime specifiers (`projectCode/uiModules.ts`, which the build configs read too).
  Owning that list in the plugin, or passing the runtime loader into `MemoryTarget`, would break the cycle.

## As built

- Moves: `editor/{moduleImports,moduleImports.test,packages,packages.test,packageResolver}.ts` → `projectCode/`;
  `server/{commandLine,commandLine.test,packages}.ts`, `server/esbuildPrewarm.cjs` → `node/`;
  `server/audioProject.test.ts` → `node/projectFolderAudio.test.ts`; `server/sidecars.test.ts` →
  `node/projectFolderSidecars.test.ts`; `editor/launcher/{main.tsx,FoxfireScreen.tsx,foxfire.css,launcher.css,
  actions(.test).ts,editorWindowStart(.test).ts,windowSize(.test).ts}` → `launcher/`. New: `node/projectFolder.ts`,
  `projectCode/buildLayout.ts`, `plugins/audio/runtime/media/manifest.ts`. `projects.html` and `vite.config.ts`'s
  warm-up point at `src/launcher/main.tsx`.
- `projectCode/memoryTarget.ts`'s apparent edge to the editor SDK was a doc comment quoting `from "myco/editor"`, which
  the regex graph read as an import; reworded.
