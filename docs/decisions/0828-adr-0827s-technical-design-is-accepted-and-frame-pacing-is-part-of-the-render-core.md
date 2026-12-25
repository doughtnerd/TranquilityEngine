# 0828. ADR 0827's technical design is accepted, and frame pacing is part of the render core

- **Status:** Accepted (owner, 2026-12-23); amended by 0831 (the worker build is decided and comes forward; the pacing gate has numbers) and by 0832 (the task table's stages; the total and the reserve)
- **Date:** 2026-12-23
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0827: it answers that record's open owner questions)
- **Related:** 0012, 0545, 0779, 0821, 0824, 0827

## Glossary

- **Render core:** the Rust renderer of ADR 0827 (`native/render/`), which replaces Babylon.js in stages.
- **Proof stage:** ADR 0827's first commitment: three checks, after which the owner decides whether the rest goes ahead.
- **Frame pacing:** starting a frame only when the GPU has finished enough of the earlier ones, so a GPU-bound game runs
  at even frame times instead of short frames followed by a long stall (ADR 0821 gap 30).
- **Worker build:** the render core running in a web worker on its own canvas, so drawing does not use the page thread.
- **Page build:** the render core running on the page thread, as Babylon does today.
- **Person-week:** five days of one person's effort.

## Context

ADR 0827 was accepted for its direction and left seven questions to the owner. Its technical design is now written, by
two authors, reviewed by each other and verified by the coordinator: `docs/design/0827-render-core/` (the README is the
summary). The design priced each open question as an option. The owner answered them on 2026-12-23.

Frame pacing is the one answer that differs from the design's recommendation. The design recommended pacing only with
the worker build and otherwise not attempting it. The owner's answer: "not having it greatly impacts frame rate
stability". ADR 0821 row 30 has the measurement behind that: on the High tier, frames of 17 to 33 ms are followed about
twice a second by one of 100 to 180 ms, and frames over 90 ms hold 33 % of High's time and 52 % of Ultra's. The one
attempt on Babylon (holding a frame while two submitted frames were unfinished) was not merged: it lost frame rate on
three tiers, because a page can't wait as a game thread does (0821 row 30).

## Decision

1. **The technical design is accepted.** The proof stage is planned and built first: 47 days of effort (9.4
   person-weeks) in two tracks. The owner decides after it whether the remaining 118.7 person-weeks go ahead.
2. **Frame pacing is part of the render core's scope.** It is not an option any more.
   - The designed shape is the worker build's: the worker waits on GPU completion with at most two frames in flight,
     and the page's frame callback never waits (`architecture.md` §7.4). Price: 1.5 to 2 person-weeks on top of the
     worker build (estimate).
   - **The proof stage measures it.** The proof's worker check also records frame intervals with the worker paced
     against unpaced, under a GPU load longer than the display's refresh: p50, p99, p99.9 and the share of time in
     frames over twice the median. One day is added to the proof for this.
   - The frame-time stability gate (which numbers pass) is set by the owner when the proof's measurement is in.
3. **The worker build is decided after the proof,** as the design recommended, and decision 2 bears on it: pacing as
   designed needs the worker build. If the proof's worker check passes, the worker build (5.6 person-weeks) and pacing
   are the expected choice. If it fails, the owner chooses then between predictive pacing in the page build (2 to 3
   person-weeks, outcome uncertain) and another route.
4. **The ECS's transform arrays stay where they are** (JavaScript typed arrays, ADR 0012). The design keeps the option
   of moving them into the core's memory open; it is not taken now (it saves under 0.01 ms on the samples).
5. **Forward+ or a deferred base pass is decided when stage (d) starts,** with GPU numbers from the core's first passes.
   The shader slot contract already carries the split, so waiting costs nothing.
6. **The record that sets the device floor without WebGL2 is written during stage (d).** WebGL2 stays until it is
   accepted, as ADR 0827 item 9 says.
7. **The gates are the per-sample, per-tier budgets of `architecture.md` §5.1, provisional.** They are derived again
   once the proof has measured the speed-up of moved code.

**Totals after these answers.** Task table: 128.1 person-weeks, plus a named reserve of 21. With the worker build and
pacing: about 136 (128.1 + 5.6 + 1.5 to 2), plus the reserve. The longest chain stays about 48 weeks.

## Alternatives considered

- **Pacing only as an option of the worker build, or not attempted** (the design's recommendation). Not chosen: the
  owner weighs frame-rate stability above the 1.5 to 2 person-weeks, and ADR 0821 row 30 measures the stalls it leaves.
- **Pacing in the page build now, on Babylon.** Tried and not merged (0821 row 30): a held frame costs a whole refresh.
- **Committing to the worker build before the proof.** Not chosen: whether WebGPU in a worker runs under Tauri's web
  view is unverified, and the proof's third check answers it in under six weeks.

## Consequences

**Positive**
- The stalls of ADR 0821 row 30 have a scheduled answer, and the proof stage shows early whether the worker shape
  delivers it.
- Every open owner question of ADR 0827 is answered or has a named point at which it is answered.

**Negative / costs**
- One more day in the proof stage (47 days).
- If the proof's worker check fails, pacing has no designed route: the page build's predictive form is uncertain.
- The expected total rises to about 136 person-weeks before the reserve.

## Deprecates

Nothing. ADR 0827's "Open owner questions" are answered here; ADR 0821 row 30 stays open until pacing is built.

## Open questions

- The frame-time stability gate's numbers (set by the owner after the proof's measurement).
- Go or no-go after the proof stage, and the worker build with it.
- How long the wgpu fork is carried (upstream review of gfx-rs/wgpu#11548 is pending; decided at the end of stage (c)).

## References

- `docs/design/0827-render-core/README.md` (summary, the owner's decisions, the coordinator's verification),
  `architecture.md` (§5.1 budgets, §7.4 pacing, §8 the proof stage, §11.1 costs by stage), `api-and-models.md` (§11 the
  task table and options), `rulings.md`.
- ADR 0821 row 30 (the measured stalls and the attempt that was not merged).
