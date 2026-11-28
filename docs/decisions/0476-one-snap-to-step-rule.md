# 0476. One snap-to-step rule

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0423, 0428

## Context

Several modules rounded a value to a multiple of a step and then tried to clear the float noise, and each did it
differently:

- `editor/sceneTools.ts` `snapTo` rounded the result to 1e-6. Any step smaller than 1e-6 collapsed: `snapTo(1.23456789,
  1e-7)` gave 1.234568.
- `editor/ui/curves/curveEditorModel.ts` `snapTo` used `ceil(-log10(step))` decimals plus two, capped at six. The same
  decimals rule was copied inline into `ScrubNumber.tsx` for the displayed value. For 0.25 it gave one decimal, not two.
- The Svelte renderer's `stepUp`/`stepDown` (`plugins/ui/svelte/renderer.ts`) counted the digits after the `.` in
  `String(step)`. An exponent-form step such as 1e-7 has no `.`, so the result was rounded to whole numbers and became 0.
- The Studio's `playlistEdits.ts` `round` and `spatial/geometry.ts` `snap` didn't clear the noise at all. Volumes were
  written as `0.30000000000000004`.

## Decision

We will snap with one rule, in `src/engine/core/snap.ts`. It lives in the engine because runtime code (the UI renderer)
needs it as well as the editor and the Studio:

```ts
stepDecimals(step): number          // decimal places the step is written with: 0.25 → 2, 1e-7 → 7, 2.5e-8 → 9, 10 → 0
snapTo(value, step): number         // nearest multiple, rounded to stepDecimals(step); no -0;
                                    // step not a positive finite number, or value not finite → value unchanged
```

- The scene view's move snap, the curve editor (keys, playhead, axis ranges), the Studio playlist edits and the spatial
  box snap use `snapTo`.
- The curve editor's readouts, typed values and `ScrubNumber` show `stepDecimals(step)` places. Typed values keep their
  two extra places.
- `stepUp`/`stepDown` round to `max(stepDecimals(step), stepDecimals(min))`, HTML's rule.

## Alternatives considered

- **Keep `ceil(-log10(step))`.** Rejected: it undercounts steps like 0.25 or 0.05 and needs a slack term.
- **Round to a fixed number of significant figures.** Rejected: it ignores the step. A step of 1e-7 on a value of 1000
  would still collapse.

## Consequences

**Positive**
- Fixed: steps under 1e-6 snap correctly (`snap.test.ts`). `stepUp` on a `step="0.0000001"` field goes up by 1e-7
  instead of resetting to 0 (`uiViewElementSubset.test.ts`). Studio use settings are written without float noise
  (`playlistModels.test.ts`).

**Negative / costs**
- Behaviour change: curve lanes and scrub fields whose step has more places than `ceil(-log10)` gave now show more
  decimals. A 0.25 step shows two places instead of one. There is no longer a six-place cap.
- The pixel-perfect render snap (`render/pixelPerfect.ts` `snapToGrid`) is a per-frame translation snap with no noise to
  clear. It stays separate on purpose.
- The Studio's tempo-derived time snaps (`sequenceGrid.ts`, `sampleView.ts` `snapTime`) keep their own time tidying.
  Their steps are irrational fractions of a beat, so decimals don't apply.

## Deprecates

Removed: `snapTo` in `editor/sceneTools.ts` and in `curveEditorModel.ts`, `decimalsOf` (curveEditorModel), the inline
decimals in `ScrubNumber.tsx` and in the renderer's `stepBy`, and `round` in `playlistEdits.ts`.

## As built

- `src/engine/core/snap.ts` (+ `snap.test.ts`).
- Callers: `editor/viewportTools.ts`, `editor/ui/curves/{curveEditorModel.ts, ScrubNumber.tsx}`,
  `plugins/ui/svelte/renderer.ts`, `studio/screens/playlists/playlistEdits.ts`, `studio/screens/spatial/geometry.ts`.
