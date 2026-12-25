# Render core: handoff for the stages after the proof

Written 2026-12-25 by the coordinator that fixed the proof's defects and planned the next stages, for a fresh session.
Check the repository before you rely on anything here: a handoff is a claim.

## Where things are

- **The proof stage is built, measured and decided;** the owner said go (ADR 0831) and accepted the revised stages and
  their calibrated estimate (ADR 0832): about 237 person-weeks remaining (219 to 281) plus 28 of reserve, estimates.
- **The fix round after the proof is done.** `npm test`: 1,940 files, 19,472 tests, none failing. The browser suite:
  309 pass, 1 skipped, none flaky, 6.2 minutes. `npx tsc --noEmit` clean. All on `48f9ddb28`.
- **Milestone SM1 (wave 1, the pilot) is done** and on local `master`: A1, B1 with layout revision 6, B22, seams T3
  and T4, and the smoke spec (T7). Its checks and readings are in [the build log](2026-12-render-core-stages-log.md).
- **Branch:** `claude/zen-neumann-0c5df7`. Local `master` is fast-forwarded to the branch after each round (check with
  `git log master -1`). **Nothing is pushed**, and the owner has not asked for a push or a pull request.
- **In the product:** every `Graphics.renderCore` switch is off by default (ADR 0829).
- **The build plan for what is next is written and reviewed:** [the plan](2026-12-render-core-stages.md),
  [the tree](2026-12-render-core-stages-tree.md), [the ground rules](2026-12-render-core-stages-ground-rules.md).
  **Wave 2 is next** (the log says what has been launched and merged since).

## Read, in this order

1. [ADR 0832](../decisions/0832-the-render-cores-stages-after-the-proof-are-c1-c2-d1-to-d4-then-the-worker-on-an-estimate-that-carries-the-proofs-overruns.md).
2. [The plan](2026-12-render-core-stages.md): section 2 (state), 3 (shippable and the default flips), 5 (the two
   chains), 7 and 8 (who writes which file, the seams), 10 (waves 1 to 6).
3. [The tree](2026-12-render-core-stages-tree.md) section 2 (the collision audit) before you write any brief.
4. Both ground-rules files. Every brief points at the stages one.
5. `api-and-models.md` §11.3 to §11.5 for the tasks you are about to launch; `architecture.md` §3.2 and §11.1 for
   what a gate measures.
6. [The proof's log](2026-12-render-core-proof-log.md), only its "Lessons" lines and its last section (the browser
   suite's round), for what went wrong last time.

## The next step

`run-milestone-build` on the plan, from **wave 2** (fourteen tasks; the plan's section 10 gives their files and the
launch order). The log's "Seams T3, T4 and T7" entry lists what each wave 2 task must know (the choices the seams made,
the exports rule). The steps below were wave 1's and are done:

1. Start the build log, `docs/plans/2026-12-render-core-stages-log.md`, with the baseline above.
2. Write the three briefs from the tree's rows and the ground rules; name each agent's model (Opus for A1 and B1,
   Sonnet for B22), its base commit, its files and its scratch directory.
3. After the merge: seams T3 and T4 (the module stubs with the stage outputs; the handle pools and results reader
   moved out of `CoreHost.ts`, then its signatures), the smoke spec's first case (T7), the pilot's measures (plan
   §11), then wave 2.
4. Record 0833 (`Graphics.deviceState`, a field and no event) was **accepted by the owner on 2026-12-25**. Nothing of
   it is built; the owner asked whether it is needed now, and it is not: build C13 beside the loss recovery (C22).

## Settled: do not reopen

- Everything the after-proof handoff lists as settled (path (b), the ABI's shape, SIMD by default, no quality traded
  for speed, the measuring method, the model tiers, browser specs at milestone end, navigation frozen).
- The stages and their order; the ship rule "no row slower" in its three measures; a row that fails ships off on that
  row; the geometry pass in c2 on C29's condition; the worker built beside (d) from c2; what is not built (ADR 0832
  item 7).
- The plan is held to the calibrated estimate. An overrun is measured against it, and the raw days stay in every
  table.

## Open

- **For the owner** (plan §12): O-1, the lists on by default where B14 measures them faster (SM3); O-2, whether the
  desktop editor beside an exported desktop game freezes either (the two-browser stall below); O-3, an aarch64
  machine or CI job for C14's tests; O-4, record 0833.
- **B7 keeps the TypeScript list builders** (plan §3, G5): they are the off arm until d4. The task table's B7 row
  carries the note.
- **A gap in the task table (G1):** five plugin files that import Babylon are in no stage (a) task. The plan places
  two (A5, A7) and leaves audio's three to E6 with an allowance in A10's guard.
- **Never seen on a GPU:** B21's fix to the instanced casters' box; a failed group and the per-layer `leave` (C22).
- **`lightingVirtualSteadyFrame`** failed its steady-frame allocation check in 2 of an agent's 9 folder runs during
  the fix round and in neither whole run since. `lod-fade.spec.ts:92` failed once under DXC and not since. Watch
  both.
- **ADR 0832 item 9:** the worker's frame stats need their own record before (w).

## Gotchas

- **Node is not on `PATH`.** Default Node 26: `/c/Users/chris/AppData/Roaming/fnm/aliases/default` (Vitest, `tsc`,
  scripts). Playwright and the bench harness need Node 22:
  `/c/Users/chris/AppData/Roaming/fnm/node-versions/v22.24.0/installation`.
- **Typecheck:** `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit`. The browser suite's build does not
  typecheck: run it after every edit to editor or engine source.
- **The browser suite** runs Playwright's full Chromium with DXC on this machine, 8 workers, one retry
  (`tests/e2e/README.md`). Give it its own `E2E_PORT`. It clears `test-results/`: copy a reading out first.
- **Two browser processes of one executable that each play a 3D game at the High tier stop each other's GPU process
  for good** on this machine (Radeon 8060S, driver 32.0.32031.5009). Chromium beside Edge does not. Run timed runs
  and captures one browser at a time. A test that is "flaky" in the suite's report passed on its retry: look at why.
- **A wait loop needs a time limit.** One without ran for 11 hours in the proof.
- **An allocation test that fails in a folder run and passes alone is a defect** in a lower V8 tier, not a flake.
- **The main checkout** (`C:/Users/chris/git/tranquility_engine`, on `master`) holds the owner's untracked files
  (`captures.zip.*`, a bench baseline) and a changed `.claude/launch.json`: leave them. An untracked snapshot that
  differed from the committed one was set aside in `untracked-snapshots-2026-12-17/` there during the last
  fast-forward.
- **72 worktrees are registered,** most of them other sessions'. Remove only the ones you made.
- **wgpu upstream:** its contribution rules ask for hand-written pull request text and reject AI co-author trailers.
  Nothing goes upstream without the owner.
