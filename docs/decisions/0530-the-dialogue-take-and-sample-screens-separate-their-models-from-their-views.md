# 0530. The Dialogue, Take and Sample screens separate their models from their views

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0348, 0352, 0354, 0355, 0408, 0513, 0517, 0526

## Context

After wave 11 the Studio's highest fan-out files were three screen views: `screens/dialogue/index.tsx` (46 imports,
579 lines), `screens/take/index.tsx` (40, 659) and `screens/samples/TimelinePanel.tsx` (40, 965). Each held its
screen's actions (auditions, batch import, normalise, event edits; the Take screen's keys, notes edits, loop and
player-bar slots; the Sample panel's menus, drag maths and key map) beside every panel. `take/index.tsx` also exported
`ReplayTransport`, which the Profiler imported from the Take screen's panel list.

Copied knowledge and bugs found:

- The Take screen looked effects up in the built-in catalogue only (`EFFECT_CATALOGUE`, three places: the Mixer strip's FX
  line, "Drives …" and the property cards), beside `effectSpec`, the catalogue's one lookup for built-in and plugin
  effects (ADR 0352 §4): a plugin effect showed its raw type, no parameter label and an authored value of 0.
- The Sample panel's key nudge step (`stepSeconds`) rewrote the snap grid's step (`sampleView.snapSeconds`).
- The Take screen's playhead values and "recorded on" triple were written twice (live and replay Inspectors), the
  "open an instance's source" lookup twice, and the Mixer strip's bus sourcing inline.
- The Dialogue screen's Space key stopped "the audition" whenever one had been started, even after it played to its end,
  so the next press only cleared it; a batch import counted a lip-sync file it couldn't read as a failed import (and
  under-counted what went in); Normalise language said "to −23" without a unit.

## Decision

We will keep each of these screens' state, rules and actions in model modules tested directly and its panels as views
that render props and call those actions; `index.tsx` lists the panels (the pattern of 0513, 0517 and 0526).

- **Dialogue.** `dialogueScreen.ts` (`dialogueScreen()`, `DialogueScreen`, `linesDoc`, `dialogueDoc`, `editLine`);
  `dialogueAudition.ts` (`audition`, `stopAudition`, `auditionSounding`, `toggleAudition`); `lineActions.ts`,
  `batchActions.ts`, `languageActions.ts`, `reportActions.ts`, `eventActions.ts` (`eventContext`, `recordedIn`,
  `benchContext`, `coverageOf`, the event edits, Say, Roll); `offerFile.ts`. `batchImport.batchSummary(total, failed,
  lipsync)` is what a finished import says. Views: `DialoguePanels.tsx` (tabs, Line inspector), `LinesTab.tsx`,
  `LanguagesTab.tsx`, `ReportTab.tsx`, `EventsTab.tsx`.
- **Take.** `takeActions.ts` (`notesOf`, `goToStart`, `addMarkerAt`, `addRegionAtPlayhead`, `deleteSelectedNote`,
  `toggleLoop`, `selectInstance`, `openInstance`); `takeReaders.ts` (`playlistRows`, `laneWords`, `trackCards`);
  `takeScreenShown.tsx` (`showTakeScreen(): stop`, as Playlists' `screenShown.ts`); `takeInspectorModel.ts` gains
  `valuesAt`, `globalValuesAt`, `recordedOn`, `effectsLine`, `stripSources`, `LiveBus`. Views: `TakeSidePanels.tsx`,
  `TakeTimelinePanel.tsx`, `TakeInspectorPanel.tsx`, `TakeMixerPanel.tsx`, `ReplayTransport.tsx` (`ReplayTransport`,
  `TakeScrub`; the Profiler imports it from there). `takePlaylists.ts` reads effects through `effectSpec`.
- **Sample panel.** `timelineGestures.ts` (`markerDrag`, `loopDrag`, `trimDrag`, `partAt`, `nudgeSeconds` over
  `snapSeconds`, `itemKey`); `timelineMenus.ts` (`markerMenu`, `loopMenu`, `reservedMenu`, `snippetMenuOf`,
  `colourMenu`, `renameMarker` over a `TimelineMenuContext`); `timelineReadout.ts` (`audioInfo`, `levelAt`,
  `playScopeText`); `laneInput.ts` (`drag`, `timeAt`, `edgePx`, `onItemKey`); `timelineLane.ts` (`LaneContext`, what the
  rows get). Views: `TimelineToolbar.tsx`, `TimelineMarkers.tsx`, `TimelineRanges.tsx` (loop and trim rows),
  `AudioTrack.tsx` (`shownAudio`), `AudioLaneOverlays.tsx`, `TimelineFooter.tsx` (zoom bar, readout, warnings),
  `RangeBar.tsx`, `InlineEdit.tsx`.

## Alternatives considered

- **Trim imports without new models** — the actions and copied rules would stay where nothing tests them.
- **One controller hook per screen** — keeps DOM and edit maths together; plain functions over a context are tested
  without rendering (`timelineModels.test.ts`), as 0517's sequence commands are.

## Consequences

**Positive** (lines / fan-out, `npm run deps -- metrics` and import counts):
- `dialogue/index.tsx` 579/46 → 19/5; `take/index.tsx` 659/40 → 35/9; `samples/TimelinePanel.tsx` 965/40 → 264/35 (it
  composes the toolbar, rows, audio track and footer). The biggest new parts: `eventActions.ts` 133/15,
  `TakeTimelinePanel.tsx` 187/19, `timelineMenus.ts` 180/6, `TimelineRanges.tsx` 157/8, `AudioTrack.tsx` 138/19.
- Menus, drags, keys, readout words, strip sourcing and the audition toggle have direct tests.

**Behaviour changed on purpose (bug fixes)**
- A plugin effect on the Take screen reads by its catalogue entry: the Mixer strip's FX line and "Drives …" use its
  label, a property card its parameter's label and default (`takePlaylists.test.ts`).
- Space on the Dialogue Lines tab plays the selected line again once the last audition played to its end; it stops only
  one that is sounding (`dialogueAudition.test.ts`).
- A batch import reports a lip-sync file it couldn't read apart from failed imports: "Imported 3 voice-over files; 1
  lip-sync file not read (…)" (`dialogueModels.test.ts`).
- Normalise language names the target's unit ("to −23 LUFS", `normalizeTargetText`), and says so when normalisation is off.
- The Sample panel's key nudge uses the snap grid's step rule (`snapSeconds`): beats nudge by a beat only where the grid
  snaps to beats, else 10 ms (`timelineModels.test.ts`).

**Negative / costs**
- More files per screen; each is named for its job. `TimelinePanel.tsx` still has the highest fan-out of the three, all
  of it its own folder's parts.

## Deprecates

The screens' local copies: `effectsLine`/`valuesAt`/`trackCards`/`useLaneWords` in `take/index.tsx`, `stepSeconds` and
the inline menus, drags and `RangeBar` in `TimelinePanel.tsx`, the Dialogue screen's inline actions. Removed.

## Open questions

- `offerFile.ts` keeps its own download fallback beside `studio/saveFileAs.ts` (which shows a save dialog in Chromium);
  folding them would change what the user sees, so it is left for a UX decision.

## References

- `npm run deps -- metrics` before and after (wave 12).
