# 0598. Generator durations have one model; late last-boundary stingers and interrupting says keep their rules

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0343, 0355, 0360, 0166

## Context

A wave 22 review of the audio plugin's playlist runtime (node resolution, quantised lanes, beat callbacks, stingers,
local parameters), generators and dialogue found two bugs and one piece of copied knowledge:

- **Stinger on the last boundary.** `InstanceStingers.trigger` looked for the boundary after the earliest stampable
  start first. When the boundary the trigger meant was too close to reach and no boundary followed it (the last beat or
  bar of a sequence or clip), it took the no-clock fallback: the stinger played at once with the "has no boundary to
  wait for" warning, whatever its `ifLate` said (`skip` played, `nextGrid` played).
- **An interrupting say let the queue in first.** `LineHandle.interrupt` ends the cut line synchronously, and its
  `onEnd` frees its channel and pumps every queue. So a say that interrupted a channel with a queue started the queued
  line and then spoke itself on the same channel (two lines on one channel); under `maxVoices` another channel's queue
  took the freed voice and the interrupter spoke over the cap.
- **Generator end in two places.** The runtime (`generatorVoice.ts`) and the offline render (`generatorRender.ts`) each
  copied the sfxr envelope's tick formula, sfxr's 44.1 kHz rate and the "endless" rule.

## Decision

- **Stingers:** the boundary the trigger meant (the first at or after now) is found first; when it can't be reached,
  `ifLate` decides, and `nextGrid` has no point to move to when nothing follows (dropped). The no-clock fallback applies
  only when there is no boundary at all.
- **Dialogue:** while an interrupting say cuts its blocker and starts, queue pumping is held (`DialogueSystem.holdPump`);
  the queues are pumped once it speaks, so the freed place is the interrupter's.
- **Generators:** `engine/audio/generators/duration.ts` owns how long a generator sounds, from wire-order values:
  `generatorValuesEndless(kind, values)`, `generatorSeconds(kind, values, tail?)` (a `ReleaseTail` pads an oscillator's
  or synth's release; the render passes `{ releaseScale: 2, margin: 0.01 }`) and `SFXR_RATE`. The runtime and the render
  import it; their copies are deleted.

## Consequences

**Positive**
- A late last-beat stinger follows its `ifLate`; one line per channel and the `maxVoices` cap hold through interrupts.
- One model of the core's generator ends for runtime and bake.

**Negative / costs**
- The Studio's preview (`studio/screens/playlists/generator/previewRender.ts`) and `generatorModel.ts` still carry their
  own sfxr tick maths (outside this wave's area); they can move onto `duration.ts` later.

## Deprecates

`generatorSeconds` in `plugins/audio/runtime/playlists/generatorVoice.ts` and `finiteSeconds` in
`engine/audio/generators/generatorRender.ts` (removed; `duration.ts` replaces both).

## As built

Tests: `musical.test.ts` "ifLate decides the last boundary too close to reach…"; `dialogue.test.ts` "an interruption
doesn't start the channel's queue…" and "an interruption under maxVoices…". All three failed before the fixes.
