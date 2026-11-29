# 0529. The mixer lifts out its pure rules, and the backend seam is apart from the selector

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0097, 0098, 0158, 0171, 0172, 0179, 0248, 0344, 0345, 0349, 0386, 0508, 0525

## Context

After ADR 0525 `engine/audio/mixer.ts` (1,272 lines, 17 imported files) and `plugins/audio/runtime/backend.ts` (1,073 lines, 18) were the second and twelfth biggest files in `src/`. A survey of their jobs and importers (43 files import the mixer, 164 the backend module) found:

- **`mixer.ts`** is one stateful object, `Mixer` (bus states, the op pipeline, snapshot planning, lanes, `resolve`), plus pure rules it carried inline: the ramp maths (`rampAt`, also read by the core's lane writer), the solo rule, main's estimate of the core's effect automation, the live effects and sends a bus hands the backends, and the presence duck law.
- **Copied knowledge, with bugs.** The solo rule was written three times: `Mixer.audibleUnderSolo`, the Studio's gain breakdown (`studio/components/gainLanesModel.ts`) and the editor's `monitorModel.ts`. The Studio's copy knew one solo and no return output chains: with a return coming out through a bus, soloing another line showed that bus silenced on the board while the runtime kept it heard. Main's effect-automation estimate (what a snapshot override of an automated parameter blends from) decided log interpolation by a list of parameter names (`cutoff`, `frequency`, …) while the core decides by the catalogue's `scale` (`fxParamSlot`) and runs a low-pass carrier's cutoff as the bus's linear low-pass target: a band-pass `centre` or a chorus `rate` blended from a linear estimate, a carrier's cutoff from a log one, and Bézier handles kept linear offsets in log space.
- **`backend.ts`** held two jobs: the seam (about 900 lines of interfaces: `AudioBackend`, its capabilities, `PlayRequest`, `AudioVoice`, the music seam) and the selector (170 lines: which backend runs, installing it on the mixer, the ADR 0248 hooks), whose runtime imports (the mixer, `pendingBackend`, `audioSession`, `audioConfigure`) came with every type import, and `pendingBackend.ts` imported the seam back (a cycle).

## Decision

We will keep one copy of each pure mixer rule in a module of its own that the mixer is handed nothing but plain values by, and keep the backend seam in a type-only module apart from the selector.

| Module | Interface | Used by |
|---|---|---|
| `engine/audio/mixRamp.ts` | `Ramp`, `RampLaw`, `rampAt`, `rampMoves`, `rebaseRamp` | `Mixer`; `mixer.ts` re-exports `Ramp`, `RampLaw`, `rampAt` |
| `engine/audio/soloRule.ts` | `SoloTree { parentOf, returns }`, `chainOf(tree, name)`, `audibleUnderSolo(tree, name, soloed)` | `Mixer`, `gainLanesModel.ts` |
| `engine/audio/effectAutomationEstimate.ts` | `estimateEffectAutomation(project, values)` → owner → effect → param → value | `Mixer` |
| `engine/audio/liveBusChain.ts` | `LiveBusSend`, `NO_SENDS`, `liveEffectsOf(project, owner, base, overrides, prev)`, `liveSendsOf(view, muted, prev)` | `Mixer`; `mixer.ts` re-exports `LiveBusSend` |
| `engine/audio/presenceDuck.ts` | `presenceRules(rules)`, `presenceDuckStep(rules, target, duck, playing, dt)` | `Mixer` (the Babylon fallback's duck) |
| `engine/audio/project/fxAutomation.ts` | gains `evalLog2Curve(curve, x)` (the core's reading of a log-scale curve) | the estimate |
| `plugins/audio/runtime/backendSeam.ts` | every interface and helper `backend.ts` declared (`AudioBackend`, capabilities, `PlayRequest`, `AudioVoice`, the music seam, `DEFAULT_SEND_CURVE`, `generatorsNeedTheCore`, the debug re-exports); type imports only | `pendingBackend.ts`; `backend.ts` re-exports it whole |

`backend.ts` is the selector: `registerDefaultBackend`, `registerCoreBackend`, `noteCoreUnavailable`, `coreUnavailable`, `resolveBackendKind`, `audioBackend`, `onAudioBackendAttached`, `onMixOpSent`, `setAudioBackend`, `isPendingCoreBackend`, `hasAudioBackend`, the `mixer` re-export, and `export * from "./backendSeam"`. Every importer's names are unchanged.

**The rules, as the core runs them:** the estimate reads a low-pass carrier's cutoff linearly, a catalogue parameter of `log` scale on `log2Curve` as 2^value, anything else linearly. The Studio's breakdown uses the runtime's solo rule (returns and their output chains stay heard), keeping Master always heard.

**Left as they are, cohesive:** the rest of `Mixer` (1,145 lines): the bus states, the `apply` pipeline, `_applyLive`, the project lift, snapshot planning, the lanes and `resolve` all read and write the same state maps and ramps; splitting them would hand a part the whole object. `backendSeam.ts` (902 lines): a table of the seam's types, which one reader keeps in step. `monitorModel.ts` keeps its own audible check: nothing outside its test uses the model (it carries no returns).

## Alternatives considered

- **Moving the selector out and updating its 65 import lines.** Two import lines per caller where one did; the seam is the stable part, so the new module is the seam and the selector keeps the file's name.
- **The estimate reading `coreSectionOf`'s automation entries.** It would evaluate exactly the wire's curves, but rebuilds the view on every parameter change; the estimate applies the view's two rules (carrier, catalogue scale) directly and a test checks them against `coreSectionOf`.

## Consequences

**Positive**
- Lines: `mixer.ts` 1,272 → 1,145; `backend.ts` 1,073 → 186 (+ `backendSeam.ts` 902). New engine modules are 37–75 lines and import 0–6 files.
- The `backend` ↔ `pendingBackend` import cycle is gone; a type importer of the seam no longer pulls in the selector's runtime collaborators.
- A solo, ramp or estimate rule changes in one place.

**Negative / costs**
- `mixer.ts` imports 20 files (17 before: `curve` and `curveBy` gone, five parts added), all in `engine/audio`. Seven more files.

**Behaviour changed on purpose (bugs, each with a failing-first test):**
- Main's effect-automation estimate reads curves as the core does: a band-pass `centre` and a chorus `rate` in log scale, a low-pass carrier's cutoff linearly, a log curve's Bézier handles re-measured in log2 and keys at or below 0 read as 0.001 (`effectAutomationEstimate.test.ts`; `mixer.model.test.ts` "an override blends from the automated value as the core sets it"). Only the starting point of a snapshot override's blend moves; nothing else main sends changes.
- The Studio's gain breakdown keeps a return's output chain heard under solo, as the runtime does (`audioParts.test.ts` "keeps a return's way out heard under solo").

## Deprecates

`mixer.ts`'s private `rampMoves`, `rebase`, `evalLogCurve`, `FREQUENCY_PARAMS`, `DUCK_SETTLE`, `soloed` and `audibleUnderSolo` (now the modules above); `gainLanesModel.ts`'s own solo walk.

## As built

- `Mixer` hands `soloRule` a `SoloTree` it makes once (`parentOf` through the bus states, `returns` over the live return set).
- `soloRule.chainOf` ends at a cycle (the old `Mixer.chain` stopped at 64 steps).


**As built (coordinator):** `plugins/audio/editor/mix/monitorModel.ts` (used by the Studio's `liveMix.ts`) also reads the solo rule from `soloRule.ts` now; it lists buses only, so it passes no returns.
