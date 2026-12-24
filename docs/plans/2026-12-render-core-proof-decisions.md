# Render core proof: decisions made while you were away

For the owner. Newest state first; each entry says what was chosen, why, and how to undo it. The build's full record is
[the log](2026-12-render-core-proof-log.md); what is merged is in
[the status document](../architecture/implementation-status.md) (rows 0827 to 0830).

## Where the build is (2026-12-24, during the night)

- **Milestone 1 (Foundations)** is on your local `master` (not pushed).
- **Milestone 2 (the extraction check)** is in progress on the branch: the scene tables and the host are merged; the
  writer's rows are being rebuilt to the design's (decision 8); culling is being built.
- **The write-time stop rule holds:** writing a moved row through the log costs 1.28 to 1.35 times an in-place
  write (the limit is 1.5), on a quiet machine. The figure covers the writer's call, not yet the adapter's whole
  path to it; that is being added.
- **Milestone 4 (the worker and pacing), first half measured on the idle machine:** presenting from a worker works
  under Tauri and in Edge with one frame of latency added; under a GPU load of 1.5 refresh periods, pacing holds the
  frame interval's p99 at 40 ms against 80 ms unpaced, at the same 31 frames a second, and keeps the page's own
  thread at 50 a second (unpaced it falls to 40). The table is in the log. **Nobody watched the screen:** tearing
  and how the two modes look are yours to judge (`node spikes/render-core/worker/run.mjs`). The packet half is being
  built. These are the numbers for your stability gate (item O3).

## Needs you

- **The write-time stop rule: read this one.** The rule's own measure holds: writing a moved row through the mask
  and the log costs no more than 1.35 times an in-place write (limit 1.5). A wider measure, added after a review,
  does not hold everywhere: the adapter's whole path costs 1.43 to 1.93 times an in-place write (measured on a busy
  machine; a quiet rerun is owed), because a moved renderer's matrix is copied twice, once into a queue when the
  engine moves it and once into the table when the frame's write window opens. I did not stop the track
  (decision 12): the design's fallback for this rule, a ring, is the same queue and would cost the same copy. The
  remedy is to open the write window before the World is synced, which removes the queue; about a day (est.), and
  it changes one function of the core's interface. In time: 0.04 ms a frame for 1,000 moved renderers, 0.8 ms for
  20,000. **Your call:** make the change now, at the next stage, or not at all.

- **`npm run build` fails on master, before this work:** its last step, the engine library's type declarations, gives
  641 errors in four Babylon UI files (`uiDrawnControl.ts`, `uiControls.ts`, `uiCanvasControl.ts`,
  `uiTextBlock.ts`). Checked on `origin/master` in a scratch checkout: the same errors. Left alone: it is outside
  this build. Typecheck, the player and the editor build.
- **A global-illumination shader does not compile in the test browser:** `gi.reflectionTrace` (a compute pipeline)
  fails under Playwright Chromium's FXC, on master as on this branch. The validation errors repeat every frame, the
  editor's 3D view crawls, and `three-d.spec.ts` and `cameras.spec.ts:52` fail about a third of the time. Outside
  this build; not touched.
- **Your main checkout's `master` moved (decision 4):** delete `node_modules/@babylonjs/core` and run `npm install` once. The
  Babylon patch changed, and the patch tool cannot apply it over the already-patched package.

## Decisions

1. **Rulings R38 to R45** (`docs/design/0827-render-core/rulings.md`), answering the second wave's review: the scene
   module owns every table's memory; row tables and lists are told apart; one log a row table; frees take effect at
   the start of `plan()`; the host re-acquires its views after every `frame_begin`. *Why:* the design's two
   documents and the code's stub comments disagreed, and the scene-tables task cannot start on a disagreement.
   *Undo:* a later ruling; nothing is built on them until ABI revision 1.
2. **A cold pass before the measured passes of the bench** (`--cold`, default 1). *Why:* the A/A runs showed the
   first pass's slow frames landing on one arm (p99 2 to 14 ms one-sided, p50 up to 0.3 ms). After it the paired p99
   is centred. *Undo:* `--cold 0`.
