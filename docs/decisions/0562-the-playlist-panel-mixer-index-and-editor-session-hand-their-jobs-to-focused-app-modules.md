# 0562. The Playlist panel, the Mixer index and the editor session hand their jobs to focused app modules

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0026, 0030, 0343, 0344, 0513, 0517, 0530, 0557

## Context

After wave 15 the highest fan-out app files were `editor/session.ts` (37 imports, 303 lines; ADR 0513 split it once),
`studio/screens/playlists/EditorPanel.tsx` (31, 166), `studio/screens/mixer/index.tsx` (31, 154) and
`editor/ui/App.tsx` (31, 112).

- `EditorPanel.tsx` held the "nothing open" card, the Add dialog's list, title and pick action, the live levels and a
  Clip's source beside wiring the open playlist into `PlaylistEditor`.
- `mixer/index.tsx` held the per-user preferences, the per-project pins store and the whole session construction (a dozen
  ports) beside the panel list, not the 0517/0530 pattern.
- `session.ts` built each Editor World's camera, eight viewport tools and debug hooks inline, owned the scripts
  watch and the tsconfig writing, and ended a World with the same five steps written twice (load and close).

Copied knowledge and bugs found:

- **Scripts watch outlives its project.** Closing a project never stopped its `scripts/` and `plugins/` watch (only the
  next project's set-up did), so a closed folder stayed watched and each outside edit there called `reloadScripts`.
- The open playlist's "linked in" rule (`indices.length ? [] : linkedBy.get(file)`) was written in the Playlist panel and
  the Inspector; a Clip's "Choose sample" / "Replace sample" text in the panel (title and undo label) and the editor's
  Add button.

## Decision

We will keep state and actions in app modules, views rendering, and indexes listing panels.

- **Playlists.** `openAdd.ts`: `openAddItems()`, `openAddTitle()`, `addPicked(paths, mode): boolean` (one undo step; a
  Clip takes a picked generator as its source). `addDialogModel.clipPickLabel(body)` is the one Clip pick text.
  `playlistsScreen.openLinkedIn` (computed) is the one "linked in" rule. `panelReaders.openEntryLevels(body)` and
  `clipSourceOf(body)`. View `PlaylistNothingOpen.tsx` (reads `docVersion` itself). `EditorPanel.tsx` wires.
- **Mixer.** `mixerSessionHost.ts`: `mixerSession(): MixerSession | null`, the one session per `audio.json` document
  with its ports, preferences and route selection. `mixerPins.ts`: `projectPins(store, key)` (store passed in).
  `index.tsx` lists the panels.
- **Editor session.** `editorWorldTools.ts`: `installEditorWorldTools(engine): () => void` (scene camera, viewport tools,
  debug hooks). `projectScripting.ts`: `createProjectScripting({ current, reload, declarations })` →
  `{ setUp(project), stop() }`, one watch at a time that reloads only while its project is open. `session.ts`'s
  `endWorld()` is the one teardown used by load and close.
- **`editor/ui/App.tsx` stays**: it is the editor window's composition (toolbar, dock layout, every dialog host); its
  imports are the panels and dialogs it places.

## Alternatives considered

- **Split `PlaylistEditor` wiring into a hook** — the remaining imports are the editor's callbacks into the screen's
  actions; a hook would pass them across a boundary for no fewer collaborators.

## Consequences

**Positive**
- Fan-out / lines (`npm run deps`): `EditorPanel.tsx` 31/166 → 22/121 (`openAdd` 6, `PlaylistNothingOpen` 10);
  `mixer/index.tsx` 31/154 → 16/62 (`mixerSessionHost` 17, `mixerPins` 1); `session.ts` 37/303 → 27/247
  (`editorWorldTools` 13, `projectScripting` 2); `App.tsx` 31/112 unchanged. No folder edges or cycles changed.
- The Add dialog's picks, the pins store and the scripts watch are tested through their own interfaces.

**Behaviour changed on purpose**
- Closing a project stops its scripts watch, and a watch never reloads for a project that is no longer open. Test in
  `projectScripting.test.ts`.

**Negative / costs**
- Six more files; each says which job it holds.

## Deprecates

Nothing.

## Open questions

- A playlist opened for the first time reads its body before its document exists, so the first edit shows once the
  write lands (`docVersion`), not at once. Not changed here.


**As built (coordinator):** the open question on a newly opened playlist's first edit is resolved. `readAsset` (`editor/assetDocuments.ts`) also follows a `documentsChanged` signal bumped when a document opens, drops or is deleted, so a reader moves to the document the moment the first edit opens it; this covers every Studio screen that reads through `readAsset` (tests `assetDocuments.test.ts`, `playlistOpenEdit.test.ts`). Readers that read saved files directly (`sequenceSources.ts`, `libraryActions.editsOf`) still show another screen's edits only after the write.
