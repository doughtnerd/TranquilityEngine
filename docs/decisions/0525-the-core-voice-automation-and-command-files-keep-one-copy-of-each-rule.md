# 0525. The core voice, automation and command files keep one copy of each rule, and lift out their side jobs

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0157, 0158, 0166, 0176, 0342, 0362, 0508, 0521

## Context

After ADR 0508 the six biggest files in `src/` were all in `plugins/audio/runtime/core/`: `voices.ts` 1,346 lines, `coreBackend.ts` 1,270, `commandWriter.ts` 1,233, `coreAutomation.ts` 1,228, `context.ts` 1,160, `voiceTable.ts` 1,146. A survey of each file's jobs and importers found:

- **Copied knowledge.** A voice's id was made from its slot as `((gen[i] << 16) | i) >>> 0` in nine places (`voices`, `coreAutomation`, `coreSpatial`, `debug`, `replay`, `selection`, `keyframeSource`, `busIndex`, `voiceTable`), and `voiceTable.ts` redeclared the generation constants of `ids.ts`. The voice-state rules "on the core" (PLAYING, VIRTUAL), "still running on the core" (+ STOPPING) and "its PLAY went out" (+ ENDING) were spelled out in `voices`, `coreMix`, `coreAutomation`, `debug` and `keyframeSource`. Record sizes were literals (`begin(56)`, `16 + 24 * n`, `20 + pad4(n) + pad4(2 * m)`…) in the command writer and again in each REPLAY writer (`replay`, `beds`, `busIndex`, `zones`, `presence`, `coreLoudness`, `laneWriter`, `submixes`, `coreAutomation`). The CURVES record was encoded by hand in the writer and through wire objects in the automation replay, each with its own 32 KB run split. The parameter seek law was written twice: `ParamState.advance` (the fallback's `TsAutomation`) and `CoreAutomation.smoothed`.
- **Bugs in the copies.** `CoreAutomation` counted a BUS_AUTOMATE record at AUTOMATE's 12 bytes a binding (it is 8), so the per-frame resync budget held a bus binding back a frame when it fitted. `ParamState.advance(0)` jumped a seeking parameter to its target (a zero step read as "no seek"), while the core keeps smoothing.
- **Side jobs.** `voices.ts` held the listener geometry, a music stem's re-sends (F-9b, F-12) and the stamped pause bookkeeping (ADR 0362 §1) beside the voice ops; its effective views (`effectiveDryGain`…) made the replay, debug, keyframes and musicOps import the whole voice module. `context.ts` held `CoreLink`, the port protocol with no Web Audio in it, beside the AudioHost. `coreAutomation.ts` held the loop-region maths (`wrapPosition`, program and region frames, stream programs) that the stream manager, the replay and the voice ops import.

## Decision

We will keep one definition of each rule in the module that owns the concept, and move each side job behind a small interface that is handed what it needs.

**One copy of each rule:**

| Rule | Owner | Interface |
|---|---|---|
| A slot's voice id | `core/voiceTable.ts` over `core/ids.ts` | `VoiceTable.idAt(i)`; the table uses `ids.ts`'s constants and `nextVoiceGen` |
| Voice-state rules | `core/voiceTable.ts` | `isOnCore(s)`, `isRunningOnCore(s)`, `isPlaySent(s)` |
| Effective voice quantities | `core/voiceViews.ts` | `dryGainBeforeStem`, `effectiveDryGain`, `effectivePitch`, `reportedGain`, `reportedPitch`, `clampVoicePitch`, `MIN_VOICE_PITCH`/`MAX_VOICE_PITCH` |
| Variable record sizes | `core/recordBytes.ts` (over the generated `*_FIXED_END`) | `automateBytes(n)`, `busAutomateBytes(n)`, `submixAutomateBytes(n)`, `loopsBytes(n)`, `genBytes(n)`, `submixBytes(n)`, `busSlotBytes(n)`, `busDuckBytes(n)`, `busSendsBytes(n)`, `loudConfigBytes(n)`, `zoneConfigBytes(n)`, `bedConfigBytes(beds, hosts)`, `busConfigBytes(buses)`; fixed records use their generated `*_FIXED_END` |
| The CURVES record | `core/curvesRecord.ts` | `CORE_CURVE_KEYS`, `CURVES_RECORD_BUDGET`, `curveBytes`, `curvesRunEnd`, `curvesRunBytes`, `writeCurvesRun` |
| The parameter seek | `runtime/paramSeek.ts` | `seekToward(from, target, seekPerSecond, dt)` |

**Side jobs lifted out** (each made by its owner and given its collaborators):

