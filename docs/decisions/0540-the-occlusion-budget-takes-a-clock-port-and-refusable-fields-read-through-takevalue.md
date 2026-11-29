# 0540. The occlusion budget takes a clock port, and refusable text and number fields read through `takeValue`

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0162, 0534, 0536

## Context

Three follow-ups from wave 13:

1. The occlusion pass's ray budget (R12: `budgetMs / rayCost`, the cost an EMA timed around the casts, and a pass over
   2× the budget halving the next count) read `performance.now()` inside the engine's `OcclusionEnvironment`. A test on
   a real physics World (`liveTuningOcclusion.test.ts` "budgetMs: the ray count follows each frame") could only use
   that environment, so under machine load one slow pass halved the count and the test failed (71 > 71). Only fake
   environments (`occlusion.test.ts`, the bench) could set the clock, and they replace the ray query too.
2. ADR 0534 left text and number fields whose edits can be refused reading `e.currentTarget.value` directly: a refused
   edit re-renders nothing, so the field kept the refused text (a malformed node id, an out-of-range rate, a bad tag).
3. ADR 0536 made `defaultEntryUse()` the one statement of a playlist entry's default use; the sequence runtime and two
   Studio files still spelled it out.

## Decision

1. The pass's time source is a port, `OcclusionClock` (`plugins/audio/runtime/core/occlusion.ts`):
   ```ts
   interface OcclusionClock { now(): number; readonly resolutionMs: number }
   performanceOcclusionClock(): OcclusionClock                       // performance.now(), resolution sampled once
   engineOcclusionEnvironment(clock?: OcclusionClock): OcclusionEnvironment  // D0's rays, services, occluders; timed by clock
   ```
   `new OcclusionPass(capacity)` still defaults to `engineOcclusionEnvironment()` (the shared performance-clock one), so
   the runtime is unchanged; a host with its own frame clock, or a test, passes `engineOcclusionEnvironment(clock)`.
   `OcclusionEnvironment.now/clockResolutionMs` stay (fake environments implement them).
2. `controlledInput.ts` gains `takeNumber(e, shown: number | string): number` (NaN for empty or not a number; the field
   goes back to `String(shown)`), exported through `myco/editor` beside `takeChecked`/`takeValue`. Every refusable
   plain `<input>` text or number field and remaining select in the animation graph editor (parameters' defaults,
   layers' weight and weight parameter, conditions, transitions, node cards' params, id and name, blend space samples,
   state root and exit flag), the pose database (rate, range times, tags, feature and trajectory weights, custom
   dimensions), the Animation window's row editor, the timeline item editor and binding picker, the SDK's
   `ParameterCard` number fields, and two Studio renames (loudness targets, spatial materials) read through them.
   Fields built on `useDraftText` (`TextField`, `NumberField`, the trajectory times) already reset on a refusal.
3. `sequence.ts`, `playlistFiles.ts` and `sequenceFixture.ts` spread `defaultEntryUse()`; `typeConversion.ts` drops a
   redundant `atZeroWeight: "stop"` after the spread.

## Alternatives considered

- **A clock argument on `OcclusionPass`'s constructor** — a third parameter beside `env` duplicates what the environment
  already carries (`now`, `clockResolutionMs`); the clock belongs to the engine environment that owns the other
  engine reads.
- **Parse numbers at each call site with `takeValue`** — the empty-is-NaN rule would be copied into ~20 handlers.

## Consequences

**Positive**
- The live-tuning budget tests are deterministic (a frozen clock: no overrun, the 3.5 µs prior), and the overrun rule is
  now tested on a real World (a clock that advances 1 ms a read).
- Refused text and number edits on the listed fields show the document's value again. Story plays in NodeCard
  (out-of-range start, a malformed id) and PoseDatabaseEditor (a range ending before it starts, rate 0, a bad tag) fail
  without the fix.
- One statement of an entry's default use.

**Negative / costs**
- `myco/editor` grows by `takeNumber`.

Behaviour change on purpose: the fields above snap back to the document's value after a refused edit; NodeCard's number
fields now clear the parameter for any non-number text (a number input only ever reports empty for it, so no change in
practice).

## Deprecates

The local `value(e)` readers in `RowEditor.tsx` and `ItemEditor.tsx`, and the Studio's hand-written "restore on refusal"
in the two rename fields.

## Open questions

None.

## As built

- The other occlusion tests on a real World (`engine/tests/occlusionPass.test.ts`, `soundLabSpatialSample.test.ts`)
  assert results with one voice, where the ray count never binds; they keep the default clock.
- `ParameterCard`'s number fields have no refusal in the stories' lists (the range edit clamps); `takeNumber`'s unit
  test covers the read.
