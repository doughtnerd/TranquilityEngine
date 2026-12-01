# 0619. A failed replacing load keeps a World unready, each load's phase times go under its own scene, and a World gate holds a stamped resume

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0615, 0616, 0362

## Context

Three follow-ups to ADRs 0615 and 0616, found in review:

- **`whenReady()` hid a failed load.** The lifecycle judged readiness by the newest load only. Once a replacing load
  failed, an additive load that succeeded afterwards (or alongside) made `whenReady()` resolve and `ready` read true,
  although the World never got the scene it asked for.
- **`WarmRecorder` timed the World, not the load.** It ran one timer while the World's `loading` flag was up and saved
  the times under the World's newest scene node when the flag dropped. Overlapping replacing and additive loads were
  summed under whichever swapped last (the other scene got nothing), and a cancelled or failed load's partial times were
  saved under the scene still loaded. Those times become the next load's phase weights (ADR 0616 §1).
- **A World gate let a stamped resume through.** `CoreVoices.gateWorld` skipped a paused voice whose stamped resume
  (`resume(at)` from a script) was on its way. The core keeps its stamped SET_PAUSED records, so the voice resumed
  inside the gated World, and the mirror then promoted it: it was heard in a paused World.

## Decision

- **Readiness.** `WorldLifecycle` remembers the newest replacing load begun. `ready` is false and `whenReady()` rejects
  when that load failed (its error), else when the newest load failed. A later additive load doesn't clear it; a later
  replacing load that succeeds does. A replacing load cancelled by the one after it doesn't count (the newer one is the
  newest). An aborted replacing load with nothing after it still rejects with its `AbortError`, as before.
- **Per-load timing.** `LoadTicket` gains `progress` and `error` (null while in flight and when ready), and the
  lifecycle gains `loads` (the tickets in flight). `WarmRecorder.frame()` times each ticket from its own `progress`;
  when a ticket leaves `loads`, its times go under its own `path` if it ended ready, and are dropped if it failed or was
  cancelled. Missed items still go under the World's newest scene, as ADR 0616 says.
- **Gate and stamped resume.** `PauseFlips.resumeAt(i)` says when slot `i`'s stamped resume lands. `gateWorld`, for
  such a voice, sends a SET_PAUSED(true) stamped at that same frame: the core's pending queue is stable within a frame,
  so it applies right after the resume, and the voice (virtual while held) resumes and holds again on one frame,
  rendering nothing. The mirror drops the resume, takes the hold from that frame and marks the voice gated, so lifting
  the gate resumes it. A frame already reached goes as soon as possible (the core resumed it virtual; the mirror hadn't
  promoted it). No Rust change.

## Consequences

- **Behaviour changes:** `whenReady()` rejects (and `ready` is false) after a failed replacing load even when an
  additive load succeeded later. Warm files get phase times for each scene that loaded, additive scenes included, and
  none from cancelled or failed loads. A script's `resume(at)` in a World that gets gated before it lands waits for the
  gate to lift.
- A failed replacing load keeps the World unready until another replacing load succeeds: retrying only additive loads
  won't clear it.
- Per-load times are noticed at the recorder's calls (each report frame, each change of the loading flag): a load that
  ends while another is still in flight is closed at the next frame.
- With a stamped resume held this way, the core shifts the voice's parked records twice (resume, then hold); the
  mirror's stamped log follows the same two shifts.

## As built

- `src/engine/core/worldLifecycle.ts` (`failure`, `loads`, `LoadTicket.progress`/`error`), `src/engine/scene/warmRecorder.ts`,
  `src/plugins/audio/runtime/core/pauseFlips.ts` (`resumeAt`), `voices.ts` (`holdStampedResume`).
- Tests: `src/engine/tests/worldLifecycle.test.ts` (replacing failure beside an additive success),
  `src/engine/tests/warmRecording.test.ts` (overlapping loads timed per scene; a cancelled load leaves no times),
  `src/plugins/audio/runtime/core/worldGateLoopback.test.ts` (a stamped resume inside a gated World stays silent and
  resumes when the gate lifts).
