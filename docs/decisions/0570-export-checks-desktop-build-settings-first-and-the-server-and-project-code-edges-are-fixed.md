# 0570. The export checks a desktop package's build settings first, through one rule; the server and project code edges are fixed

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0041, 0067, 0125, 0296, 0329, 0351, 0403, 0406, 0423, 0446, 0489, 0507

## Context

Wave 18 reviewed `src/export/` (the game build, ADR 0041), `src/server/` (the dedicated server and the WebSocket
plumbing, 0035, 0067, 0489) and `src/projectCode/` (the project code linker, 0329). The areas follow the one-way rule
(0507: export → projectCode, server → projectCode, nothing back) and have no cycles; no file is a mixed-job file over
~600 lines (the biggest, `export/audio.ts` at ~700, is one pipeline with its planner and step). The review found copied
knowledge and edge bugs rather than a module to split:

- A desktop package's `build` settings were checked in three places with two error types: the identifier and version
  in `desktop.ts` (a plain `Error`, so `npm run export` crashed with a stack trace instead of exiting 1), and the icon in
  both `export/node.ts` and `editor/exportBuild.ts`. The command line checked them only after the whole web build
  (audio conversion included) was written.
- `ExportError` lived in `webBuild.ts`, so a pure module that wanted to refuse had to import the planner and the linker.
- The TypeScript transpile-and-report step was copied in `compile.ts` and `compileUI.ts`; the engine specifiers were a
  second list in `packages.ts`; `ensurePlayer`/`ensureRendezvous` each found Vite's bin.

## Decision

We will keep one owner for each of these:

- `export/exportError.ts` owns `ExportError` (re-exported by `webBuild.ts`, so importers keep their names).
- `checkDesktopBuild(build, files): { icon? }` in `export/desktop.ts` is the one check of a desktop package's build
  settings (ADR 0446's `buildSettingsProblems`): it throws an `ExportError` naming the field, and resolves the icon's
  project path (none or `""`: the default icon). The command line calls it before planning the web build; the editor's
  `exportDesktopProject` calls it before writing. `desktopProjectFiles` refuses with `ExportError` too.
- `transpileTS(ts, path, source, sourceMap)` in `projectCode/compile.ts` is the one transpile with its first syntax error
  as a `ScriptProblem`; `compileScript` and `compileUI`'s rune modules use it. `packages.ts` reads the engine specifiers
  from `compile.ts` (`isEngineModule`, `EDITOR_MODULE`).

Bugs fixed, each with a test that fails without the fix:

1. `localWsUrl` encodes each path segment (`encodeURIComponent`): a listener at a path holding `?` or `#` reported a URL
   whose path the server read as a query or fragment (404).
2. A Node WebSocket transport closed while its shared server was still binding a named host: closing cancelled the
   bind, so neither `listening` nor `error` came and `listen()` never settled. The server now closes once bound, and a
   port-0 server closed meanwhile isn't filed under its real port.
3. `startRendezvous` on a port in use left its 20 ms poll timer and upgrade handler behind.
4. `resolveScript` returned a project-root file for a specifier climbing out of the project (`../../x` from `scripts/`).
5. `packagesKey` ignored `PackageSource.id`, whose doc promised two projects never share a cached bundle: the editor's
   one `MemoryTarget` reused a bundle across projects with the same specifiers and lock text.
6. Cached audio facts that don't parse (an export stopped mid-write) threw out of `processAudio` (`SyntaxError`), failing
   every later export until the cache was deleted; they are now a miss, converted and written again.
7. `serve.mjs` refuses a port that isn't 0–65535 with a message and exit code 2 instead of Node's stack trace.
8. A desktop package's bad identifier or version is an `ExportError` (exit 1, before anything is written).

## Alternatives considered

- **Split `export/audio.ts`** — it is one pipeline (pure planner, then the step through injected pieces); splitting it
  would add an interface without fewer collaborators. Left as it is.
- **Keep the icon check in each host** — the two copies had already drifted (an empty icon, the not-found message).

## Consequences

**Positive**
- A bad `build` setting stops a desktop export in seconds, with `export: project.json's build.<field> …` and exit 1.
- `desktop.ts` refuses without importing the planner (`exportError.ts` has one type-only import).

**Negative / costs**
- The editor's icon must be one of the project's files (`project.files`), as the command line's is; before, the editor
  only tried to read it.
- The not-found icon message reads `project.json's build.icon "x.png": x.png isn't in the project.`

## Deprecates

Nothing.

## Open questions

- The Node audio cache writes files in place (not write-then-rename); a run stopped while rewriting a sound's bytes
  under existing facts could leave a short file that later hits. Rare (facts are written last); not changed here.

## References

- `src/export/exportError.ts`, `src/export/desktop.ts`, `src/export/node.ts`, `src/editor/exportBuild.ts`
- `src/server/httpUpgrade.ts`, `src/server/websocketServer.ts`, `src/server/rendezvousService.ts`
- `src/projectCode/compile.ts`, `src/projectCode/compileUI.ts`, `src/projectCode/packages.ts`
