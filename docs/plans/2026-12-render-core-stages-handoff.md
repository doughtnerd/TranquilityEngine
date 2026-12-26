# Render core: handoff for the stages after the proof

Written 2026-12-25 by the coordinator that fixed the proof's defects and planned the next stages, for a fresh session.
Check the repository before you rely on anything here: a handoff is a claim.

## Where things are

*(Rewritten at milestone SM3's exit, 2026-12-25.)*

- **Stages (a) and (b) are built: milestones SM1, SM2 and SM3 are done and on local `master`.** Stage (a): plugins
  import only the render interface (audio excepted until task E6). Stage (b): the core's scene tables, lists, LOD,
  occlusion and light lists, behind `Graphics.renderCore` (ADR 0829), every switch off by default. What each wave
  built is in the status document's 0832 row; the readings and reviews are in
  [the build log](2026-12-render-core-stages-log.md).
- **The staging changed on 2026-12-25: [ADR 0834](../decisions/0834-the-render-cores-frame-is-built-whole-behind-one-switch-and-cut-over-once-with-no-further-hand-over-stages.md).**
  No further hand-over stage with Babylon is built. The rest of the core is built as a frame the core draws alone,
  behind `Graphics.renderCore.frame`, checked against Babylon by captured pictures, and cut over once. Milestones SM4
  to SM9 of [the plan](2026-12-render-core-stages.md) are withdrawn; ADR 0832 is partly superseded.
- **The owner's cuts of the same day** (the plan's section 3) bind every later milestone: two timed rows a milestone,
  every default stays off until the cut-over, merge checks once a batch, both browser projects baselined at a
  milestone's start.
- **SM3's exit, on the branch's head:** `npm run typecheck` exit 0; `npm test` 2,006 files, 19,971 tests, none
  failing; `cargo test --workspace` in `native/render` 507 pass, 1 ignored (the 2 GB run, which passes when run);
  `npm run build` exit 0; the browser suite 310 pass, 3 on their retry, 2 skipped; the slow project 52 pass, 5 fail,
  1 on its retry, **the five failing on the commit before the render core's first too** (the log names them).
- **Stage (b)'s two timed rows:** the core's lists are not faster in a frame Babylon draws (Night City at High
  +0.10 ms of renderer CPU, within noise; the tech demo at High +1.63 ms), with the same picture. The data is in
  `docs/design/0827-render-core/stage-b-data/`. No default is on, and under ADR 0834 none will be for the hybrid
  switches.
- **Branch:** `claude/zen-neumann-0c5df7`. Local `master` is fast-forwarded to the branch after each milestone (check
  with `git log master -1`). **Nothing is pushed**, and the owner has not asked for a push or a pull request.

## Read, in this order

1. [ADR 0834](../decisions/0834-the-render-cores-frame-is-built-whole-behind-one-switch-and-cut-over-once-with-no-further-hand-over-stages.md),
   then [ADR 0832](../decisions/0832-the-render-cores-stages-after-the-proof-are-c1-c2-d1-to-d4-then-the-worker-on-an-estimate-that-carries-the-proofs-overruns.md)
   for what still stands of it (its decisions 2, 3, 5, 8 and 9).
2. [The build log](2026-12-render-core-stages-log.md): "Owner decisions", "The owner's cuts and option C" (the sizing
   and which tasks are scaffolding), "Milestone SM3's exit", and "Lessons".
3. [The plan](2026-12-render-core-stages.md) section 3 (the cuts, the checks) and section 12 (gaps G7 to G9).
4. `api-and-models.md` §11.5 and §11.6.1 (the task tables the re-plan reorders) and `architecture.md` §3.2 and §11,
   both still written for the hybrid stages.
5. Both ground-rules files. Every brief points at the stages one.

## The next step

**Re-plan the work after SM3 on ADR 0834** (`plan-milestone-build`), in its own plan document:

1. **Done 2026-12-25: `docs/design/0827-render-core/core-frame.md`** (rulings R70 to R77 in `rulings.md`). It was:
   revise `architecture.md` §3.2 and §11 and `api-and-models.md` §11.5 on to the core frame: the scaffolding-only
   tasks go (C11a, C20, C21, C23, C28, C29, C30, C11b, D30, D25, D28, the gates of d1 to d3); the mixed tasks keep
   their core part (C7a, C9, C17, C22, C24, C16, C7b, D23, D14, D29, W10); class I tasks that were class I only for
   being drawn beside Babylon's leftovers are classed again.
