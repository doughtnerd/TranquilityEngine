# 0488. One time-window view model

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0349, 0487

## Context

Two modules held the rules of a zoomable time view. `timelineView.ts` (Sequence, Take, Profiler) had `clampTimeline`,
`zoomTimeline`, `followView` (move at 2 % from the right edge, `t` a tenth in) with a 50 ms narrowest span.
`waveformModel.ts` (Samples) had `clampView`, `zoomAt`, `scrollBy`, `followTime` (page when `t` leaves) with 5 ms. The
clamp and zoom were the same arithmetic. `timeToX`/`xToTime` copied `timeToPx`/`pxToTime` word for word. The wheel's
zoom factor `exp(-deltaY * 0.002)` was written in `timelineView.ts`, `Waveform.tsx`, and inline in `SequenceView.tsx`,
which copied `wheelTimeline`. `timeAxis.zoomTimeAxis` had no caller but a test. Four ruler step pickers chose "the
smallest round step that keeps labels apart": `timeRulerModel.rulerTicks`, `timelineLayout.rulerMarks`,
`runRulerModel.rulerMarks`, and profiler `timelineGeometry.rulerTicks` (no callers).

## Decision

One view model in `studio/components/timelineView.ts`, built per view from its options:

```ts
interface TimelineFollow { edge: number; lead: number }   // stay until `edge`·span before the end; jump so t is `lead`·span in
LEAD_FOLLOW = { edge: 0.02, lead: 0.1 }; PAGE_FOLLOW = { edge: 0, lead: 0 }
timelineModel({ minSpan, follow }): TimelineModel   // clamp, zoom, scroll, fromThumb, follow, wheel, minSpan
timeToPx, pxToTime, thumbOf, zoomPercentOf          // view-independent helpers
```

- The Sequence, Take and Profiler timelines use the model built with `{ minSpan: 0.05, follow: LEAD_FOLLOW }`, exported
  as `clampTimeline`, `zoomTimeline`, `scrollTimeline`, `viewFromThumb`, `followView`, `wheelTimeline`.
- The waveform uses `sampleTimeline` (`waveformModel.ts`): `{ minSpan: 0.005, follow: PAGE_FOLLOW }`. A plain vertical
  wheel still scrolls it (`wheel(...) ?? scroll(...)`).
- The wheel zoom factor lives only inside `wheel`. `SequenceView` calls `wheelTimeline`.
- Ruler steps: `studio/components/rulerStep.ts` `pickStep(steps, span, maxLabels)` and the shared 1-2-5 `SAMPLE_STEPS`.
  The step lists stay with each ruler because they differ on purpose: bars and beats, the Sequence ruler's 0.25 s, the
  run ruler's prototype steps (4 s, 20 s), and 15/30/60 s clock steps beside the 1-2-5 ones.

## Consequences

**Positive**
- Every zoomable timeline clamps, zooms and wheels with the same arithmetic. A new view picks a min span and a follow.

**Negative / costs**
- The waveform's zoom now ignores a factor ≤ 0 and an empty view, as the timeline's did. No caller passed one.
- The audio plugin's mix timeline (`plugins/audio/editor/mix/timelineModel.ts`, `Viewport` with `followLive`) keeps its
  own clamp and zoom: its view carries live-follow state and a zero-length duration rule. A later record could fold it in.

## Deprecates

Removed: `waveformModel.{clampView, zoomAt, scrollBy, followTime, timeToX, xToTime}` (now `sampleTimeline.*`,
`timeToPx`, `pxToTime`), `timeAxis.zoomTimeAxis`, profiler `timelineGeometry.rulerTicks`, the inline wheel in
`SequenceView.tsx`, and the two copies of the sample step list.

## As built

- `studio/components/timelineView.ts` (`timelineModel`), `studio/components/rulerStep.ts`.
- Callers: `waveformModel.ts`, `Waveform.tsx`, `TimeRuler.tsx`, `samples/{TimelinePanel.tsx, sampleActions.ts}`,
  `playlists/sequence/{SequenceView.tsx, timelineLayout.ts}`, `timeRulerModel.ts`, `profiler/runRulerModel.ts`.
- Tests: `timelineView.test.ts`, `timeline.test.ts`, `sequenceModels.test.ts`, `audioParts.test.ts`.
