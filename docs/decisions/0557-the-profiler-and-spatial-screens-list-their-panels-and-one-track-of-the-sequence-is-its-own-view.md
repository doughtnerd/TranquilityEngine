# 0557. The Profiler and Spatial screens list their panels, and one track of the Sequence is its own view

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0343, 0347, 0348, 0517, 0530, 0538

## Context

After wave 14 the Studio's highest fan-out files were `main.tsx` (36 imports, 156 lines), `screens/profiler/index.tsx`
(33, 332), `screens/spatial/index.tsx` (33, 347) and `screens/playlists/sequence/SequenceView.tsx` (36, 741). The two
screen indexes held every panel beside what the screen does while it shows (route, keys, player bar slots), the Scene
view's host and the Profiler's transport, not the 0517/0530 pattern. ADR 0538 left the Sequence view's drawing fan-out
open: one track's rows (header, clip lane, crossfades, ghost, automation lanes) and the guides drawn inline.

Copied knowledge and bugs found:

- **Loop activity, two rules.** The readout decided a parameter loop's activity by its condition; the Async voice cursor
  treated every parameter loop as active, so with the condition failing the readout said "✗ → leaves" while the cursor
  kept cycling the loop.
- **Point menu across owners.** Lane ids are unique per owner (a clip's `a1` and its track's `a1`). The point menu matched
  the selection by lane id only: right-clicking a track lane's point while the clip lane's points were selected shaped
  the track's points at the clip selection's indices and left the selection on the clip.
- **Spatial viewport.** The Scene view's first measure was recognised by the viewport still being 800 × 600 (the
  signal's default): a viewport of exactly that size reframed the scene, losing the user's pan and zoom, on its next resize.
- The last-listener rule was written four times (the edit, the Inspector's, the plan's and the Outline's Delete) with two
  texts; "the audio runtime isn't running" three times (Spatial ×2, Playlists' Plays now); the selected voice's decision
  twice (Voice, Why); the take list filtered by its suffix instead of `takeFiles`.

## Decision

We will keep these screens' state and actions in models and their panels as views; `index.tsx` lists the panels.

- **Profiler.** `profilerShown.tsx` (`showProfilerScreen(): stop`: the routed capture, cursor keys, player bar slots);
  `profilerReaders.ts` (`captureTake(store)`, `selectedDecision(store)`, `countsText(messages)`, `busChains()`,
  `whyRoute(screen, target)`). Views: `ProfilerCapturesPanel.tsx`, `ProfilerTimelinePanel.tsx`,
  `ProfilerDetailPanels.tsx` (At cursor, Voice, Why it played, Messages, Plugins), `ProfilerTransport.tsx`.
- **Spatial.** `spatialShown.tsx` (`showSpatialScreen(): stop`, the Scene view keys' actions); `spatialHost.ts`
  (`sceneHost()`); `spatialScreen.setViewportSize(size)` frames on the first measure only; `sceneEdits.isLastListener`
  and `whyNotDelete(scene, id)` for every Delete. Views: `SpatialListPanels.tsx` (Scenes, Outline),
  `SpatialScenePanel.tsx` (Scene, Voices), `SpatialInspectorPanels.tsx` (Inspector, Scene settings).
- **Sequence.** `TrackBlock.tsx` draws one track's rows from props and reports gestures through `TrackBlockActions`;
  `TimelineGuides.tsx` draws the guides. `loopActivity.ts` (`loopHolds(loop, {released, values})`, `bindingHolds`) is
  the one activity rule, read by the readout and by `timelineOverlays.clipVoice(track, clip, src, elapsed, state)`;
  `sequenceSelection.laneKeys(sel, owner, automation)` gives a lane's selected keys (owner compared), used by the point
  menu and the lanes.
- **Runtime.** `studioAudioHost.whyNotPlayable(state)` says why Play is blocked.
- **`main.tsx` stays**: it is the entry and composition root; it only wires (its live-session callbacks were built twice
  and are now one object).

## Alternatives considered

- **Leave the gestures in a hook too** — `SequenceView`'s remaining imports are its gestures and edits over one shared
  draft and selection; moving them would pass most of the view's state across a boundary for no fewer collaborators.

## Consequences

**Positive**
- Fan-out / lines: `profiler/index.tsx` 33/332 → 4/24 (panels 7–12 imports each), `spatial/index.tsx` 33/347 → 7/30
  (panels 12–16), `SequenceView.tsx` 36/741 → 32/656 (`TrackBlock` 14, `TimelineGuides` 3), `main.tsx` 36/156 unchanged.

**Behaviour changed on purpose**
- An Async clip's voice cursor cycles a parameter loop only while its condition holds (an unbound one never), as the
  readout and the lint say. Test in `sequenceOverlays.test.ts`.
- A point's menu on a lane matches the selection by owner and lane: it shapes only the clicked point and selects it
  when the selected points are another owner's lane of the same id. Test in `sequenceCommands.test.ts`.
- The Scene view reframes only on its first measure, whatever the size. Test in `spatialViewport.test.ts`.
- Every Delete of the last listener says "A scene needs a listener" (the plan's and the Outline's said "at least one").

**Negative / costs**
- More files per screen; each is small and says which job it holds.

## Deprecates

Nothing.

## Open questions

- `SequenceView.tsx`'s gestures (the Playlists tree's pointer drop, HTML drops, header reorder) could become a gesture
  module if they grow.

## References

- `npm run deps -- metrics` before and after (wave 15).
