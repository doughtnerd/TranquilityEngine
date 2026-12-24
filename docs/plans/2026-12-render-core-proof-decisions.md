# Render core proof: decisions made while you were away

For the owner. Newest state first; each entry says what was chosen, why, and how to undo it. The build's full record is
[the log](2026-12-render-core-proof-log.md); what is merged is in
[the status document](../architecture/implementation-status.md) (rows 0827 to 0830).

## Where the build is (2026-12-24, morning)

- **Milestone 1 (Foundations)** is on your local `master` (not pushed).
- **Milestone 2 (the extraction check): every piece is merged, and the first real measurement does not pass yet.**
  On Night City High (5 loads, quiet machine, TypeScript and core paired in one page) the core arm is **1.88 ms
  slower** in renderer CPU where the rule needs it 1.0 ms faster. A profile attributes it to three defects, none
  the design's: (1) the core's lists were drawn as 200 extra draws a frame (about 2.4 ms of draw encoding, more
  than the 2.3 ms of TypeScript list work the switch removes); (2) the core's `plan` costs about 1.5 ms because a
  moving camera makes it walk every row of every pass; (3) a per-instance loop left in the feed (0.5 ms). And
  the virtual shadow maps' caster table (1.5 ms of TypeScript) is not moved yet. **Building now:** a fix for each
  (three agents), then the measurement again. The table and the diagnosis are in the log under "Check 1, the
  first reading".
- **The stop rules, on a quiet machine:** culling meets its 1.3 times (5.5 to 11 times the TypeScript with SIMD;
  1.8 to 3.4 without, 1.29 in one cell). The write-time rule holds by its own measure (the writer is faster than
  an in-place write, 0.67 to 0.90) and not by the wider one (the adapter's whole path, 1.36 to 2.58): your item
  below, with these figures.
- **Milestone 3 (the seam check):** the core's half is merged. On the GPU (Edge, this machine) the core draws
  three shadow cascades into Babylon's own shadow map and they equal Babylon's **bit for bit**, and Babylon's
  material samples what the core wrote (I reran both proofs at the merge). The measurement station is merged and
  smoke-run. Left: the Babylon-side switch, which starts when the fixes above are merged (same files).
- **Milestone 4 (the worker and pacing):** both halves merged and measured idle. Pacing: under a GPU load of 1.5
  refresh periods, frame interval p99 40 ms paced against 80 ms unpaced at the same 31 frames a second. The
  packet: 10,000 changed rows cost the page **0.15 ms at the median (target 0.3) and 0.37 to 0.39 ms at p99**,
  under Tauri and in Edge; through shared memory instead, 0.13 ms less. **Nobody watched the screen:** tearing
  and how the two modes look are yours to judge (`node spikes/render-core/worker/run.mjs`). These are the numbers
  for your stability gate (O3).

## Needs you

- **The write-time stop rule: decided 2026-12-24.** You said: "Yes, make the write-window change now". The
  core's write window will open before the World is synced, so a moved renderer's matrix is written once, straight
  into the core's table, and the adapter's queue goes. It is task **P3c** in the log; it starts when the two fixes
  in flight are merged (it changes files they hold) and lands before the measurements of record. The figures that
  led here: the adapter's whole path cost 1.36 to 2.58 times an in-place write (limit 1.5) because of the second
  copy; 0.04 ms a frame for 1,000 moved renderers, 0.8 ms for 20,000.

- **A frame stat for the seam (a yes or no).** Check 2 has a criterion the public frame stats cannot show: "one
  seam costs at most 0.1 ms". The core measures it, but nothing public carries it, and a new field on
  `Graphics.frameStats` is public API, so I did not add one. *Proposal:* one field, `coreSeamMs` (the CPU time of
  the core's passes inside Babylon's frame, 0 when the core draws nothing), under a record like 0830's. Until
  then the seam's cost is read from a CPU profile run, which is less exact, and the station prints "not measurable
  yet" for that line. The same goes for a count of which casters each side drew.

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
14. **The order of instances inside a batch, and one motion vector (rulings R52, R53).** The core lists a batch's
    instances in the order their renderers were made; Babylon's adapter lists them in the order it happened to make
    each level's drawable, which depends on where the camera has been. Same instances, different order: no effect
    on opaque batches; a blended instanced batch could differ and the picture check covers it. And an instance
    whose level switches while it moves keeps its real motion in the core, where the adapter gives it none for one
    frame. Both stand as the core's. *Undo:* the rulings, before P5's picture check.
15. **P5 went to a strong agent** where the plan's tree has a mid one. *Why:* the mid-level writer of wave 3 had to
    be reworked, and P5 edits the adapter's two hottest files. Cost only; nothing to undo.
16. **A mirrored instance in a shadow cascade (ruling R54).** The core draws a mirrored instance (negative scale)
    with its faces the right way round. **Noticed, not fixed:** Babylon's adapter draws mirrored thin instances
    inside out today, in shadows and in the view, because Babylon takes the winding from the mesh and never from
    an instance. Night City has none that were found. It is a defect outside this build; say if you want a ticket.

17. **A frame drawn from the core's lists does not run the frustum cull** (P5c). *Why:* with `extraction` on, the
    lists follow the visibility the TypeScript side already decided, and nothing else reads the cull's result, so
    it was 0.05 to 0.1 ms a frame spent for no reader. The cull itself, and its measured speed-up (the stop rule),
    are unchanged for any frame that asks for it. *The report must say:* culling is not on check 1's path.
    *Undo:* `culls()` in `render-core/src/cull/mod.rs` returns true.
18. **The write window (your decision) was built as R55, smaller than first sketched:** `frame_begin` keeps its
    signature; a new non-growing call opens the window at the first write after a plan. *Why:* the sizes
    `frame_begin` needs only exist after the World's sync, so it could not move ahead of it. *Undo:* revert merge
    `0d615344e`.