3. **The rustc wrapper remaps the standard library's sources** (`native/rustc-wrapper.mjs`). *Why:* this machine's
   toolchain has `rust-src`, and the modules rebuilt this wave carried a home path. *Undo:* revert commit
   `6d0917c34` and rebuild the animation and render core modules on a toolchain without the component.
4. **Milestone PM1 (Foundations) is on your local `master`**, by a fast-forward in the main checkout
   (`C:\Users\chris\git\tranquility_engine`) to `3b9dfaa97`, under your standing instruction (each milestone is
   merged when its checks pass). Nothing was pushed. Your local `master` was at `4a3879736`, 115 commits behind
   `origin/master`, so the fast-forward also brought those in. Your uncommitted change (`.claude/launch.json`) and
   untracked files are as they were; nothing was running from that checkout. *Undo:* in the main checkout,
   `git reset --keep 4a3879736`. *To do there once:* delete `node_modules/@babylonjs/core`, then `npm install`.
5. **ABI revision 1 before the scene tables** (rulings R38 to R45 as layouts; one new version hash). *Why:* the
   plan's first layout revision was set for wave 5; the review showed the scene-tables task could not start without
   it. *Undo:* revert the merge `f9716523c`.
6. **The worker check (P8) started a wave early, split in two.** Part A (the surface on an `OffscreenCanvas`,
   presenting from a worker, cross-origin isolation under Tauri, the pacing measurement) runs beside the scene
   tables; part B (packets of changed rows) waits for them, as the plan's dotted edge says. *Why:* part A touches no
   file the scene tables touch, and the night is long. *Undo:* nothing to undo; the branch `proof/p8-worker` merges
   only after review.
7. **One leaf not run as a leaf** (`handles.rs`, half a day): the lead writes it. *Why:* a leaf's round trip costs
   more than the file.
8. **The scene writer is reworked to the design's row, not the design to the writer** (task P3b, about a day and a
   half of the reserve (est.)). The first build wrote one row for each Babylon thin drawable, which exists only
   after the TypeScript walk over every renderer has run; the design's row is one a renderer's mesh with the batch of
   every LOD level, so the core can choose rows itself and the walk can go. *Why:* check 1's saving is that walk;
   with the first build's rows it would still be paid. *Undo:* nothing shipped depends on it; the first build is
   the merge `936e07636`.
9. **The view feed is added to P3b.** No task of the plan wrote the view rows, the per-view answers or the pass
   rows (found by the wave 3 review). *Why:* culling and batching read them. *Undo:* none needed.
10. **The plan's first layout revision is made inside P3b, additions only,** instead of by the coordinator at the
    start of wave 5. *Why:* the agent rewriting the writer is the one who learns which columns are missing (how a
    crossfade's batch is named, the cluster flag). *Undo:* revert its commit to `render-abi/src/tables.rs`.
11. **Who builds the shadow cascades' draw ranges (ruling R46), and the caster task started early.** The batch stage
    builds the lists of the camera views and of all shadow casters; the caster stage, which runs after it, builds
    the per-cascade lists, because their split into still and moving casters needs flags only that stage has.
    *Why:* an open question from the first review, and settling it lets two tasks run side by side. *Undo:* a
    later ruling before either task merges; after that, a move of one function between two stages.
12. **The track went on past the wider write-time figure** (see "Needs you"). *Why:* the rule as the design wrote
    it is met; the overage is a second copy that the rule's own fallback would not remove; stopping would have
    held batching, the draw lists and check 1 for a cost of microseconds at Night City's counts. *Undo:* nothing
    to undo; say stop, and the tasks after P4b wait for the write-window change.
13. **How the core draws the shadow cascades beside Babylon (rulings R48 to R51).** The core draws every instanced
    caster; Babylon's own shadow pass stays on for what the core has no rows for (the skinned walkers, clusters,
    transparent casters), drawing into the same layers between two short core passes. Babylon still computes the
    cascade matrices. *Why:* the proof has no skinning in the core, and dropping the walkers' shadows would change
    the picture. **What it means for check 2:** the saving is the instanced casters' share of the pass, not the
    whole pass, because Babylon's pass still runs each frame. *Undo:* rulings before the second half is built.
    **For you, not built:** a debug view that shows one cascade's depth in the product would be public API; the
    proof compares depths in its own spike page instead.

