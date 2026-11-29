# 0501. The time-window model is shared by the Studio and the mix timeline

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0488, 0487, 0171

## Context

ADR 0488 made one time-window view model (`timelineModel({ minSpan, follow })`) and one ruler step rule (`pickStep`),
both in `src/studio/components/`. The audio plugin's mix timeline (`plugins/audio/editor/mix/timelineModel.ts`,
`Viewport` with `followLive`) kept a third clamp and zoom, its own `timeToX`/`xToTime`, its own wheel rate
(`1.0015 ** -deltaY`, a 100 px notch zooms 1.16x against the Studio's `exp(0.002 · 100)` = 1.22x) and its own ruler
step search. No plugin imports `src/studio/` (the Studio is an app built on the editor, not a library for it), so the
plugin could not use 0488's module where it was. Comparing the two copies found drift:

- The Studio's zoom placed the start with the unclamped span, then clamped: zooming in past the narrowest span moved
  the time under the pointer to the view's left edge. The mix copy clamped the span first and kept it put.
- The Studio's clamp turned a NaN limit into a NaN view; the mix copy read a limit that isn't a positive number as 0.
- The Studio's zoom took an infinite factor as a zoom to the narrowest span; the mix copy ignored it.

The animation plugin's timeline code (`poseDatabase/timelineStripLogic.ts`, `timeline/`) shows a clip as a whole bar
and has no zoomable window, so it has nothing to fold in.

## Decision

We will keep the window model and the step rule in `src/engine/core/` beside `timeText.ts` (0487's precedent for pure
view math the editor, its plugins and the Studio all use). Neither is part of the public `myco` API.

```ts
// engine/core/timeWindow.ts
interface TimeSpan { start: number; end: number }
LEAD_FOLLOW, PAGE_FOLLOW; timelineModel({ minSpan, follow }): TimelineModel
// clamp, zoom, scroll, pinEnd (new), fromThumb, follow, wheel, minSpan
wheelZoomFactor(deltaY)          // exported: the one wheel rate
timeToPx, pxToTime, thumbOf, zoomPercentOf
// engine/core/rulerStep.ts
pickStep(steps, span, maxLabels), SAMPLE_STEPS
```

- The canonical rules: a limit that isn't a positive finite number is 0; zoom ignores a factor that isn't a positive
  finite number; zoom bounds the span before placing the start, so the time under the pointer stays put at the bounds.
- `studio/components/timelineView.ts` keeps only the Studio instance (`MIN_SPAN`, `clampTimeline` …); `TimeSpan` is
  re-exported by `timeRulerModel.ts` so its many importers are unchanged.
- The mix timeline builds `timelineModel({ minSpan: 0.005, follow: PAGE_FOLLOW })` and keeps `followLive` as its own
  state on top: `clampViewport`, `zoomViewport`, `panViewport` (clears it on a pan back) and `followLiveViewport` apply
  the shared rule, then `pinEnd` when `followLive` is set. Its canvas zooms at `wheelZoomFactor` and picks ruler steps
  with `pickStep`. It keeps its binding (a plain vertical wheel zooms; the Studio needs Ctrl/⌘), which is the canvas's
  own gesture choice (0171), and its step list.

## Alternatives considered

- **Let plugins import `src/studio/`** — would make the editor's plugins depend on an app built on top of them.
- **Put it in `src/editor/sdk/`** — the Studio would then import the plugin SDK for plain arithmetic; `engine/core`
  already holds `timeText` and `sortedSearch` for the same reason.

## Consequences

**Positive**
- Every zoomable time view clamps, zooms and wheel-zooms at one rate with one arithmetic.

**Negative / costs**
- Behaviour changes on purpose: the Studio's timelines (Sequence, Take, Profiler, Samples) keep the pointer's time put
  when a zoom hits the narrowest span, read a NaN limit as 0 and ignore an infinite zoom factor; the mix timeline's
  wheel zooms at the Studio's rate (1.22x per 100 px notch instead of 1.16x).

## Deprecates

Removed: mix `timeToX`/`xToTime` (now `timeToPx`/`pxToTime`), its `MIN_SPAN_S` clamp and zoom bodies, `ZOOM_PER_PX`,
its inline step search; `studio/components/rulerStep.ts` (moved) and the Studio's copy of `TimeSpan`.

## As built

- `src/engine/core/timeWindow.ts` (+ `timeWindow.test.ts`), `src/engine/core/rulerStep.ts`.
- Callers: `studio/components/{timelineView, waveformModel, timeRulerModel, TimeRuler, Waveform, TimelineZoomStrip,
  useTimelineView}`, `studio/screens/{samples/TimelinePanel, playlists/sequence/timelineLayout, profiler/runRulerModel}`,
  `plugins/audio/editor/mix/{timelineModel, drawTimeline}`.
- Tests: `timeWindow.test.ts` (zoom anchor at the bound, bad factors, bad limits, `pinEnd`, wheel rate), mix
  `drawTimeline.test.ts` (wheel rate), `timelineModel.test.ts`, `timelineView.test.ts`, `timeline.test.ts`.
