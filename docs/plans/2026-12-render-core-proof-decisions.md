# Render core proof: decisions made while you were away

For the owner. Newest state first; each entry says what was chosen, why, and how to undo it. The build's full record is
[the log](2026-12-render-core-proof-log.md); what is merged is in
[the status document](../architecture/implementation-status.md) (rows 0827 to 0830).

## Where the build is now (2026-12-24, late night)

- **The proof stage is finished and on your local `master`** (all five milestones, every switch off by default).
  Nothing is pushed.
- **You decided to go ahead** (below, and ADR 0831).
- **Next** is the design's revision and the next stage's plan, in a fresh session (the handoff, under "Needs you").

## Where the build was before your decisions (kept for the record)

- **Milestone 1 (Foundations)** is on your local `master` (not pushed).
- **Milestone 2 (the extraction check): at the line; not merged to master.** Night City High, quiet, 5 paired
  loads a reading. **Renderer CPU:** the last four readings' medians are 1.18, 0.98, 1.24 and (final, after the
  review's fixes) **0.96 ms lower**; over their 20 loads the mean is 1.10 ms and 13 loads are at or over the rule's
  1.0. I told you "1.24, every load over 1.0" after one of them; the fair figure is **about 1.1 ms, with readings on
  both sides of the line**. **Picture:** three of four views pass the harness's rule (the core differs from
  TypeScript no more than TypeScript does from itself); the fourth, where both differences are at the noise floor,
  fails by 21 pixels of 2 million (0.007 % against 0.006 %; it passed in the reading before by more). Every view
  is far inside the record's own bound (13 %). **List time, rule "the moved code 1.8 times faster":** the public
  stat reads 1.60 times; the moved code alone, by temporary timers and one assumption, 2.07 to 2.44 times. **Yours
  to say:** which reading the 1.8 rule means, and whether "at the line" passes. SIMD and scalar read alike on this
  path (the wasm is 0.62 ms of the core's 1.39); by your rule of 2026-12-24 the SIMD build stays the one that ships.
- **The stop rules, on a quiet machine:** culling meets its 1.3 times (5.5 to 11 times the TypeScript with SIMD).
  The write-time rule holds at 10,000 objects in every case after your write-window change (0.78 to 0.87 of an
  in-place write); at 100,000 two cases are over 1.5 (2.41, 2.04), and there an in-place write made at the same
  point of the engine's loop costs as much: it is the order the engine visits its objects in, not the write.
- **Milestone 3 (the seam check): not met, and its GPU line cannot be while Babylon hosts the frame.** Final
  reading, quiet, 5 loads, cascades switch alone. Picture the same on both tiers. Renderer CPU: Low **2.90 ms
  lower**, High **0.32 ms lower** (sd 0.37: at the noise floor). GPU time: **+0.17 and +0.39 ms** (rule: 0.1).
  - *The GPU cost is the hand-over, not the drawing:* the core draws exactly Babylon's instances into each
    cascade; each point where Babylon's commands are submitted early costs the next pass about 0.3 ms. Skipping
    the submit was built and measured: the cost moves onto the core's pass. Why a submit costs that is not known.
  - *All three switches together (what a product would run), final reading:* Low **1.66 ms lower** than all
    off, High **0.23 ms lower** (inside the noise floor); GPU +0.25 and +0.35 ms. On High they save no more than the cascades switch alone: with cascaded
    shadows the big saving of milestone 2 (the virtual shadow maps' caster table) does not exist.
  - *Corrected on the way:* a regression on Low (my first account of its cause was wrong: it was a frame counter
    advanced twice, making every point and spot light's map redraw; fixed); 29 % of frames falling back to
    Babylon whole with all three switches (now about 1 %; the fallback is per cascade).
  - *A shadow defect found on the way, in the engine as it is today (not the proof's; not fixed here):* the
    cascaded shadow fit reads a box of the instanced casters that is refreshed only when their buffer grows. An
    instanced caster that moves beyond that box, on the far side from the light, casts no cascaded shadow until
    the buffer next grows. With every switch off, on master. Confirmed by a probe. **Needs a ticket from you**;
    what I earlier called "a defect in the three-switch path, bounds one frame late" was this.
  - *An independent review of the whole proof found seven defects where the pieces meet* (none where a normal
    frame loses a shadow or a batch): allocations in a steady frame, a doubled pass with two cascaded lights,
    textures never released, three fallback holes. Being fixed (P5h, P7h); the list is in the build log.
- **The start-up hitch I reported was misread, and is corrected:** it is one frame of 21 to 31 ms each time the
  core's host is made (all 16,032 rows of Night City built once), not 29 frames. The measurement station makes a
  new host every 30 frames, which is what my timers summed. A product makes one host. Fixed on the way: a host
  made again waited 2 to 3 frames for nothing (an import of a module already loaded); now none.
- **Milestone 4 (the worker and pacing):** built and measured idle. Pacing: under a GPU load of 1.5 refresh
  periods, frame interval p99 40 ms paced against 80 ms unpaced. The packet: 10,000 changed rows cost the page
  0.15 ms at the median (target 0.3) and 0.37 to 0.39 ms at p99. **Nobody watched the screen:** tearing and how
  the two modes look are yours to judge (`node spikes/render-core/worker/run.mjs`).
- **Models:** agents run on Opus since your instruction; surveys and lookups on Sonnet.

## Decided by you, 2026-12-24 (night)

"I agree with your recommendations", on the proof report's seven decisions. Recorded in
[ADR 0831](../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md)
and in section 7 of [`proof.md`](../design/0827-render-core/proof.md):
1. Check 1's CPU saving (about 1.1 ms against 1.0) is recorded as "between", not a pass.
2. The 1.8 line is read on the moved code: met.
3. The picture rule compares against the baseline's largest value over the loads. Built; the final reading passes.
4. Check 2's GPU line does not gate.
5. `coreSeamMs` is a public frame stat. Built; **one seam costs 0.26 to 0.53 ms of CPU and fails its 0.1 ms line.**
6. The pacing gate: at most 1 % of time in frames over twice the median, p99 within 5 % of the median.
7. **Go**, with passes moved in contiguous groups with few seams, and the worker and pacing brought forward.

## Needs you

- **Pushing.** The proof is on your local `master` and on `claude/zen-neumann-0c5df7`. Nothing is pushed; say so
  if you want it.
- **Four engine defects found on the way, outside the proof:** drafts in
  [the tickets file](2026-12-render-core-proof-tickets.md) (the instanced casters' box in the cascaded shadow fit;
  `gi.reflectionTrace` in the test browser; mirrored instances; `npm run build`'s declarations step). File them
  where you track work.
- **Next: the design's revision, then the next stage's plan**, in a fresh session:
  [the handoff](2026-12-render-core-after-proof-handoff.md).
- **Settled since, and no longer waiting on you:** the write-window change (built, ruling R55); the seam's frame
  stat (decided and built, above); `npm run build` and the shader in the test browser (in the tickets file).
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

19. **The core's host is kept idle when every switch is off, in an engine that shares its device** (ruling R56;
    P7b part 2's agent built it, I accepted it). *Why:* flipping the switch at run time (the seam station does,
    every 30 frames) otherwise makes a new host each time, and its frames are never ready. *Cost:* moving
    renderers still write their matrices into the idle host on off frames. *Undo:* in
    `BabylonRenderer.coreFrame`, dispose the host whenever no switch is on (drop the `sharedDeviceOf` test).

20. **Seam 0 without a flush where it is safe (ruling R57), and a mark for batches Babylon keeps (R58).** *Why:* the
    GPU cost check 2 measures is the early submit, not the core's drawing. *Undo:* always flush at seam 0
    (`coreCascades.ts`); drop the mark (the passes draw every listed batch again).