- `core/listenerSpace.ts` — `ListenerSpace`: `setPose(pose)` (true when it moved), `distanceOf(table, i)`, `locate(table, i)` (writes the direction, returns the distance gain). Owned by `CoreVoices`.
- `core/stemResends.ts` — `StemResends(host: { table, writer, clockMap, holdStemResends })`: `afterDryWrite(id, i)`, `resendStale()`, `forgetStale()`. Owned by `CoreVoices`.
- `core/pauseFlips.ts` — `PauseFlips(table)`: `schedule`, `drop`, `land(now, apply)`, `heldFrom`, `forget`, `pending`. Owned by `CoreVoices`, which decides and sends.
- `core/coreLink.ts` — `CoreLink` and `LinkPort`, moved unchanged from `context.ts`; importers import it from there.
- `core/loopRegions.ts` — `LoopRecord`, `StreamLoopPart`, `LoopFrames`, `wrapPosition`, `streamLoopRecord`, `programFrames(program, rate, reversed)`, `regionFrames(loop, rate, reversed)`. `CoreAutomation` keeps the loops and sends them.

`CoreVoices`, `CoreAutomation`, `CommandWriter`, `AudioHost` and `VoiceTable` keep their interfaces (`CoreVoices.distanceOf`, `resendStaleStems`, `beginRecovery` delegate). The bytes the writer and the replay emit, and when, are unchanged except for the bus-binding budget fix below.

**Left as they are, cohesive:** `commandWriter.ts` (one method per record over one staging and batching algorithm; the table is long because the ABI is), `voiceTable.ts` (the struct-of-arrays table, its allocator and its per-slot logs, which `free` and `allocate` keep in step; splitting the stamped and stem logs out would move columns every reader indexes), `coreBackend.ts` (ADR 0508's composition root and lifecycle: its length is the wiring of the parts).

## Alternatives considered

- **Generating the record-size functions in `wire.generated.ts`.** Cleaner in the long run, but it changes the wire generator for a few lines of arithmetic; the hand-written module reads only generated constants and is checked against the generated writers by a test.
- **Keeping re-exports in `context.ts` and `coreAutomation.ts`.** Two names for one thing; the importers were few and were updated.
- **Having the backend construct `StemResends`, `PauseFlips` and `ListenerSpace`.** They are `CoreVoices`'s internals (no other part reads them); the backend's fan-out (37) is already the highest in the audio plugin.

## Consequences

**Positive**
- Lines: `voices.ts` 1,346 → 1,146, `commandWriter.ts` 1,233 → 1,182, `coreAutomation.ts` 1,228 → 1,091, `context.ts` 1,160 → 955. The new modules are 16–208 lines and import 1–5 files each.
- `debug`, `keyframeSource`, `musicOps` and `replay` no longer import `voices.ts` (32 imports); `streams`, `replay` and `voices` no longer import a value from `coreAutomation.ts`.
- A record's size, a voice id or a state rule changes in one place.

**Negative / costs**
- `voices.ts` imports 32 files (27 before): its three new parts, the views and the loop maths. `coreAutomation.ts` 13 → 15, `coreBackend.ts` 36 → 37 (`coreLink` beside `context`). Nine more files.

**Behaviour changed on purpose (bugs, each with a failing-first test):**
- The automation resync counts a bus binding at BUS_AUTOMATE's size (16 + 8 a binding, was 16 + 12), so a bus binding that fits the frame's 48 KB budget goes that frame (`coreAutomation.test.ts` "counts a bus binding's resync at BUS_AUTOMATE's size"). The bytes sent are the same.
- The fallback's `TsAutomation` keeps a seeking parameter where it is over a frame with no time (`update(0)`); it used to jump to the target (`paramSeek.test.ts`).

## Deprecates

The literal record sizes in the writer and the replay writers; `commandWriter.ts`'s `wireCurveKey` and its exports `CORE_CURVE_KEYS`, `curveBytes`, `CURVES_RECORD_BUDGET` (now `curvesRecord.ts`); `coreAutomation.ts`'s unused `toWire` and `wireCurve`; `voices.ts`'s exports of the effective views (now `voiceViews.ts`); `context.ts`'s `CoreLink` and `LinkPort` (now `coreLink.ts`); `coreAutomation.ts`'s `wrapPosition`, `LoopRecord`, `StreamLoopPart` and `streamLoopRecord` (now `loopRegions.ts`).

## As built

- `curvesRecord.ts`, `recordBytes.ts`, `voiceViews.ts`, `pauseFlips.ts` and `ids.ts` use no `TextEncoder` and nothing from the DOM, so any of them may be imported into worklet-bound code.
- `PauseFlips.land` takes a callback `CoreVoices` makes once, so the frame allocates nothing.
- `recordBytes.test.ts` checks every size against the generated writer for 0, 1 and 3 items; `curvesRecord.test.ts` reads `writeCurvesRun`'s output back with the generated `readCurves`.
