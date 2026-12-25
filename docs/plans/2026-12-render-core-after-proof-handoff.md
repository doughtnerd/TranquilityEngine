# Render core: handoff after the proof stage

Written 2026-12-24 (night) by the proof stage's coordinator, for a fresh session. Check the repository before you
rely on anything here: a handoff is a claim.

## Where things are

- **The proof stage is built, measured and decided.** The owner said go
  ([ADR 0831](../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md)).
- **Branch:** `claude/zen-neumann-0c5df7`, and local `master` fast-forwarded to it. **Nothing is pushed**, and the
  owner has not asked for a push. `origin/master` is behind local `master`.
- **In the product:** every `Graphics.renderCore` switch is off by default (ADR 0829). With them off the engine
  draws as before.
- **Status rows:** [implementation-status.md](../architecture/implementation-status.md), 0827 to 0831.

## Read, in this order

1. [ADR 0831](../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md):
   what the owner decided.
2. [`proof.md`](../design/0827-render-core/proof.md): the report. Section 1 is one page; section 7 is the decisions.
3. [The decisions file](2026-12-render-core-proof-decisions.md), its top two sections.
4. `docs/design/0827-render-core/architecture.md` §3.2 (a staged frame), §7.4 (pacing), §8 (the proof), §11
   (stage order), and `api-and-models.md` §11 (the task table).
5. [The build log](2026-12-render-core-proof-log.md), only for a detail: it is long. Its "Lessons" and "Owner
   decisions" lines are worth the read.
6. [The ground rules](2026-12-render-core-proof-ground-rules.md) for briefs.

## The next step

**Revise the design, then plan the next stage.** ADR 0831 changes the order of an accepted design, so the design
documents come first:

1. **Stage (c) in contiguous groups** (`architecture.md` §3.2 and §11, `api-and-models.md` §11.5). Choose the first
   group of passes that follow one another in the frame, so a frame has one hand-over each way. The shadow passes
   are the obvious candidate: the cascades' instanced casters are already drawn by the core.
2. **The worker and pacing brought forward** (`architecture.md` §4 and §7.4, the stage table §11.1, the options in
   `api-and-models.md` §11.8). Place them as early as their dependencies allow.
3. **The task table and its totals** (`api-and-models.md` §11.3 to §11.7), with the estimate labelled as one.
4. Then `plan-milestone-build` on the revised table, and `run-milestone-build`.

Use `design-subsystem` from its step 6 (two authors, cross-review, rulings) for the revision; the goal, the
survey and the direction are settled.

## Settled: do not reopen

- Path (b): Rust on wgpu in wasm, WebGPU only, one core per page (0827, 0828).
- The ABI's shape: tables in the core's memory, a change log, a frame call, packets. Layout revision 5.
- SIMD is the default; scalar is a measurement arm (owner).
- No quality trade-offs for speed; measure on the built player in Edge, on LudumVitae, on a quiet machine, with
  the change toggled inside one page.
- Forward+ or deferred is decided at stage (d). The ECS's transform arrays stay in JS arrays.
- Model tiers: the strongest model coordinates; Opus is the default for agents; Sonnet or Haiku for lookups and
  simple code. Every agent launch names its model.
- Browser specs run once per milestone, at its end. Navigation code is frozen.

## What the proof found that the design must carry

- **Each hand-over costs about 0.3 ms of GPU time on High** and **0.26 to 0.53 ms of CPU per seam**. Cause of the
  GPU part unknown. A seam without the early submit was built and measured (ruling R57): the cost moves, it does
  not go.
- **The adapter is most of the core arm's page cost** (`apply` 0.58 ms of a 1.39 ms core frame on Night City
  High). It goes only when the core draws a pass itself.
- **High with cascades saves little CPU for one pass** (0.3 to 0.4 ms): preparing the core's frame costs 1.1 ms of
  the 1.8 ms the passes give back.
- **The model was close for extraction** (1.2 ms modelled, about 1.1 measured) and optimistic for one pass on High
  (0.5 to 0.9 modelled).

## Open

- **Never seen on a real device:** a failed seam 1, and the per-cascade fallback mask. Unit-tested only.
- **Not reviewed:** the Rust side, device loss, clusters and static blocks through the core.
- **Missing from the ABI:** a call that releases a texture import slot (needed by stage (b)).
- **Pacing:** tearing and visual judgement need the owner's eyes; the gate's numbers are decided, no check runs
  them yet.
- **`coreSeamMs` cannot say how many seams a frame ran.** The harness reports a range for one seam.
- **The scalar module is not on disk.** Rebuild it before a scalar reading:
  `node native/render/build.mjs --scalar`, with Node on `PATH` (cargo's wrapper calls it).
- **Four engine defects**, drafted in [the tickets file](2026-12-render-core-proof-tickets.md), not fixed. The
  first (the instanced casters' box) changes what the cascade fit sees and should land before more shadow work
  moves into the core.

## Gotchas

- **Node is not on `PATH`.** Default Node 26: `/c/Users/chris/AppData/Roaming/fnm/aliases/default`. The bench
  harness and Playwright need Node 22: `/c/Users/chris/AppData/Roaming/fnm/node-versions/v22.24.0/installation`.
- **Typecheck** needs `NODE_OPTIONS=--max-old-space-size=6144`.
- **The browser suite clears `test-results/`**, where the harness writes. Copy a reading to
  `docs/design/0827-render-core/proof-data/` before running the suite.
- **A wait loop needs a time limit.** One without ran for 11 hours in this build.
- **Known failing, not ours:** Vitest `crowdDraws` and `gi/viewCutFrame` steady-frame allocation tests
  (intermittent); the e2e baseline in `2026-12-render-core-proof-e2e-baseline.txt`; `cameras.spec.ts:52` and
  `three-d.spec.ts` under the test browser.
- **wgpu upstream:** its contribution rules ask for hand-written pull request text and reject AI co-author
  trailers. Nothing goes upstream without the owner.
- **Worktree agents:** tell each to check its top level contains `/worktrees/agent-` and to branch from a named
  commit; remove the worktree and both its branches after the merge.
