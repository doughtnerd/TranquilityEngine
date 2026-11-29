# 0517. The Playlists screen separates its models from its views

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0343, 0349, 0350, 0360, 0362, 0500, 0506, 0513

## Context

The Studio's Playlists screen had the highest fan-out of any non-barrel file: `screens/playlists/index.tsx` (56 imports,
690 lines) held the panels and, between them, the tree's actions, the Library preview, entry removal and curves, the
effect Automate menu, what the screen does while it shows (route, Space, player bar) and the live views' frozen copies.
`playlistsScreen.ts` (33 imports, 736 lines) held the open state, the file actions and deletes, and the audition.
`sequence/SequenceView.tsx` (36 imports, 1377 lines) was one component holding every gesture, every context menu, the
keyboard map, the drops, the toolbar, ruler, header rows, automation lanes and zoom strip; `SequenceInspector.tsx` (36,
642) copied the view's edit runner, tap tempo and time context, and computed automated values its own way.

Copied knowledge found along the way:

- A test value's runtime value (a labelled parameter's label, else the number, the default when unset) was written out
  four times (three in the audition, once in `liveModel.switchLabel`).
- The open playlist's name was computed twice (the panels' last breadcrumb, the screen's `entryNameOfOpen`).
- The route's `select` was parsed twice (`followRoute` by hand, `selectToIndices` unused beside it).
- A sample's sidecar or derived-sample edits were resolved twice (`sequenceSources.resolveSample`, the screen's
  `sampleTempo` for the lint).
- The sequence edit runner and tap tempo were copied between the Sequence view and its Inspector; the grid's rate was
  written three times (`GRID_RATE`, `RATE`, a literal `48000`); the track-kind refusals were hard-coded four times
  beside `kindRefusal`; `clipName`, used by models, lived in a view (`TimelineClip.tsx`).
- An automation lane's value now was computed three ways: the Inspector right (the parameter's default without a test
  value, the second parameter applied, ADR 0362 §5), the timeline's lane header with a labelled parameter's default
  *label* as its x, the track header's volume with 0.
- The Inspector's saved custom colours claimed to be "shared by the Studio's colour pickers" but used their own key.

## Decision

We will keep each screen part's state and actions in model modules that are tested directly, and its panels as views
that render props and call those actions. For the Playlists screen:

- **State** `playlistsScreen.ts`: the open path and its target, file, body, document, crumbs and name (`openCrumbs`,
  `openName`), the parameters and lints of the open playlist, test values, the voice log signals, `linkedBy`,
  `openPlaylist`, `followRoute` (through `selectToIndices`), `editOpen`, `editFile`.
- **File actions** `playlistFiles.ts`: new playlist / sequence / folder, rename, move, duplicate, make shared, unlink, the
  delete confirmations and their Undo, the tree's drops.
- **Audition** `playlistAudition.ts`: what Trigger plays and why not, Trigger / Stop / Pause / Resume / Release,
  `setTestValue`, the Switch change heard, the voice log's polling.
- **Panel actions** `treeActions.ts` (the tree's `TreeActions`), `entryActions.ts` (add a sample, remove an entry, curves,
  weight curve, unlink in, effect automation and `automateMenuEntries`), `libraryPreview.ts`, `auditionView.ts` (frozen
  or live views, voice time, next text), `screenShown.ts` (`showPlaylistsScreen(): stop`), `panelReaders.ts`.
- **Views** `SidePanels.tsx` (tree, Library), `EditorPanel.tsx`, `InspectorPanel.tsx` (Inspector, Parameters),
  `LivePanels.tsx` (Plays now, Voices), `AutomateMenu.tsx`; `index.tsx` is only the panel list.
- **Sequence**: `sequenceRunner.ts` (`sequenceRunner(seq, writable, onEdit, onNotify)`: `run`, `runSeq`, `runWith`, `tap`)
  shared by the view and the Inspector; `sequenceCommands.ts` (the context menus `clipMenu`, `laneMenu`, `loopMenu`,
  `markerMenu`, `trackMenu`, `pointMenu`, the shared `sequenceCommands(ctx)` and the keyboard `sequenceKey`);
  `sequenceGestures.ts` (what a drag or drop edits: `clipDrag`, `razorSplit`, `adsrDrag`, `pointDrag`, `loopDrag`,
  `markerDrag`, `endDrag`, `dropHint`, `sampleDrop`, `playlistDrop`); `automationLive.ts` (`liveAutomationValue`,
  `laneInput`, `testValueOf`), the one rule for a lane's value now; views `SequenceToolbar.tsx` (toolbar, ruler, Time
  display), `TimelineRows.tsx` (Markers and Loops rows), `AutomationLaneRow.tsx`, `TimelineZoomStrip.tsx`.
- `engine/audio/parameters.ts` gains `parameterGameValue(def, value)`: a test value as the runtime takes it.
  `sequenceGrid.timeContextOf(tempo)` is the sequence's time context; `clipName` moves to `sequenceModel.ts`;
  `sequenceSources.projectSampleTempo` reads a sample's tempo for the lint.

## Alternatives considered

- **Leave `index.tsx` whole and only trim imports** — the fan-out is the symptom of eight jobs in one file; trimming it
  would hide that without making any job testable.
- **One `sequenceController` hook owning all gestures** — keeps the DOM and the edit maths together; the menus, keys and
  gestures are now plain functions over a context, tested without rendering.

## Consequences

**Positive**
- Measured with `npm run deps -- metrics` (fan-out) and line counts: index.tsx 56→11 imports, 690→31 lines;
  playlistsScreen.ts 33→18, 736→165 (plus playlistFiles.ts 344 and playlistAudition.ts 225); SequenceView.tsx 1377→761
  lines, fan-out 36→38 (it now composes the toolbar, rows, lane rows and zoom strip and calls the command and gesture
  models; the edit maths left it); SequenceInspector.tsx 642→598, 36→36. Menus, keys, drops and gestures are plain
  functions with direct tests (`sequenceCommands.test.ts`).

**Behaviour changed on purpose (bug fixes)**
- The Playlists tree's Duplicate of several entries of one playlist duplicated the wrong ones after the first (each copy
  shifted the later indices); entries now go last first, as Delete does (`treeActions.test.ts`).
- The timeline's automation lane header and parameter marker read a labelled parameter's lane at its default label's
  index (they used the label string), and the track header's automated volume at the parameter's default (it used 0);
  both apply a second parameter the lane follows, as the Inspector and the runtime do (`sequenceViews.test.ts`).
- The Sequence Inspector's saved custom colours are the Samples screen's (`myco.studio.samples.savedColours`), as its
  comment promised; colours saved under the old `myco.studio.savedColours` key are folded into that list once
  and the old key removed (`samplesState.ts`, `savedColours.test.ts`).
- A route whose `select` isn't a list of entry indices opens the file (it used to drop the bad parts and open a
  different entry).

**Negative / costs**
- More files in the folder; each is small and named for its job.

## Deprecates

`entryNameOfOpen` (now `openName`), the screen's `sampleTempo`, the Inspector's local saved-colours store, `RATE` in
the Sequence view, `clipName` in `TimelineClip.tsx`. Removed.

## Open questions

- `mixerScreen.setTestValue` still converts a test value to a label by hand; it can use `parameterGameValue` (left alone to
  avoid colliding with work on the Mixer).
- `SequenceInspector.tsx` stays one view per selection kind; its shared row helpers could become components if it grows.

## References

- `npm run deps -- metrics` before and after (wave 10).
