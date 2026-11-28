# 0490. Tools and the editor use the engine's rules

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0013, 0041, 0254, 0314, 0376, 0403, 0446, 0466

## Context

Some tools and editor modules restated a rule the engine already owns, and the restatements had drifted:

- **Project folders.** `skipsFolder` (`engine/scene/projectFiles.ts`, ADR 0254) leaves out every dot folder and
  `node_modules`, `dist`, `target`, `test-results`, `playwright-report`. `npm run rewrite` (`rewrite-cli/main.ts`) skipped
  only `.git` and `.myco` among dot folders and not the test output, so it rewrote `.backup/a.scene.json` or
  `test-results/x.scene.json`, files the engine never loads. The audio migration (`engine/audio/migrate/project.ts`)
  also searched `test-results/` and `playwright-report/`.
- **Relative references.** The Meshes plugin's `resolveRelative` (`plugins/meshes/editor/relativePaths.ts`) dropped a
  `..` that climbed above the project folder; the engine's (`engine/core/projectPath.ts`, ADR 0466) returns null. For
  `models/a.gltf` naming `../../shared/t.png` the loader loads nothing, but the editor's reference tracker read
  `shared/t.png`, and renaming that file rewrote the uri into one that does resolve.
- **Debug port.** The highest `debug.port`, 65526 (65535 minus the nine further ports a listener tries,
  `PAIR_PORT_OFFSETS - 1`), was a literal in `debugLink/config.ts`, `export/main.ts` and `export/webBuild.ts`.
- **Build icon.** The editor's desktop export (`editor/exportBuild.ts`) re-checked `build.icon` with its own regex rather
  than `buildSettingsProblems` (ADR 0446), which the command line's exporter uses.

## Decision

We will call the engine's rule, and delete the copies:

- Both project walks use `skipsFolder`.
- The model reference formats use `resolveRelative` from `engine/core/projectPath.ts`. A reference that resolves to
  null is not a project reference: `read` leaves it out, and `rewrite` leaves it as written. `relativePaths.ts` keeps
  only `isRelativeReference` and `relativePath`, which have no engine counterpart.
- `debugLink/config.ts` exports `MAX_DEBUG_PORT = 65535 - (PAIR_PORT_OFFSETS - 1)` and
  `isDebugPort(v): v is number` (a whole number from 1 to `MAX_DEBUG_PORT`). The manifest reader, the export CLI and
  `planWebBuild` use them. `config.ts` now imports `pairing/code.ts`, a module with no imports of its own, so the
  exporter still validates without loading the link.
- The editor's desktop export checks the icon with `buildSettingsProblems({ icon })`, as `export/node.ts` does. An
  empty icon still means the default icon. The existence check stays a read of the file, which the export needs anyway.

## Consequences

**Positive**
- Fixed: `npm run rewrite` no longer touches scenes in dot folders or test output (`rewrite.test.ts`); the audio
  migration no longer finds events in test output (`migrate/project.test.ts`); an above-root model reference is no
  longer tracked or rewritten (`modelReferences.test.ts`).
- Fixed: a non-string `build.icon` fails the editor's desktop export with the Project panel's message instead of a
  `TypeError` (`exportBuild.test.ts`).

**Negative / costs**
- Behaviour change: the editor export's icon error now reads `build.icon "x.jpg": The icon must be a square PNG or SVG
  file.`, the shared message, and quotes the icon as written (with any leading `./`).
- Not changed: the editor's own debug link port field (`editor/debugLink/debugLinkLogic.ts`) accepts 1024..65535; it is
  the editor listener's setting, not `debug.port`, so it is left to its own record.

## Deprecates

Removed: `SKIP` in `rewrite-cli/main.ts`, `SKIPPED_FOLDERS` in `audio/migrate/project.ts`, `resolveRelative` in
`plugins/meshes/editor/relativePaths.ts`, the three 65526 literals, and the editor export's icon regex.

## As built

- `src/engine/debugLink/config.ts` (`MAX_DEBUG_PORT`, `isDebugPort`).
- Callers: `src/rewrite-cli/main.ts`, `src/engine/audio/migrate/project.ts`, `src/plugins/meshes/editor/modelReferences.ts`,
  `src/export/main.ts`, `src/export/webBuild.ts`, `src/editor/exportBuild.ts`.
- Tests (each fails before the change): `rewrite-cli/rewrite.test.ts`, `engine/audio/migrate/project.test.ts`,
  `plugins/meshes/editor/modelReferences.test.ts`, `editor/exportBuild.test.ts`.
