# 0481. One dB text rule

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0157, 0344, 0347, 0349, 0456

## Context

Every Audio Studio screen and the editor's audio panels write decibel figures, and each had its own formatter:
`faderModel.ts` `formatDb` (bare, floored at −60), `gainLanesModel.ts` `dbText` plus an inline copy in `parentsText`,
`entryRowModel.ts` `dbText` (trailing zeros dropped), `occlusionCurvesModel.ts` `dbText`, `settingsEdits.ts`
`materialText`, `loudnessTargetsModel.ts` `lufs`, `plugins/audio/editor/dbScale.ts` `formatDb` (ASCII "-6.0 dB",
"-inf dB") and its unused `formatGainDb`, `mixEdits.ts` ghost titles (ASCII), `boardModel.ts` `automatedSend` (ASCII),
`meterModel.ts` `meterText`, and the Samples and spatial screens' `toFixed(1).replace("-", "−")` one-liners.

They disagreed, and some were wrong:

- `occlusionCurvesModel` and `materialText` wrote −0.04 dB as "−0 dB" (`toFixed(0)` gives "-0"); the `toFixed(1)`
  one-liners wrote "−0.0".
- `entryRowModel` and `occlusionCurvesModel` wrote silence as "−Infinity dB"; others wrote "−∞", "−∞ dB" or "-inf dB".
- The minus sign was ASCII in the profiler, the capture tracks and the fader ghost titles, a real minus elsewhere.
- `gainLanesModel` wrote −200 dB as "−200.0 dB" where the fader wrote anything at or under −60 as "−∞".

## Decision

We will write every dB figure with `formatDb(db, options)` from `src/engine/audio/dbText.ts` (pure, internal, not a
`myco` export; the engine is the one place the editor, the Studio and the plugins can all import).

```ts
interface DbTextOptions { decimals?: number /* 1 */; trim?: boolean /* false */; unit?: string /* "dB" */; floor?: number /* SILENCE_DB */ }
function formatDb(db: number, options?: DbTextOptions): string;
const NO_FLOOR: DbTextOptions; // { floor: -Infinity }
```

- Signed with a real minus: "+3.0 dB", "−6.5 dB". The magnitude is rounded (halves away from zero on both sides); a
  figure that rounds to zero is unsigned ("0.0 dB", "0 dB"), never "−0".
- Silence is "−∞" followed by the unit like any figure ("−∞ dB"; "−∞" with `unit: ""`): −Infinity, NaN, and anything at
  or below `floor`. +Infinity is "+∞".
- `trim` drops trailing zeros ("−4 dB", "+2.5 dB"), the playlist and occlusion screens' style.
- **The floor rule.** The default floor is ADR 0456's `SILENCE_DB` (−60): one authored level (a fader, a send, a VCA,
  an entry's or a voice's gain, an occlusion curve value) plays silent there, so it reads "−∞". A figure that is not one
  authored level passes `NO_FLOOR`, so only true silence reads "−∞": a gain breakdown's lanes, parents and totals (sums
  of levels: −40 under −30 is heard at −70), a meter peak, a LUFS reading, a profiler gain product, a material's per-hit
  transmission (heard down to −80, ADR 0456 D5). The voice log's own −120 sentinel passes `floor: -120`.

## Alternatives considered

- **Keep the bare fader figure as the default** ("−6.0", callers add " dB") — every other caller wanted the unit; the
  bare figure is now `unit: ""` (the dB text field, the gain chain, profiler table cells).
- **Floor everything at −60** — would print an audible −70 dB total or a −70 dB material as "−∞", which is false.

## Consequences

**Positive**
- One rule for sign, minus glyph, zero, silence and rounding across the Mixer, Playlists, Spatial, Samples, Take,
  Profiler, capture tracks and loudness targets.

**Negative / costs (behaviour changed on purpose)**
- −0.04 dB reads "0 dB"/"0.0 dB", not "−0 dB"/"−0.0 dB"; −Infinity reads "−∞ dB", not "−Infinity dB".
- The profiler, capture-track tooltips and fader ghost titles use a real minus and "−∞ dB" instead of "-inf dB", and
  positive figures gain a "+".
- Gain-lane silence reads "−∞ dB" (and "−∞ dB (monitor)"), not a bare "−∞".
- The Buses panel's short-term LUFS under −60 shows its figure, not "−∞ LUFS".
- An entry gain, a switch voice gain or an occlusion curve value at or under −60 reads "−∞ dB" (it is silent there).
- `meterText` and the fader readouts round halves away from zero ("−18.3"), as `toFixed` did.

## Deprecates

Removed: `faderModel.ts` `formatDb`, `gainLanesModel.ts` `dbText`, `entryRowModel.ts` exported `dbText` (now a private
one-line alias), `dbScale.ts` `formatDb` and `formatGainDb`, and the inline formatters listed in Context.

## As built

`src/engine/audio/dbText.ts` with `dbText.test.ts`; about 40 call sites across `src/studio/` and
`src/plugins/audio/editor/`. Left alone: `curveEditorModel.ts` `formatValue` (one formatter for every lane unit, with its
own floor test on the lane's minimum), and `boardModel.ts`'s loudness tiles (LU and LRA are not dB levels).
