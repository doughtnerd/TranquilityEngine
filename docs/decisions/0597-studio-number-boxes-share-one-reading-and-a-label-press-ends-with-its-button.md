# 0597. Studio number boxes share one reading of text, and a label press ends with its button

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0341, 0349, 0584

## Context

Wave 22 reviewed `src/studio/runtime/` (the audio host, the build session, stats) and `src/studio/components/` (the
shared Studio kit). It found copied knowledge and a handful of bugs:

- **Three readings of typed numbers.** `numberFieldModel.parseNumber` (the `NumberField` box) and
  `parameterRowModel.parseParam` (the `SliderField` box) each had their own regex, and neither was the editor's rule
  (`editor/widgets/numberText.ts`, ADR 0584). The slider box refused a decimal comma (`1,5`) and an en-dash minus that
  the number box took; both refused `5.`, so the box silently reverted.
- **The label-scrub dead zone lived twice** (`installLabelScrub` and `useLabelScrub`), and `useLabelScrub` never ended
  a press whose button came up away from the label before the scrub began (the label hadn't captured the pointer yet, so
  it never saw the release): hovering the label later, with no button held, scrubbed the value.
- **The playhead overran a counted run whose `to` lies in its last pass** (the Loop seam audition: two passes, stopping
  `W` into the second). The host stops the audio at `to`; `playheadAt` ran on to the loop's end and `runSeconds` counted
  that too.
- **`playClipSpan` let an empty run through** when its loop was shorter than a millisecond: the check accepted the loop,
  `playSpan` then dropped it and played a run of zero length (a click and a playback that ends at once).
- **The device menu's offset box showed what was typed**, not the offset: typing 450 over a stored 300 clamps to 300,
  which doesn't change, so no redraw corrected the box; emptying it left it blank while the offset stayed.
- **`isCalibrated` used `in`**, so a device id naming an `Object` member read as calibrated.

## Decision

- **One reading of Studio number text:** `numberFieldModel.readNumberText(text): number | null` is
  `parseNumberText` (ADR 0584: arithmetic, `pi`, a typographic minus, a decimal comma when there's no point, leading
  zeros as decimal) followed by an optional `k` for thousands and a unit (letters, `%`, `×`, `:`, `/`, `°`). The
  longest start of the text that reads as a number wins (`1/2` is 0.5, `4:1` is 4, `2.4 kHz` is 2400). `parseNumber`
  clamps and rounds it to a range; `parseParam` snaps it to a parameter's step. Their regexes are gone.
- **One press rule for label scrubs:** `scrubModel.movePress(press, pointer)` says what a pointer move does to a press —
  `ignore` (another pointer, or inside the 3 px dead zone), `release` (no button held before the scrub began: the press
  is over), `begin` (the scrub starts, dx 0) or `move` (dx since it began). `installLabelScrub` and `useLabelScrub` both
  use it; `useLabelScrub` also drops a stale press when a new one starts.
- **A counted run ends at `to`:** `playheadAt` is done once the clock passes
  `(loop.end − from) + (count − 1)·len + (to − loop.end)`, which is when the host's last pass stops, wherever `to` lies;
  `runSeconds` is that, never negative.
- **The span's loop is judged once:** a private `spanLoop(span)` in the audio host decides the loop a span cycles (count
  ≠ 1, at least 1 ms long, reached from `from`); both `playClipSpan`'s check and `playSpan` use it.
- **The offset box shows what holds** after a change (the clamped offset, or the kept one when emptied), and device ids
  are looked up as own properties.

## Alternatives considered

- **Calling `parseNumberText` alone** — it doesn't read units or `k`, which Studio boxes have always taken (`12 ms`,
  `2.4k`).
- **Capturing the pointer on press** to see every release — a captured press retargets the click and the label's
  `for` focus; checking `buttons` on the next move is enough and keeps clicks as they were.

## Consequences

**Positive**
- Every Studio number box and the editor read typed numbers alike; `5.`, `1,5` and `pi/2` work in both Studio boxes.
- A label press can no longer turn into a scrub with no button held.
- The seam audition's playhead stops where the sound does.

**Negative / costs**
- Deliberate changes: Studio boxes now accept arithmetic (`2*3`), and the slider box accepts any unit text after the
  number (`5 apples` reads as 5) where it accepted a fixed list. `1,000` reads as 1 (a decimal comma), as in the editor.
- Synthetic pointer moves that drive a label scrub (stories) must say a button is held (`buttons: 1`).

## Deprecates

The regexes in `parseNumber` and `parseParam` (removed); the two copies of the dead-zone rule in `labelScrub.ts`.

## Open questions

- `AudioDeviceMenu`'s offset boxes are plain `<input type="number">` because an uncalibrated device shows an empty box;
  `NumberField` has no empty state yet.

## References

Tests: `components/fields.test.ts` ("reads number text by the editor's rule…", "starts a scrub past the dead zone…"),
`components/timeline.test.ts` ("stops a counted run at a `to` inside its last pass…"),
`runtime/studioAudioHost.test.ts` (seam test: a loop too short to cycle), `components/components.test.ts` (device ids),
stories `NumberField.stories.tsx` (LabelScrub) and `AudioDeviceMenu.stories.tsx` (NotCalibrated).
