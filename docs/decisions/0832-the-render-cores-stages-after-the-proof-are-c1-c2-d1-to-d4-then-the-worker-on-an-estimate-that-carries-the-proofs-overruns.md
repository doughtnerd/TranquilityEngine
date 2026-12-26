# 0832. The render core's stages after the proof are c1, c2, d1 to d4, then the worker, on an estimate that carries the proof's overruns

- **Status:** Accepted; partly superseded by 0834 (2026-12-25: no further hand-over stage is built; decisions 1, 4, 6
  and 10 and decision 7's "a game running wholly on the core before d4" are replaced; 2, 3, 5, 8 and 9 stand as
  0834 amends them). Accepted by the owner on 2026-12-24: "I agree with your recommendations", on the twelve
  decisions of `docs/plans/2026-12-render-core-revision-decisions.md`
- **Date:** 2026-12-24
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Amends:** 0831 (where the worker lands; what a hand-over gate counts), 0828 (the total and the reserve; the task
  table's stages)
- **Related:** 0827, 0829, 0830, 0743, 0010

## Glossary

- **Hand-over:** the point in a frame where one renderer stops recording GPU work and the other starts. A pair is one
  each way. The proof measured one at 0.26 to 0.53 ms of CPU and about 0.3 ms of GPU time (`proof.md` §3).
- **Group:** passes that follow one another in the frame and move to the core together, so they share one hand-over
  pair (ADR 0831).
- **Geometry pass:** the pass that draws every visible object's depth, normals and surface data before lighting
  (ADR 0743). The colour pass after it shades the same objects.
- **Worker:** the renderer running on its own thread, with frame pacing (ADR 0828).
- **Raw and calibrated:** raw is the task table's days as planned. Calibrated multiplies them by how far the proof's
  own tasks overran, by kind of work.
- **Row:** one sample at one quality tier on the reference machine (Night City High, for example).

## Context

ADR 0831 said the core goes ahead after its proof, with passes moved in contiguous groups and the worker and pacing
brought forward "as early as what they depend on allows". The design (`docs/design/0827-render-core/`) was revised to
that by two authors, who cross-reviewed each other; the coordinator ruled on their disagreements (rulings R60 to R69)
and brought the two documents into agreement. The revision found three things the owner had to decide on:

- **The worker cannot run while Babylon draws in a game frame.** A hybrid frame needs both renderers on one
  `GPUDevice`, and a device cannot be used from two threads (to be confirmed by task B22). So "as early as what it
  depends on allows" means after Babylon leaves the game frame, not mid-way.
- **The proof's tasks overran, most where new code meets Babylon's frame.** By the build log's own (estimated)
  human-days: core-side work took about 1.3 times its plan, measurement work about 1.75, and work that meets
  Babylon's frame 3.4 and 3.75 times on its two chains.
- **A hand-over's cost means some steps will not pay on some rows.** The tech demo draws too little for a moved pass
  to earn back a hand-over.

## Decision

**1. The stages and their order** (`architecture.md` §3.2, §11; `api-and-models.md` §11):

| Step | What moves to the core |
|---|---|
| (b) | the lists of what each camera and light sees (extraction), feeding Babylon's draw path |
| c1 | every shadow map: the sun's cascades with the core owning their cache, each local light's plain map; one hand-over pair |
| c2 | the first camera's geometry pass, in the same group |
| d1 | the end of the frame: lens flare, anti-aliasing or upscaling, the post chain, game UI; the core presents |
| d2 | the object kinds Babylon still draws into shadows and the geometry pass |
| d3 | the lighting inputs (clusters, decals, the distance field, GI, ambient occlusion, virtual shadow maps, fog) |
| d4 | the colour pass and the material port: Babylon draws nothing in a game frame |
| (w) | the worker and pacing, for exported games |
| (e) | the editor |

Babylon keeps one slot in a game frame until d4, so a game frame has **one hand-over pair**; gates count pairs
(`seams_last_frame`), not calls (R63).

**2. The plan is held to the calibrated estimate: about 237 person-weeks remaining (band 219 to 281) plus a named
reserve of 28.** The raw days (145.7 person-weeks) stay in every table so the factors can be re-applied. The factors
are estimates: core-side work ×1.3, measurement ×1.75, work that meets Babylon's frame ×2.5 (band 2.0 to 3.75). The
longest chain of dependent tasks is about 60 weeks (50 to 78). An overrun is measured against the calibrated figure.

**3. "No row slower" is the ship rule for every step, and it measures three things:** renderer CPU time; GPU time on a
row where the graphics card limits the frame rate (GPU time within a margin of the page thread's busy time); and the
drawn resolution on a row where the engine lowers it automatically. A step that fails on a row ships switched off on
that row (R64).

**4. The geometry pass moves in c2,** on condition that its depth agrees with Babylon's colour pass, shown by a test
written first (task C29). If it is not bit-equal: accept "never nearer"; then a small depth bias; then leave the
failing object kind to Babylon. c2 waits for stage (d) only if plain static batches fail with the bias (R60). On
every frame where the core draws the geometry pass, Babylon's colour pass draws from the core's lists (R61).

**5. The worker's machinery is built beside stage (d), from step c2,** on frames the core draws alone, and kept
passing there while (d) changes the core's frame (task W10). The pacing gate of ADR 0831 is met twice: on that test
frame, then on the game at (w). Games get the worker about 4 weeks after d4 (an estimate).

**6. In stage (b), Babylon draws from the core's lists only on rows where that measures faster,** and from its own
elsewhere. From c2 the rows where the geometry pass is on use the core's lists in any case (decision 4).

**7. Not built:** pacing in the page build before the worker exists; a shared-memory transport to the worker (the page
copies its changes into a message each frame, measured at 0.15 ms for 10,000 changed objects); the editor in a
worker; a game running wholly on the core before d4.

**8. Android keeps the page build** until the worker is checked on an Android device. That check is not scheduled yet.

**9. Two public additions, each to have its own record before it is built:** `Graphics.deviceState` at stage (c), when
the core takes the graphics device, so a game can tell its player the device is lost for good; and the worker's
frame stats at (w).

**10. A frame with several cameras ends in one group in d1:** every camera's Babylon work runs first, then the core
finishes every camera's picture.

## Alternatives considered

- **Hold the plan to the raw 145.7 person-weeks.** The proof's record says it would be overrun; a later overrun would
  then read as a slip and not as the estimate it was.
- **Measure "no row slower" on CPU alone.** A step could ship that lowers frame rate where the graphics card is the
  limit (a hand-over costs GPU time), or that hides a GPU cost as a lower automatic resolution.
- **The geometry pass in stage (d).** About 11 person-weeks move to d2 and Night City's c2 gains arrive one step
  later. Kept as the fallback of decision 4.
- **The worker after (d), built then.** Simpler to schedule; games get it 2 to 9 weeks later, depending on who is
  free.
- **A core-only game before d4** (a 2D game whose every object kind the core already draws). The only way to ship the
  worker before Babylon leaves; it costs 2 to 3 person-weeks, two complete renderers to test for every World, and a
  switch players could notice.
- **Post and UI (d1) after the object kinds (d2).** It removes a fallback case in the shadow cache between the two
  steps but moves game UI, and with it the worker's UI hand-over, a step later (R67). To be reopened at d1's start if
  that fallback proves frequent (task D30).

## Consequences

**Positive**
- Every step has a gate that protects frame rate and picture on every measured row, and a switch that keeps a step
  off where it does not pay.
- The worker's risk (restart, export, input, pacing) is retired during (d), not after it.
- The estimate says what the proof learned, so the schedule is honest about where the time goes.

**Negative / costs**
- The remaining work is about twice the old plan's figure (118.7 person-weeks, raw). Three people take about 79
  weeks, 88 with the reserve; four about 59 (estimates).
- Until the worker ships, frames under heavy GPU load stay as uneven as today (frames over 90 ms hold 33 % of Night
  City High's time, ADR 0821 row 30). On Android longer.
- Babylon's shadow cache path is kept working as a fallback through d2.
- The tech demo is expected to ship with c2 switched off.
- The worker's machinery must be kept passing on test frames for months before a game uses it.

## Deprecates

Nothing in the product. In the design: `api-and-models.md`'s task table of ADR 0828 (128.1 person-weeks plus 21
reserve) is replaced by the revised table; ADR 0831's "one seam a frame" gate reads "one hand-over pair a frame".

## Open questions

- Whether the core's depth can be bit-equal to Babylon's through Tint and Direct3D 12 (C29 measures it).
- How many draws each of Babylon's passes makes on the samples (C28, c2's first task); every c2 figure rests on it.
- What causes a hand-over's GPU cost. Babylon already submits mid-frame at `clusteredLightCulling.ts:222`, so a
  submit boundary alone may not be it.
- Whether a `GPUDevice` can be handed to a worker in Edge and WebView2 (B22; expected: no).
- The Ultra tier and the tech demo, which the proof did not measure.

## References

- `docs/plans/2026-12-render-core-revision-decisions.md` (the twelve decisions as put to the owner)
- `docs/design/0827-render-core/architecture.md` §3.2, §4, §7.4, §11, §11.1; `api-and-models.md` §4.5, §10.6, §10.7, §11
- `docs/design/0827-render-core/rulings.md` R60 to R69; `review-revision-architect.md` (M1 to M12 with both authors'
  reasoning); `review-revision-engineer.md`; `contracts-revision-architect.md`; `contracts-revision-engineer.md`
- `docs/design/0827-render-core/proof.md` (the measurements); `docs/plans/2026-12-render-core-proof-log.md`
