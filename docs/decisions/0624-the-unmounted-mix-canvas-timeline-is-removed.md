# 0624. The unmounted mix canvas timeline is removed; the occlusion overlay casts the pass's own ray

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends the as-built notes of 0501)
- **Related:** 0171, 0172, 0348, 0501, 0162

## Context

The audio plugin's editor half kept a canvas timeline for the profiler (`plugins/audio/editor/mix/drawTimeline.ts`,
`TimelineCanvas`, task Pf3a) and the model under it (`mix/timelineModel.ts`: viewport zoom, pan and follow-live, a
min/max pyramid, an indexed tick pass, `TrackList`). The Audio Studio's Profiler (ADR 0348) draws its own timeline
(`studio/screens/profiler/ProfilerTimeline.tsx`, SVG through `timelineGeometry.ts`), so nothing outside tests ever
constructed `TimelineCanvas`. Production read only three types from `drawTimeline.ts` (`LineSeries`, `TrackData`,
`TimelineColorKey`) and, from `timelineModel.ts`, `Viewport`, `Buckets`, `downsampleMinMax` and the `Track` row. About
800 lines of code and 1,100 lines of tests maintained a view no one could see, and ADR 0501 listed it as a user of the
shared time window.

Separately, the occlusion overlay (`OcclusionOverlay.ts`, ADR 0162 E4) said it draws "the ray the occlusion pass casts"
but cast its hit ray from the source to the listener at full length, while the pass (`runtime/core/occlusion.ts`)
casts from the listener toward the source and stops 0.1 m short. The cross marked the wall nearest the source rather
than the one the pass hit first, and a collider in the last 0.1 m at the source (or one the source sits in) showed a
hit the pass never sees.

## Decision

We delete the canvas timeline and what only it used:

- `mix/drawTimeline.ts` and its test are removed. The track data contract moves to `mix/tracks/types.ts`, beside
  `TrackModule`: `TimelineColorKey` (a literal union of the theme roles), `LineSeries`, `TrackData`. Importers
  (`tracks/*`, the Studio's `profilerData.ts`, `effectsCostModel.ts`) import them from there.
- `mix/timelineModel.ts` keeps `Viewport`, `Buckets`, `downsampleMinMax` and `Track`. `clampViewport`,
  `zoomViewport`, `panViewport`, `followLiveViewport`, `downsampleTicks`, the pyramid (`PYRAMID_BASE`, `PyramidWork`,
  `MinMaxPyramid`, `createMinMaxPyramid`, `extendMinMaxPyramid`, `downsampleMinMaxPyramid`, `downsampleTicksIndexed`)
  and `TrackList` are removed. The tick acceptance test in `cpuTrack.test.ts` now checks `counterTicks` directly (its
  ticks are the cursor's jump targets).

The occlusion overlay casts the pass's centre ray: `occlusionRays.ts` gains `occlusionRay(listener, source)` (origin at
the listener, unit direction toward the source, `maxDistance = d − OCCLUSION_RAY_SHORTEN`, null within 0.1 m) and
`OcclusionScene.hitOf(voiceId, origin, direction, maxDistance)` casts exactly that. `OCCLUSION_RAY_SHORTEN` moves from
`runtime/core/occlusion.ts` to the pure `runtime/core/occlusionMath.ts`, which both import (the overlay's pure half no
longer needs the pass module).

## Alternatives considered

- **Mount `TimelineCanvas` in the Studio** — the Studio's SVG timeline already does the job with the run screens'
  ruler and zoom strip; two timelines would mean two of every interaction rule.
- **Keep it for a future canvas** — git keeps it; a dead view rots against the theme, pointer-gesture and time-window
  rules it never exercises.

## Consequences

**Positive**
- `plugins/audio/editor/mix/` loses about 2,000 lines (code and tests); `timelineModel.ts` is 74 lines.
- The mix folder no longer depends on `engine/core/timeWindow`, `rulerStep` or `timeText` (4 file edges fewer).
- The overlay's cross is where the pass's first hit is (behaviour change, a bug fix).

**Negative / costs**
- A future canvas timeline starts from git history.

## Deprecates

`TimelineCanvas`, `readTimelineColors`, `cssVarReader`, `RULER_HEIGHT` and the removed `timelineModel` functions:
deleted. `OcclusionScene.hitOf(voiceId, from, to)` becomes `hitOf(voiceId, origin, direction, maxDistance)`.

## Open questions

None.

## References

As built: `src/plugins/audio/editor/mix/tracks/types.ts`, `mix/timelineModel.ts`, `occlusionRays.ts`,
`OcclusionOverlay.ts`, `runtime/core/occlusionMath.ts`. Tests `timelineModel.test.ts`, `cpuTrack.test.ts`,
`occlusionRays.test.ts` (the listener-to-source ray), `music/peaks.test.ts` (late mtime answer, below).

Also fixed in this wave, no design change: the waveform peaks service (`music/peaks.ts`) orders requests by when
they were made, so an older `get` whose mtime answers after a newer one has started shares the newer computation
instead of cancelling it and decoding the stale version.
