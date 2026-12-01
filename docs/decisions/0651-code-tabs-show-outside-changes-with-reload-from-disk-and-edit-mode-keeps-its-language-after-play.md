# 0651. Code tabs show outside changes with Reload from disk, and edit mode keeps its language after Play

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0030, 0122, 0237, 0308, 0354, 0356, 0644, 0647, 0648, 0650

## Context

Follow-ups from wave 33:

- 0650 made a Code panel save ask before overwriting a file another app changed underneath unsaved edits, and left open
  showing that state before the save and a way to take the disk's text instead.
- The Code panel's models took rewritten text (a revert, a move, a project-wide edit) with `setValue`, which clears
  Monaco's undo history.
- After Play, `Locale` stayed in the Play toolbar's preview language. The Editor World boots in the project's start
  language (0356 §6). The preview language is documented for Play ("In the editor's Play it is the preview
  language"), so edit mode showed one language before the first Play and another after it.
- The player dropped the notices `activateGamePlugins` returns (0647: an optional dependency missing or out of range).
  The dedicated server logs them.
- `prefabTabs` keyed Open Prefab's origin by the prefab's path. Closing the prefab's tab and opening the prefab again
  some other way still showed the Back bar.

## Decision

- **Changed on disk.** A Code tab whose buffer `changedUnderBuffer(path)` (0650) shows a "changed on disk" marker.
  While the active tab is in that state, the tab bar offers **Reload from disk**. `reloadBuffer(path): boolean`
  (`code/codeBuffers.ts`) drops the buffer's unsaved text and base, keeps the tab open, and bumps `bufferRewrites`.
  It returns false when the buffer had nothing unsaved. The view re-reads the marker on `scriptsVersion` and
  `docVersion` (outside text-file changes bump `docVersion`, 0341).
- **Rewrites are one undo step.** `code/monaco.ts` gives a model new text with a full-range `pushEditOperations`
  between two stack elements, not `setValue`. Undo after Reload from disk, a revert or a project-wide rewrite brings
  the earlier text back as unsaved text.
- **Edit mode's language comes back after Stop.** `keepEditLanguage()` (`playLanguage.ts`) records `Locale.language`
  before Play starts. `startPlay` calls the function it returns when it resumes the editor, which switches back with
  `Locale.setLanguage` if the language differs or a switch is pending. The switch is asynchronous and lenient.
- **The player logs plugin notices** to the console (`[myco] <message>.`), as the server does. The page has no overlay
  for warnings: `player-message` is for a game that couldn't start, and `debugOverlay.ts` only pairs the debug link.
- **Open Prefab's origin is keyed by the tab** (`OpenScene`), not by path, and entries for closed tabs are dropped
  on every write.

## Alternatives considered

- **Ask before Reload from disk.** Undo brings the edits back, so a question would only add a step.
- **Keep the preview language in edit mode.** Edit mode would then depend on whether Play has run yet, and 0356
  scopes the preview language to Play.

## Consequences

**Positive**
- Outside changes show before saving, and can be taken without losing the edits for good.
- The scene view shows the same language before and after Play.

**Negative / costs**
- Undo after a reload makes the text unsaved again, now based on the new disk text, so a save then overwrites the
  outside change without asking.
- Model rewrites now add entries to the undo history, including outside changes to a clean buffer.
- After Play, `Locale`'s settings and strings are those the game's Engine configured, not the editor's own. For the
  same project they are the same.

## Deprecates

Nothing.

## Open questions

- Hidden/locked flags (`nodeVisibility.ts`, per-user browser storage per project and scene) and Hierarchy row state
  (`HierarchyView`'s per-tab `KeyedSets`, in memory) under `instance/oldId` keys still don't follow a prefab's Change
  Id (0648 Missing). They aren't in any file, so the project file edit loop can't reach them. Following them needs a
  separate pass over those stores using the same target walk.
- A clean (unsaved-free) JSON or text buffer's model follows outside changes only on the next `scriptsVersion` bump
  (the Monaco effect doesn't read `docVersion`).

## References

`src/editor/code/codeBuffers.ts`, `src/editor/code/monaco.ts`, `src/editor/ui/CodePanel.tsx`,
`src/editor/playLanguage.ts`, `src/editor/playMode.ts`, `src/player/main.ts`, `src/editor/prefabTabs.ts`. Tests:
`codeBuffers.test.ts` (reload), `playLanguage.test.ts` (language after Stop), `prefabTabs.test.ts` (origin after the
tab closes).
