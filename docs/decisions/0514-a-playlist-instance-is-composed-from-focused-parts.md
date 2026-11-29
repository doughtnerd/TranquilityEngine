# 0514. A playlist instance is composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0343, 0345, 0347, 0350, 0354, 0360, 0362, 0508

## Context

`plugins/audio/runtime/playlists/instance.ts` (one playing playlist, ADR 0343) had grown to 1,429 lines importing 42
files, the sixth-highest fan-out in `src/` (`npm run deps -- metrics`). One class held its local parameters, its pause
clock (ADR 0362 §1), marker and beat dispatch, stingers, spatial plans and distance curves (0347), loop programs (0342),
the line-entry resolve (0354), voice starts for samples and generators (0360), voice levels and dynamics, and the
submix (0345). Two rules were also written twice: turning a game's parameter value into its slot number (`toNumber`, in
`instance.ts` and `host.ts`), and which parameters an instance of a playlist owns (the runtime's `localDefsOf` and the
lint's second-input check); `listenerPosition` was copied in `playlistSystem.ts`.

## Decision

We will keep `PlaylistInstance` as the one `NodeHost` and handle the rest of the runtime uses (its exported names and
members are unchanged), and compose it from focused parts, each handed what it needs (a small host interface or
callbacks) instead of reaching into the instance:

| Module | Interface | Needs |
|---|---|---|
| `localParameters.ts` | `LocalParameters` (`set`, `send`, `sendAll`, `get`, `all`, `allShared`, `param`, `paramRef`, `has`), `ZONE_DEPTH_PARAMETER` | the body, path, group, `GlobalParameters` (the host) |
| `parameterValue.ts` | `parameterNumber(def, value, where, scope)` | — (also used by `host.ts`) |
| `engine/audio/playlist/instanceParameters.ts` | `instanceParameters(root)` (the parameters an instance owns, slot order) | — (also used by the lint) |
| `pauseClock.ts` | `PauseClock` (`localTime`, `heard`, `pause`, `continueTime`, `resume` → `Resumed`, `drop`, held timers, parameters and born-held voices) | — |
| `instanceEvents.ts` | `InstanceEvents` (`onMarker`, `noteMarker`, `emitMarker`, `trackMarkers`, `musicCallbacks`, `attachSource`, `update`, `clear`) | `EventsHost`: path, clock, heard, musical source |
| `instanceStingers.ts` | `InstanceStingers` (`trigger`, `queued`, `counts`, `sounding`, `update`, `release`, `stop`), `StingerOutcome` | `StingerHost`: asset, clock, `play(entry, at, where)`, `noteStinger` |
| `instanceSpatial.ts` | `InstanceSpatial` (`planFor`, `curvesFor`, `dress`, `adopt`, `curveVoice`, `setZone`, `update`, position), `listenerPosition(world)` | the play's spatial options, a listener getter |
| `voiceLevels.ts` | `VoiceLevels` (`dress`, `bindStarted`, `adopt`, `apply`, `setPitch`, `resend`, `resume`), `clampPitch` | `LevelsHost`: world, group, options, spatial, quantised lanes, pause clock, sink |
| `voiceStarts.ts` | `playSampleVoice`, `playGeneratorVoice`, `setGeneratorVoiceParams` | `StartHost`: levels, loop parameters, schedule, refuse, sink |
| `sampleLoops.ts` | `loopFor`, `heldLoop`, `startLoop`, `resendLoop`, `endLoop`, `setLoopActive`, `offsetInto` | the sink and the voice |
| `lineEntry.ts` | `resolveLineEntry(entry, host)` → sample and `HeardLine`, or a refusal | `LineHost`: path, `line` option, parameters, random, clock |
| `instanceSubmix.ts` | `openInstanceSubmix`, `openLevelSubmix`, `resolveBus` | group, asset, bus |

No new public `myco` API; none of these is a contract other domains import.

## Alternatives considered

- **Split the class into subclasses or mixins** — the parts would still share every field, so nothing would need fewer
  collaborators.
- **Leave the voice code in the instance** — it is most of the fan-out (clip resolver, media, generators, localisation),
  and the level and loop rules are what the hot-reload and pause paths change.

## Consequences

**Positive**
- `instance.ts` goes from 1,429 lines / 42 imported files to 580 / 32; no part exceeds 260 lines, and each imports what
  its job needs (the most, `voiceStarts.ts`, 14).
- One parameter-value rule (global and local), one rule for an instance's parameters (runtime and lint), one
  `listenerPosition`.

**Negative / costs**
- More files to read for a cross-cutting change (the module header in `instance.ts` lists them).

**Behaviour changed on purpose**
- **Bug fixed — the play's pitch past the clamp.** `setPitch` (the `AudioSource.pitch` of a playing playlist) scaled each
  voice's already-clamped static pitch by the ratio of new to old, so raising it past the 16× limit and lowering it
  again lost pitch for good (a +24 st sample at pitch 8 then 1 played at 2×, not 4×). Each voice now keeps its tree's
  pitch and is re-derived from it (`host.test.ts` "an AudioSource's pitch raised past the clamp and lowered again gives
  the tree's pitch back").
- The lint's second-input check now walks embedded playlists no deeper than the runtime (16 levels), the same set the
  runtime reads.

## Deprecates

`toNumber` (instance and host copies) and `localDefsOf` are removed; the instance's unused exports `toNumber`,
`ZONE_DEPTH_PARAMETER`, `HeardLine` and `noteMarker` now live in their parts. `StingerOutcome` is imported from
`instanceStingers.ts`.

## Open questions

- A stopped instance's handle still accepts `setParameter` and writes its group's slot; once the group is free again (after
  every group has been used once) that write could reach a newer instance. Left as is; it needs a decision on what a
  stale handle does.

## References

- `npm run deps -- metrics` before and after (wave 9).
