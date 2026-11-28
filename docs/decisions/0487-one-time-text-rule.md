# 0487. One time-text rule

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0349, 0476

## Context

The Studio and the audio editor plugin wrote seconds as clocks, timecodes, ruler labels and lengths in a dozen places,
each with its own arithmetic: `formatClock` (`replayControlsModel.ts`), `formatTimecode` (`scrubModel.ts`), the timecode
branch of `timeRulerModel.formatTime`, `timeAxis.formatTime`, profiler `clockText`, `secondsLabel`, `shortSeconds`,
`shortLength`, `durationText`, `formatTakeLength`, the loudness panel's `clock`, `takeClock`, and `drawTimeline`'s ruler
labels. Most split minutes from seconds first and rounded the seconds afterwards, so the carry never reached the
minute: `clockText(59.97)` gave "0:60.0", `shortLength(119.6)` "1:60", `shortLength(59.97)` "60 s",
`shortSeconds(61.96)` "1:01.10", `timeAxis.formatTime(119.9996)` "1:60.000", `durationText(59.96)` "60.0 s". Only
`formatClock` and `formatTimecode` (identical shapes) carried correctly. Negatives were clamped to 0 in some, signed with
"-" in others and "−" in others. `parseTimecode` and `parseTime` each read `m:ss.fff` with their own regex.

## Decision

We will write time text with one module, `src/engine/core/timeText.ts`, which both the editor and the Studio can import:

```ts
clock(t, { decimals?, padMinutes?, hours?, trim?, round?: "nearest" | "down" }): string  // "m:ss", "mm:ss.mmm", "h:mm:ss"
secondsText(t, { decimals?, trim?, clock?: ClockOptions }): string  // "4.200 s" under a minute, else clock(t, clock)
timecode(t): string        // spec §3.14: clock(t, { decimals: 3, padMinutes: true })
parseClock(text): number | null  // "m:ss" or "m:ss.fff"
```

- The value is rounded once, up front, to the precision shown, and the hours, minutes, seconds and fraction are cut from
  that whole number. `secondsText` decides "under a minute" after rounding.
- Negatives: a "−" (U+2212) when what is shown isn't zero. A value that isn't a number reads as 0.
- Each display keeps its shape as options at its call site. `round: "down"` keeps the two progress counters
  (loudness "measuring… 0:41 of 1:05", the From take dialog) truncating, as they did.

## Consequences

**Positive**
- Fixed: every rounding bug above (tests in `timeText.test.ts`, `profilerStore.test.ts`, `samples.test.ts`,
  `runFiles.test.ts`, `audioParts.test.ts`).
- A new time display picks options instead of writing arithmetic.

**Negative / costs**
- Behaviour change: displays that clamped negatives to 0 (`formatClock`, `formatTimecode`, `clockText`) now show
  "−0:03.0"; the Samples ruler's `formatTime` writes "−" instead of "-". A scrubbed timecode field still never goes
  below 0 (the clamp moved into `textScrubValue`, a field limit, not a text rule).
- Invalid durations keep their own empty text ("" in the trees, "—" for a take length); that's a display choice, not
  time text.
- Out of scope: `drawTimeline`'s "5s" (no space) and millisecond labels keep their shape; only its minute carry goes
  through `clock`.

## Deprecates

Removed: `replayControlsModel.ts` (`formatClock`, now `timecode`), `scrubModel.formatTimecode`, and the inline
arithmetic in the other functions listed above, which are now one-line presets over `clock` or `secondsText`.

## As built

- `src/engine/core/timeText.ts` (+ `timeText.test.ts`). Not part of the public `myco` API.
- Callers: `studio/components/{ReplayControls, PlayerBar}.tsx`, `statusBarModel.ts`, `scrubModel.ts` (`parseTimecode`
  checks the strict two-digit shape, then `parseClock`), `timeRulerModel.ts` (`formatTime`, `parseTime`), `timeAxis.ts`,
  `studio/shell/GameSessionSlot.tsx`, `studio/screens/take/index.tsx`, `profiler/{timelineGeometry, runRulerModel,
  captureTree}.ts`, `samples/{sampleView, sampleLibrary}.ts`, `start/recentTakes.ts`, `mixer/loudnessTargetsModel.ts`,
  `spatial/newScene.ts`, `plugins/audio/editor/mix/drawTimeline.ts`.
