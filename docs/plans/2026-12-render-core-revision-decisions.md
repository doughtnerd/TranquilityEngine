# The render core after its proof: the revised design on one page, and the decisions that are yours

For the owner. 2026-12-24. The design was revised to your decision of that day
([ADR 0831](../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md)):
passes move in groups with few hand-overs, and the worker and pacing come as early as what they depend on allows.
Two authors revised and cross-reviewed it; the coordinator ruled where they disagreed (R60 to R69 in
[rulings.md](../design/0827-render-core/rulings.md)) and checked the result. Every figure below that is not marked
measured is an estimate.

**Decided, 2026-12-24:** "I agree with your recommendations", on all twelve. Recorded in
[ADR 0832](../decisions/0832-the-render-cores-stages-after-the-proof-are-c1-c2-d1-to-d4-then-the-worker-on-an-estimate-that-carries-the-proofs-overruns.md).

## What the revision says

| Step | What moves to the new core | Night City renderer CPU, High / Low (ms) |
|---|---|---|
| today | | 18.3 / 19.8 (measured) |
| the proof | the sun's cascaded shadows | 17.2 / 17.1 (measured) |
| (b) | the lists of what each camera and light sees | 16.9 / 16.9 |
| c1 | every shadow map, one hand-over | 16.9 / 16.6 |
| c2 | the geometry pass (depth, normals, surface data) | 16.1 / 14.5 |
| d1 | the end of the frame: anti-aliasing, post effects, game UI | |
| d2 | the remaining kinds of object (skinned, crowds, terrain…) | |
| d3 | the lighting inputs (ambient occlusion, GI, fog…) | |
| d4 | the colour pass and materials: Babylon leaves the game frame | 8.9 / 7.3 |
| (w) | the renderer in a worker, with frame pacing | |
| (e) | the editor | |

- **Babylon keeps one slot in each game frame until d4,** so each frame has one hand-over each way. One hand-over
  costs 0.26 to 0.53 ms of CPU and about 0.3 ms of GPU time (measured), which is why passes move in groups.
- **The worker cannot run before d4.** Babylon and the core must share one graphics device while both draw in a
  frame, and a device cannot be used from two threads (to be confirmed by a first task in (b)). So the worker's
  machinery is built and tested beside (d) from step c2, on frames the core draws alone, and games get it about 4
  weeks after d4.
- **The estimate grew.** The proof's own tasks overran most where new code meets Babylon's frame, so the remaining
  work is now estimated with those overruns applied.

| | Old plan | Revised |
|---|---|---|
| Remaining work, as planned days | 118.7 person-weeks | 145.7 |
| With the proof's overruns applied | (not done) | **about 237** (219 to 281) |
| Reserve for named risks | 21 | 28 |
| Longest chain of dependent tasks | about 48 weeks | about 60 weeks (50 to 78) |
| Three people | | about 79 weeks, 88 with the reserve |
| Four people | | about 59 weeks |

## Decisions that are yours

Each has a recommendation. "Agree with the recommendations" settles all twelve.

1. **Which total the plan is held to.** Recommended: **about 237 person-weeks plus 28 reserve**, with the raw days
   kept in every table. The alternative is the raw 145.7 plus reserve, which the proof's own record says will be
   overrun. This does not change what is built, only what a later overrun is measured against.
2. **What "no machine gets slower" measures** when a step ships. Recommended: **CPU time, GPU time where the
   graphics card limits the frame rate, and the drawn resolution where the engine lowers it automatically.** A step
   that fails on a sample and tier ships switched off there. Cost: none. The narrower choices could let a step
   through that lowers frame rate or resolution on some machines.
3. **The geometry pass moves in stage (c), not (d).** Recommended: **yes**, on condition that its depth matches
   Babylon's (a test written first). If it does not: a small depth offset, then leaving the failing kinds of object
   to Babylon; the step is dropped to (d) only if plain static objects fail. Moving it to (d) instead shifts about
   11 person-weeks later and delays the 16.1 / 14.5 ms row by one step.
4. **Build the worker's machinery beside (d).** Recommended: **yes.** Cost: no extra work, but one person on it
   during (d) and the machinery kept passing for months. It brings the worker to games 2 to 9 weeks sooner,
   depending on who is free.
5. **Which list of visible objects Babylon draws from in stage (b).** Recommended: **the core's where measured
   faster, Babylon's own elsewhere** (measured: 1.1 ms faster on Night City High; about 1.2 ms slower on Low,
   inferred). Cost: 0.6 person-weeks, in the plan.
6. **Pacing in the page build before the worker exists.** Recommended: **no; wait for the worker.** An earlier
   attempt lost frame rate and was reverted; another would cost 2 to 3 person-weeks with an uncertain result. Until
   the worker ships, frames under heavy load stay as uneven as today.
7. **How the page sends changes to the worker.** Recommended: **a copied message each frame** (measured: 0.15 ms
   for 10,000 changed objects). Shared memory would add about 1 person-week and need special server headers on
   every host of a web game.
8. **The editor in a worker too.** Recommended: **no, exported games only.** The editor keeps instant picking and
   gizmos. Cost of yes: 3 to 5 person-weeks.
9. **Android and the worker.** Recommended: **Android keeps the page build until the worker is checked on a real
   Android device** (about a day, not yet scheduled). So Android frames stay unpaced until then.
10. **A simple game running wholly on the new core before d4.** Recommended: **no.** It would bring the worker to
    some 2D games earlier, at 2 to 3 person-weeks and two complete renderers to test for every World.
11. **New public fields.** Recommended: **`Graphics.deviceState` at stage (c)** (so a game can tell the player when
    the graphics device is lost for good, which the core owns from then), **and the new frame stats at (w).** Each
    needs its own decision record. Cost: about 0.5 person-weeks.
12. **Split-screen and picture-in-picture frames in d1.** Recommended: **the core finishes every camera's picture
    in one group.** Cost: 0.5 person-weeks, in the plan. Otherwise such frames pay a second hand-over until d4.

## What is not known yet

- Whether the core's depth can match Babylon's bit for bit (decision 3's test answers it).
- How many of Babylon's draws each pass makes on the samples, which every c2 figure rests on (c2's first task).
- What causes the hand-over's GPU cost.
- Whether a graphics device can be handed to a worker in Edge and WebView2 (expected: no).
- The Ultra tier and the tech demo: the proof did not measure them.

Details: [architecture.md](../design/0827-render-core/architecture.md) §3.2, §4, §11;
[api-and-models.md](../design/0827-render-core/api-and-models.md) §11;
[the merged decisions with both authors' reasoning](../design/0827-render-core/review-revision-architect.md).
