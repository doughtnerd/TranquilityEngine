# 0834. The render core's frame is built whole behind one switch and cut over once, with no further hand-over stages

- **Status:** Accepted (owner, 2026-12-25: "I see, yes. Switch to c", on option C of the sizing below; earlier the same
  day: "I still want full migration to our renderer. I just don't want to waste time unnecessarily")
- **Date:** 2026-12-25
- **Deciders:** Chris Carlson
- **Supersedes:** 0832 in part (decisions 1, 4, 6 and 10, and decision 7's "a game running wholly on the core before
  d4"; decisions 2, 3, 5, 8 and 9 stand as amended below)
- **Amends:** 0831 (no more passes move in groups), 0829 (one more developer switch)
- **Related:** 0827, 0828, 0830, 0833, 0010

## Glossary

- **Hand-over:** the point in a frame where one renderer stops recording GPU work and the other starts (ADR 0832).
- **Hybrid frame:** a game frame both renderers draw: Babylon most of it, the core some passes, with a hand-over pair
  between them. Stages c1 to d3 of ADR 0832 were each a hybrid frame with more of it in the core.
- **Scaffolding:** work that exists only because a frame is hybrid: the hand-overs, keeping Babylon's caches and
  targets in step with the core's, falling back to Babylon pass by pass, a gate against Babylon at every stage. None
  of it is in the engine once Babylon is gone.
- **Core frame:** a game frame the core draws alone, from the scene tables to the picture on screen. Babylon draws
  nothing in it.
- **Cut-over:** the change of the default from Babylon's frame to the core frame.
- **Row:** one sample at one quality tier on the reference machine.

## Context

ADR 0832 moves the frame to the core one stage at a time (c1, c2, d1 to d4), Babylon and the core sharing every game
frame until d4. Stage (a) is done and stage (b), the core's lists, is built behind `Graphics.renderCore` and at its
gate (milestone SM3 of `docs/plans/2026-12-render-core-stages.md`).

The owner asked what could be cut to go faster, and to size the hybrid stages' scaffolding. The sizing (2026-12-25,
from `api-and-models.md` §11's task tables; every figure an estimate):

- **What remains after SM3:** about 540 raw days (108 person-weeks), 182 person-weeks with ADR 0832's factors.
- **Of that, scaffolding:** about 80 raw days, 36 person-weeks calibrated, a fifth of what remains. 46 raw days are
  tasks that are scaffolding only (the stage gates of c1 to d3, C20, C21, C23, C28, C29, C30, D25, D28, D30); 34 are
  the scaffolding share of tasks that are part core work (C7a, C9, C17, C22, C24, C16, C7b, D23, D14, D29, W10), split
  by judgement.
- **It is the most expensive kind of work:** two thirds of it is "work that meets Babylon's frame", the class the
  proof overran by 3.4 and 3.75 times.

Two readings from stage (b)'s gate bear on it. With the core's lists on, Night City at High draws the same picture and
is not faster (CPU +0.10 ms, within noise; list building +0.88 ms), because the TypeScript visibility passes still run
beside the core's until a later stage. And c1's cascades measured about 2 ms on Night City Low, noisy. A hybrid stage
on its own pays little; what pays is the frame without Babylon.

## Decision

**1. No further hand-over stage is built.** From SM3's exit, a game frame is drawn wholly by Babylon or wholly by the
core. The rest of the core's frame is built as the core frame, not as passes moved into a hybrid frame.

**2. One developer switch selects the core frame: `Graphics.renderCore.frame`** (a fourth field of ADR 0829's object,
`false` by default, read when a World's renderer is created, experimental as the others are). With it on, the World
draws the core frame on the core's device and Babylon draws nothing in that World's game frame. Until the cut-over it
is a developer switch only: a World holding something the core frame cannot draw yet draws without it and the engine
says so once on the console. There is no falling back to Babylon inside a frame.

**3. The order makes the core frame viewable early.** First: the frame graph, the geometry outputs, a basic opaque
PBR colour pass, the tone map and present, so simple samples show a picture. Then, each checked against Babylon as it
lands: shadow maps; the remaining object kinds; the lighting inputs (clusters, decals, the distance field, GI,
ambient occlusion, virtual shadow maps, fog); the remaining materials and transparency; anti-aliasing, upscaling, the
post chain and game UI. The re-plan orders the tasks; it reorders ADR 0832's table, it adds no object kind or effect.

**4. The check against Babylon is by captured pictures.** A whole-frame reference harness draws the same sample at
the same seeded views with Babylon's frame and with the core frame and compares them under the proof's picture rule
(`tools/render-core-proof/picture.mjs`); where a piece is not visible yet (a lighting input before its material
reads it), its own target is compared (depth, a shadow map, the occlusion term). Every piece lands with captures of
the scenes that exercise it.

**5. One cut-over, one gate.** ADR 0832's "no row slower" (its decision 3, unchanged in what it measures) and the
picture rule are met on every row of the full table before the default changes, a row at a time: a row that fails
keeps Babylon's frame until it passes. Before that, each milestone times two rows as a tripwire (the owner's cut of
the same day; the plan's section 3). Babylon leaves a game build when every row has passed.

**6. What is built stays, with no more work on it.** Stage (b)'s scene tables, lists, LOD, occlusion and light lists
are what the core frame draws from. The hybrid switches (`extraction`, `casterFeed`, `cascades`) stay developer
switches until the core is the only renderer; no default turns them on, so ADR 0832's decision 6 and task B19's
default table are withdrawn, and B14's full table is not run.

**7. The worker no longer waits for Babylon to leave.** ADR 0832's reason for holding it back was a hybrid frame's
one device on one thread. The core frame has no Babylon on its device, so the worker hosts it as soon as the frame
graph exists, and pacing is checked on the core frame itself, not on a test frame kept beside it (ADR 0832's
decision 5, simplified; task W10's per-step share goes).

**8. Device loss in the core frame is the core's alone:** the owner makes a new device and the core rebuilds its
resources; Babylon's restore is not part of it. `Graphics.deviceState` (ADR 0833) reads the same.

**9. Unchanged:** the editor moves last (stage (e)); Android keeps the page build until the worker is checked on a
device; the calibration method of ADR 0832's decision 2, with the total re-derived by the re-plan; no quality or
feature is dropped.

## Alternatives considered

- **Keep ADR 0832's stages.** Every stage ships behind its own gate and a failure is easy to place. It builds about
  36 person-weeks (estimate) of code that is deleted at d4, for interim gains the readings above put at little.
- **Finish c1 as planned, then one cut-over (option B).** Keeps the cascade seam already built in use. Saves 13 to 19
  person-weeks against 21 to 28 (estimates); the difference is c1's remaining scaffolding.
- **Keep c1 and c2 hybrid, one cut-over for d1 to d4 (option B2).** The smallest change; saves 8 to 13.
- **A fallback to Babylon per object kind inside the core frame.** It is the scaffolding again under another name.

## Consequences

**Positive**
- About 21 to 28 person-weeks less work (estimate, net of the harness and a larger allowance for the cut-over); 13 to
  17 if work keeps coming in near its raw days, as it has since the proof.
- No depth agreement between two renderers, no shared device, no cache kept in step: the problems of ADR 0832's
  decision 4 and its tasks C29 and C30 do not arise.
- The worker and frame pacing can be built on the real frame early.
- Device loss recovery needs no part of Babylon.

**Negative / costs**
- No speed-up ships until the cut-over.
- One gate at the end decides every row; a row that is slower there is found late. The two timed rows a milestone
  are the early warning.
- A failure is harder to place than in a frame that changes one pass at a time; the captures of each piece's own
  target are what places it.
- Two whole renderers exist for games until the cut-over, and a developer who turns the switch on sees an
  unfinished frame.
- The cascade seam, the caster feed and the per-stream uploads from the core's lists (wave 5) are not on the path to
  the product.
- The design documents and the plan from SM4 on are revised (a few days).

## Deprecates

In the plan: milestones SM4 to SM9 of `docs/plans/2026-12-render-core-stages.md` as written, tasks B19 and the
scaffolding-only tasks listed in the context, and the stage gates of c1 to d3. In the product: nothing now; the
hybrid switches and their code go when the core is the only renderer.

## Open questions

- How the two timed rows compare a core frame with Babylon's inside one page (the switch is read when a World is
  made; the harness may need two Worlds or a World made again).
- How much of the "beside Babylon's leftovers" overrun disappears with the scaffolding (up to 19 person-weeks more,
  unproven).
- Whether the harness and the cut-over allowance are sized right; nothing in the documents sizes them.
- The order of the worker against the first viewable frame.

## References

- The sizing: `docs/plans/2026-12-render-core-stages-log.md`, "The owner's cuts and option C" (2026-12-25)
- `docs/design/0827-render-core/api-and-models.md` §11 (the task tables, the classes R, I and M);
  `architecture.md` §3.2 and §11 (the stages and their gates), to be revised by the re-plan
- ADR 0832 (the stages this replaces); `docs/plans/2026-12-render-core-stages.md` section 3 (the owner's cuts)