2. Add what ADR 0834 adds: the switch `Graphics.renderCore.frame`; the whole-frame reference harness (Babylon's
   frame against the core frame at seeded views, and a piece's own target where it is not visible yet); the cut-over
   gate; how two timed rows compare the two frames in one page (ADR 0834's first open question).
3. Order it so the core frame is viewable first: frame graph, geometry outputs, a basic opaque PBR colour pass, tone
   map, present; then shadow maps, object kinds, lighting inputs, materials and transparency, anti-aliasing,
   upscaling, post and UI; the worker as soon as the frame graph exists; the editor last.
4. Carry in: layout revision 8's collected items (the log), gaps G7 (lists only in a World with an LOD group), G8 (no
   TypeScript test reaches the null device) and G9 (the core's LOD state cannot be seeded), the core's list-building
   cost to profile once the TypeScript passes are out of the frame, and the few extra draw calls the core's lists
   made on Night City.
5. Baseline both browser projects on the new milestone's base before its first wave.

## Settled: do not reopen

- Everything the after-proof handoff lists as settled (path (b), the ABI's shape, SIMD by default, no quality traded
  for speed, the measuring method, the model tiers, browser specs at milestone end, navigation frozen).
- The stages and their order; the ship rule "no row slower" in its three measures; a row that fails ships off on that
  row; the geometry pass in c2 on C29's condition; the worker built beside (d) from c2; what is not built (ADR 0832
  item 7).
- The plan is held to the calibrated estimate. An overrun is measured against it, and the raw days stay in every
  table.

## Open

- **For the owner, found in SM2:**
  - *A lost GPU device does not recover, with every switch off either.* Babylon's own rebuild throws. C22's 2 days in
    SM4 is far too small: decide the approach before SM4.
  - *One render core a page.* The editor's scene view and a played game can't both use it; settle before any switch
    defaults on in the editor.
  - *The UI's rich text loses the spaces between styled runs about one run in three* (`ui-css.spec.ts:552`; on SM1's
    commit too). Not this build's; proposed as its own task.
  - *The shader graph's preview makes a new GPU device for every graph opened* (154 in one test). An editor
    improvement, not started.
  - Whether agents' commits must carry one trailer (they sign with their own model's).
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
- **Browser processes that each start a 3D scene at the High tier in the same moment can stop each other's frames
  for good** on this machine (Radeon 8060S, driver 32.0.32031.5009): no animation frames, pages responsive, GPU
  processes idle. It needs no shared executable and no engine code on the other side, and it is there on SM1's commit.
  The suite loads pages without the HTTP cache, which took the stalls away (`playwright.config.ts` has the
  measurements; the log's "Milestone SM2's exit" has what was ruled out). Run timed runs and captures one browser at a
  time. A test that is "flaky" in the suite's report passed on its retry: look at why. **Before bisecting a flaky
  failure, measure its rate on the baseline commit with a reproducer:** one clean suite run there is not a rate.
- **Only this worktree's `node_modules` has the Babylon patch.** An agent's worktree resolves the main checkout's, so
  tests that make a `BabylonRenderer` are the coordinator's, on the merged result.
- **A wait loop needs a time limit.** One without ran for 11 hours in the proof.
- **An allocation test that fails in a folder run and passes alone is a defect** in a lower V8 tier, not a flake.
- **The main checkout** (`C:/Users/chris/git/tranquility_engine`, on `master`) holds the owner's untracked files
  (`captures.zip.*`, a bench baseline) and a changed `.claude/launch.json`: leave them. An untracked snapshot that
  differed from the committed one was set aside in `untracked-snapshots-2026-12-17/` there during the last
  fast-forward.
- **72 worktrees are registered,** most of them other sessions'. Remove only the ones you made.
- **wgpu upstream:** its contribution rules ask for hand-written pull request text and reject AI co-author trailers.
  Nothing goes upstream without the owner.
