# 0654. A test scene keeps an empty set of its own occlusion curves, and Profiler plots stay small on long captures

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0347, 0348, 0362 (item 6), 0481, 0587

## Context

Wave 34 took a second look at the Studio's Spatial, Profiler and Take screens.

- **A scene's own occlusion curves couldn't say "none".** A spatial test scene may keep its own curves instead of the
  project's (`settings.occlusion.curves`, ADR 0362 item 6). Flattening both lanes in the Curves window wrote nothing,
  so the scene lost its own set and silently went back to the project's curves; the format had no way to store an
  empty set (wave 24 D left this as a design limit).
- **Long captures drew huge paths.** A step line (the voice cap, a bus's gain, a game parameter) drew two path commands
  per change. A parameter set every frame for ten minutes is 200,000 changes: a multi-megabyte SVG path, rebuilt on
  every cursor move, since each track recomputed its paths on every render.
- **A capture that opened but couldn't be read stayed open.** When reading its data failed, the store said "failed"
  but kept the source: never closed, and the cursor keys still moved over it.
- **Copied knowledge.** Three cutoff readouts (Spatial settings, the Voices table, the Take inspector) each formatted
  hertz, all reading 999.6 Hz as "1000 Hz"; the Spatial edits walked a route's arc length with their own copy of the
  engine's `routePose`; the Inspector formatted a distance inline beside `liveDistanceText`.

## Decision

- **An explicit empty set.** In a scene file, `"settings": { "occlusion": { "curves": {} } }` means the scene keeps
  curves of its own that say nothing: it hears the materials alone, not the project's curves. An object whose curves
  were all unusable still reads as absent (with problems), as before. In memory it is `curves: {}`.
- **Versioned only when needed (ADR 0587).** A version-1 reader reads `{}` as "no curves of its own" and would drop it
  on save, so a scene holding the empty set is written as `myco.audioscene@2`; older builds refuse it as newer. Every
  other scene is still written as `@1`. The reader accepts both (`AUDIO_SCENE_FORMAT`, `AUDIO_SCENE_FORMAT_2`;
  `formatHeader` lists `@2` as lenient).
- **The Curves window.** `occlusionFromResult` answers an empty set (`{}`) when neither lane says anything, never null.
  `setSceneOcclusionCurves(s, {})` keeps it; `setProjectOcclusionCurves(p, {})` stores no curves (absent means the
  materials for the project). `hasOcclusionCurves(c)` says whether a set says anything; the Settings panel's Curves
  chip and Fully blocked read it.
- **Bounded step paths.** `stepPath(line, duration, min, max, buckets = LINE_BUCKETS)` stays exact up to two changes
  per bucket; past that each bucket with changes is one upright stroke through the values it held, ending on its last.
  The Profiler's tracks build their paths in `useMemo` on the data, so a cursor move redraws nothing.
- `ProfilerStore.openPath` drops (closes) a source whose first read fails.
- **One frequency readout:** `formatHz` in `engine/audio/hzText.ts` (beside `dbText.ts`): "800 Hz", "1.2 kHz",
  "16 kHz", the unit chosen from the rounded figure. `lowpassText` (Spatial), the Voices table and the Take
  inspector's `unitText` use it. Spatial's `positionOf` uses `routePose`; the Inspector uses `liveDistanceText`.

## Alternatives considered

- **Always write `@2`** — simpler, but every scene saved would stop opening in older builds for a field almost none use.
- **No version change** — an older build would read the empty set as "use the project's" and drop it on save, the
  silent loss ADR 0587 forbids.
- **A flag (`"own": true`) beside absent curves** — two fields for one fact, and an old reader drops the flag too.
- **Redraw lines per zoomed view** — finer detail when zoomed far in, but every track would move from "drawn once and
  stretched" to drawn per view; left for later (see Open questions).

## Consequences

**Positive**
- A scene can be set to hear the materials alone, and that survives save and reopen.
- A ten-minute capture's tracks cost what a ten-second one's do to draw, and nothing is redrawn as the cursor moves.

**Negative / costs**
- Behaviour changed on purpose: a scene with an empty set of its own curves is written as `myco.audioscene@2`, which
  older builds refuse; flattening both lanes of a scene's own curves now keeps them (empty) instead of going back to
  the project's; cutoffs from 10 kHz read whole in Spatial ("12 kHz", was "12.0 kHz"), and a figure that rounds to
  1 kHz reads "1.0 kHz" everywhere; a busy step line shows each bucket's range rather than every change.

## Deprecates

Nothing.

## Open questions

- Profiler lines are reduced over the whole capture and stretched with the zoom, so zoomed far into a long capture a
  line shows one bucket's range across the view; drawing each zoomed view at its own resolution is left for later.

## References

- As built: `src/engine/audio/spatial/{testScene,testSceneTypes}.ts`, `src/engine/core/formatHeader.ts`,
  `src/engine/audio/hzText.ts`, `src/studio/screens/spatial/{occlusionCurvesModel,SettingsPanel,sceneEdits,voicesTable,
  settingsEdits,InspectorPanel}`, `src/studio/screens/profiler/{timelineGeometry.ts,ProfilerTimeline.tsx,profilerStore.ts}`,
  `src/studio/screens/take/takePlaylists.ts`.
- Tests: `testScene.test.ts` (empty set round trip as `@2`), `spatialOcclusionCurves.test.ts` (flattened own curves stay
  empty through save and reopen), `profilerStore.test.ts` (bounded step path; an unreadable capture closes its source),
  `hzText.test.ts`. Each new case fails without its fix.
