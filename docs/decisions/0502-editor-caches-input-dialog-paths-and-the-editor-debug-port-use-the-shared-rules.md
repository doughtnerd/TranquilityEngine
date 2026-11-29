# 0502. Editor caches, the Input dialog's paths and the editor's debug port use the shared rules

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0037, 0465, 0478, 0490, 0495

## Context

Three open questions left the editor with its own copy of a rule the engine already owns:

- **Cache headers (0478).** The editor's machine caches still compared `"format"` by hand: history slots
  (`myco.history-slot@1`, `historyStore.ts`), history files (`myco.history@1`, `document/HistoryTree.ts`), audio
  peaks (`myco.peaks@1`, `thumbnails/audio.ts`), saved layouts (`myco.layout@1`, `layout/saved.ts`) and the Worlds
  graph's positions (`myco.worldsGraph@1`, `worldsGraphPositions.ts`). History slots and files spelled out the
  `tranquility.` name; peaks, layouts and the worlds graph did not, so a peaks cache or a layout from before the
  rename (ADR 0037) was thrown away. The audio plugin's occlusion-layer rename (`audioNames.ts`) also compared
  `audio.json`'s header by hand and skipped a `tranquility.audio@1` file the project reader reads.
- **Free paths (0495).** `inputDialogFiles.freeFilePath` took a file list (the dialog's pending edits included) and
  compared case-sensitively: with `input/Brake.input.json` present, a new context named `brake` got
  `input/brake.input.json`, which on macOS and Windows is the same file. `moveFileEdits` had the same case-blind
  "is the name's path taken?" test, so naming one context after another in a different case overwrote it.
- **The editor's debug port (0490).** The editor's own listener binds exactly its port (the desktop's native range
  listener clamps its scan at 65535), but the editor's Play listens from the port + 1 and tries nine more, like a
  build, through `readDebugManifest`, which refuses a start above `MAX_DEBUG_PORT` (65526). `cleanPort` allowed
  1024..65535, so a port of 65526..65535 sent Play silently back to 7791..7799.

## Decision

We will:

- Read every editor cache header with `checkFormat` (`src/engine/scene/formatHeader.ts`). The table gains rows for
  `myco.history-slot@1`, `myco.history@1`, `myco.peaks@1`, `myco.layout@1` and `myco.worldsGraph@1`, all strict
  (`missing: reject, wrong: reject`, now a named `STRICT` policy). Each cache keeps its tolerance: a refused header
  discards the cache silently (null / no positions); a cache is never read as another format. The former name's
  spelling is accepted for all of them (it costs nothing, and peaks and history predate the rename).
  `parseLayoutFile` rewrites a legacy header to `myco.layout@1`.
- The occlusion rename touches a file only when its header names the audio project (`checkFormat` matched, no
  warning): a legacy header now counts; a missing or foreign header still doesn't.
- Give the shared free-path rule (`src/editor/freePath.ts`, ADR 0465) a list form:

  ```ts
  takenInAnyCase(paths: Iterable<string>): (path: string) => boolean
  freeFilePathAmong(paths: Iterable<string>, folder, stem, ext, numbering = SPACED): string
  ```

  `freeFilePath(project, …)` is `freeFilePathAmong` over the project's files, folders and scripts. The Input dialog
  calls `freeFilePathAmong(files, …)`; its own `freeFilePath` is deleted. `moveFileEdits` treats the name's path as
  taken when another file has it in any letter case; a rename that only changes case still moves.
- Bound the editor's port: `cleanPort` accepts `MIN_EDITOR_DEBUG_PORT` (1024) up to `MAX_EDITOR_DEBUG_PORT`
  (`MAX_DEBUG_PORT - 1`, 65525), checked as `isDebugPort(port + 1)`; the Preferences field's `max` uses it.

## Alternatives considered

- **Leave caches out of the table (strict is the default).** Works, but the table is where a reader finds a format's
  tolerance; naming them says the strictness is chosen.
- **Pass the project to the Input dialog's rule.** The dialog's list holds files its pending edits make and lacks
  those it is deleting; the project's list doesn't.
- **Clamp Play's start at `MAX_DEBUG_PORT` instead of bounding the setting.** Play would then share the editor's
  port; bounding the field reports the limit where the value is typed.

## Consequences

**Positive**
- Legacy-named peaks caches, layouts and worlds-graph files, and a legacy `audio.json`'s occlusion layers, read.
- A new or renamed input context or action set never takes a path another file holds in another letter case.
- Play always listens where the editor's port says.

**Negative / costs**
- Behaviour changed on purpose: a stored editor debug port of 65526..65535 now reads as the default (7790);
  `freeFilePath(project, …)` builds one lower-cased set per call (faster for large projects, no behaviour change).

## Deprecates

`inputDialogFiles.freeFilePath`, the hand-written cache header comparisons, `HistoryTree`'s `LEGACY_FORMAT`: removed.

## Open questions

- `themeFile.ts` (`myco.theme@N`, any version read, a newer one noted) and the clipboard payloads
  (`myco.nodes@1`, `…clipboard@1`, `myco.tileCollision@1`, through `readClipboard`) still compare by hand: the
  theme's versioned-family leniency isn't a table row, and clipboard text is transient, never a file.
- The editor reports `listenAddress(prefs)` as its address even when the desktop's native range listener bound a
  later port (ADR 0403 L8); the builds menu could show the port it got.

## References

- `src/engine/scene/formatHeader.ts`, `src/editor/freePath.ts`, `src/editor/inputDialogFiles.ts`,
  `src/editor/debugLink/debugLinkLogic.ts`.

## As built

As above. Tests: `historyStore.test.ts`, `thumbnails/thumbnails.test.ts`, `layout/saved.test.ts`,
`worldsGraphPositions.test.ts`, `plugins/audio/editor/audioNames.test.ts`, `inputDialogFiles.test.ts`,
`debugLink/debugLinkLogic.test.ts`.
