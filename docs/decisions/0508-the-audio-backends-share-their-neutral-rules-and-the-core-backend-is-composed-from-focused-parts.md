# 0508. The audio backends share their backend-neutral rules, and the core backend is composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0010, 0075, 0081, 0098, 0157, 0162, 0171, 0176, 0178, 0179, 0221, 0264, 0270

## Context

The audio plugin's two playback backends behind the `AudioBackend` seam (ADR 0098, 0179) were the two largest runtime files: `core/coreBackend.ts` (1,756 lines, 55 imported files, the highest fan-out in `src/`) and `babylonBackend.ts` (1,759 lines, 27). ADR 0179 had already moved the hidden-tab policy and the keyframe bus lanes into shared modules, and the spatial passes, capture taps, loop points and fade laws were shared before that. A review of what was still written twice found:

- **The master level.** Both held a volume, a mute and a hidden-page mute and reported `masterChange` to the capture. The core clamped the volume to 0..1 (a non-finite value is 1, `audioApi.test.ts` "masterVolume is clamped 0..1 by the backend"); the fallback stored it raw, so `masterVolume = 3` played three times louder there, and its engine was created at `isMuted ? 0 : master`, ignoring a hidden-page mute already in force.
- **A voice's `fade` and `stop` arguments.** The core's handle ignores a non-finite fade target and turns a non-finite or negative duration into 0, each with one warning (§1 "Semantics"). The fallback's voice turned a `NaN` target into 1 (full volume) and ran an endless `stop(Infinity)` fade.
- **Smaller copies:** the occlusion and Doppler counters in `debug().counters`, the page-wide capture taps (the mixer's tap and `taps.sink`), the `SpatialViewFlag` rule each view computes, the velocity read for `SpatialPassHost.velocityOf`, and the `sinkId` read (`core/context.ts` and the fallback).

`coreBackend.ts` constructed every part itself (about thirty), so it imported each part's module; `voices.ts`, `musicOps.ts` and `headedVoice.ts` imported its `CorePlayRequest` / `CoreVoice` types back, a cycle. `babylonBackend.ts` held the voice, the music ops, the spatial view and the Babylon engine code in one file.

## Decision

We will keep one copy of each backend-neutral rule, in a module both backends import, and compose the core backend from focused parts that are handed what they need.

**Shared by both backends** (top of `runtime/`, beside `hiddenTab.ts`):

| Module | Interface | Used by |
|---|---|---|
| `masterLevel.ts` | `clampMasterVolume(v)`; `MasterLevel(profile)` with `volume` (clamped), `muted`, `hiddenMuted`, `silenced`, `gain`; setting `volume` or `muted` reports `masterChange` | `CoreBackend`, `BabylonBackend` |
| `voiceArgs.ts` | `fadeGain(to, warn)` (null: ignore), `fadeDuration(s, warn)`, `stopFadeSeconds(s, warn)`, `MAX_FADE_GAIN` | `core/handle.ts`, `babylonVoice.ts` |
| `passCounters.ts` | `writePassCounters(out, occlusion?, doppler?)` | `core/debug.ts`, `babylonSpatialView.ts` |
| `contextSink.ts` | `contextSinkId(ctx)` | `core/context.ts`, `BabylonBackend` |
| `mix/profileTaps.ts` | `wirePageTaps(sink, { mixer, sampleRate, busRef })` (`wireProfileTaps` adds the voice table) | both |
| `core/spatial.ts` | `spatialViewFlags(positioned, ambisonic, mixed, occlusion, sends)` | `core/tableSpatialView.ts`, `babylonVoice.ts` |
| `core/doppler.ts` | `DopplerPass.velocityInto(i, out)` | `core/voices.ts`, `babylonSpatialView.ts` |

**The core backend** (`core/coreBackend.ts`) is the composition and the lifecycle: it makes the parts, passes each its collaborators (closures where a part is made later), joins them to the session and runs the frame stages. The parts:

- `core/coreMedia.ts` — `CoreMedia` (decoder choice, the shared decoder ↔ worklet channel, the asset fetch, `StreamManager`, wired back through `CoreMediaHooks`) and `createPageClipRegistry`.
- `core/coreSpatial.ts` — `CoreSpatial`: voice fx, beds, zone IRs and zones, occlusion, Doppler, LISTENER, send curves, the HRIR and MagLS loaders, and the panner stage (`pickPanners`, `refreshSharedLowpass`). `CoreSpatialDeps` is the injectable part of `CoreBackendDeps`.
- `core/coreMix.ts` — `CoreMix`: bus index, lane writer, presence, structural dip, deferred adds, live mix, loudness wiring, and what the mixer reads back (heard clock, duck lane, peaks, the effect-memory warning).
- `core/coreVoice.ts` — `CorePlayRequest`, `CoreVoice`, the `Voice` handle and `CorePlayer` (plain plays and the W12 prefetch head). Its importers no longer import the backend.
- `core/heardClock.ts` — `createClockMap`, `rebaseClockMap`, `clockHorizon`, `clockTimeAt`, `clockLatency`, `clockFrameMap`.
- `core/tableSpatialView.ts` — `TableSpatialView`.
- `core/background.ts` gains `attachBackgroundController(backend, host)`.

The parts' members that callers and tests read on the backend (`zones`, `beds`, `streams`, `buses`, `presence`, `worklet`…) stay as getters. `createCoreBackend` stays the only constructor (ADR 0221).

**The Babylon fallback** stays one adapter behind the seam (ADR 0010, 0075, 0081; module-by-module Babylon imports, none outside `babylon*.ts`): `babylonBackend.ts` (context, unlock, device, buses, live mix, master, background, debug, capture), `babylonVoice.ts` (`BabylonVoice` over a `BabylonVoiceHost`), `babylonLive.ts` (engine, buses, decoded sounds, teardown), `babylonSpatialView.ts` (`BabylonSpatialView`, `InertZones`, `BabylonSpatial` with the passes), `babylonMusic.ts` (`BabylonMusic` over a `BabylonMusicHost`), `babylonKeyframe.ts` (`fallbackKeyframe`). The voice and music ops get small host interfaces instead of the backend's `_`-prefixed members, which are gone.

The `AudioBackend` interface and what `Audio.ts` calls are unchanged.

## Alternatives considered

- **One generic backend over an engine adapter.** The two engines differ in kind (a struct-of-arrays voice table and a command stream against per-voice Babylon objects); a common voice layer would add a third model. Only rules that mean the same on both were moved.
- **A single `coreParts.ts` composition root.** It would hold the same ~40 imports the backend had; grouping by concern keeps each part's collaborators few.
- **Moving `createCoreBackend` out of `coreBackend.ts`.** It would need the class exported as a value, undoing ADR 0221's single construction path.

## Consequences

**Positive**
- Fan-out (files imported, `depmap/analyze.mjs`): `coreBackend.ts` 55 → 35, `babylonBackend.ts` 27 → 22. Lines: 1,756 → 1,270 and 1,759 → 672. No new part imports more than 19 files. The `coreBackend` ↔ `voices` / `musicOps` / `headedVoice` type cycle is gone.
- A rule changed in one place changes on both backends.

**Negative / costs**
- More files (seven core-side, six fallback-side, four shared), and one indirection (a getter) for the parts' members on the backend.

**Behaviour changed on purpose (bugs, each with a failing-first test in `babylonBackend.test.ts`):**
- The fallback clamps `masterVolume` to 0..1 and reads a non-finite value as 1, as the core does.
- The fallback's voice reads `fade` and `stop` arguments by the handle's rules: a non-finite fade target is ignored, a non-finite or negative duration is 0 (warned once), so `stop(Infinity)` stops now.
- An engine the fallback first makes while the page is hidden under `mute` or `pause` starts silent (it used to start at the master volume until the page showed and hid again).

## Deprecates

`BabylonBackend`'s internal members `_live`, `_ready`, `_busNode`, `_buffer`, `_wBuffer`, `_generatorBuffer`, `_playVoice`, `_rate`, `_disposed`, `_cap`, `_enforceCap`, `_forget`, `_allocSlot`, `_slotGen`, `_setVelocity`, `_profile` and `_busRef` (removed; the voice and music ops use their host interfaces). The module-private `TableSpatialView` and `Voice` classes in `coreBackend.ts` (moved).

## As built

- `CoreBackendDeps` extends `CoreSpatialDeps` (`hrir`, `magls`, `zoneIr`); `CoreBackendDeps.streams` is `CoreStreamDeps` (same shape as before).
- `coreBackend.ts` re-exports the `CorePlayRequest` and `CoreVoice` types for its existing importers.
- The audio golden tests and the e2e audio specs depend on the core's exact output; the core's construction order of everything with side effects (STATUS listeners, session joins, the mixer's op target) is unchanged.
