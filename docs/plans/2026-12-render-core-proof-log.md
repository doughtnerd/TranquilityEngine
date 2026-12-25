# Render core, proof stage: the build log

The coordinator's log for [the plan](2026-12-render-core-proof.md): each wave's merges, review findings and their
fixes, what the wave cost, every measurement with its raw file, and every gate raised with the reason.

## Planning (2026-12-23)

- The plan and the tree were written, then reviewed by a fresh agent: 23 findings (4 blocking, 12 major, 7 minor),
  all answered in the plan's section 13. Six were spot-checked against the repository and held.
- The design was corrected in four places: ruling R32 (the seam check is measured where cascades are drawn), ruling
  R33 (seven points from the plan and its review), the wgpu pin (api §7.3), and the proof's file layout (api §8).
- The owner pushed the wgpu v31 backport to the fork and pinned it (owner item O1).
- Nothing was built or measured. No typecheck, test or e2e run was made for this plan.

## Owner decisions

Quoted where a brief must state them as requirements.

- **2026-12-23, the wgpu pin:** "push the v31 backport branch to my fork and pin it". Done: `doughtnerd/wgpu`,
  `572386141d498821ceefde9d134a6e3cc5ba49a7`.
- **2026-12-23, O2 and O5:** asked whether to write record 0829 for the developer switch on `Graphics` and to merge
  each milestone to master as it passes its checks, the owner answered "Both items are fine. Start building".
  So: ADR 0829 is accepted; **each milestone is merged to master when its exit check and the milestone checks pass**
  (a standing instruction: no further ask for PM1 to PM5). Pushing was not asked for and is not covered.
- **2026-12-23, browser specs:** "You don't need to run browser specs until milestone end". So: Playwright runs
  once a milestone, before its merge to master, and not at wave reviews or for a single task.
- **2026-12-23, the moved code's time:** asked whether to add a frame stat under a new record, the owner answered
  "Yes, add the frame stat under record 0830". Done: `Graphics.frameStats.drawListsMs` (ADR 0830). The bench
  contract (seam S5) reads the moved code's time from it; the core's own stage times stay internal.
- **2026-12-24, unattended:** "Build through the night. I'll check in tomorrow". So: the build carries on without
  asking; choices follow the design and are numbered in
  [the decisions file](2026-12-render-core-proof-decisions.md), each with how to undo it. A stop rule of the plan
  (P3's write time, P4a's speed-up) still stops that track for the owner; the tracks that do not depend on it go on.
  No new dependency and no public API without the owner; nothing is pushed.

- **2026-12-24, on SIMD:** "One note, unless it's a significant slowdown, we should always prefer simd". The
  `simd128` build is the one that ships; scalar stays a measurement arm and a test oracle. A reading in which SIMD
  equals scalar is a fact about that path and no reason to choose scalar. Quoted in every later brief that touches
  `native/`.

- **2026-12-24, on the proof's report** (the seven decisions of `proof.md` §7, put to the owner with a
  recommendation each): "I agree with your recommendations". So: (1) check 1's CPU line is recorded as "between",
  not a pass; (2) the 1.8 line is read on the moved code; (3) the picture rule compares against the baseline's
  spread over the loads; (4) check 2's GPU line does not gate, and shapes the plan; (5) a public frame stat
  `coreSeamMs`, a developer stat like `drawListsMs`; (6) the pacing gate: at most 1 % of time in frames over twice
  the median, p99 within 5 % of the median; (7) **go**, with passes moved in contiguous groups with few seams and
  the worker and pacing brought forward. Record **0831**. With it the owner agreed to what the coordinator said it
  would do next: merge milestones 2 and 3 to local `master` (switches off by default), write the record, plan the
  next stage in a fresh session with a handoff, draft the two engine tickets. Pushing was not asked for.

## Gates

| Gate | Kind | Value |
|---|---|---|
| Check 1: renderer CPU saved, moved code's speed-up | the record's pass rule (ADR 0827) | 1.0 ms; 1.8 times |
| P3's write time | the design's stop rule | at most 1.5 times the spike's in-place write |
| P4a's speed-up in place | the design's stop rule | at least 1.3 times |
| Check 2: one seam | the record's pass rule | at most 0.1 ms; passMs and GPU time no higher |
| Check 3: a packet's cost to the page, added latency | the record's pass rule | at most 0.3 ms; at most one frame |
| The core's wasm size | a project tripwire, not a platform limit | recorded at each wave merge; raised with a reason |

## Wave 0

Run 2026-12-23 on LudumVitae, branch at `3a73730cd` (no proof code yet). These are the failures a later run is
compared with.

| Check | Result | Notes |
|---|---|---|
| `npm run typecheck` | passes | 10,951 files, no case collisions |
| Full Vitest suite (Node 26) | 19,272 pass, 2 fail, 2 files fail to load | `crowdDraws.test.ts` and `gi/viewCutFrame.test.ts` (the "allocates nothing" checks); `src/editor/messages.test.ts` and `src/export/serveRanges.test.ts` (load). Known from earlier sessions as Node-26-only or empty-file failures; not re-checked on Node 22 |
| `cargo test`, `native/visibility` | 41 pass | |
| `cargo test`, `native/common/wire` | 1 pass | |
| `cargo test`, `native/tween` | 10 pass | |
| `cargo test`, `native/anim` | 108 pass, **1 fails** | `anim-wasm --test fixtures`: "stale fixtures [expected.json]". Already there; cause not looked into. P2 changes `myco-wire`, which this workspace links, so the failure is compared by name, not by count |
| `npm run test:e2e` (Node 22, Chromium on the GPU) | 254 pass, **56 fail**, 19.0 minutes | The same count master had before this work. The list: [`2026-12-render-core-proof-e2e-baseline.txt`](2026-12-render-core-proof-e2e-baseline.txt). Eight are `ui-css.spec.ts`, which has Linux snapshots only; the run wrote ten Windows snapshot images, which were deleted |
| Rust targets | `wasm32-unknown-unknown` is installed for 1.97.0 and 1.99.1 | |
| Record numbers | 0829 was free on every branch; taken by this build | |
| Disk | 81 GB free; 71 worktrees | watch `target/` sizes |

**Outside this build, noted and not fixed:** the 56 failing browser specs; the stale animation fixture; the four unit
failures.

### Night City timing baseline

Release player (rebuilt by the bench; the kind file read `release` after), Edge on the Radeon 8060S, 1920×1080,
native mode, 900 frames after 120 of warm-up, five runs a configuration, **interleaved** (one run of each a round),
nothing else running. Each figure is the median over the five runs of that run's percentile; "spread" is the largest
minus the smallest p50. Raw reports and the runner: `docs/design/0827-render-core/proof-data/wave0/`.

| Configuration | Frame p50 / p99 ms | CPU p50 ms (spread) | CPU p99 ms | GPU p50 ms | Draws |
|---|---|---|---|---|---:|
| Low (cascades) | 23.2 / 41.6 | 19.9 (0.4) | 33.9 | 4.36 | 1,035 |
| High (virtual shadow maps) | 22.7 / 92.0 | 18.1 (0.4) | 75.3 | 13.83 | 225 |
| High, `shadows=cascades` | 22.4 / 95.0 | 17.6 (0.6) | 78.5 | 12.36 | 347 |
| Ultra | 26.0 / 88.2 | 20.7 (0.5) | 70.0 | 16.88 | 232 |

- High's CPU p50 is 18.1 ms; the design's model starts from 18.3 (measured before gaps 33, 35 and 38 landed).
- **Separate page loads differ by 0.4 to 0.6 ms** at the median. The proof's 1.0 ms rule cannot be read from separate
  loads; paired runs in one page are needed, as planned (ADR 0829).
- The frame limit was not turned off for this run (the display is 50 Hz, a 20 ms frame; the frame times are over it,
  so the limit did not bind at the median). Not checked whether it shaped p99.

Wave 0 is complete.

## Wave 1 (the pilot)

**Before the wave's task returned (coordinator):**

- `Graphics.renderCore` (ADR 0829) is in: three fields, all false, state in `render/core/flags.ts`, inert.
- `Graphics.frameStats.drawListsMs` (ADR 0830) is in. Its test fails with the stat's write removed (checked: 2 of 3
  cases fail) and passes with it.
- **A fact for P5's and P6's briefs:** a World chooses drawables per view (`prepareViews`) only when it runs the
  visibility stage, and it runs that stage only when it has an `LODGroup` (`visibility/service.ts:578`). Without one,
  every view lists every mesh and `drawListsMs` reads 0 for the per-view part. The core's `extraction` path must cover
  the same condition, or state that it does not.

**P1 merged** (`695970542`; branch `proof/p1-workspace`, three commits; source estimate 3 days, S):

- **What landed:** the `native/render/` workspace (seven crates, stub stages with `reserve`/`run` pairs called only
  from `frame.rs`), `build.mjs` (wasm-opt through npm `binaryen` 134.0.0, the wgpu revision check, the source-hash
  check), `build:render`, `test:render`, `check:render-hash`, and the first committed module.
- **Checks on the merged branch (coordinator):** `npm run build:render` from this checkout gives a module
  byte-identical to the committed one (sha256 `887bdd74…`), so the build is reproducible across checkouts;
  `check:render-hash` passes; `cargo test` in `native/render` 23 pass; typecheck passes; the hash guard, flags,
  Babylon import guard and `drawListsMs` tests 18 pass. The rebuilt glue files differ from the committed ones by
  line endings only (`git diff` is empty).
- **Pilot measures (plan §11):** module 40,373 B raw, 14,807 B brotli (scalar build 40,555 / 14,792). `cargo build`
  of `render-wasm`: 27.7 s cold in the agent's worktree, 26.8 s cold here, 0.7 s warm, about 1.3 s after one edit.
  `target/`: 922 MB in the agent's worktree (host tests, wasm and scalar builds), 406 MB here. Far under the 10 GB
  line, so leads keep their own `target/`. The lead ran 37 minutes, 149 tool calls, about 249,000 tokens; no leaves.
- **Departures the lead reported** (reviewed in the wave review below): `device_attach_native` left out (it belongs
  to `render-capi`, a later stage); `device_attach_web` returns a Promise of the status; `shader_register` returns
  the handle; added `args_ptr` (a 4 KiB static block for call records) and `seam_texture_import`; `reserve` returns
  `Status`; `Status` lives in `render-abi`; new `render-core/src/results.rs`; the device trait gained `poll` and
  `frame_end`; no size gate yet.
- **Lesson, now in the ground rules:** `npm install` in a fresh worktree skips the postinstall step, so typecheck
  shows 14 svelte errors until `npx patch-package` is run.
- **Not verified:** anything on a GPU; "plan allocates nothing" in wasm is checked only as no memory growth (the
  host's counting-allocator test is the strict one).
- **Lesson, now in the ground rules:** both of wave 2's first two worktrees were cut from an older commit
  (`af6b14e42`), and both leads stopped at the base check as briefed, costing a round trip. A lead now moves its
  empty branch to the base itself.

**Wave 1 review** (a fresh agent over `d78270606..516c877cf`; it ran no build or test). Verdict: P2b and P6 can run;
P2 and P7a wait for findings 1 to 5 and 7. I checked findings 1, 4, 5 and 8 against the code; they hold.

| # | Finding | Answer |
|---|---|---|
| 1 | `wire_record!` has a 4-byte header and scalar fields only; the layouts gave packed sizes with arrays (blocking for P2) | Ruling R34: one of a thing is a record (payload plus header), rows are column tables with ids 7 to 13; P2 extends the macro with arrays, `U64`, `F64`. `proof-layouts.md` §7 and §8 amended |
| 2 | Thirteen files depend on `placeholders.rs`, three of them files S2 says nobody opens; `plan` returns a Rust struct's address, not a record's bytes | The coordinator swaps it for `render-abi`'s types at wave 2's merge; P2 keeps the names. Plan §7 |
| 3 | P7a's acceptance needs `seam.rs`; the import's descriptor is undefined; `render-null` is in no list and breaks on any trait change | P7a gets the import in `seam.rs` and `render-null/**`; so do P8 and P7b. Ruling R37: on the web the texture describes itself |
| 4 | After a refused `frame_begin`, `plan` runs every stage at mixed sizes | Ruling R35; fixed before wave 2 |
| 5 | `prev_world` copied in `plan` zeroes motion for every moved row | Ruling R36: kept from the previous frame's log, copied in the next `frame_begin`; P3 builds it so |
| 6 | `mesh_alloc` returns a pointer, `mesh_commit` takes an id, nothing links them | A coordinator hunk before wave 6: `mesh_alloc(mesh, …)` |
| 7 | The 4 KiB args block can't hold bulk; view, pass and cascade blocks have no address | R34: they are tables with ids; bulk goes in the arena |
| 8 | Tests assert stub behaviour and invite every stage task into two files | The stub-shaped asserts go before wave 2; each task writes its own test files |
| 9 | `results.rs` has no owner | P3's |
| 10 | `BatchOut`'s fields and who builds cascade ranges (P4b and P4c meet in wave 5) | The coordinator fixes both before wave 5 |
| D | `FrameArena::len` and `is_empty` have only test callers; the hash doesn't cover `build.mjs`, `native/rustflags.mjs` or the binaryen version | Fixed before wave 2 |

Sound as reported: every departure of P1's; every `unsafe` has a safety comment; nothing allocates under `plan`; wgpu
is named only in `render-wgpu` and `render-wasm/src/device.rs`; the build fails on a wgpu crate off the pinned commit;
`--scalar` writes only ignored folders.

**A coordinator mistake, and its repair.** The first two wave 2 leads stopped at the base check (their worktrees were
cut from `af6b14e42`), and the tool removed their unchanged worktrees. Resuming them by message put both in the
coordinator's checkout: one switched its branch, so a docs commit landed on `proof/p6-harness`, and the other began
writing `native/common/simd/` there. Both were stopped; the branch was fast-forwarded back, the stray branches
deleted and the half-written crate moved to scratch. Nothing was lost. **Rule:** an agent whose worktree is gone is
never resumed; a fresh one is started, and its brief moves its branch to the base itself.

## Wave 2

Base `3f358551f` (master had nothing new to merge). Started together, each lead in its own worktree, moving its
branch to the base itself:

| Task | Branch | Lead | Notes |
|---|---|---|---|
| Fixes from wave 1's review (R35, stub-shaped tests, test-only members, R36's comment, the hash's coverage) | `proof/p1-fixes` | strongest | not in the plan; coordinator work delegated |
| P2 | `proof/p2-abi` | mid | declares the drawable table and three records as worked examples; leaves P2-L1 and P2-L3 follow |
| P2b | `proof/p2b-simd` | mid | the move, the harness and signatures; leaves P2b-L1 to L3 follow |
| P6 (harness) | `proof/p6-harness` | mid | leaf P6-L1 follows |
| P7a | `proof/p7a-device` | strongest | its GPU proof is a page under `spikes/render-core/seam/` that the coordinator runs at the milestone's end |

**The review's fixes merged** (`748ac5f99`): R35 (a refused frame runs no stage; its test fails on the old
`frame.rs`), the stub-shaped asserts gone and a header in each shared test file, `FrameArena::len`/`is_empty` removed,
R36's comments, and a tools hash (`build.mjs`, the rustflags and wrapper scripts, the binaryen version) plus the
module's SHA-256 in `hash.json`, checked by `--check`, the guard and the smoke test. `cargo test` 24 pass, smoke
10 of 10. Left for later tasks: `execute` still runs the passes after a refused frame (P7b); a skipped frame's log is
never read by `run` (P3); the README's list of hashed sources lacks the tools.

**P2b merged** (`44e608f9f` and its three leaves; source estimate 2 days, M, plus about 2 leaf days):

- **What landed:** `myco-simd` at `native/common/simd` (one file a backend, the `scalar` feature, a harness of
  seeded bit-for-bit comparisons and hand-computed answers, a wasm check that needs no dependency: a small unshipped
  `cdylib` run from Node), the 14 old operations moved unchanged, and 20 new ones: `sub div or andnot lt le abs neg
  bitmask all hmax unpack_lo unpack_hi movelh movehl dup<I> from_f64_pair`. No general shuffle: stable Rust can't
  build SSE's immediate from a const generic, so the lane moves are fixed-name.
- **Checks (coordinator, merged):** host 34 equality and 68 known-answer cases pass, with and without `scalar`; wasm
  `simd128` equals scalar on 34 of 34 operations; `native/visibility` 41 pass, as the baseline; clippy clean.
- **Leaves:** 3 of 3 merged without a second run (about 40 to 65 seconds each). L2 could not run its own check: the
  skeleton tied the wasm equality skip list to the known-answer one, so un-skipping needed L1's bodies. Its bodies
  were right; the check ran at the merge. **Lesson:** a leaf's check must not depend on another leaf's file.
- **A contract later tasks must know:** `min`, `max`, `hmin` and `hmax` differ between backends for zeros of opposite
  sign (as they did before the move) and for NaN. Both are excluded by the type's contract. P4a's scalar-against-SIMD
  comparison must keep signed zeros out of its bit-for-bit vectors or compare those lanes numerically.
- **At the merge (coordinator):** `myco-simd` declared in `native/render/Cargo.toml` and `render-core`, the lock
  regenerated offline (one package added), and the core's module rebuilt: 40,601 B. The scalar build needs no cargo
  feature (without `+simd128` the type selects its array backend), so `build.mjs`'s placeholder for one is gone.
  The visibility module rebuilt: the same size (48,385 B), different bytes because the embedded source hash now
  covers `native/common/simd`; its guard test follows the new rule. Both guards fail when a line is added to
  `scalar.rs` (checked). The animation and tween modules are rebuilt after P2 merges, once.

**P6's harness merged** (`26391a807`; source estimate 4 days for the whole task, M):

- **What landed:** stations `core` and `seam` registered; `CoreStation.ts` (replays the bench path, swaps arms every
  30 frames, drops 5 after a swap, alternates which arm starts a pass; `arms=ab|aa|cc`); `tools/render-core-proof/`
  with the schema and its validator, the runner (5 fresh loads, an idle check that warns at one busy core and refuses
  at two, a cross-origin-isolated server with a recorded fallback), a separate profiled run, a trace run, and the
  scalar swap. Whole-thread busy time comes from the browser's task-duration metric, a page not an arm.
- **Checks:** typecheck clean; `node --test` over both tool folders: 142 tests, 128 pass, 13 skipped (the report
  leaf's), 1 fails. That one is `tools/nightcity-bench/world.test.mjs`, which fails the same way before the merge.
- **Not verified: anything in a browser.** The A/A run of this wave's review is its first real run.
- **Known gaps:** the profiled run labels frame-graph entries by source file and function, not by Babylon's task
  name (`FrameGraph.execute` merges the tasks into one node); the trace covers the whole measured window, not one
  p99 frame; `--core-build scalar` stops with a message until the exported player carries the core's module.

**P6-L1 merged** (`a65fdaebf`): the report's tables and verdicts, first pass, 3 minutes. `node --test
tools/render-core-proof/` 56 pass, none skipped.

**The harness's first real run** (one A/A page load, Night City High, 1920×1080, Edge 159, cross-origin isolated;
**two agents were building, so it is a functional check, not a timing**): the page loads isolated, the station runs
4 passes of 900 frames, 1,500 frames an arm are kept after the settle drops, `result.json` validates, and the report
formats it. Under that load: CPU p50 21.7 ms, draw lists p50 5.6 ms (about a quarter of the frame's CPU, the code
P3 to P5 move), paired difference −0.29 ms. The noise floor is measured at the wave review on an idle machine.
One fault to fix with the next harness change: with one run, the report gives the missing spread the reason "no
sampled frame carried a value"; it should say one run has no spread.

**P2's skeleton merged** (`3a50e1944`; source estimate 3 days, M): `wire_columns!` with the layout rule as
`const fn`s and a per-column lint that fails the build (E0080, naming the column), array fields and `U64`/`F64` in
records, `wire_flags!`, the FNV-1a version hash, the generator (`render-abi-gen [--check]`), the drawable table and
the three frame records, `abi.generated.ts` and `abi.ts`'s version check. Wire 25 tests (with `gen`), render
workspace 36, tween and animation as the baseline (the animation fixtures failure is the old one). Strides as
generated: `FrameSettings` 520 (header 4, padding 4 for its `f64`, 512 payload), `Capacities` 68, `PlanSummary` 68.
The drawable row is 337 B, not the 336 the layouts file states: checked at the wave review.

**The placeholder swap** (`3f85ec43f`, coordinator): `placeholders.rs` is gone. `frame_begin` decodes the two wire
records and refuses another record's header; `plan()` returns the address of the summary's wire bytes, which live in
the frame context (so `plan` still allocates nothing); `build.mjs` runs the generator after the build; the Node smoke
test takes every offset, stride and flag from `abi.generated.ts` (Node strips its types) and gained the wrong-header
case. Render workspace 36 pass, smoke 11 of 11, module 44,079 B.

**P2-L3 was not run as a leaf.** Its five cases assumed a `record_roundtrip` export and tables behind
`table_column_ptr`. The first would exist only for the test (the project's rule forbids it); the second is P3's.
What replaced them: the lead's own tests (the version check's message, `columnOffsets` against the offsets Rust
computed at 1,000 rows, `makeViews`), a new test that the committed module's `abi_version()` is the generated
`ABI_VERSION`, and the smoke test's records, which now cross the boundary both ways by the generated offsets.
**For P3's brief:** random values written through `makeViews` are read back by the core, and a view made before a
call that grows the memory is detached while one made after is not.

**Still to fix in `tables.rs` after P2-L1 merges:** `plan_flags::MEMORY_REFUSED`'s doc says "the lists hold what
fitted"; under R35 the frame is skipped.

**P2-L1 merged** (`c8894e964`; one Haiku leaf, 4 minutes, first pass): tables 2 to 13, the ring and packet records,
the flag sets and constants. The coordinator summed every table's and record's bytes from `proof-layouts.md`
independently: all 12 tables and 8 records match what the leaf declared. The sizes the layouts file stated for
mesh, view, pass and cascade view were a padded record's; a column table has no row padding, so they don't apply
(`proof-layouts.md` section 8 now lists the generated sizes). The drawable's 337 B is the 334 B of declared columns
plus the hidden `dirty` and `gen`. The leaf's judgement calls, for the wave review: heat and loop names for tables
2 to 13 (the layouts file gives them only for the drawable), the writers of four unused mesh columns, `rows_live`
as eight `u32`, the moved list's column named `caster`, and the material's undeclared remainder.

**Two faults found at this merge, both fixed:**

- **The record macro's change grew the tween and animation modules** (tween 45,256 to 49,687 B, animation 869,741
  to 893,129 B): `encode_into` and `decode` computed each field's offset with a loop the compiler no longer folded
  once fields could be arrays. The offsets are now one constant array a record (`188bdf3c7`): tween 44,780 B,
  animation 869,403 B, both smaller than before P2. **Lesson for briefs:** a task that changes a shared crate
  rebuilds every module that links it and reports each size before and after.
- **The smoke test asserted `abi_version() >= 0`**; a raw export is a signed `i32` and the full tables' hash has
  its top bit set. It now compares the module's version with the generated `ABI_VERSION`.

**After wave 2's merges, modules as committed:** core 41,168 B raw (15,177 brotli), visibility 48,385 B, tween
44,780 B, animation 869,403 B, animation editor 1,037,345 B. Checks: wire 25, render workspace 38, smoke 11 of 11,
tween 10, animation 390 with the one baseline failure, visibility 41, `myco-simd` 34 + 68 host and 34 of 34 in
wasm; Vitest over the core, tween, animation and all six hash guards 847 pass; typecheck clean.

**P7a merged** (`1c18ada65`; source estimate 4 days, S; agent 45 minutes, 166 tool calls):

- **What landed:** the Babylon patch's `deviceProvider` option (three hunks; the patch applies to a pristine
  9.32.0), `createEngine`'s use of it, `sharedDevice.ts` (the host makes the device, hands it to Babylon and to the
  core, retries a lost device at 0, 1 and 5 seconds, then reports unavailable), `runSeam` (the flush rule),
  `render-wgpu`'s web backend (attach, resources, texture import, asynchronous pipelines, passes),
  `device_attach_web` and `seam_texture_import`, a Node test of the device exports against stand-ins, and the
  proof page `spikes/render-core/seam/`.
- **Checks (coordinator, merged):** render workspace 54, Node tests of the built module 23 (smoke 11, device 12;
  `test:render` now runs both), Vitest over the device files, the import guard and the core 52, typecheck clean,
  clippy clean. Module 94,889 B raw, 31.6 KB brotli (41,168 B before the web backend).
- **The GPU proof: PASS** on LudumVitae in Edge 159, all 20 checks: one device made by the host and used by Babylon
  and the core; the core draws into a texture Babylon samples with no copy; a Babylon pass recorded before a seam
  sees the texture as it was, one recorded after sees the new draw; no validation error. The first run failed five
  checks through the page's own readback (the canvas is backed at its displayed size; the copy was unscaled); the
  picture was right. Without the flush in `runSeam` the left-half checks fail (checked, restored).
- **A changed patch needs a fresh package:** `patch-package` cannot apply the new patch over a package that carries
  the old one. Every checkout, the owner's included, runs once after this merge:
  remove `node_modules/@babylonjs/core`, then `npm install`.
- **Not built, by the task's own account, for P7b and P7c:** the host re-attaching the core after a lost device and
  the core re-declaring its resources (old ids could alias), `Graphics.deviceState`, timestamps, the surface.
  `BabylonRenderer.ts` does not yet pass `worldSurface: true`, so the product never opens the gate: the shared
  device is used only by the proof page until P7b wires it.
- **Departures to look at in the wave review:** `Device::texture_import` takes `Option<&TextureDesc>` (R37);
  Babylon exposes no public `GPUTexture` for its own textures, so the host makes the texture and Babylon wraps it
  (`wrapWebGPUTexture` then `updateWrappedWebGPUTexture`); `runSeam` calls `flushFramebuffer`, a public method
  whose parameter is marked internal.

**The A/A runs (the harness's noise floor)**, 2026-12-24, LudumVitae, Edge 159, Night City High at 1920×1080,
cross-origin isolated, no agent running (0.2 to 0.4 cores busy; one load at 1.0), five page loads each, 4 passes of
900 frames, 7,500 kept frames an arm. Both arms run the TypeScript path, so every difference is noise or bias.

| Run | CPU p50 | Draw lists p50 | Paired CPU p50, a load | Mean, sd | Paired draw lists p50 | Paired CPU p99 |
|---|---|---|---|---|---|---|
| virtual shadow maps | 18.6 ms | 4.93 ms | −0.06, −0.03, −0.10, +0.26, −0.22 | −0.03, 0.18 | −0.08 to +0.02 | −2.0 to −3.3 |
| cascades | 18.4 ms | 2.27 ms | −0.24, −0.19, −0.74, +0.01, −0.34 | −0.30, 0.28 | −0.05 to 0.00 | −6.4 to −14.3 |

- **The draw-list time is steady to a few hundredths of a millisecond**, so check 1b (the moved code 1.8 times
  faster) has a sharp instrument.
- **The CPU p50 difference has a spread of 0.2 to 0.3 ms a load**, against a pass rule of 1.0 ms, and better than
  separate loads (0.4 to 0.6 ms).
- **A bias, found and explained: the first pass of the path is cold.** By pass and arm, pass 0 has a p99 of 74 to
  86 ms and three to five times the frames over 30 ms of passes 1 to 3 (first visits: pipelines, streaming). The
  two arms cover different halves of the path in a pass (alternate blocks of 30 frames) and swap halves each pass,
  which balances only if the passes are alike. Pass 0 is not, so its heavy frames land on one arm: p99 reads 2 to
  14 ms lower on the second arm in ten loads of ten, and the cascades p50 reads 0.3 ms lower. Recomputed from the
  raw columns on passes 2 and 3 only, the p99 difference is centred (−1.7 to +2.9 ms) and the cascades p50 bias
  falls to −0.13 ms.
- **Fix (in hand, before any A/B):** one unmeasured pass of the whole path first, then the measured passes; the A/A
  runs are repeated after it. No p99 comparison between arms is valid from the runs above.
- **What the baseline says about check 1:** draw lists are 27% of the frame's CPU with virtual shadow maps and 12%
  with cascades. At exactly 1.8 times faster the moved code saves about 2.2 ms with virtual shadow maps and 1.0 ms
  with cascades: with cascades, check 1a (1.0 ms lower) is passed only if the moved code does better than 1.8.

**The cold pass (harness), merged 2026-12-24** (`proof/p6-cold-pass`, Sonnet, 7 min): `--cold N` (default 1) runs
whole unrecorded passes first, with the arm order continued backwards so measured pass 0 starts as any later pass
does; the schedule is its own module (`coreSchedule.ts`) with tests; the result's schema is version 2 (`fixed.cold`).
Changed at merge: the profile, trace and thread-busy windows start at the first measured frame (the agent had them
cover the cold passes, which diluted the per-frame numbers with compile time).

**Full Vitest suite on the merged wave:** 19,316 pass. Six failed: the two of the baseline (`crowdDraws`,
`gi/viewCutFrame`), one baseline file that does not load (`src/editor/messages.test.ts`), and three from this wave,
all fixed:
- **The rebuilt animation modules carried a home path** (`reproducibleWasm.test.ts`). Cause: this machine's toolchain
  has the `rust-src` component, with which rustc names the standard library's files by their place on the machine,
  not `/rustc/<commit>/`. The rustc wrapper now remaps that folder; animation and the render core were rebuilt from
  clean (869,067 B, 1,037,009 B, 94,625 B), the tween module is byte-identical, and the render core's module joined
  the test. **Lesson:** a module rebuilt in a wave is checked by `reproducibleWasm.test.ts` at its merge, not at the
  milestone's end.
- **The shader conversion tag** names the Babylon patch's hash, which P7a changed: set to the new value (kept shader
  code from the old patch is dropped once, as designed).
- **The recorded export list** gained `RenderCoreSwitches` (the type of `Graphics.renderCore`, ADR 0829), added in
  wave 1 and not recorded then.

### Wave 2 review (fresh agent, read only), 2026-12-24

Sound: all 13 tables and 11 records match the layouts; every export of api §5.1 is present; the core never names
wgpu; the product default is unchanged (the shared device needs `worldSurface` and a switch, and nothing passes the
first); no Babylon import outside `render/babylon/`; every committed module's hash covers the crates it links.

| # | Finding | Answer |
|---|---|---|
| 1 | `table_column_ptr` has one route (the scene) while the batch and caster stubs claim tables 10 to 13 | **ABI revision 1, before wave 3:** the scene module owns all 13 tables' memory and hands the stages accessors; the two stub comments corrected |
| 2 | The result rings have no header record and `results.rs` says no task owns them (the plan gives it to P3) | **ABI revision 1:** the ring header record; the comment corrected |
| 3 | Scene-table rules left open: how table 6 is addressed, whether `log_rows` is per table, no export of a table's capacity, when frees happen, a refused reserve after tables grew, sizing of tables 10 to 13, the core's config record | **ABI revision 1 and rulings, before P3's brief** |
| 4 | Resource ids alias after a re-attach (pools restart at generation 0) | P7b's brief: an attach epoch in the ids or on the trait |
| 5 | `pipeline_error` is not on the trait; a seam-only frame never polls; bind groups survive a re-import unchecked | P7b's brief |
| 6 | Only the drawable table declares dirty groups, and the packet section has no flags field | **ABI revision 1** (P8 reads it) |
| 7 | Hidden `dirty`/`gen` columns on the core-written lists; four cold columns read per row; `rows_live` has 8 slots for 13 tables; no constants for three enumerations | **ABI revision 1:** one layout change, since each changes the version hash |
| 8 | Harness: odd `--pairs` and a short last block accepted; fixed settings taken from the first run only; the A/A floor contains no swap transient | First two fixed at once (refused, with tests). The third stands until the core path exists: a `cc` run (core on both sides) and a check of the settle count against a real swap are wave 7's first step |
| 9 | Minor: `gen::diff_summary` is public for its test; no automated test draws through the web backend; no generated may-grow list | `diff_summary` goes private in revision 1 (tested through the check's message); the draw test is the proof page until P7b's browser spec; the may-grow list goes to P3 |

No finding blocks the Foundations milestone: 1, 2, 3, 6 and 7 are the contract step of wave 3, made by the coordinator
before P3 branches.

**The A/A runs repeated with the cold pass** (2026-12-24, same machine and settings, 0.2 to 0.3 cores busy, one load
at 1.0; `aa2-high`, `aa2-high-cascades`). The bias is gone:

| Run | Paired CPU p50, a load | Mean, sd | Paired CPU p99, a load | Mean, sd | Paired draw lists p50 |
|---|---|---|---|---|---|
| virtual shadow maps | −0.43, −0.21, −0.17, +0.26, +0.04 | −0.11, 0.26 | −0.08, +0.68, −1.29, −0.28, −0.53 | −0.30, 0.71 | −0.04 to +0.10 |
| cascades | −0.40, +0.03, +0.23, −0.34, −0.04 | −0.10, 0.27 | +0.82, −1.51, +0.09, +0.86, −0.41 | −0.03, 0.98 | −0.01 to +0.05 |

**The harness's noise floor, as the checks will use it:** paired CPU p50 within ±0.45 ms a load, sd 0.27 ms, so the
median of five loads carries about ±0.25 ms against check 1a's 1.0 ms; paired p99 within ±1.5 ms a load (it was 2 to
14 ms one-sided before the cold pass); draw-list p50 within ±0.1 ms. p99 of an arm is now 30 to 32 ms (was 33 to 40).
Still open (review finding 8): no swap in an A/A run changes anything, so the floor holds no swap transient; a run
with the core path on both sides is wave 7's first step.

## Milestone PM1 (Foundations): exit, 2026-12-24

**Exit check, item by item.** `npm run build:render` writes the module (94,625 B, 31.6 KB brotli) and
`npm run test:render` passes (cargo 54, Node 23: natively and against the wasm). The visibility, animation and
tween modules are rebuilt and their suites pass. A layout mismatch throws at start (`abi.test.ts`). With the
`cascades` switch and a world surface the engine is made on the shared device, and the core draws into a texture
Babylon samples (the seam proof page, 20 of 20 on the GPU). The A/A runs give the noise floor (above).

**Milestone checks.**
- Typecheck passes. Full Vitest: 19,316 pass; after the three fixes above the failures are the baseline's
  (`crowdDraws`, `gi/viewCutFrame`, and `src/editor/messages.test.ts` which does not load).
- `npm run build`: typecheck, player and editor build. Its last step (the engine library's declarations) fails
  with 641 errors in four Babylon UI files; **the same on `origin/master`** (run there in a scratch checkout), so
  not this build's. Reported to the owner in the decisions file.
- Browser specs, once (Chromium, 19 min): 251 pass, 58 fail, against the baseline's 254 and 56. Seven failed that
  the baseline passed (`three-d.spec.ts` ×5, `cameras.spec.ts:52`, `audio-spatial-play.spec.ts:95`) and five of the
  baseline's passed. The seven were rerun alone (three pass), then `three-d.spec.ts` and `cameras.spec.ts:52`
  three times each on this branch and on `origin/master`: **9 of 24 fail here, 6 of 24 on master**, the same tests
  (`three-d.spec.ts:103` three of three on both). So they are flakes of the test browser, not this branch. What
  the trace shows: the `gi.reflectionTrace` compute pipeline fails to compile under the test browser's FXC, the
  validation errors repeat every frame, and the editor draws under one frame a second until a test's 20 s wait
  runs out. That is the global-illumination code on master, outside this build: noted for the owner.
- Gap audit: no skipped test in the wave's code; every stub left is a later task's (scene tables P3, the stages
  P4a to P4c, the seam's execute P7b, the seam station P7c).

**Human-day equivalents (estimates).** The source gave PM1 10 days (P1 3, P2 3, P2b 2, P7a 2). What a person would
have taken, judged from what was built and what integration found: P1 about 3 (as estimated, with its fixes); P2
about 4 (the array-field change to the wire macro cost a regression in two other modules, found at the merge);
P2b about 2; P7a about 3 (the Babylon patch, the adapter shim and the proof page's readback); the bench harness
(P6's first part, not counted in PM1's 10) about 2, with the cold pass. About 12 against 10. Agent wall time for
the leads was 13 to 45 minutes each; the coordinator's integration and checks took most of the calendar.

**Recurring across milestone ends (to watch):** `three-d.spec.ts` and `cameras.spec.ts:52` under the test
browser's FXC. If they fail again at PM2's end they are compared with master in the same way, not rerun until green.

**Merged to master, 2026-12-24:** local `master` fast-forwarded to `3b9dfaa97` in the main checkout (it was at
`4a3879736`, behind `origin/master`); not pushed. The branch `claude/zen-neumann-0c5df7` carries on from the same
commit for PM2.

## Wave 3

**ABI revision 1, merged 2026-12-24** (`proof/abi-rev1`, one strong agent, 22 min; the contract step before P3).
Rulings R38 to R45 as built: `wire_columns!` has a `list` form (no hidden columns, columns from 0); tables 6 and
10 to 13 are lists; tables 2 to 5 have one dirty group `ALL`, the drawable's cold columns the group `IDENTITY`;
four columns are hot; records `RingHeader` (kind 12) and `CoreConfig` (kind 13); `PacketSection.flags` (appended,
stride 24); `Diagnostics.rows_live` by table id; constants for `Pass.which`, the material's surface and the mesh's
index format; the export `table_capacity(table)`; `core_init` decodes `CoreConfig` (length 0: defaults);
`gen::diff_summary` private. `ABI_VERSION` 0xd1a16922. Modules: render core 94,625 to 95,030 B; tween, animation
and the animation editor the same size (only the embedded source hash differs). Checks at the merge:
`test:render` (cargo 58, Node 25, hash ok), the six hash guards, `reproducibleWasm`, `render/core` Vitest (62).
Left for P3 by name (files the revision did not own): `CoreConfig` is checked but not kept (a field on `Core`
needs `..` in `frame.rs`'s two exhaustive patterns); the ring header's units; three comments that R41 and R38
make stale (`frame.rs`'s `FrameContext`, the module doc of `render-core/src/lib.rs`, `scene::free`).

**P3-L1 not run as a leaf:** `handles.rs` is one file of half a day, and a leaf's round trip (skeleton, brief,
merge) costs more than that; the lead writes it. A departure from the tree, noted here.

**P3 merged 2026-12-24** (`proof/p3-scene`, merge `936e07636`; one strong agent, 82 min, 5 commits, about
6,200 lines in 34 files). Built: the scene's store for all 13 tables (`scene/storage.rs`), handles
(`scene/handles.rs`), the five logs, `prev_world`, the two rings with their header (units: bytes; the
acknowledgement in records) and `Diagnostics`; `scene::open` (called by `frame_begin` after the last reserve,
R42); `MAY_GROW` generated from the exports' allocation classes (`render-abi/src/exports.rs`); on the host
`CoreMemory`, `CoreHost`, `feeds.ts`, `MeshWriter`; in the adapter `coreMeshRows.ts` (loaded on demand through
`CoreFeed.load`), `row` on the thin drawable and batch, and `BabylonRenderer.coreFrame` after
`visibility.apply`. Switch off: no host, no module.

- **Departures, accepted pending the wave review:** a new export `table_stale(table, n)` (the host counts the
  stale writes it skips, the core's `Diagnostics` reports them); `CoreHost`'s read methods return empty lists
  where the brief asked for throwing stubs, the feeds' stubs warn once; one host a page (a second renderer is
  refused with a warning); a log's size is the largest `log_rows` of an accepted `frame_begin`; writes are queued
  at `sync` and replayed between `frame_begin` and `plan`.
- **Known gaps in what is written** (the agent's list; the review says which later task each one blocks): one row
  a thin drawable and one level each; `auto`/`off` drawables and the `staticBlocks` identity unwritten; a
  MultiMaterial batch names sub-material 0; later material changes unseen; levels of 8 and over skipped; the
  flags STATIC, PICKABLE and TINT unset; a removed renderer's row is freed about five frames later (the adapter's
  own grace).
- **Module:** 95,030 to 111,014 B (37,440 B brotli).
- **Checks at the merge (the worker task's agent was compiling, so none is a timing):** `test:render` (cargo 86,
  Node 29, hash ok); typecheck; Vitest `render/core`, the engine-level extraction test, the import guards,
  `myco.test.ts`, `reproducibleWasm` (10 files, 84 tests; a first run had two 5 s timeouts in
  `domainImports.test.ts` under load, which passes alone and in the rerun); `render/babylon` with the draw-list
  stats and the hash guard (78 files, 461 pass, the one failure is the baseline `crowdDraws` one).
- **Fails-before, checked by the coordinator:** with the `prev_world` copy in `scene::open` removed, two tests of
  `tests/scene.rs` fail (`prev_world_is_the_world_of_the_frame_before`, `a_table_that_grows_keeps_its_rows`).
- **The write-time stop rule (at most 1.5 times an in-place write):** `meshWriter.bench.ts`, run with
  `npx vitest run --config tools/render-core-proof/writer.vitest.config.mts --disable-console-intercept` (the
  config is the coordinator's, added at the merge). **Not on an idle machine** (one agent compiling): writer /
  in place, ns a row: 10,000 rows 1.11 (1 %), 1.30 (10 %), 1.31 (100 %); 100,000 rows 1.19, 1.30, 1.27 (18.0
  against 14.2 ns; 1.8 ms a frame for 100,000 moved rows). The agent's three runs gave 1.27 to 1.33. Inside the
  rule in every run so far; the figure of record is taken when the machine is quiet.

**The write-time stop rule, on a quiet machine** (three runs, no agent compiling): writer / in place at 10 % and
100 % of rows moved, 10,000 and 100,000 rows: 1.28 to 1.35 (17.7 against 13.3 ns a row; 1.77 ms a frame for 100,000
moved rows); at 1 % 0.92 to 1.20. **Inside the 1.5 rule.** The review's caution stands beside it (finding 12
below): the bench times `setWorld` alone, and the adapter's path to it (`touch`, the queue, the replay) is not in
the figure; P3b widens the bench to the adapter's path.

**P8 part A merged 2026-12-24** (`proof/p8-worker`, merge `a56eebc90`; one strong agent, 89 min, 4 commits). Built:
surfaces on the device trait (`surface_create`, `surface_format`, `surface_configure`, `surface_acquire`,
`surface_destroy`; `frame_end` presents; `SurfaceDesc`, `PresentMode`, three new errors), in the web and null
backends; the proof page `spikes/render-core/worker/` with its own small crate, runner and README;
`src-tauri/tauri.proof.conf.json`. No signature of P7a's changed. Not built: a product export that configures a
surface; `FrameDone` and frames in flight on the trait (the page paces on its own `onSubmittedWorkDone`). The
committed module conflicted with P3's and was rebuilt from the merged sources: 117,762 B (39,661 B brotli). Checks:
`test:render` (cargo 100, Node 33, hash ok); Vitest `render/core`, `reproducibleWasm`, `sharedDevice`,
`createEngine`, the extraction test (8 files, 79 tests). The agent's first reading (under load, in its README):
presenting from a worker works under Tauri's WebView2 and in Edge; `crossOriginIsolated` is true under Tauri with
two headers in the proof's configuration file and nothing else; one frame of latency added, never two; under a GPU
load of 1.5 refresh periods, waiting on GPU completion takes p99 from 80 ms to 40 ms at the same frame rate. The
idle rerun is the coordinator's, below when it is done.

### Wave 3 review (a fresh agent, read only, 14 min; the merge `936e07636`)

Sound: handles (R6, R7), frees and cooling (R41), the log, overflow and resync (R40), `prev_world` for created
rows, whole tables and a memory-refused frame, reserve before touch (R42), list capacities and table 6 (R43, R44),
the rings, `plan` allocating nothing, `MAY_GROW` against all 45 exports, no Babylon under `render/core/`, no
public API, no timing assertion, no new dependency.

| # | Finding | Answer |
|---|---|---|
| 1 | `frame.rs:228`: `scene::open` is skipped for any non-Ok reserve, `refused` is set only for `MemoryRefused`; another status would let `plan` run without `open` and lose `prev_world` | P3b: `refused` for every non-Ok status, with a test |
| 2 | **No view rows exist**: nothing writes tables 6 to 8, and no task of the plan owned them (a gap of the plan) | P3b writes the view feed (view rows, view inputs by block copy, pass rows) |
| 3 | **Row identity departs from the layout.** P3 wrote one row a thin drawable, existing only while a view's walk has acquired it, with `level_batch` at the mesh's own level; the layout (2.1, section 1) has one row a renderer mesh with every level's batch, chosen by the core from the view inputs | P3b rewrites the rows as the layout has them (decision 8) |
| 4 | `coreFrame` runs outside the `drawListsMs` timers, so the moved code's time would be missing from check 1 | P3b |
| 5 | The host sends the largest `visSlots` ever asked and keeps it private; a feed using this frame's value addresses view 1's block wrongly (R43) | P3b: the sent values are what feeds read |
| 6 | Nothing drains either ring; a refused frame and a skipped level are silent | P3b: the host drains the error ring and warns once a kind |
| 7 | Memory grown outside an export (a promise callback of wgpu) is never seen; the freshness check compares epochs, not buffers | P3b |
| 8 | Sub-material 0 only, `alpha_texture` 0, material rows written once; no `clustered` flag; the mesh-row map is private (P7b needs it); the casters rule omits `visible` | P3b (the rule: ruling at the revision) |
| 9 | `scene_reserve` after `plan` leaves the scene's published addresses dangling for `execute_seam` | P3b |
| 10 | Lists hold until the next may-grow call, not until the next `beginFrame` as two comments say | P3b |
| 11 | Test-only members: `CoreHost.current`, `createRefused`, `POOL_ROWS`; no caller: `Handles::is_current`, the three feed stubs' exports, `HANDLE_GENERATION_SHIFT` | P3b removes them |
| 12 | The bench flatters by omission (see above) | P3b |
| 13 | Switch off: `feeds.ts` with its stubs is imported statically; a slot lookup at each thin acquisition is not gated; a refused second renderer is never retried | P3b |
| 14 | In production a stale view is not caught | P3b: the buffer comparison of finding 7, in every build |
| 15 | `MIRRORED` is set by TypeScript where the layout says the core does | P3b |

**P8 part A, the idle rerun (the coordinator, 2026-12-24; no agent running, the runner's idle check read 0.4 to 0.7
cores; sessions `tauri-2026-12-24T10-11-49` and the `msedge` one after it, result files beside the agent's in
`spikes/render-core/worker/results/`).** Radeon 8060S, WebView2 and Edge 159, the display seen as 20.00 ms, a GPU
load of 1.5 refresh periods, five runs pooled (about 4,200 frames a mode), intervals in ms:

| Host | Mode | Frames/s | p50 | p99 | p99.9 | max | Time in frames over twice the median |
|---|---|---|---|---|---|---|---|
| Tauri | unpaced | 31.27 | 20.49 | 80.11 | 101.19 | 139.55 | 24.75 % |
| Tauri | paced (two in flight) | 31.20 | 39.99 | 40.11 | 40.36 | 79.97 | 0.00 % |
| Edge | unpaced | 31.13 | 20.46 | 80.24 | 100.24 | 120.94 | 28.64 % |
| Edge | paced | 30.90 | 39.99 | 40.11 | 40.28 | 40.38 | 0.00 % |

GPU completions: unpaced p99 99.4 ms (Tauri) and 97.4 ms (Edge), paced 35.6 and 35.0 ms. The page thread's own
animation frames under Tauri: 39.85 a second unpaced (p99 79.5 ms), 49.98 paced (p99 20.3 ms). Latency with a
light load: the stamp drawn is 18.4 to 18.9 ms old (p50; max 22.0 ms; the refresh is 20.0 ms), none drawn twice,
none skipped, in all five runs: one frame added, never two. Resize and re-attach: 60 of 60 frames in every run.
The same picture as the agent's reading under load. **Not judged:** tearing and how the two modes look (nobody
watched); when a frame reached the glass (a worker's WebGPU canvas has no presentation feedback). These are the
numbers for owner item O3 (the stability gate); the packet's cost (part B) is still to come.

## Wave 4

**Launched together, 2026-12-24, on disjoint files:** P3b (the review's 15 findings: the rows as the layout has
them, the view feed, the first layout revision as additions), P4a (culling) and P8 part B (packets).

**P4a merged 2026-12-24** (`proof/p4a-cull`, merge `fe19c57f7`; one strong agent, 38 min, 4 commits; no leaf, the
lead wrote `bounds.rs` and `frustum.rs`). Built: world bounds for logged rows whose mask has TRANSFORM or MESH
(every live row on a whole-table frame, and the live rows of a mesh written after its drawables), and the cull of
every row up to the high-water against up to 32 views, four rows a step, in place; `run` allocates nothing.
`vis_mask` is live and in the frustum; `visible` and `layer_mask` are the list rule's (P4b). `CullOut`: `rows`,
`views`, `live`, `bounds_written`, `bounds_beyond_log`.

- **The equality rule with TypeScript** (doubles against 32-bit floats): the core's box contains TypeScript's and
  is larger by at most 2^-19 of the summed terms a face, so every row TypeScript keeps the core keeps, and the core
  keeps extra rows only within about 2 mm a kilometre of a plane. **For P4b and P5:** a list can hold a row
  TypeScript culled when its box is that close to a plane; check 1's comparison of lists must allow exactly that
  and nothing else. `world_bounds` is not bit-equal to TypeScript's (P4c reads it).
- **Module:** 117,762 to 126,207 B.
- **Checks at the merge (two agents compiling):** `test:render` (cargo 114, Node 33, hash ok); Vitest
  `render/core`, `render/visibility`, `reproducibleWasm` (16 files, 178 tests). Fails-before, by the coordinator:
  with the outward rounding set to 0, all four tests of `tests/cull_rule.rs` fail.
- **The speed-up (the plan's stop rule: under 1.3 times, stop for the owner). The agent's reading, the machine
  idle when sampled, two runs agreeing; the coordinator's quiet rerun is below when made.** Microseconds a frame,
  TypeScript / core SIMD / core scalar, by the core's stage timers:

  | Rows | Cull, 1 view | Cull, 5 views | Bounds, 1 % moved | 10 % | 100 % |
  |---|---|---|---|---|---|
  | 10,000 | 154 / 22 / 75 (7.0, 2.1) | 908 / 83 / 274 (10.9, 3.3) | 2.5 / 2.0 / 3.0 (1.24, 0.83) | 18 / 7.4 / 15 (2.5, 1.2) | 181 / 51 / 127 (3.5, 1.4) |
  | 20,000 | 326 / 44 / 144 (7.5, 2.3) | 1,807 / 166 / 551 (10.9, 3.3) | 3.9 / 2.5 / 4.0 (1.6, 0.97) | 37 / 11 / 27 (3.3, 1.4) | 368 / 105 / 260 (3.5, 1.4) |
  | 100,000 | 1,694 / 215 / 724 (7.9, 2.3) | 9,079 / 828 / 2,746 (11.0, 3.3) | 22 / 7.2 / 15 (3.1, 1.5) | 282 / 63 / 136 (4.5, 2.1) | 2,063 / 500 / 1,281 (4.1, 1.6) |

  Both stages together against wall time around `plan`: SIMD 3.9 to 10.8 times, scalar 1.6 to 3.3 times. **The
  rule is met** for the stage and for the cull in both arms. Under 1.3 in one corner: the bounds of 100 to 200
  moved rows (2 to 4 microseconds either way: scattered rows, about 20 ns a row on both sides) and the scalar
  arm's bounds at 10 % of 10,000. The TypeScript side is the equivalent work only (the box transform and the
  six-plane test as the product's functions do them); left out of it: change detection, the sphere, the camera's
  sphere test in level selection.
- **Left for others:** the scene publishes no high-water and its group bits are private, so the cull keeps its own
  high-water and reads the bits from the descriptors (a scene accessor at the next touch of `scene/`); the render
  workspace has no scalar feature of its own (the scalar arm is `node native/render/build.mjs --scalar`, into
  `test-results/render-core/scalar/`); the stage timers are whole microseconds.

**The contract between batching and the casters stage, 2026-12-24 (the coordinator; wave 1's review, finding 10).**
Rulings R46 (batching builds the view and casters passes; the casters stage builds the caster rows and then the
cascade passes' ranges, appended to the same lists) and R47 (the cull's equality rule, from P4a). `BatchOut` and
`PassSpan` are in `render-core/src/batch/mod.rs` with final signatures; the module was rebuilt for the hash
(126,323 B). With it **P4c's Rust half started a wave early**, beside P3b and P8 part B: batching is still a stub,
so its tests drive `casters::run` on a frame the test fills as batching will; an end-to-end case through `plan`
is owed at P4b's merge. P4b waits for P3b (the row's rule and the layout additions).

**P3b merged 2026-12-24** (`proof/p3b-rows`, merge `5e95fc5ae`; one strong agent, 71 min, 5 commits; the wave 3
review's 15 findings). Built:

- **The row is the layout's.** One drawable row a `MeshRenderer` and model mesh, made in the first core frame after
  the feature's sync resolves the renderer and freed on release; no view or sweep touches it. `level_batch[k]` is
  the batch of the group's level `k` for that mesh (its own level, its last level beyond that, the impostor where
  the group's level is the impostor's); `visible` is the renderer's enabled state. A batch row is interned by
  `DrawKey` and needs no Babylon batch. A non-thin renderer gets `PER_OBJECT` with no batch, and the adapter draws
  it (R17). Materials: one row a slot, polled each frame and rewritten on change.
- **The view feed** (`render/babylon/coreViewRows.ts`): a view row a planned view, the view inputs by block copy
  at the `vis_slots` the host sent, a pass row a view pass and casters pass with a key hash.
- **Layout revision 2, additions only** (`ABI_VERSION` 0xa7e73eb5): drawable `caster_batch` u32×8 and flag
  `CLUSTERED`; batch `fade_batch`, `material_count` and flag `IMPOSTOR`; caster flag `CLUSTERED`.
  `proof-layouts.md` §3.2 has the list rules in full (crossfades without extra rows or per-view copies, rows not
  seen, the null slot, clusters, the casters pass, order).
- **The host:** the sent capacities readable by feeds; the error ring drained and warned once a kind; freshness by
  the memory's buffer in every build; `frame_begin` refuses counts above its capacities; the test-only members
  gone; nothing of `render/core/` but types loaded with the switch off; `coreFrame` timed into `drawListsMs`.
- **Not covered:** static blocks, cluster instances, crowds and HLOD have no rows (the adapter draws them); tinted
  scene views get a view row and no pass row; `jitter` 0 and `dr_scale` 1 in the view row.
- **Module** after the merge with P4a's: 127,271 B (42,437 B brotli).
- **Checks at the merge (two agents compiling):** `test:render` (cargo 117, Node 33, hash ok); Vitest `render/core`,
  `render/babylon`, `render/visibility`, the extraction test, the import guards, `myco.test.ts`,
  `reproducibleWasm` (99 files, 662 pass, the one failure the baseline `crowdDraws` one); typecheck.

**The write time, again (finding 12; the agent's reading at 17 to 26 % CPU load, the quiet rerun is owed).** The
writer's call against an in-place write: 0.73 to 0.88. **The adapter's whole path against the same in-place write:
1.43 to 1.93, over 1.5 in part of its range.** Where it goes: a moved renderer's matrix is written twice, once
into the writer's queue when the feature moves it (about 20 ns a row) and once into the table when the write
window opens (about 20 ns). The queue is there because the feature moves renderers while the World is synced,
before `frame_begin`, and `frame_begin` is what copies `prev_world` and sizes the tables.
**The coordinator's reading of the stop rule:** its measure is the design's, "the writer with a mask and a log in
the loop" against an in-place write (api §3.1), and that holds (1.28 to 1.35 on a quiet machine before the rework,
under 1 after it). Its fallback, a ring for the mesh table, would not remove the second copy: a ring is the same
queue. So the track goes on, and the owner sees the wider figure at the top of the decisions file with the remedy:
open the write window before the World's sync (`frame_begin` takes the capacities at the end of the previous
frame, and the frame's settings move to `plan`), which removes the queue; about a day, and it changes
`frame_begin`'s signature, so it is not made mid-wave. In milliseconds: 40 ns a moved row is 0.04 ms for 1,000
moved rows and 0.8 ms for 20,000.

**P4b launched** on `5e95fc5ae` (batching; its oracle is `render/babylon/batchOracle.test.ts`). In flight beside
it: P4c's Rust half, P8 part B.

**P4c's Rust half merged 2026-12-24** (`proof/p4c-casters`, merge `2823e20c9`; one strong agent, 35 min, 3
commits). Built in `render-core/src/casters/` (`mod.rs`, `ids.rs`, `owners.rs`, `cascades.rs`): the caster rows,
instance-major, built when `frame_flags::CASTER_FEED` is set; stable ids (each drawable row heads a chain of ids,
one a submesh; a freed row's ids cool until the frame ends; no hash, and no matrix read for a row outside the
log); the moved list; the cascade passes' ranges by calling `vis_cull::Casters::cull` itself, one cull a cascade
view, split by `which`. `CastersOut` has the two lists' final totals, the counts left out, and every pass's span.
Summary fields filled: `range_count`, `instance_count`, `caster_count`, `moved_count`, the stage's timer.

- **Against the oracle:** ADR 0739's 2,000 boxes: 669 kept by planes and 485 with the size rule, by both, no
  difference; 100,000 seeded casters against three views: equal to the rule.
- **Module** after the merge: 150,818 B (51,055 B brotli); `vis-cull` linked in is most of the growth.
- **Checks at the merge (two agents compiling):** `test:render` (cargo 148, Node 33, hash ok); Vitest `render/core`,
  `reproducibleWasm`, `coreRows`, the extraction test (9 files, 78 tests). Fails-before, by the coordinator: with
  the still/moving split removed, `a_pass_takes_the_still_casters_or_the_moving_ones` fails.
- **A first reading of its cost** (the agent's, a native development build under load): about 0.32 ms for 20,000
  casters with 200 moved and no cascades. Not a figure of record.
- **Owed, by whom:**
  - *At P4b's merge (coordinator):* an end-to-end case through `plan` with batching's real casters pass; the
    cascade stage reads "casts through clusters" from the batch's `CLUSTERED` flag, which TypeScript never sets:
    revision 2 put that flag on the drawable, so the stage reads the drawable's.
  - *P4c's feed:* `CoreHost` sets `settleFrames` and `capacities.casters` (0 today, so nothing moves by
    motion and no caster row fits); `CASTER_FEED`; a batch names one material, so `cutout` and `hidden` are right
    only for submeshes of slot 0; no morph-target flag; nothing lists the rows that left; `moved` and `version`
    are supersets of the layout's (also set on a mesh write and for rows absent last frame); the mover rule is
    TypeScript's doubling rule, not plain settle frames; a range's `changed` is always set; the size rule runs on
    the outward-rounded boxes (R47), so a caster at the threshold could differ from TypeScript (none did).
  - *Layout, at the next revision:* `Diagnostics` has no field for the counts left out.

**P8 part B merged 2026-12-24** (`proof/p8b-packets`, merge `15749ea92`; one strong agent, 82 min and a 7 min
fix, 6 commits). Built: `packet_pack` and `packet_apply` (`render-wasm/src/worker.rs`, the scene's part in a new
`scene/packet.rs`), written from the column descriptors as constant tables (revision 2's columns travel with no
change); the proof page's packet phase, and a shared-memory comparison (T1) on a core-only module
(`spikes/render-core/worker/shared-core/`).

- **The format as built** (`proof-layouts.md` §5, marked (P8)): little-endian, 4-aligned; a header; a frame
  section carrying `Capacities` and `FrameSettings`; for each row table one section **a dirty mask** (the indices,
  the dirty bytes, `gen`, that mask's columns), where §5 had one section a table; frees are rows of mask 0; a
  table that overflowed or resyncs, and tables 6 to 9, travel whole.
- **The worker's order** is `frame_begin` (with the packet's records), apply, `plan`: `frame_begin` makes the
  `prev_world` copy (R36), so the packet cannot be applied before it. On the page `packet_pack` takes `plan`'s
  place; a packet that does not fit loses the frame and the next is a full resync.
- **A defect found at the merge, by the coordinator's check, and fixed by the agent:** on the merged tree the fuzz
  test failed: after damaged packets a full resync left six rows live on the worker above the page's high-water
  mark. The cause was in the packet code (a whole section freed nothing above the page's mark); a page core made
  anew resyncing an existing worker would have kept the old page's drawables. Before the merge the test's seed
  happened to drive the mark to the whole table. Fixed (the worker frees what it holds above the mark), with a
  test of that case and the fuzz test forced to a low mark; both fail without the fix.
  **Lesson, into every later brief:** a branch whose base is behind the integration branch merges it and reruns its
  tests before it reports; and a seeded test says what it relies on the seed to produce.
- **Not built:** merging packets the worker has not read (§3.7: one plan a packet); a `Diagnostics` field for
  dropped packets (counted in `stale_writes`); T1 with the presenting module (the comparison's module has no
  wgpu) and T1's real handoff (the comparison alternates by message).
- **Module** after the merge: 172,861 B (57 KB brotli); the packet code is about 22 KB of it.
- **Checks at the merge:** `test:render` (cargo 161, Node 34, hash ok); Vitest `render/core`, `reproducibleWasm`
  (7 files, 64 tests).
- **The agent's reading, under load (not a timing; the idle rerun is the coordinator's):** 10,000 changed rows a
  frame (a packet of 710,664 B), the page's cost of the packet (pack, copy out, post): p50 0.145 ms under Tauri
  and in Edge, p99 0.39 and 0.47 ms, max 0.72 and 0.60 ms; the writes themselves 0.185 ms; the worker's apply 0.11
  ms; the same rows through shared memory (writes and post) 0.205 ms. At 1,000 rows 0.07 ms, at 100,000 0.73 ms.
  Every checksum of the worker's tables matched (3,950 checks). **The 0.3 ms target holds at the median and not
  at p99 in this reading.**

**P7b's skeleton review, 2026-12-24** (a fresh agent, read only, 13 min; its memo is the source of rulings R48 to
R51). The three choices, ruled by the coordinator in line with the design: the core draws every thin-batch caster
and Babylon's task keeps the rest (R48); two seams around Babylon's task, the cache's rule deciding what is stale,
and Babylon drawing everything until the core's pipelines are ready (R49); Babylon's generator still computes the
matrices, once a frame before `plan`, and the core never draws with a matrix a frame old (R50); the core imports
Babylon's own shadow map, no buffer export is needed, and "same contents" is shown in the seam spike's page (R51).
What the memo found that the plan did not have: Night City's 250 skinned walkers keep Babylon's task running every
frame, so check 2's saving is the thin batches' share, not the whole pass; the depth comes from the fragment
stage with a normal bias, so the mesh rows need normals; nothing in the product can show one cascade's depth, and
a view that could would be public API (for the owner); the cache decides what is stale after `plan` today and
must decide before it. **Split:** (1) the device's growth, the pass, the shaders and the GPU proofs in the spike
page, launched now beside P4b; (2) the feed and the frame-graph switch, after (1) and P4b merge.

**P7b part 1 launched** on `ba39e8af4` (`proof/p7b-pass`, one strong agent): layout revision 3 (additions),
the device's growth, the cascade pass as two seams, the caster shaders, and two proofs on the GPU in the seam
spike's page (G1: Babylon samples a depth array layer the core wrote, first, before the pass is written; G2: the
core's layers equal Babylon's within one depth step). It runs beside P4b; they share no source file (P4b:
`batch/**`; this: `passes/**`, the device crates, `seam.rs`, the layout). Started ahead of the plan's wave 6
because its inputs (P7a, the casters stage, the batch contract) are merged and the night is unattended.

**P4b merged 2026-12-24** (`proof/p4b-batch`, merge `1908424d2`; one strong agent, 53 min, 3 commits). Built in
`render-core/src/batch/` (`mod.rs`, `lists.rs`, `streams.rs`): the ranges of every view pass and the casters
pass, by batch row and `sort_id`, in one walk of the hot columns a pass with a counting scatter (a sort only for a
range found out of order); the instance streams, in the format the adapter uploads today; `changed` exact (a
range's rows, copies, order and fade bits against last frame's, and the logs for moved rows); a frame in which
nothing is new does no walk; what does not fit is left out and counted. The rules are written out at the head of
`batch/mod.rs`, with three places where `MeshBatches` was followed over the letter of §3.2 (a fade from or to a
culled level; the cluster rule by row; the casters pass fades only while its level is not culled).

- **Against `MeshBatches`** (`batchOracle.test.ts`, 80 frames, 240 passes, 2,889 batches, 6,881 instances, with
  2,398 part-way fades, 480 lightmap rectangles, 828 moving): instances, matrices, fades and rectangles bit-equal.
  Two differences, each named in the test and ruled: the order inside a batch (R52: the core's stands) and the
  previous matrix of an instance made while moving (R53: the core's stands, it is the correct one). **Not covered
  by the oracle** (the null engine has neither): passes culled on the GPU and cluster views; Rust tests only.
- **`vis_mask` is not read:** the lists follow the view inputs, which are TypeScript's answer for the view, so
  R47's allowance does not reach the lists. The core's cull (P4a) is then not on check 1's path through the
  lists; it serves the casters stage's own cull and the stage timers. To state in P9.
- **Module** after the merge: 198,061 B (65,439 B brotli).
- **Checks at the merge (one agent compiling):** `test:render` (cargo 176, Node 34, hash ok); Vitest `render/core`,
  `reproducibleWasm`, `batchOracle`, `coreRows`, the extraction test (10 files, 79 tests). Fails-before, by the
  coordinator: with the sort removed, three batch tests fail (the order test, the seeded scene, scalar against
  SIMD).
- **The agent's reading, under load (not a timing):** 20,000 rows, SIMD: 2 passes: nothing new 23 µs; crossfades
  only 272 + 13 µs (lists + streams); 1 % moved 274 + 31; all moved 388 + 123. 5 passes: 87; 782 + 35; 787 + 74;
  969 + 342. Scalar within 3 % for the lists; streams 1.5 to 1.7 times slower when all move. **Any change of a
  view's inputs (a moving camera's levels, a running fade) forces the full walk.**
- **Not filled:** `draw_calls`, `triangles`, `draws_per_queue` (the stage has no submesh data). **Did not fit:**
  `BatchOut` gained `ranges_left_out` and `instances_left_out` (as the casters stage's, `Diagnostics` has no
  field); `scene_refused.rs` forbids growth after a refused frame, so two bitsets are optional.
- **For P5:** `inst_world`/`inst_prev` are Babylon's 16-float buffers; `inst_fade` is valid only for fading
  batches and `inst_st` only for lightmapped ones; valid from `plan` to the next `frame_begin` or
  `scene_reserve`; an unchanged range may have a new `first`.

**Launched on `1ff17896a`, beside P7b part 1:** **P5** (`proof/p5-batch-feed`: `coreBatchFeed.ts`,
`meshBatches.ts`, `meshes.ts`; a strong agent where the tree has a mid one, because the wave 3 review found the
mid-level writer had departed from the layout and these are the adapter's two hottest files; decision 14), and a
small follow-up (`proof/casters-join`, a mid agent): the casters stage reads the drawable's `CLUSTERED` flag,
and an end-to-end test through `plan` with batching and casters both real. The three share no source file; each
that changes Rust rebuilds the committed module, which the merges reconcile.

**The casters join merged 2026-12-24** (`proof/casters-join`, merge `302b2c04c`; one mid agent, 11 min, 2
commits). The casters stage reads the drawable's `CLUSTERED` flag (a clustered row is left out of a `clusters`
cascade pass unless its batch is an impostor, batching's rule). New `tests/plan_casters_join.rs` (5 tests): 12
frames through `frame_begin`, the host's writes and `plan` with nothing stubbed, each frame against slow
references (the casters pass's lists, the caster rows, the ids, the moved rules, the range order and bounds, every
cascade pass), two undersized-capacity cases, and `plan` allocating nothing; the seed's facts are asserted.
- **A defect the join found, fixed:** a crossfading drawable's two instances shared their caster ids, and the
  second was always flagged moved. Neither stage's own tests could see it (the casters host never listed a row
  twice). The second copy now continues the drawable's id chain.
- `BatchOut` needs nothing more. `caster_flags::CLUSTERED` is not set by the stage (it cannot know what a view
  pass drew through clusters): for P4c's feed.
- **Checks at the merge (two agents compiling):** `test:render` (cargo 181, Node 34, hash ok). Fails-before, by
  the coordinator: with `casters/` as before the merge, the join's test and the cluster test fail.
- **Module:** 198,158 B.

**P7b part 1 merged 2026-12-24** (`proof/p7b-pass`, merge `cc7bb0d70`; one strong agent, 82 min, 13 commits; it
merged the integration branch and reran before reporting, as briefed). Built: layout revision 3 (additions:
`CascadeView.light_dir`; cascade flags for the depth clamp and the flip; material flags for the alpha sampler;
vertex layouts 0 to 3; the caster pipeline key; the seam number; `PlanSummary.pass_us`; alpha textures from
import slot 64; `STATUS_NOT_READY = 8`; the GPU-side structs; `ABI_VERSION 0xb127c2e8`); on the device trait
`epoch()` and `pipeline_error()`, with a new epoch a device so old ids cannot alias, and layer views keyed by
texture so a re-import makes new ones; `render-core/src/passes/` (`cascades.rs`, `geometry.rs`, `shader.rs`):
the cascade pass as two seams, not ready as a whole when a pipeline or a mesh is missing; `caster.wgsl` (depth
from the fragment stage, bias, normal bias, clamp, cutout, the Bayer fade); `mesh_alloc(mesh, vertexBytes,
indexBytes, layout)`; `tools/render-core-proof/depthCompare.mjs` with its test.

- **The GPU proofs, rerun by the coordinator at the merge** (`node spikes/render-core/seam/run.mjs`, Edge, adapter
  amd rdna-3; `RUNNER: PASS`, 21 pairs of layers, 22,020,096 texels):
  - **G1:** the core imports Babylon's own `depth32float` 512×512×2 cascade map and writes layer 0 between
    Babylon's shadow pass and its main pass; Babylon's material shows the pattern at 733 of 733 ground points;
    the layer read back is exact over 262,144 texels and layer 1 is untouched. R51's first proof holds.
  - **G2:** 152 seeded thin instances in 8 batches (boxes, knots, mirrored knots, two-sided and one-sided planes,
    cutout boxes, fading knots, boxes without normals), 3 cascades of 1024², Babylon's matrices and per-cascade
    normal bias: **the core's layers equal Babylon's bit for bit (largest difference 0 steps over 3 × 1,048,576
    texels), with the depth clamp on and off.** Not ready: both seams answer 8 and 6,291,456 texels stay untouched.
    Still casters with a clear then moving casters with a load leave exactly what one pass leaves. Controls: a
    normal bias 1 % off differs in 95,085 texels of cascade 0.
- **What G2 does not show:** it drives the real pass and backend from the spike's crate, not through the product
  module's `plan` (a Rust test added after the merge of batching shows `plan` gives the pass the same draws);
  a crossfade through real batching's fade twins on the GPU; Night City's own casters. Those are part 2's.
- **Module** after the merge: 308,950 B (the caster shader, the pass and the web backend's new calls are about
  110 KB). A tripwire, noted; nothing was traded for it.
- **Checks at the merge (one agent building):** `test:render` (cargo 198, Node 37, hash ok); Vitest (11 files,
  94 tests); `depthCompare`'s Node test (9).
- **Ruled:** a mirrored thin instance (R54).
- **Not built:** GPU timestamps for the pass (`pass_us` is CPU time); pipeline pacing. **Risks carried to part
  2:** the core's alpha sampler has anisotropy 1 where Babylon's default may differ for cutouts; handedness is a
  determinant scan of a range's instances each frame (a row flag the scene stage keeps would remove it).
- **Part 2 (after P5 merges, since both edit `coreMeshRows.ts`, `coreViewRows.ts`, `CoreHost.ts` and
  `BabylonRenderer.ts`):** the feed and the frame-graph switch, as the agent's list in its report has them.

**P7c's station merged 2026-12-24** (`proof/p7c-station`, merge `b52dbe3cb`; one mid agent, 10 min, 1 commit).
`SeamStation.ts` with `seamPlan.ts`: on the boulevard and wet street stretch of the path (fractions 0.05 to 0.30,
the camera moving, since a still camera would measure a cache that redraws nothing), after a warm-up that ends on
60 frames with no shader or pipeline made, it alternates `cascades` off and on in balanced blocks of 30 frames
(settle 5) by the core station's schedule and reports per side `cpuMs`, `frameMs`, `drawListsMs`, `gpuMs`, the
shadow passes' `passMs`, draw calls and triangles, with paired differences by unit; three captures a load (off,
on, off again: the second off is the picture rule's baseline). The harness's `--station seam` path
(`tools/render-core-proof/seam.mjs`) writes the result file and a line per criterion of check 2.
- **Missing from the public stats** (the report says so in a `missing` field): the seam's own cost and the core's
  pass time (the 0.1 ms criterion reads "not measurable yet"); frames the core was not ready; which casters each
  side drew; CPU attributed to the shadow pass. A new frame stat is public API: put to the owner ("Needs you").
- **Not verified by the agent:** nothing was run in a browser; the capture's timing; whether the switch is set
  before the renderer is made; how many casters the placement holds. The coordinator's smoke run answers these.
- **Checks at the merge:** `node --test tools/render-core-proof` (78); Vitest (3 files, 24 tests).
- **The coordinator's smoke run** (`--station seam --tier Low --arms aa --runs 1`, Edge, one agent working, so
  not a timing): the station runs to the end: warm-up settled, 400 frames a side, none excluded, three captures
  written and compared (off against off again: mean error 0.36 levels, 0.76 % of pixels over 8 levels, which is
  Babylon against itself on this stretch), every criterion line printed. One load's A/A differences: CPU p50
  −0.44 ms, the shadow pass's `passMs` +0.008 ms, GPU +0.20 ms: one load is inside the harness's known ±0.45 ms.

**P5 merged 2026-12-24** (`proof/p5-batch-feed`, merge `02fb3ad01`; one strong agent, 68 min, 5 commits). With
`Graphics.renderCore.extraction` on, `prepareViews` has the core list the frame's thin renderers
(`meshes.ts` `listInCore`: the core's frame runs there), `CoreBatchFeed.apply` walks the ranges once, and
`MeshBatches.fillCore` block-copies the streams into a second set of instanced meshes a batch (its "core"
sources). Not run on that path: `ViewChoices.update`, the per-renderer listing of every all-thin renderer and so
`MeshBatches.add`, `leave`, `settle`, `upload`, `writeInstances` for them. Still TypeScript: static blocks,
per-object renderers, cluster instances' drawn/hidden/casts, crowds, HLOD, tinted views. A frame the core cannot
list whole (no host yet, refused, rows unsettled, a tinted view, a list cut short) is listed by TypeScript, whole.
- **Checks at the merge (quiet machine):** typecheck; Vitest `render/babylon`, `render/core`, the extraction test,
  `domainImports` (87 files, 524 pass, the known `crowdDraws` failure).
- **Left open by the agent:** the casters' core source is not claimed by the shadow passes' expander, so it has no
  per-cascade cull, no size cull and no still/moving split; a per-renderer walk stays in TypeScript to notice a
  change of occlusion role; `fillCulled` loops by instance; after a refused frame an instance has no motion for a
  frame; `plan` has no "cut short" flag, so the feed asks one row more and treats a full list as cut; the core's
  frame now runs inside `prepareViews`, before the cascades are fitted (part 2 of P7b must order around that).

### Check 1, the first reading (coordinator, 2026-12-24, quiet machine): **not met, the core arm is slower**

`node tools/render-core-proof/run.mjs --tier High --size 1920x1080 --browser msedge --arms ab`, commit
`02fb3ad01`, 5 loads of 4 passes of 900 frames, Edge 159, idle 0.3 to 0.65 cores, cross-origin isolated; result
file `docs/design/0827-render-core/proof-data/check1-first-ab-2026-12-24.json`.

| | ts | core | core − ts, paired |
|---|---|---|---|
| `cpuMs` p50 | 18.93 | 20.74 | **+1.88 ms** (loads +1.80 to +1.97, sd 0.07) |
| `cpuMs` p99 | 32.99 | 36.19 | +3.9 (median of loads) |
| `drawListsMs` p50 / mean | 4.04 / 4.37 | 4.55 / 4.81 | +0.56 / +0.45 ms |
| `syncMs` / `prepareMs` / `passesMs` | 4.60 / 2.35 / 11.36 | 4.73 / 3.03 / 12.44 | +0.14 / +0.68 / +1.08 |
| draw calls p50 | 448 | 648 | **+200** |
| `gpuMs` p50 | 14.06 | 13.76 | −0.30 |

The pass rule is −1.0 ms or better and a `drawListsMs` ratio of 1.8; the reading is +1.88 ms and a ratio of 0.9.
The harness is sound (sd 0.07 across loads; the A/A floor is ±0.25). What it says before any diagnosis: (1) the
core arm draws 200 more draw calls a frame, and `passesMs` is 1.08 ms higher: the core's sources are drawn as
extra meshes (a second instanced mesh a batch a pass, and the casters' source unculled); (2) the TypeScript
arm's `drawListsMs` is 4.0 ms and the core arm's is higher, so most of that time is not the thin batches' lists
at all, or is still run. A profiled load an arm is running to attribute it.

**The diagnosis** (a profiled load an arm, `--profile both`, 3,600 frames each; the profiler's cost is in these
numbers, so they say where time goes, not how much; ms a frame, core arm minus TypeScript arm, by function):

| Where | TypeScript | core | Difference |
|---|---|---|---|
| **What the switch stopped running:** `MeshBatches.endPasses`/`upload`, `eachDrawable`, `leaveAll`, `add`, `ViewChoices.update`, `viewHolds`, `prepareViews` itself | about 2.3 | about 0 | **−2.3** |
| `listInCore`, whole | 0 | 2.64 | +2.64 |
| of it, `plan` in the module (one function) | 0 | 1.49 | +1.49 |
| of it, the feed's `apply` (`fillCulled` 0.47 self: a loop by instance for passes culled on the GPU) | 0 | 0.93 | +0.93 |
| Encoding draws: `replayedDraws.replay` and `drawStamps.read` (200 more draws a frame) | 3.75 | 6.13 | **+2.4** |
| `steadyMaterials.useOwnValues` (the core's meshes do not share the steady state) | 0 | 0.18 | +0.18 |
| The adapter's rows (`readMaterials`, `readPart`) | 0 | 0.14 | +0.14 |
| For scale, not moved yet: the virtual shadow maps' caster table (`virtualShadowCasters` `resize`, `write`, `follow`) | 1.50 | 1.63 | P4c's feed |

So: the TypeScript list work the switch removes is about 2.3 ms, which is the prize; the core's path spends 2.6 ms
to replace it and then costs 2.4 ms more in draw encoding. Three defects, none of them the design's:
1. **200 extra draws a frame.** The core's lists are drawn through a second set of instanced meshes, and they do
   not land as the same draws (and do not share the steady material state). The encoding of a draw is the frame's
   dearest per-item cost, so this alone is more than the whole prize.
2. **`plan` costs about 1.5 ms** where the batching stage's own bench read 0.3 to 1.0 ms for 20,000 rows. Not yet
   attributed by stage: the stage timers are not in the bench's report. Suspects: the cull stage, whose result no
   list reads on this path (R47's note), and a full walk a pass every frame because a moving camera changes the
   view inputs.
3. **`fillCulled` loops by instance** (0.47 ms) to make the GPU cull table's records.
And the caster table for the virtual shadow maps is 1.5 ms of TypeScript that the caster feed (P4c's second half)
is meant to take. **Next:** a fix task for 1 to 3 (P5b) and the caster feed, then the reading again.

### The quiet reruns owed (coordinator, 2026-12-24, no agent running, commit `0490877f8`)

**Culling (P4a's stop rule, 1.3 times), for the record** (`cull.bench.ts`, three runs within 3 % of each other; times
the TypeScript's):

| | SIMD | scalar |
|---|---|---|
| The cull, 1 view | 5.5 to 8.0 | 1.8 to 2.4 |
| The cull, 5 views | 9.9 to 11.2 | 3.2 to 3.4 |
| The bounds, 10 % to 100 % of rows moved | 2.4 to 5.1 | 1.2 to 2.3 |
| The bounds, 1 % moved (2 to 30 µs in all) | 1.0 to 3.0 | 0.7 to 1.9 |
| Both stages against the wall time of `plan` | 2.5 to 10.8 | 1.29 to 3.3 |

**Met with SIMD everywhere it matters. Scalar is at the line in one cell** (10,000 rows, 1 view, all moved: 1.29
to 1.30) and under it for the bounds of a few hundred moved rows, where the whole cost is microseconds. Zero rows
TypeScript keeps that the core culled; scalar and SIMD wrote the same bits.

**Write time (P3's stop rule, 1.5 times), both measures** (`meshWriter.bench.ts`, three runs):
the writer's call against an in-place write **0.67 to 0.90** (the writer is the faster); the adapter's whole path
(the hook at the move, then the replay in the write window) against an in-place write **1.36 to 2.58** (11 of 18
cells over 1.5; 23 to 55 ns a row against 13 to 29). The wider measure does not hold on a quiet machine either.
The owner's item stands as written, with these figures.

**Batching's stage** (`batch.bench.ts`, 20,000 rows, SIMD / scalar, µs): 2 passes: nothing new 23 / 31 (plan 69 /
179); crossfades only 268 / 282; 1 % moved 270 + 33 / 284 + 32; all moved 385 + 130 / 400 + 215 (plan 810 / 1,150).
5 passes: nothing new 88 / 106; crossfades only 760 / 825 (plan 930 / 1,310); all moved 950 + 350 / 1,010 + 500
(plan 1,700 / 2,350). **A frame in which any view input changed walks every row of every pass: 7.6 ns a row a
pass**, which is the 1.5 ms `plan` of the first reading on Night City, where the camera always moves.

**P5's own bench in a test engine** (`batchFeedScene.bench.ts`, 20,000 renderers, a view and the casters,
`prepareViews` ms, off / on): nothing moved 0.26 / 0.52; 1 % moved 0.71 / 0.98; all moved 3.56 / 1.95. Of the
on arm with nothing moved, 0.33 is the TypeScript walk that stays.

**The packet (P8 part B's acceptance, 0.3 ms at 10,000 changed rows), idle** (`run.mjs --only-packets --packets
600`, 3,000 frames a row, ms; Tauri / Edge):

| | p50 | p99 | max |
|---|---|---|---|
| The packet (pack, copy out, post), 10,000 rows in order | 0.150 / 0.140 | 0.370 / 0.390 | 0.560 / 0.525 |
| of it: pack | 0.085 / 0.080 | 0.170 / 0.190 | 0.430 / 0.415 |
| of it: copy out | 0.020 / 0.020 | 0.075 / 0.080 | 0.245 / 0.280 |
| of it: post | 0.045 / 0.040 | 0.170 / 0.160 | 0.320 / 0.335 |
| The packet, 10,000 rows shuffled | 0.145 / 0.140 | 0.520 / 0.490 | 0.620 / 0.620 |
| The packet, 1,000 rows | 0.060 / 0.065 | 0.240 / 0.230 | 0.410 / 0.560 |
| The packet, 100,000 rows | 0.665 / 0.665 | 1.740 / 1.670 | 2.010 / 2.125 |
| The writes themselves, 10,000 rows | 0.180 / 0.180 | 0.250 / 0.255 | 0.440 / 0.635 |
| The worker: apply, 10,000 rows | 0.100 / 0.100 | 0.160 / 0.160 | 0.300 / 0.250 |
| Shared memory instead (writes and post), 10,000 rows | 0.200 / 0.200 | 0.320 / 0.315 | 0.490 / 0.660 |

**0.3 ms holds at the median with half to spare and not at p99 (0.37 to 0.39 ms), on the idle machine too.** The
p99 is in all three parts, the post's alone being 0.17. Every checksum matched (1,975 checks a host), no packet
refused, no frame skipped. Against shared memory the packet costs the page 0.13 ms more at the median for 10,000
rows (0.33 against 0.20 with the writes).

**Launched on `43edb604d`, three strong agents on disjoint files:** **P5b** (`proof/p5b-draws`: the switch-on
frame encodes the same draws as the switch-off frame; the steady state shared; `fillCulled` by block; the rows'
per-frame polling; `meshBatches.ts`, `coreBatchFeed.ts`, `meshes.ts`, `coreMeshRows.ts`), **P5c**
(`proof/p5c-plan`: attribute `plan` by stage on Night City, then cut it, results bit-identical: work nobody
reads, a cheaper walk, an incremental frame under a moving camera; `render-core` `batch/`, `cull/`, `frame.rs`),
**P4c's feed** (`proof/p4c-feed`: the virtual shadow maps' caster table from the core's caster rows;
`coreCasterFeed.ts`, `virtualShadowCasters.ts`, `virtualShadowTask.ts`, `casters/`). P5b and P5c may each run
single harness loads for attribution (their own ports); their milliseconds are not readings. P7b's part 2 waits
for these (it shares `CoreHost.ts`, `coreMeshRows.ts`, `coreViewRows.ts`).

**All three agents were cut off by the model's usage limit (2026-12-24), mid-task; nothing was lost.** Each had
committed; the coordinator committed what was uncommitted as WIP on the agent's branch (P5c: the lists' delta
walk, `4ddd0794c`; P4c's feed: a debugging probe, `dd92f0d22`). P5c and P4c's feed were restarted from those
commits on another model (`proof/p5c-plan-2`, `proof/p4c-feed-2`), each briefed to establish the state it found
before going on. P5b had finished its change and its tests and was about to take its own reading.
**Lesson:** "commit early and often" in every brief is what made this a restart and not a redo.

**P5b merged 2026-12-24** (`proof/p5b-draws`, merge `d76055ec3`; 4 commits; no report: verified by the
coordinator from its commits and the checks). A pass now has **one instanced source a batch whoever listed its
instances**: the core's range is a block at the front of the source's buffers and what the feature lists itself
follows, so draw stamps, steady material values, replay records and the expander's claim are shared by both arms
and the second set of sources is gone. **The 200 extra draws** were, by its commit, ranges of passes culled on
the GPU none of whose instances the view sees: the TypeScript path makes no mesh for those, and the feed now
reads the view's hidden block by the range's instances and makes none either (the core has no flag for it yet).
The casters' list goes through the expander like the feature's own (caster number, box, still or moving, casts
through clusters by entry), so cascades and faces cull it as before.
- **Checks at the merge (two agents working):** typecheck; Vitest `render/babylon`, `render/core`, the
  extraction test, `domainImports` (87 files, 526 pass, the known `crowdDraws` failure).
- **Not known until a reading:** the draw counts on Night City; whether `fillCulled`'s loop and the rows'
  per-frame polling (items 4 and 5 of its brief) were done. A paired load is running for the counts.

**Owner, 2026-12-24, on models:** "Fable should be used for long term coordination, complex planning, or highly
complicated implementation. Opus should be the default for most agents, and haiku or sonnet should be for simple
code implementation, lookups, or questions." Applied from here on (the tree's tier table is amended): every launch
names its model; leads are on Opus; a Fable agent needs a stated reason; leaves, lookups and simple edits go to
Sonnet or Haiku. The two restarted tasks (P5c, P4c's feed) are on Opus already. Up to this point every lead of the
night but three (the casters join, P7c's station, and the two restarts) had run on the coordinator's model.
- **A reading after P5b** (2 paired loads, commit `d76055ec3`, two agents working, so the milliseconds are not of
  record): draw calls p50 **448 (ts) and 446 (core)**, where they were 448 and 648; `cpuMs` p50 core − ts **+1.02
  ms** (loads +1.00 and +1.04), where it was +1.88; `drawListsMs` p50 +0.60. The extra draws are gone and with
  them about 0.9 ms; what remains is the list time itself (`plan`: P5c) and the caster table (P4c's feed).
  **Open:** the core arm draws 2 fewer calls than the TypeScript arm at the median; which two, and whether
  anything is missing from the picture, is for the wave's review and the picture check.

**Owner, 2026-12-24, on the write-time stop rule:** "Yes, make the write-window change now". Task **P3c**: the
core's write window opens before the World's sync, a moved renderer's matrix is written once into the table, and
the adapter's queue is removed; `frame_begin`'s contract changes (a ruling will say how, after a survey of what
`frame_begin` does and who reads the frame's settings). It waits for P5c and P4c's feed to merge (it changes
`frame.rs` and `CoreHost.ts`, which they hold) and lands before check 1's reading of record. A read-only survey
is running on a small model.

**R55 (the write window), from the survey.** `frame_begin`'s capacities cannot be known before the World's sync
(rows are made in it; views, passes and list sizes come from the views' preparation after it), so `frame_begin`
stays where it is and keeps its signature. What moves is the one step the queue existed for: `scene::open` (the
`prev_world` copy and the return of freed rows) becomes its own export, `frame_open`, class A0, run once a plan,
and the host calls it before the first write after a `plan`. A moved renderer is then written once, into the
table, during the sync. This is a smaller change than the log's first sketch (capacities at the end of the
previous frame, settings at `plan`): no signature changes, the worker's packet path and the existing Rust tests
keep their order. The survey also found the design text and the code apart in two places (api §5.1 says
`frame_begin` "reads and clears the logs; applies frees": `plan` does; R36 says `scene::reserve` copies
`prev_world`: `scene::open` does): corrected when P3c merges.

**P3c launched** on `6499027c9` (`proof/p3c-window`, one lead on Opus; the survey before it on Sonnet). It was
to wait for P5c and P4c's feed, but R55 keeps its hunks out of theirs (`frame_begin` and a new function in
`frame.rs` against the body of `plan`; the window in `CoreHost.ts` against additive settings), so it runs beside
them and merges the integration branch before it reports. Acceptance: the adapter's whole path at most 1.5 times
an in-place write in every cell of `meshWriter.bench.ts` (quiet rerun by the coordinator), the queue gone, the
existing suites unchanged in meaning.

**P4c's feed merged 2026-12-24** (`proof/p4c-feed-2`, merge `8227b729c`; the first agent cut off, an Opus agent
finished it in 20 min). With `Graphics.renderCore.casterFeed` on, a source of the frame's caster list that the
core's lists filled has its casters from the core's caster rows, by the core's ids and versions
(`coreCasterFeed.ts` `walk`, `virtualShadowCasters.ts` `followCore`, `putCore`): for those sources `follow`,
`resize`, `write`, `settle` and `put` do not run. One per-row calculation is left: a box transform for a
rewritten row that casts with another level's mesh.
- **Stays in TypeScript:** per-object meshes, skinned or morphed meshes, crowds, HLOD proxies, terrain, materials
  with their own shadow-depth shader, lines and trails, and any source that also holds feature-listed instances
  (static blocks): such a source goes to TypeScript whole.
- **Fallback:** a frame not planned, refused or cut short, and a switch-off frame, runs TypeScript whole. A source
  never holds casters from both paths: on the way out the core's casters are removed (their pages dirtied) and
  `follow` rebuilds; on the way back `followCore` removes TypeScript's and holds the run anew. A source that
  changes hands is a first sight to the side that takes it, so for one frame a moving caster can be flagged
  still: extra page invalidations, not wrong shadows.
- **P5b had broken the first agent's feed** (the casters' pass draws from the passes' own sources now); the
  restart adapted it (`keyOf` takes the source the expander claims; a run matches only when the source's instance
  count is the run's). This is the lesson's case: it merged the integration branch before reporting and found it.
- **The Rust half's owed list:** settle frames, the casters capacity, `CASTER_FEED`, the mover rule (the core
  doubles now; a drawable that can crossfade is no mover for that alone): exact. `cutout`/`hidden` for material
  slots above 0: taken from TypeScript's per-submesh parts instead of the core's flag; a per-row material column
  is for the next layout revision. Morphed meshes excluded. Rows that left: found by `seenAt`. `moved`/`version`
  supersets: a row reread, no extra page. Outward-rounded boxes: about a page at an edge.
- **Checks at the merge (two agents working):** `test:render` (cargo 198, Node, hash ok; module 309,117 B);
  typecheck; Vitest `render/babylon`, `render/core`, the extraction test, `domainImports` (88 files, 531 pass,
  the known `crowdDraws` failure). **Fails-before, by the coordinator:** with `if (e.held) this.unhold(e)` taken
  out, 2 of the 5 feed tests fail (the refused-frame test and the batch-of-one test).
- **Not shown without a GPU:** the pages redrawn and the picture; cluster casters' hiding (none under NullEngine).
  The picture check is the milestone's.
- **A reading after the feed** (2 paired loads, commit `8227b729c`, two agents working: not of record): `cpuMs`
  p50 ts 18.32 / core 18.12, core − ts **−0.20 ms** (loads −0.34 and −0.06), where it was +1.02 before the feed and
  +1.88 at first; `drawListsMs` p50 4.18 / 3.78 (−0.40, a ratio of 1.11 where the rule asks 1.8); draws 448 / 446;
  `gpuMs` 15.14 / 15.06. The core arm is ahead for the first time; the rule (−1.0 ms, 1.8 times) is not met. Still
  to land: P5c (`plan`), P3c (the queue's second copy).

**P5c merged 2026-12-24** (`proof/p5c-plan-2`, merge `d73110ded`; the first agent cut off, an Opus agent finished
it in 41 min). Three cuts in `plan`, results bit-identical:
- **Lists by delta** (`batch/delta.rs`): on a frame where no drawable row's part in the lists changed, the slots
  whose view inputs differ from the kept copy of last frame's are found by a compare, only their rows are
  evaluated again (by the rule function the walk uses), and the edits are merged into last frame's ranges; it
  gives up to the walk when a list has no room or too much changed.
- **Streams:** a changed range copies its unchanged runs from last frame's entries and writes only the new
  instances (`streams::shift_pieces`); a range that only moved is moved as a block.
- **No cull on a frame drawn from the core's lists** (`frame_flags::EXTRACTION`): nothing reads `vis_mask` on
  such a frame (the lists follow the view inputs; the casters stage uses `world_bounds`). The bounds still run;
  `CullOut` says 0 views and 0 live; the next frame that culls is right (a test in `cull.rs`). Decision 17.
- **The equality test** (`tests/batch_delta.rs`): a second core forced onto the walk every frame (one row's flags
  rewritten: no test-only item); 4,000 frames with room and 2,000 with about the room the scene lists (680 cut
  short); it asserts its seed's facts (2,607 and 887 frames shaped for the delta, 398 with too much changed).
  **Fails-before, by the coordinator:** with `changed_slots` cut to one slot both tests fail.
- **Bench, the agent's, machine shared (SIMD / scalar, `plan` µs, 20,000 rows, before → after):** 2 passes, camera
  0.5 % 697/847 → 140/160, 2 % 716/862 → 267/290, 10 % 747/900 → 531/643, all moved 844/1236 → 819/1125; 5 passes,
  0.5 % 2022/2496 → 548/617, 2 % 2155/2635 → 1159/1257, 10 % 2253/2737 → 2128/2480.
- **`plan` on Night City by stage (one load, under load, µs):** wall 450 to 535 (470 to 610 before the cull skip);
  cull 0 (50 to 99); lists 95 to 129; streams 65 to 94; **casters 250 to 270, now the largest stage**. 2 passes,
  about 14,000 instances, 360 to 410 ranges. So `plan` was about 0.5 ms without the profiler, not the 1.5 ms the
  profile showed.
- **Left:** the ranges lie back to back, so one edit moves every entry after it and the streams' cost under a
  moving camera scales with all entries; ranges with slack would need a change to `proof-layouts.md` §3.2 and a
  ruling. The casters stage. The agent saw `coreBatchFeed.test.ts` "allocates nothing in a steady frame drawn
  from the core's lists" fail in its worktree (an allocation at `coreMeshRows.ts` `readPart`); it passes in the
  coordinator's runs before and after the merge: watched.

**P3c merged 2026-12-24** (`proof/p3c-window`, merge `0d615344e`; one Opus agent, 23 min; R55). Built:
`frame_open` (A0) calls `scene::open` once a plan (a private `opened` flag on the scene's state, cleared by
`run`, so a refused frame leaves the window open); `frame_begin` calls `scene::accept` (the log's size, then the
window if nothing opened it); signature and `ABI_VERSION` unchanged. On the host, `MeshWriter.close()` at `plan`
sets the writer's epoch to −1, so the first write after a plan goes through `ready()`, which opens the window and
binds: the one branch is the epoch check the writer already had. A may-grow call inside the window rebinds at
the next write. Removed: `queueWorld`, `flushWorlds`, `unqueueWorld`, `dropWorlds`, `MovedRows`, `growQueue`, the
queue's arrays, `EntryRows`' `matrix`/`queue`/`at`. `meshes.ts` unchanged.
- **Where R55 did not fit:** a window that writes past the old log's size, followed by a `frame_begin` that
  lengthens the log, would have had the core read entries never written; `accept` keeps such a log an overflow
  (`Log::keep_overflow`, `scene/storage.rs`, outside the brief's list: accepted, it is the log's own module).
- **Written then freed in one window:** the core already handled it (the free zeroes the row, its dirty byte
  included); pinned by tests now.
- **Tests:** Rust `scene_window.rs` (7), `window_allocations.rs`, one in `scene_refused.rs`; Vitest 6 in
  `CoreHost.test.ts`, 3 in `coreRows.test.ts`. **Fails-before, by the coordinator:** with the direct write taken
  out of `moved`, 4 `coreRows` tests fail.
- **The bench under load (the agent's; whole path ÷ in place, was 1.36 to 2.58):** 10,000 rows 0.77 to 1.21;
  100,000 rows 0.82 to 3.80, where the bare write at the hook's own place is itself slow (27 to 52 ns against 16
  to 30 in place): the loop's scattered access, not the writer. The quiet rerun is the coordinator's.

**Checks on the tree with both merged (`0d615344e`, no agent running):** `test:render` (cargo 210, Node, hash
ok; module 334,036 B, 109,965 B brotli); typecheck; Vitest `render/babylon`, `render/core`, the extraction test,
`domainImports`, `reproducibleWasm` (89 files, 552 pass, the known `crowdDraws` failure). Check 1's second
reading of record is running (5 paired loads, idle check on).

**Check 1, the second reading of record (2026-12-24, commit `0d615344e`, quiet, 5 paired loads, Night City High
1920x1080, Edge; idle check 0.42, 1.13 (warned), 0.55 cores): NOT MET, close.** Result file:
`docs/design/0827-render-core/proof-data/check1-second-ab-2026-12-24.json`.

| | ts | core | paired core − ts | rule |
|---|---|---|---|---|
| `cpuMs` p50 / p99 | 17.32 / 29.39 | 16.49 / 29.02 | **−0.94 ms** (loads −0.73, −0.95, −1.32, −0.86, −0.95; sd 0.22) | ≤ −1.0 |
| `drawListsMs` p50 / mean | 3.97 / 4.19 | 2.77 / 2.98 | −1.18 (sd 0.06); **ratio 1.43** | ≥ 1.8 |
| sync / prepare / passes | 4.28 / 2.38 / 10.33 | 4.29 / 2.23 / 9.52 | | |
| draws p50 | 448 | 446 | | |
| `gpuMs` p50 | 14.16 | 14.02 | | |

From +1.88 ms and a ratio of 0.89 at the first reading. For the ratio the core arm's list time has to come down
to 2.2 ms: another 0.57 ms.

**Where the core arm's list time goes (a profiled load an arm, ms a frame with the profiler's cost):**
`listInCore` 1.98 inclusive: `plan` 0.61 (one wasm function; the casters stage is its largest part by P5c's
timers); the batch feed's `apply` 1.15, of it **`fillCulled` 0.54** (0.48 self: each instance of a changed range
of a GPU-culled pass is copied, its box transformed and `culling.setInstance` called, in JavaScript), `fillPlain`
0.40 (0.03 self, the rest `writeBuffer`: +0.29 against the TypeScript arm), **`castCore` 0.19** (the expander's
columns for the casters' range, one step an entry: it works out again what the core's caster rows already hold),
`apply` 0.10 self, `readClusters` 0.06, `settlePass` 0.04; **`readMaterials` 0.06 and `readPart` 0.06** (the
rows polled every frame); the caster feed's `walk` 0.10 and `followCore` 0.19 inclusive. Gone from the TypeScript
arm's side: `resize` 0.78, `write` 0.56, `upload` 0.52, `leave` 0.23, `replace` 0.22, `eachDrawable` 0.15,
`upload` (vsm) 0.14, `put` 0.12, `settle` 0.11, `add` 0.11. Still in both arms: `prepareViews` 0.33 self,
`expire` 0.23.
**So the next cuts are the per-instance JavaScript left in the feed** (P5b's items 4 and 5, which its agent did
not reach, and `castCore`): task P5d.

**The write time after P3c, on a quiet machine** (`meshWriter.bench.ts`, commit `0d615344e`, one run; ns a row):

| rows | moved | (a) writer's call | (b) in place | (a)/(b) | (c) whole path | (c)/(b) | (d) in place where the hook is | (c)/(d) |
|---|---|---|---|---|---|---|---|---|
| 10,000 | 1 % | 12.0 | 15.0 | 0.80 | 13.0 | **0.87** | 12.0 | 1.08 |
| 10,000 | 10 % | 11.6 | 16.0 | 0.72 | 13.5 | **0.84** | 7.8 | 1.73 |
| 10,000 | 100 % | 11.6 | 15.9 | 0.73 | 12.4 | **0.78** | 16.2 | 0.77 |
| 100,000 | 1 % | 12.1 | 13.4 | 0.90 | 32.3 | **2.41** | 27.4 | 1.18 |
| 100,000 | 10 % | 11.8 | 13.1 | 0.90 | 26.6 | **2.04** | 32.8 | 0.81 |
| 100,000 | 100 % | 11.8 | 13.1 | 0.90 | 16.2 | **1.23** | 19.2 | 0.84 |

The whole path against an in-place write was 1.36 to 2.58; it is **0.78 to 0.87 at 10,000 rows**, under the rule's
1.5 in every cell. At 100,000 rows two cells are over (2.41, 2.04), and there an in-place write made where the
hook is costs as much or more ((d): 27 to 33 ns): the time is the engine's own loop over scattered renderers, not
the write (the whole path is 0.81 to 1.18 times (d)). The second copy is gone; what is left at 100,000 rows is the
order the engine visits its renderers in, which the ECS-order work of a later stage addresses, not this one.
(The batch bench's scalar columns in this run are from a stale scalar module; the scalar readings wait for a
rebuild with `node native/render/build.mjs --scalar`.)

**Launched on `968684a1b`, two leads on Opus, on named regions:** **P5d** (`proof/p5d-feed`: the per-instance
JavaScript left in the view passes' feed: `fillCulled`, the extra `writeBuffer`, the rows' polling; it may add a
stream to the layout, revision 4, if the core must emit one) and **P7b part 2** (`proof/p7b-switch`: the device
in the product, caster geometry, the cascade views before `plan`, the cache's rule before `plan`, the two seams
around Babylon's shadow task, the claims, the fallback; it may run the seam station and part 1's GPU proofs).
`castCore` (0.19 ms) stays with P7b part 2, which owns the casters' pass. Both merge the integration branch
before reporting. The design text is brought in line with R55 and the survey's two findings
(`api-and-models.md` §5.1 and §5.2, `architecture.md`'s phases, R55's "as built").

**P5d merged 2026-12-24** (`proof/p5d-feed`, merge `22d73c3b0`; one Opus agent, 43 min). A GPU-culled pass keeps
its instances' slots and item places; the core says, for a changed range, where each entry stood in last frame's
range and whether its values may differ (**layout revision 4**: `Instance.inst_from`, `Instance.inst_run`;
`ABI_VERSION 0xb127c2e8` → `0x4be2b1e0`; `streams::carry`); kept runs move as block copies and only new or
written entries get `setInstance` and a box, so the boxes are the TypeScript path's bit for bit. Additive outside
its files: `gpuCulling.ts` (`setItem`, `NO_INSTANCE`).
- **Its counts on Night City (core arm, a frame):** 383 to 435 ranges, 34 to 40 changed; 17 to 23 culled ranges
  with 1,480 to 2,120 instances, about 5 % new or changed. The cull table's upload was 550 to 615 KB in about 150
  writes against the TypeScript arm's 14 to 19 KB in 30; about 370 KB of it was `fillCulled` (gone), **about 240
  KB is the casters' pass (`casterToGpu`), P7b part 2's region.** 203 to 206 materials polled, about none changed.
- **Not done:** the polling (Babylon's materials give no change notice; `BabylonMaterialLibrary` would have to
  count versions); `apply`'s own time. `plan` rose from 0.14 to 0.22 ms in the 20,000-row bench (`carry`).
- **Checks at the merge (one agent working):** `test:render` (cargo 210, hash ok; module 335,281 B); typecheck;
  Vitest `render/babylon`, `render/core`, `render/visibility`, the extraction test, `domainImports` (98 files,
  664 pass, the known `crowdDraws` failure). The agent's fails-before: its still-frame test fails on the old feed
  (one write of 40 records); the equality test fails when written entries are not rewritten.
- **A layout note for `proof-layouts.md` §3.2 (revision 4):** `inst_from` is the entry's index in last frame's
  range of the same pass and batch, bit 31 (`INST_WRITTEN`) when its values may differ, `u32::MAX` (`INST_NEW`)
  when new; `inst_run` is the end of the run of kept entries with consecutive `inst_from`; both are written for
  changed ranges only.
- Some of this branch's commits carry another co-author line than the ground rules name (the agent's session
  told it its own); left as they are.

**The profiler misleads on this path; an unprofiled split** (temporary timers, not committed in the product:
`tools/render-core-proof/probes/stage-split.cjs` applies them; one paired load of Night City High, an agent
working, means a frame in ms):

| | `ViewVisibility.apply` | of it the core's frame | caster table | sum |
|---|---|---|---|---|
| TypeScript arm (900 frames) | 3.36 | | 1.77 | 5.13 |
| core arm, frames drawn from the core's lists (804) | 2.52 | 1.62 = prepare 0.01 + `frame_begin` and writes 0.17 + `plan` 0.57 + `apply` 0.87 | 0.56 | 3.09 |

- **The stat's ratio is 1.66 by these means** (1.56 by the harness's p50, 4.14 against 2.65, that load).
- **The stat holds more than the moved code.** In the core arm 0.90 ms of `ViewVisibility.apply` is not the core's
  frame: the features' own preparation, the other features' lists, the objects' lists, the casters' refill, which
  the proof does not move and both arms run. Taking that as the same in both arms, the TypeScript the core
  replaces is 2.46 ms of lists against the core's 1.62 (1.5 times), and 1.77 ms of caster table against 0.56 (3.2
  times; part of the 0.56 is the casters the core does not cover, in both arms). **Moved code together: between
  1.9 and 2.2 times**, by how much of the caster table's 0.56 is unmoved (0 to 0.5 ms). The plan's rule is on "the
  moved code's stage timers"; the log has used the whole stat since the first reading. **Both go in the report,**
  and the owner sees both: the coordinator does not pick the kinder one.
- **Where the core's frame is still fat:** `apply` 0.87 (the casters' pass: `castCore` and 240 KB a frame of
  `casterToGpu`; the caster feed's walk), `plan` 0.57 (the casters stage about 0.25).
- **A start-up defect, found by the split:** each time a host is made (here: each time the bench turns the core's
  switches on, because turning every switch off disposes the host) about 70 frames run with no host, then **29
  frames run the TypeScript lists and the core's frame both, at 22 to 25 ms of core time a frame** (prepare 10 to
  11 ms, writes 12 ms), before the lists are the core's. A start-up hitch of about 0.7 s in all; the measured
  window appears to begin after it (the core arm's mean would show it otherwise), but its p99 may not be clean
  of it. To look at: why the rows are prepared and written whole for 29 frames in a row.

**The start-up defect, read (a Sonnet survey, read only; cause not found by reading).** The code predicts one or
two frames to settle (`coreBatchFeed.test.ts` expects the core's lists "from the third frame" for 40 cubes), no
budget of rows a frame exists, and the capacities are counted before `frame_begin`, so nothing should take 29.
What the split's numbers pin down: in those frames `host.frame` ran from `BabylonRenderer.coreFrame`, so
`listInCore` returned before any core call (`coreLists`, `coreViews` or the batch feed's `host` still null), and
`prepare` and `write` cost the same every frame, so the rows stayed pending and were retried whole
(`coreMeshRows.ts` `resolve` and `writeEntry` on every pending entry; an entry stays pending while `ready(set)`
fails or `alloc` gives 0). Two candidates: a feed that stays unloaded or unbound for those frames after a second
host is made (no test makes a second host after every switch went off); rows that cannot become ready for 29
frames (something asynchronous they wait on). **Next:** a probe a frame (which of the three is null; pending
count; `createRefused`; whether `reslot` queued), then the fix, as its own small task after P7b part 2 merges
(same files). Not on check 1's path: the measured window starts after it.

**P7b part 2 merged 2026-12-24** (`proof/p7b-switch`, merge `54c2fbe3c`; one Opus agent, 77 min). With
`Graphics.renderCore.cascades` on, a World's engine shares its device with the core (`createEngine` with
`worldSurface`), the core holds the casters' geometry (`casterGeometry.ts`, `CoreHost.attachDevice`, `meshAlloc`,
`meshCommit`), the cascaded map's frame is prepared before the core's frame (`shadowPasses.ts` `prepareCascades`:
the cache's update, `fit()` (R50), `decide()` (R49)), and the frame graph runs seam 0, Babylon's shadow task (its
clear skipped, held batches giving nothing: `MeshBatches.claimCascades`), seam 1. **The fallback rule is in one
place** (`coreCascades.ts` `before`): the core draws only when this frame's rows exist for this generator, the
plan was not refused or cut short, the decisions and the map are the ones planned for, no held batch would be
drawn unlike Babylon's, and the seam returns Ok; otherwise nothing is held and Babylon draws all of it.
- **Stays Babylon's:** blended surfaces and materials whose shadow moves by itself (the core's passes skip them,
  `passes/cascades.rs`); static blocks and HLOD (a batch is held only when the core's count of its casters equals
  Babylon's); a compressed or turned alpha texture makes the frame not ready (not only that caster).
- **Two things the rulings had not said, found by the agent:** no engine was ever made with a shared device
  (fixed); and a host disposed when every switch is off is made again at each flip of the station's switch
  (ruling **R56** below keeps it).
- **Checks at the merge (quiet):** `test:render` (cargo 211, hash ok; module 335,382 B); typecheck; Vitest
  `render/babylon`, `render/core`, `render/visibility`, the extraction test, `domainImports`, the seam plan test
  (101 files, 679 pass, the known `crowdDraws` failure); proof tools 78; the seam spike's runner PASS. Fails
  before, by the coordinator: without the held-batch line in `expand`, the claim test fails. The agent's: the
  claim and decide tests fail without their code; **its fit-guard test passes without the guard** (it tests
  nothing yet).
- **Not verified:** a not-ready frame and a fallback frame on a real device in a test; `extraction` and `cascades`
  on together; the seam passes' labels in the pass timer read "mycoCull" for two of them.

**Check 2, first reading of record 2026-12-24** (quiet: 0.2 to 0.8 cores in use; commit `54c2fbe3c`; 5 loads a
tier, the switch flipped in one page, 400 frames a side a load; data in
`docs/design/0827-render-core/proof-data/check2-{low,high}-first-2026-12-24.json`). **Not met.**

| on − off, median of 5 | Low | High | rule |
|---|---|---|---|
| picture (MAE; share over 8 levels) | 0.279; 0.65 % (Babylon against itself 0.315; 0.74 %) **pass** | 0.790; 0.88 % (0.926; 1.61 %) **pass** | no worse than Babylon against itself |
| renderer CPU `cpuMs` p50 | **−1.95 ms** (sd 0.10) **pass** | **−0.06 ms** (sd 0.16) **fail** | lower, past the ±0.25 noise floor |
| of it: passes / prepare (lists) | −3.11 / +1.62 | −2.25 / +1.96 | |
| shadow passes' `passMs` | +0.172 **fail** | +0.057 pass | ≤ +0.1 |
| all passes' `passMs` | +0.243 **fail** | +0.270 **fail** | ≤ +0.1 |
| GPU time p50 | +0.247 (sd 0.12) **fail** | +0.246 (sd 0.19) **fail** | ≤ +0.1 |
| draw calls | 1739 → 1370 | 613 → 461 | |
| one seam ≤ 0.1 ms | not measurable (no public stat; owner's yes or no) | | |

- **What it says about CPU.** Babylon's shadow task gets 2.3 to 3.1 ms cheaper. The core's frame, which with
  `cascades` alone is all extra (rows, `plan`, the cascade feed; `drawListsMs` 1.18 → 2.80 on Low, 3.43 → 5.45
  on High), takes 1.6 to 2.0 ms of it back: on High nothing is left. With `extraction` on, that frame is already
  paid for and replaces the TypeScript lists, so **the product's case is the three switches together, and no
  station measures it yet.** The rule is on `cascades` on, and by it High fails.
- **What it says about GPU.** The core's casters pass costs the GPU more than the Babylon pass it replaces on Low
  (0.484 ms against 0.398) and the same on High (0.346 against 0.343); and one pass after the seam reads higher
  with the switch on (Low: `geometry0` 0.361 → 0.676; High: `giWorld` 0.900 → 1.012), which is either the flush's
  cost landing on the next pass or the timer's. To look at: whether the core draws casters Babylon culls from a
  cascade, and what the pass after seam 1 pays for.

**Check 1, third reading of record 2026-12-24** (quiet, 0.4 to 0.9 cores in use; commit `bc6a2500b`, code of
`54c2fbe3c`; Night City High, 1920×1080, Edge, 5 paired loads of 4 passes × 900 frames; data in
`proof-data/check1-third-ab-2026-12-24.json` and `…-scalar-…`).

| core − ts | SIMD build | scalar build | rule |
|---|---|---|---|
| `cpuMs` p50, median of loads | **−1.18 ms** (loads −1.36, −0.73, −1.11, −1.18, −1.29; sd 0.25) | **−1.16 ms** (−0.94, −1.21, −1.06, −1.16, −1.51; sd 0.22) | ≤ −1.0: **met by the median**, one load of each short |
| `drawListsMs` p50, ts / core | 3.96 / 2.60: **1.52 times** | 4.03 / 2.65: **1.52 times** | 1.8 times on "the moved code" |
| sync / prepare / passes, ts | 4.33 / 2.42 / 10.19 | 4.35 / 2.42 / 10.34 | |
| sync / prepare / passes, core | 4.44 / 2.09 / 9.36 | 4.49 / 2.13 / 9.37 | |
| `gpuMs` p50 | 14.15 / 14.18 | 14.13 / 14.27 | |
| draws | 448 / 446 | 448 / 446 | |

- **SIMD and scalar read the same.** On this path the wasm is `plan`, 0.57 ms of the frame, and the cull, where
  SIMD counts (5.5 to 11 times), does not run on an extraction frame (decision 17).
- **The unprofiled split, quiet** (`probes/stage-split.cjs`, 2 paired loads, settled windows, means a frame):
  TypeScript arm: lists 3.29, caster table 1.74 (5.03). Core arm: lists 2.53, of it the core's frame **1.65**
  (prepare 0.01, `frame_begin` and writes 0.17, **`plan` 0.57**, **`apply` 0.90**), caster table 0.55 (3.08).
  The whole stat by means: 1.63 times. The moved code: lists 2.41 against 1.65 (1.46 times), caster table 1.74
  against 0.55 (3.2 times); together **1.9 to 2.15 times**, by how much of the 0.55 is casters the core does not
  cover (0 to 0.5 ms), and on the assumption that the 0.88 ms of unmoved list work costs the same in both arms.
  **Of the core's 1.65 ms, 0.57 is wasm and 1.08 is the adapter's JavaScript** (the feed writing the core's lists
  into Babylon's instance buffers and cull table).
- **The start-up defect is there in every load:** 67 to 75 frames with no host, then exactly 29 frames at 21 to
  22 ms of core time (prepare 11, writes 9 to 10).
- **Open for check 1:** the picture (this station takes no captures); the 2 draws (446 against 448).

**Launched 2026-12-24, evening** (three agents on Opus, each in its own worktree from `f8333385f`, disjoint
files; their timings are indicative, the coordinator measures quiet after the merges):
- **P6b** (`proof/p6b-harness`; `tools/render-core-proof/**`, `samples/nightcity/scripts/bench/**`): the seam
  station flips all three switches together or holds `extraction` and `casterFeed` on both sides (the product's
  case, which check 2's first reading showed nothing measures); check 1's station takes captures and compares the
  picture; which two draws differ (446 against 448).
- **P5e** (`proof/p5e-startup`; `CoreHost.ts`, the mesh, view, batch and caster feeds, the core regions of
  `meshes.ts` and `BabylonRenderer.ts`): the start-up hitch (29 frames at 21 to 25 ms), by a probe, then the fix,
  with tests shown failing before.
- **P7d** (`proof/p7d-seam`; `coreCascades.ts`, `shadowPasses.ts`, `frameGraph.ts`, `native/render/**`, the
  module): whether the core draws casters Babylon culls from a cascade; what the pass after seam 1 pays for; the
  core's frame with `cascades` alone, split, and the work nobody uses removed; the fit-guard test; the labels.

**P5e merged 2026-12-24** (`proof/p5e-startup`, merge `4e5898821`; one Opus agent, 27 min). **The coordinator's
reading of the start-up defect was wrong, and the three entries above that say "29 frames in a row" are
corrected here:** there is no run of 29 frames. Check 1's station turns both switches off every 30 frames, and a
host in an engine that does not share its device is disposed then (R56), so one load made **75 hosts**; the
split's timers summed one first frame a host over about 30 blocks. By a probe a frame (3 loads, reverted):
- **A host's first frame** runs from `coreFrame` (the batch feed learns of the host in that frame's `prepare`),
  builds and writes all 16,032 rows once and the TypeScript lists too: 21 to 31 ms at the median. **From the next
  frame** nothing is pending, the lists are the core's, prepare 0.02 ms, writes 0.2 ms. Nothing was refused,
  `createRefused` 0, `reslot` queued nothing.
- **The frames with no host** (2 to 3 a host, not 70): `loadCore` imported the host's module again, and an import
  of a loaded module still settles in a task the page ran 60 to 106 ms later. **Fixed:** the renderer keeps the
  module, and `CoreHost.create` loads the module and the feeds' code side by side; after it, 0 frames without a
  host over 75 hosts.
- **The first frame's cost stands** (real work, once a host; a product makes one host). Drawing that frame from
  the core's lists too was tried and reverted by the agent: a host's first planned frame gives moving instances no
  motion vector where the TypeScript lists give theirs (the 80-frame equality test caught it).
- **The readings of record are not touched by it:** the station drops 5 frames after every swap
  (`--settle 5`), which covers the frames with no host and the first frame. But each core block of 30 frames
  starts from a new host, which a product never does; to weigh with R56 (keep the host in every engine) when the
  station is next changed.
- **Test:** 3,000 cubes through a real renderer, a first host and a second one after the switch went off: the
  first frame writes all rows, the next four write none. It passes on the old code (the defect it was written for
  was not there); shown to have teeth by mutation (rows written again every frame: fails).
- **Checks at the merge (two agents working):** typecheck; Vitest `render/babylon`, `render/core`, the extraction
  test, `domainImports` (90 files, 550 pass, the known `crowdDraws` failure).

**P6b merged 2026-12-24** (`proof/p6b-harness`, merge `09aea2e7e`; one Opus agent, 38 min; `tools/` and the
bench's stations only). The seam station takes `--flip SWITCHES|all` and `--hold SWITCHES` (default `--flip
cascades`, results as before; seam section v2, `seam.switches`); check 1's station captures four path views as
ts, core, ts again after the measured passes and compares them with the seam's measure (`picture.mjs`,
`benchCapture.ts`; schema v3; `--no-pictures` skips). Checks: proof tools 86, typecheck.
- **Found: with `extraction` on, the core's cascades never draw** (`--flip all` and `--hold extraction,casterFeed`:
  draws unchanged, no core shadow pass). The combined case measures a fallback until that is fixed (task P7e).
- **Check 1's picture, one load under load:** three of four views within Babylon against itself; the towers view
  fails on a tie (MAE 0.0561 against 0.0581 passes; share over 8 levels 0.00007 against 0.00006, about 20
  pixels). The rule has no tolerance and the baseline is one pair; not loosened. To read again over 5 loads.
- **The two draws (448 against 446):** by a temporary hook on Babylon's draw counter, the core arm draws about
  0.2 fewer a frame in each of `geometry0` and `render0`, from the thin-instance path: one batch the TypeScript
  path draws and the core's lists leave out in about a fifth of the frames. Which batch, and which side is right,
  is task P5f.

**P7d merged 2026-12-24** (`proof/p7d-seam`, merge `08cfeeb43`; one Opus agent, 38 min).
- **The core does not overdraw what it holds:** a cascade's instances for the held batches, Babylon / core, over
  600 frames of Low: layer 0 5,771 / 5,771; layer 1 24,128 / 24,128; layer 2 146,944 / 146,949 (still: 7,815 /
  7,815; 27,420 / 27,422; 311,523 / 311,525). The core already culls a cascade's casters with Babylon's planes
  and size rule. **Drawn twice:** the batches the expander does not hold (count unlike Babylon's, or a kind
  Babylon keeps), about 11 instances and 5 draws a frame (1.2 %); the picture is the same. Ruling R58.
- **A submit boundary costs the next pass about 0.3 ms of GPU time.** A seam that flushes and draws nothing: the
  first pass after each flush +0.31 to +0.37 ms (`shadow0` 0.44 → 0.78, `geometry0` 0.37 → 0.69), `gpuMs` +0.41 to
  +0.75. Real, not the timer's; the mechanism is not known (a GPU trace would say). **Fixed:** seam 1 and its
  flush are not run in a frame whose core lists no mover. Seam 0's flush stays: ruling R57.
- **The core's frame with `cascades` alone** (ms a frame, under load): `plan` 0.77 to 1.02 → 0.43 to 0.56 (no cull
  on a cascades frame; view passes list nothing without `EXTRACTION`, part of the lists' `Shape`); `apply` 0.44
  to 0.57 → 0.07 to 0.08 (a row's key text kept). Left: wasm about 0.5; JavaScript: `prepareCascades` 0.38 to
  0.47 (Babylon's own work, moved earlier), the mesh feed's row write 0.44 to 0.55, `frame_begin` 0.1.
- The fit-guard test now tests the guard (it compared NaN with NaN); the seams run before Babylon's debug group
  opens, so the timer names them `cascades/casters` and `mycoCull`.
- **Checks at the merge (quiet):** `test:render` (cargo 212, hash ok; module 335,232 B); typecheck; Vitest
  `render/babylon`, `render/core`, `render/visibility`, the extraction and seam plan tests, `domainImports`, the
  bench's tests (101 files, 683 pass, the known `crowdDraws` failure); proof tools 86. The agent's fails-before:
  the seam tests, the view-lists and cull tests, the fit and label tests; the apply speed-up has none (measured).

**Check 2, second reading of record 2026-12-24** (quiet, 0.2 to 0.8 cores; commit `08cfeeb43`; 5 loads a tier;
data in `proof-data/check2-{low,high}-second-2026-12-24.json`). **Closer; not met.**

| on − off, median of 5 | Low | High | rule |
|---|---|---|---|
| picture | 0.287; 0.47 % (0.352; 0.74 %) **pass** | 0.777; 0.73 % (0.936; 1.61 %) **pass** | |
| `cpuMs` p50 | **−2.52 ms** (sd 0.15) **pass** | **−0.31 ms** (sd 0.14; loads −0.53 to −0.13) **pass**, thin | past ±0.25 |
| of it: passes / prepare | −3.07 / +1.14 | −1.74 / +1.33 | |
| shadow passes' `passMs` | +0.111 **fail** (by 0.011) | +0.022 pass | ≤ +0.1 |
| all passes' `passMs` | +0.074 pass | +0.228 **fail** | ≤ +0.1 |
| GPU time p50 | +0.093 pass (sd 0.11) | +0.241 **fail** (sd 0.05) | ≤ +0.1 |

By pass, High: `cascades/casters` 0.353 against `shadow0` 0.345 before (the core's pass carries seam 0's submit
penalty), `giWorld` +0.09, the seams' cull 0.038. The core's frame still adds 1.1 to 1.3 ms of lists with this
switch alone.

**Launched 2026-12-24, night** (two agents on Opus, own worktrees from `e4b8dd4c6`):
- **P7e** (`proof/p7e-together`): the core's cascades with `extraction` on (the three switches together, the
  product's case); R57 (seam 0 without a flush where safe, measured); R58 (the mark); the mesh feed's row write
  with `cascades` alone.
- **P5f** (`proof/p5f-batch`): the batch the core's lists leave out in a fifth of the frames, which side is
  right, the fix if it is the core; the towers view's pixels.

**P7e merged 2026-12-24** (`proof/p7e-together`, merge `f81b38288`; one Opus agent, 48 min).
- **The three switches together now draw.** Cause of the fallback: with `extraction` on the core's frame runs
  inside `listInCore`, while the views are listed, and the frame had no cascade expander yet (`frame.cascades`
  null), so no rows were written. The renderer now takes the expander from the batch feed there
  (`coreBatchesOf`), and sets what the cascades read before the views are listed. The expander's news of changed
  casters settle after the lists (`endPasses`), so the early decision is told the rest as the maps draw
  (`BatchNews.more`, `prepareCascades(ahead = false)`, `CascadeCache.update` deciding again in the frame); **when
  the late decision is unlike the early one the frame is Babylon's: about 29 % of frames on Night City** (the
  agent's counters, removed).
- **Two weaknesses of that path, logged, not accepted as the design:** (a) the 29 % of fallback frames; (b) in an
  extraction frame the early fit reads the instanced casters' bounds as the last frame's lists left them (the
  core and Babylon still draw with the same matrices; the station's picture passes; a fast caster's depth range
  could lag a frame). Both come from the cache hearing of changed casters from Babylon's expander after the
  lists. **The data-oriented answer** is the core's own write log: the feed knows which casters were written this
  frame before `plan`. Task P7f, if the three-switch reading is worth it.
- **R57 built, measured and taken out** (the ruling stands as declined, by its own last sentence): with no flush
  at seam 0 the cost moved onto the core's pass, which then opens the frame's first submission: the shadow
  passes' delta on High +0.30 to +0.44 ms without the flush against +0.02 to +0.04 with it; `cascades/casters`
  0.49 to 0.81 ms against 0.37 to 0.42. **The submit boundary's cost is the hybrid's, and stays while Babylon
  hosts the frame.** Why a boundary costs the GPU 0.3 ms is still not known.
- **R58 built:** `batch_flags::HOST_CASTS` (`Batch.flags` bit 9; no layout revision): the cascade feed marks a
  batch it does not hold in the next frame's rows (dropped when the key changes, or a frame after the counts
  agree), and `casters/cascades.rs` gives a marked batch no instance.
- **The mesh feed's write with `cascades` alone** is 0.13 to 0.15 ms, nearly all the material poll, as with every
  switch on (0.15): nothing is rewritten a frame. P7d's 0.44 to 0.55 was a reading under load.
- **Checks at the merge (one agent working):** `test:render` (cargo 213, hash ok; module 335,250 B); typecheck;
  Vitest (101 files, 684 pass; the known `crowdDraws` failure; **`lightingVirtualSteadyFrame` failed once in the
  full run and passes alone three times**: watched, to rerun quiet). The agent's fails-before: the decide-again
  test, the mark's test, the Rust skip test. **No test of the renderer's wiring** (it needs a device); the
  station's `cascades/casters` pass with `--flip all` is the evidence (draws 608 → 489 on High).
- **The agent's `--flip all` runs, one load each, under load (indicative only):** High CPU +0.12 ms, Low +1.10 ms,
  picture pass on both. To be read quiet.

**P5f 2026-12-24: no change** (one Opus agent, 22 bench loads; nothing committed). **The two draws (448 against
446) are the station's, not a batch.**
- An A/A run (TypeScript in both slots) reads the same: 448 / 446 at the p50 in the quiet loads; the paired mean
  difference by path frame is −0.34 to −0.57 a frame in A/A against −0.19 to −0.39 in A/B. The distribution is
  steep at the p50 (p45 438, p55 468). The two slots draw different moments of a scene whose crowds, rain and
  level-of-detail crossfades run on real time.
- Frame for frame against A/A the core arm draws **0.14 to 0.16 more** a frame, all crossfade twins (`car_*`,
  `bench_*`, `vending_*`, `water_tank_*`, `antenna_*`): the crossfade clock is real time
  (`visibility/service.ts` `tick`), the core arm's frames are about 0.55 ms shorter, so a crossfade spans more
  frames (13.6 more crossfading groups a frame). In all 219 frames whose drawn sources differed, the crossfade
  count differed too; none differed on the same input. The listers' rules match line for line.
- **The towers view:** 2 loads with pictures, all four views pass (towers MAE 0.068 against 0.070, share 0.01 %
  both); the differing pixels sit in the same tiles as the baseline's (edges of lit window strips), and the core's
  capture is nearer the second TypeScript capture than the first: drift in time between shots.
- **A caveat for check 1, for the report:** with crossfades on the real-time clock the faster arm draws slightly
  more (more groups mid-fade), which counts against the core by a little.

**Readings of record, night of 2026-12-24 to 25** (quiet; commit `e342cbf87`; data in `proof-data/`).

*Check 1, fourth reading* (Night City High, 5 paired loads, SIMD): `cpuMs` p50 core − ts **−0.98 ms** (loads −1.10
to −0.81, sd 0.13); `drawListsMs` p50 4.00 / 2.57 (**1.56 times**); `gpuMs` 14.10 / 14.05. **The picture passes
over 5 loads, all four views** (core against ts: MAE 0.82, 0.85, 0.74, 0.07; ts against itself: 0.98, 1.00, 0.88,
0.07). The four quiet readings of the CPU difference since the caster feed: −0.94, −1.18, −1.16 (scalar), −0.98:
**at the rule's line (1.0), not clearly past it.**

*Check 2, third reading, and the three switches together* (5 loads each; on − off, medians):

| | Low, `cascades` | Low, all three | High, `cascades` | High, all three |
|---|---|---|---|---|
| picture | pass | pass | pass | pass |
| `cpuMs` p50 | −1.01 (pass) | **+0.71 (fail)** | −0.30 (pass) | −0.31 (pass) |
| passes / prepare | −1.78 / +1.11 | −0.63 / +1.28 | −1.75 / +1.33 | −0.99 / +0.62 |
| draw calls off → on | 1739 → **1490** | 1739 → 1650 | 613 → 461 | 613 → 494 |
| shadow passes' `passMs` | +0.120 (fail) | +0.123 (fail) | +0.029 | +0.031 |
| all passes' `passMs` | +0.037 | +0.058 | **+0.324 (fail)** | +0.154 (fail) |
| `gpuMs` p50 | +0.032 | +0.075 | **+0.312 (fail)** | +0.181 (fail) |

- **A regression from P7e on Low, found by this reading:** with `cascades` alone the on side drew 1370 calls at the
  second reading and draws 1490 now, and the CPU saving fell from 2.52 ms to 1.01. Read from the code: R58's mark
  as built (`coreCascades.ts` `claim`) makes a batch whose count differs for one frame Babylon's for at least two
  more (marked the next frame, where `claim` refuses it whatever the counts; unmarked a frame after they agree).
  The mark was to save 5 doubled draws; it costs 120 held ones. **The coordinator's ruling R58 was too blunt:**
  it should mark only a batch that stays unheld. Task P7f.
- **All three switches on Low is slower than all off (+0.71 ms):** the core's frame adds 1.28 ms of lists (Low's
  TypeScript lists are 1.2 ms in all; extraction was only ever measured on High) and the passes give back 0.63,
  because 29 % of frames fall back whole (P7e) and the marks hold less. On High it is 0.31 ms faster.
- **High's GPU time stays over (+0.18 to +0.31 ms):** the submit boundary (R57 declined).
- Vitest, quiet: the three render folders, 667 pass, the known `crowdDraws` failure; `lightingVirtualSteadyFrame`
  passes (its one failure was under load).

**Launched 2026-12-24, afternoon** (two agents on Opus, own worktrees from `8fbeebe84`):
- **P7f** (`proof/p7f-fallback`): R59: the mark only for a batch unheld 30 frames in a row (Low's 120 held draws
  back), the fallback by cascade (a layer mask to the core before seam 0); a report on the early fit's bounds.
- **P5g** (`proof/p5g-apply`): the JavaScript in the core arm's list time: the casters' pass uploads (240 KB a
  frame), the instance buffers written again, the material poll, `apply`'s loop, the casters stage of `plan`.

**P7f merged 2026-12-24** (`proof/p7f-fallback`, merge `ab01919e4`; one Opus agent, 33 min).
- **The coordinator's reading of Low's regression was wrong, and the entry above that blames R58's mark is
  corrected here.** By the agent's counters: the old mark held 3.0 to 3.6 batches a frame, all persistently
  unheld (their counts agreed 0.0 times a frame; runs of 30 frames, the block's length); narrowing it changed no
  draw. **The cause:** P7e's `BatchNews.more()` (`shadowPasses.ts`) advanced the news' serial a second time in
  every frame the core read ahead, and every point and spot light's map then took a frame as missed and drew
  every face again. Fixed (the serial stays): Low's on side draws **1370** again, CPU −2.2 to −2.4 ms in the
  agent's loads. Fails before, by the coordinator: with the old `shadowPasses.ts`, the new test "is not drawn again
  on a frame where nothing in its reach changed" fails.
- **R59 (a) built as written** (a batch marked after 30 unheld claims in a row, unmarked when the counts agree,
  held from its first unmarked frame); it changes nothing measurable on Night City, where the unheld batches are
  persistent.
- **R59 (b) built:** `execute_seam(seam, leave)`: an added argument, a mask of cascade layers the core neither
  clears nor draws (no new export, no row written after `plan`); `before` is still the one place the rule is
  decided (`leave` = the layers whose late decision is unlike the written one; all of them: Babylon's frame);
  `MeshBatches.claimCascades(claim, leave)` gives Babylon's task a held batch's casters in a left layer;
  `CascadeCache.coreDrew(left)` skips the task's clear only where the core drew. **With all three switches the
  frames that are Babylon's whole: Low 0.8 %, High 1.2 % (were 29 %); 27 % are partial on Low.**
- **The early fit's bounds (report):** the casters' union box sets only each cascade's depth range. With depth
  clamp (Night City) a caster leaving last frame's box toward the light is clamped; one leaving it away from the
  light, past every caster's far side, writes depth 1.0 and casts nothing for that frame; without clamp (PCSS) one
  rising past the near side is cut for a frame. Rare (the box is the whole scene's), **but a wrong shadow for a
  frame is a defect: queued as P7g** (extend the box with the rows written this frame before the fit; no later
  refit).
- **Checks at the merge (one agent working):** `test:render` (cargo 214, hash ok; module 335,236 B); typecheck;
  Vitest (101 files, 690 pass, the known `crowdDraws` failure). The agent's: the seam spike PASS; its tests each
  shown failing first. **Not covered:** the spike has no masked-layer case on a real device (the Rust null-device
  test covers the skip).
- **The agent's station loads, one each, under load (indicative):** Low default CPU −2.17; High default −0.33;
  Low all three **−0.95** (was +0.71); High all three +0.43; picture pass on all four; GPU lines not readable
  under load.

**P5g merged 2026-12-24** (`proof/p5g-apply`, merge `73dd6720e`; one Opus agent, 60 min; `meshBatches.ts` and
its test only). A changed range of a plain pass copies and uploads only the span of entries that are new, written
or moved (`fillPlain`, `uploadSpan`); the casters' pass (`castCore`) carries runs of kept entries by
`inst_from` / `inst_run` without comparing matrices, in place when nothing came or went.
- **By the agent's probe (core arm, settled window, under load):** `apply` 1.23 → 1.11 ms (`fillPlain` 0.69 →
  0.57: `castCore` 0.21 → 0.125, the upload 0.48 → 0.41). Instance-buffer bytes a frame, core arm 635 KB → 485 KB
  (the TypeScript arm 578 KB).
- **The brief's premise was off:** `casterToGpu` writes about no record a frame on High with virtual shadow maps;
  it was not the 240 KB.
- **A station artefact, found here:** the core arm's extra cull-table writes (86 KB a frame against 20 KB) are
  `fillCulled` writing ranges whole (about 220 entries a frame against 62 new or written) after each flip of the
  switch: the feed's columns are cleared at every block of 30 frames, so every source starts fresh. With the
  host made again every block (P5e) this is a second cost the station puts on the core arm that a product, which
  does not flip, does not pay. **To read:** check 1 with longer blocks (`--block 300`) beside the standard one.
- **Left:** the material poll (its properties have more than 10 writers outside the library: `liveTextureTransforms`
  every frame, `materialOverrides`, `surfaceState`, `graphMaterial`…; a counter in the library would miss
  changes); `sees` and the feed's loop (a per-range "seen" flag in the ranges table would be a layout change:
  proposed, not ruled); `plan`'s casters stage (rebuilds every row a frame; a skip is risky; not done).
- **Checks at the merge (quiet):** typecheck; Vitest (101 files, 691 pass, the known `crowdDraws` failure);
  `test:render` (cargo 214, hash ok). The agent's fails-before: one moved instance uploads its matrices alone
  ([512 × 4] bytes against [64 × 4] on the old file). **Not verified:** the picture after this change (the
  reading below takes captures); `uploadSpan` on a buffer that cannot be partly updated falls back to whole.

**Readings of record, 2026-12-24** (quiet, no agent running; commit `aec14b41e`; 5 loads each; data in
`proof-data/*-2026-12-24.json`).

*Check 1, fifth reading* (Night City High, 1920×1080, Edge):

| core − ts | SIMD, blocks of 30 (the standard) | SIMD, blocks of 300 | scalar, blocks of 30 | rule |
|---|---|---|---|---|
| `cpuMs` p50, median of loads | **−1.24 ms** (−1.36 to −1.15, sd 0.07) | **−1.73 ms** (−1.79 to −1.56) | **−1.17 ms** (−1.25 to −1.02) | ≤ −1.0: **met, every load** |
| `drawListsMs` p50, ts / core | 4.03 / 2.50: **1.61 times** | 4.18 / 2.49: **1.68 times** | 4.03 / 2.52: **1.60 times** | 1.8 on "the moved code" |
| picture, 4 views | **pass** (core against ts 0.82, 0.84, 0.73, 0.07; ts against itself 0.97, 0.99, 0.87, 0.07) | not taken | not taken | the same picture |
| `gpuMs` p50 | 13.99 / 13.91 | 13.88 / 13.55 | 14.13 / 14.13 | |

- **The station's flips cost the core arm about 0.5 ms** (blocks of 300 against 30): a new host and whole refills
  after every flip (P5e, P5g), which a product does not pay.
- **The unprofiled split at this commit** (`probes/stage-split.cjs`, blocks of 300, 2 paired loads, settled
  windows, means a frame): TypeScript arm lists 2.71, caster table 2.05 (4.76). Core arm lists 2.11, of it the
  core's frame **1.39** (prepare 0.01, `frame_begin` and writes 0.18, `plan` 0.62, `apply` 0.58), caster table
  0.56 (2.66). The whole stat by means: **1.79 times**. The moved code: lists 1.99 against 1.39 (1.43 times), the
  caster table 2.05 against 0.56 (3.7 times); together **2.07 to 2.44 times** (by how much of the 0.56 is casters
  the core does not cover, 0 to 0.5 ms; and on the assumption that the 0.72 ms of unmoved list work costs the
  same in both arms).
- **A first scalar run was void and is discarded:** the scalar build failed (Node not on the path in the
  coordinator's command), the run swapped in a stale module, the core refused it and both arms ran the TypeScript
  path (difference −0.01 ms). **The harness did not say so:** a load whose core arm never ran the core should
  fail. Task P6c.

*Check 2, fourth reading, and the three switches together* (on − off, medians of 5; the machine read slower in
these loads: the off side's CPU 22.1 ms on High against 20.8 in the earlier readings, and the spreads are wider):

| | Low, `cascades` | Low, all three | High, `cascades` | High, all three | rule |
|---|---|---|---|---|---|
| picture | pass | pass | pass | pass | |
| `cpuMs` p50 | **−2.97** (sd 0.24) | **−1.33** (sd 0.28) | **−0.26** (sd 0.26) | **−0.26** (sd 0.17) | lower, past ±0.25 |
| sync / prepare / passes | −0.94 / +1.11 / −3.18 | −0.78 / +1.35 / −2.13 | +0.43 / +1.15 / −1.81 | +0.46 / +0.10 / −1.00 | |
| draw calls off → on | 1738 → 1370 | 1738 → 1530 | 613 → 460 | 612 → 494 | |
| shadow passes' `passMs` | +0.121 fail | +0.226 fail | +0.024 | +0.102 fail | ≤ +0.1 |
| all passes' `passMs` | +0.180 fail | +0.204 fail | +0.258 fail | +0.360 fail | ≤ +0.1 |
| `gpuMs` p50 | +0.178 fail | +0.140 fail | +0.210 fail | +0.427 fail | ≤ +0.1 |

- **CPU passes in all four, thinly on High** (at the noise floor). **GPU time fails in all four** by 0.04 to 0.33
  ms: the submit boundary (R57 measured and declined).
- **On High the three switches together save no more than `cascades` alone** though `extraction` and `casterFeed`
  save 1.24 ms in check 1: check 1's tier default is virtual shadow maps, where the caster table is most of the
  saving (2.05 → 0.56 ms); with cascaded shadows there is no such table, the lists read 3.64 → 3.71 ms (the
  cascades' preparation and passes now sit in that time), and the passes give back 1.0 ms where `cascades` alone
  gives 1.8 (27 % of frames leave a cascade to Babylon; 494 draws against 460). Not broken down further.

**Layouts document brought up to the code, 2026-12-24** (`proof-layouts.md`): revision 4 (`inst_from`,
`inst_run`, §3.2 and §9 item 26), **revision 5** (the batch flag `host_casts`, bit 9: P7e added it and the
boundary's hash changed with it, `ABI_VERSION 0x08612d4d`; the log's P7e entry did not call it a revision, and it
is one), and `execute_seam(seam, leave)` (§9 item 28; an export's signature, outside the hash).

**Launched 2026-12-24, evening** (from `1767de36b`): **P7g** (`proof/p7g-bounds`, Opus: the early fit reads this
frame's caster bounds in an extraction frame); **P6c** (`proof/p6c-guard`, Sonnet: the harness fails a load whose
core arm never ran the core, and refuses a scalar module built from other sources); **a review** (Opus, read
only: where the proof's pieces meet, across the eight switch combinations).

**P6c merged 2026-12-24** (`proof/p6c-guard`, merge `53cc99651`; one Sonnet agent, 2 min; `tools/render-core-proof/`
only). A load fails (exit 1, no result written) when the page prints either of the engine's two warnings that a
renderer draws without the core (`loadCore`'s texts, matched from their start; checked by the coordinator against
`BabylonRenderer.ts:301, 308`); a scalar module is swapped in only if it holds the current sources' hash (the 16
bytes `render-wasm`'s `build.rs` embeds; `sourceHash.mjs` recomputes the hash by `build.mjs`'s rule). Proof tools:
94 pass (with the default Node, `node --test tools/render-core-proof/*.test.mjs`). **Not verified:** no real load
has run through the guard yet (the next scalar reading does); if `build.mjs`'s hash rule changes, `sourceHash.mjs`
must follow or every scalar swap is refused.

**P7g: no change, and the defect is not the proof's** (one Opus agent, 8 min; branch removed, it held no commit).
The box Babylon's cascade fit reads from an instanced casters' source is refreshed only when that source's buffer
grows (`makeRoom` → `setThinInstanceMatrices`); `upload`, `fillPlain` and `castCore` never refresh it, and with a
visibility service (per-view pass sources: every 3D scene) the batch's own refresh (`meshBatches.ts:907`) does not
run. **So with every switch off, on master too:** a source that never held more than 16 casters gives the fit no
box at all, and an instanced caster that moves past the box of the last grow stays outside the cascades' depth
range every frame, not one (with depth clamp it casts nothing only if it is past every caster's far side from the
light; without clamp, PCSS, also when nearer than the near side). Confirmed by the coordinator with the agent's
NullEngine probe (3 casters: the box is empty; one moved to z = 500: still empty; grown to 40: the box takes it
in; one then moved to y = −900: unchanged). The early fit of an extraction frame (P7e) differs from the
switches-off fit only on a frame a pass source grows and by which casters are listed. **Not fixed here:** it is the
engine's own defect, outside the proof, and its fix changes what the switches-off path draws (the proof's rule is
that off means as before). **For the owner: a ticket** (an engine-owned union box for each instanced caster source,
kept by the thin-instance version, so a still frame transforms nothing). The earlier entries that call this "the
early fit's bounds one frame old, P7g queued" are superseded by this one.

**The review of where the pieces meet** (one Opus agent, read only, 8 min, at `1767de36b`). No case found where
Babylon draws too little on an ordinary frame. Found sound: exactly one `CoreHost.frame` an engine frame in all
eight combinations and across flips; the write window (R55) through the idle host (R56); typed-array views taken
after the last call that can grow memory; marks, claims and the per-layer mask (R58, R59); disposal; nothing of
Babylon or the core in `index.ts`. Not covered: the Rust side beyond `HOST_CASTS`; the inside of `fillCulled` and
`castCore`; device loss in `sharedDevice.ts`; `virtualShadowTask.ts`' order; clusters and statics in
`MeshBatches`. **Findings (1, 2, 3 and 5 re-read by the coordinator and agreed):**
1. A steady frame with `cascades` on allocates (an array, a record, a copy of the decisions, a generator) and
   walks every mesh (`coreCascades.ts` `write`, `casterGeometry.ts` `sync`). → P7h.
2. With two cascaded lights the core's movers are drawn twice (`after` does not check whose task it follows): the
   same picture, an extra flush and pass a frame. → P7h.
3. If seam 1 fails in a frame seam 0 drew, the held batches' movers cast nothing that frame. → P7h (when can it
   fail; recovery).
4. The cascade feed does not refuse a frame whose rows are not settled (a full drawable table): a stale caster
   can cast a ghost shadow for up to 30 frames, or be drawn in a held batch. → P7h.
5. Alpha textures named by material rows are never released; the feed loops over every one ever named, every
   frame. → P7h.
6. The batches the core's lists made (`coreBatchesOf`) outlive the `extraction` switch: with `casterFeed` on after
   `extraction` went off, the caster feed can hide the wrong instances' rows in the virtual shadow maps while
   cluster casters draw (plausible, not traced to a picture). → P5h.
7. Smaller: who runs the core's frame is keyed on the World's frame count, which a redraw while paused does not
   advance (after switches off and on while paused, the new host runs no frame until the World steps; Babylon
   draws everything meanwhile); a mesh, batch or caster feed that throws leaves a partial fill and escapes
   `render`. → P5h. Unused: `CoreCascades.complete`, `texturesComplete`. → P7h.

**Launched 2026-12-24** (from `2905b83f5`, two Opus agents, disjoint files): **P5h** (`proof/p5h-feeds`: findings
6 and 7) and **P7h** (`proof/p7h-cascade-feed`: findings 1 to 5).

**P5h merged 2026-12-24** (`proof/p5h-feeds`, merge `91136620a`; one Opus agent, 21 min). All three of the
review's claims confirmed by a failing test first.
- **Finding 6:** the core lists a range in drawable-row order and the feature in its own (R52), so the caster feed
  asked about the wrong entry in a frame the feature listed itself (extraction off after it was on; also the
  frame the batch feed first learns of a new host). Now the batch feed records the frame whose lists it applied and
  `CoreCasterFeed.begin` refuses any other frame. **So `casterFeed` takes nothing without `extraction`** (it took
  nothing before either unless `extraction` had been on); its hand-over is one frame later (frame 3, not 2).
- **Paused:** who runs the core's frame is asked once a drawn frame (`coreFrameTaken`), not by the World's frame
  count; a test runs every switch combination, paused and running, own device and shared, and counts
  `CoreHost.frame` calls (before: "switches 2, frame 37 (paused): 0 core frames, not 1").
- **A feed that throws:** its frame is taken as refused (a throw while writing still runs `plan`, to close the
  write window), said once a feed (`console.error("[myco] …")`), the next frame runs; the batch feed rests and
  leaves no source filled (with only the host's half of the fix a frame drew doubled instances).
- **Checks (one agent working):** typecheck; Vitest 695 pass, the known `crowdDraws` failure. Fails before, by the
  coordinator: with the old `CoreHost.ts` the new host test fails; with the old feeds the new caster test fails.
  **Not verified:** the wrong rows hidden through clusters (no clusters in a NullEngine); `BabylonRenderer` itself
  (the test rig copies its `coreFrame`).

**P7h merged 2026-12-24** (`proof/p7h-cascade-feed`, merge `d7ce8c927`; one Opus agent, 20 min; no Rust). All five
claims confirmed; each has a test that failed on the old files.
- **1:** a steady frame allocates nothing and walks nothing (one reused record; geometry and alpha textures synced
  only when `CoreMeshRows.geometryVersion` / `textureVersion`, the device or a pending row changed).
- **2:** with two cascaded lights seam 1 ran twice (`[0, 1, 1]`, three flushes); now only right after the seam 0
  that drew.
- **3:** readiness is decided once a plan, at the frame's first seam, so after seam 0 drew seam 1 can fail only on a
  device error. On one: the next frame every layer is redrawn (`CascadeCache.redraw`) and the cascades stay
  Babylon's while that device is attached; the warning says so. Never seen on a real device.
- **4:** a frame whose rows are not settled is Babylon's. **5:** alpha-texture ids are counted by the rows that name
  them, freed and reused. **Open:** the core's import slot is not released (no call for it in the ABI; a freed slot
  keeps its texture handle until the id is used again): a task for stage (b), noted in the report.
- Removed, read by nothing: `CoreCascades.complete`, `texturesComplete`.
- **The coordinator's addition** (`b: the gap P5h reported`): the cascade feed leaves a frame to Babylon when a
  later feed made it refused after this feed applied it (test first, failing; then the fix).
- **Checks at the merge (quiet):** typecheck; Vitest **101 files, 701 pass, none fail** (`crowdDraws`' steady-frame
  test passed in this run: not claimed fixed, watched); `test:render` (cargo 214, hash ok, module 335,236 B);
  proof tools 94. The agent's station load (one, under load): picture pass with all three switches.

**A correction of dates.** The entries from "Launched 2026-12-24, afternoon" (P7f, P5g) to here were first written
as 2026-12-25 and "morning": the coordinator lost track of the day. All of it happened on 2026-12-24; the entries
and the result files' names are corrected.

**Final readings, 2026-12-24, night** (quiet, no agent running; commit `8c97e97b4`, after the review's fixes; 5
loads each; `proof-data/*-final-*-2026-12-24.json`).

*Check 1:*

| core − ts | SIMD | scalar |
|---|---|---|
| `cpuMs` p50, median of loads | **−0.96 ms** (−1.30, −0.82, −0.97, −0.93, −1.21; sd 0.20) | **−0.81 ms** (−0.79, −1.02, −0.81, −0.77, −1.16) |
| `drawListsMs` p50, ts / core | 4.04 / 2.53: 1.60 times | 3.97 / 2.57: 1.55 times |
| sync / prepare / passes, core − ts | +0.10 / −0.40 / −0.68 | +0.22 / −0.37 / −0.83 |
| picture | views 0.083, 0.250, 0.500 pass; **view 0.723 fails** (core against ts MAE 0.0757, share 0.007 %; ts against itself 0.0783, 0.006 %) | not taken |

- **The CPU line is not clearly met.** The five readings of record: −0.94, −1.18, −0.98, −1.24, −0.96. Over the 20
  loads of the last four the mean is −1.10 ms (sd about 0.19) and 13 are at or under −1.0. The reading before this
  one ("met, every load") was the best of them, not the level. The list time has not moved (2.50 → 2.53 ms), and
  the difference between the two readings sits in the passes' part in the SIMD run and in the sync part in the
  scalar run: no part moved in both, so it reads as load-to-load spread, not as a change the fixes made. **Not
  separated:** P5h hands the caster table over one frame later after each flip (about 1.5 ms on one frame in 30:
  0.05 ms by arithmetic).
- **The picture line fails on one view by 21 pixels of 2,073,600** (the share over 8 levels: 145 against 124
  pixels, means of 5 loads), with the mean difference lower for the core. In the reading before, the same view read
  0.004 % against 0.013 % (pass). The harness's rule has no allowance for the spread of its own baseline; the
  record's bound (13 % of pixels) is far off. **Not changed by the coordinator:** a gate's rule is not loosened by
  the one it fails. Proposed for the owner: the verdict takes the baseline's spread over the loads (the largest of
  the five, or mean plus two deviations) in place of its mean.

*Check 2 and the three switches* (on − off, medians of 5):

| | Low, `cascades` | Low, all three | High, `cascades` | High, all three |
|---|---|---|---|---|
| picture | pass | pass | pass | pass |
| `cpuMs` p50 | **−2.90** (sd 0.15) | **−1.66** (sd 0.38) | **−0.32** (sd 0.37) | **−0.23** (sd 0.18; inside the floor) |
| sync / prepare / passes | −0.98 / +1.09 / −3.19 | −0.78 / +1.23 / −2.24 | +0.33 / +1.11 / −1.80 | +0.52 / −0.01 / −0.82 |
| draw calls | 1739 → 1371 | 1738 → 1531 | 612 → 461 | 612 → 493 |
| shadow passes' `passMs` | +0.127 | +0.170 | +0.026 | +0.108 |
| all passes' `passMs` | +0.135 | +0.255 | +0.447 | +0.381 |
| `gpuMs` p50 | +0.168 | +0.251 | +0.387 | +0.352 |

As the reading before: CPU lower (thin on High), GPU time over the rule in all four, the picture the same.
The scalar run went through P6c's guard (the swap took the module; the load ran the core).

**Browser specs, once, on the final tree** (commit `8d7c4b470`, Chromium, Node 22, 18.6 min, no agent running):
**263 pass, 46 fail**, against the baseline's 254 and 56 and milestone 1's 251 and 58. Twelve of the baseline's
failures passed. Two failed that the baseline passed:
- `audio-mix-b.spec.ts:122`: passes alone, three of three (the full run's load).
- `cameras.spec.ts:52`: fails alone, three of three, **and three of three on `master`** (`3b9dfaa97`, a scratch
  checkout, removed after). The recurring one of milestone 1's end (the editor stops drawing under the test
  browser while `gi.reflectionTrace` fails to compile): the engine's, not this branch's. Second milestone end in a
  row: **a work item for the owner's list, not a flake to rerun.**
`three-d.spec.ts`, which failed at milestone 1's end, passed here. The run wrote ten `*-chromium-win32.png`
snapshots for `ui-css.spec.ts` (the repository holds only the Linux ones, so those captures fail on Windows in the
baseline too); removed.

**After the owner's answers, 2026-12-24, night.** Record 0831 written (Accepted), the index row added, 0827, 0828
and 0830 point to it. **Launched** (from `8befc7722`): **P6d** (`proof/p6d-picture`, Sonnet: the picture rule
against the baseline's largest value over the loads) and **P7i** (`proof/p7i-seam-stat`, Opus: `coreSeamMs`, and
the seam station's line for "one seam at most 0.1 ms").
- **A stale waiter, found by the owner asking twice why "the harness" was still going:** a background shell loop
  from 09:30 (it polled a profile run's log for a line that run never prints) ran all day; stopped at 20:57. It
  held no browser and no build. The coordinator had answered by looking only at the batch then running.
  **Lesson:** a wait loop gets a time limit, and "is anything still running" is answered from the process list.
- **Raw results lost:** the browser suite clears `test-results/`, which held the harness's raw `result.json` files
  and the scalar module. The copies in `proof-data/` stand (check 1's without their per-load section; the final
  SIMD and scalar files were also kept whole in the scratchpad and are used for the picture rule's re-reading).
  **Lesson:** the harness's results are copied out before the browser suite runs; the scalar module is rebuilt
  before the next scalar reading.

**P6d merged** (`f132bc90e`; Sonnet, 1.5 min): the picture rule reads the change's median against the baseline's
largest value over the loads (`picture.mjs`, `seam.mjs`; result version 4, `baselineMax` beside the median).
Harness tests 98 pass. Fails-before by the coordinator: the old `picture.mjs` fails the three new tests that turn
on the rule. **The final check 1 reading re-judged** from its whole raw file (kept as
`proof-data/check1-final-ab-whole-2026-12-24.json`): all four views pass; view 0.723 reads 0.007 % against a
largest baseline of 0.010 % (loads 0.010, 0.006, 0.006, 0.006, 0.006). No new run.

**P7i merged** (`084304929`; Opus, 17 min): `Graphics.frameStats.coreSeamMs` (ADR 0831). Timers in
`coreCascades.ts` (`before` from its decision, `after` around seam 1), a per-engine record in `shadowPasses.ts`
taken by the renderer's frame stats; a seam decided against reads 0. The seam station records it and the harness
gives the "one seam" line a verdict (seam result version 3). Typecheck pass; harness tests 102 pass; fails-before by
the coordinator (the four engine files at the pre-merge commit: the new test's three cases fail).
- **No public data says how many seams a frame ran** (both seams' passes carry one name in `passMs`), so the line
  reports the frame's total as one seam's upper bound and half of it as the lower.
- **The reading** (quiet, 5 loads each, `proof-data/check2-{low,high}-seamstat-2026-12-24.json`): `coreSeamMs` p50
  0.530 ms a frame on Low and 0.515 on High (p99 0.78 and 0.81), every "on" frame with a seam. **One seam: 0.26 to
  0.53 ms, against 0.1: fails.** The same runs: CPU −2.53 (Low) and −0.43 ms (High); GPU −0.011 and +0.325; the
  picture passes on both. Low's GPU line read +0.168 in the final reading: at the noise.

**Milestone-end checks on the merged tree** (quiet, in sequence):
- `npm test`, all of it: 19,435 pass, 4 files fail. Three are the baseline's (`crowdDraws`, `gi/viewCutFrame`,
  `messages.test.ts` not loading). **One was ours: `core/hash.test.ts`'s guard** (ADR 0475: no module writes its
  own FNV-1a) named `coreCascades.ts`, `coreViewRows.ts` and `core/batch.bench.ts`. Fixed in `3327d926e`: the feeds
  use `fnv1aUtf16` (same values; it reads the string in place, where the UTF-8 hash would allocate each frame) and
  the bench `fnv1aWord`. **Lesson: the whole unit suite runs at each wave's end.** This build's wave checks ran
  the render folders only, so a repository-wide guard went unseen for several waves.
- `cargo test` in `native/render`: 214 pass.
- Browser specs for what changed after the suite ran (`upscaling.spec.ts`, the one that reads frame stats, and
  `three-d.spec.ts`): `three-d:103` fails (baseline). `three-d:252` and `upscaling:114` failed and are not in the
  baseline. Alone, `upscaling:114` passes 3 of 3 and `three-d:252` passes 7 of 7 on this tree. Run beside each
  other `three-d:252` fails 4 of 6 on this tree **and 6 of 6 with tonight's engine changes taken out**: the load
  of the pairing the coordinator chose, not the change. (The coordinator first read it as a regression, from a
  control that ran the spec alone against a failing run that had not; told to the owner and corrected.)
  **Lesson: a control differs from the failing run in one thing only.**

**Record 0831, the report, the status rows (0827 to 0831), the decisions file, the ticket drafts and the handoff
(`2026-12-render-core-after-proof-handoff.md`) written.** Milestones 2 to 5 go to local `master` on the owner's
agreement of 2026-12-24 (their answer covered the coordinator's stated next steps, the merge among them). Not pushed.

## The fix round after the proof (2026-12-24, on the owner's "fix the defects, fix broken tests, then continue")

Each fix in its own worktree from `4e986f3ce` unless said, merged `--no-ff`, its tests shown to fail on the old
source by the coordinator (the old file checked out, the new test run, the file restored).

- **Ticket 2, the reflection kernel under FXC (coordinator; `4035c6307`, `47ed8baef`).** Each kernel of the two
  global-illumination modules was compiled alone in the test browser (Playwright's Chromium, FXC). Only
  `reflectionTrace` failed (`E_FAIL`). Four reduced variants found the construct: **a `return` taken on
  `workgroupUniformLoad`'s value, with a `workgroupBarrier` after it.** The other kernels with the same early return
  have no barrier after it. The tile now skips its work without returning (same writes, same rays counted); all 17
  kernels compile. In the editor (3D playground, High): console warnings 250+ in 20 s to **none**, and the stall
  before the first steady frames about 45 s to about 16 s (what is left is FXC compiling the other pipelines).
  Second fault, same ticket: **a pipeline that fails to compile was used every frame** (every frame's command buffer
  invalid). Making the pipelines now runs in a validation error scope whose result joins `compiled`; on an error
  the feature records nothing more and its owner (`giWorldTask.ts`) drops it for those rules, the bake back, with
  one `[myco]` warning. Checked in the test browser with the old kernel put back for one run: one warning, no
  validation errors, 60 frames a second. Frames before the result is known are still recorded (a skipped frame
  would miss the bricks the field merged in it), so a broken device can still show a few invalid frames first.
  5 new unit tests, all failing on the old code.
- **Ticket 1, instanced casters' shadow box (`fix/f1-caster-box`, merge `ab8998241`, Opus).** The casters' pass
  source keeps an engine-owned union box (`instanceBounds.ts`), fed by the entries `upload` writes, rebuilt when
  instances go or all are written, and 30 frames after an overwrite; a steady frame transforms nothing. Found on
  the way: Babylon's own refresh ran over every slot of the buffer's capacity, so removed instances stayed in the
  box. 4 of the 6 new tests fail on the old `meshBatches.ts` (the other 2 guard the steady frame against a
  rebuild-every-frame fix). Not yet seen on a GPU.
- **Ticket 4, the engine library's declarations (`fix/f4-declarations`, merge `639c8e12f`, Opus).** 645 errors to
  0. 641 were one cause: `Drawn(Base)` returned a class made inside the function, which a `.d.ts` cannot write
  (broken since `da088547f`, 2026-11-29); it has a nameable return type now. 4 were the proof's benches inside the
  declaration program; `tsconfig.engine.json` leaves out tests and benches anywhere in `src`. **Guard added
  (`c45492699`): `npm run typecheck` also runs `tsc -p tsconfig.engine.json --noEmit`** (about 110 s in all, from
  about 60), so this fails the check every agent runs and not only the build.
- **Steady-frame allocation tests (`fix/f5-steady-frames`, merge `e22363eb6`, Opus).** Both were real allocations,
  seen only when V8 ran the function in its mid tier (Maglev) after an earlier test deoptimised it: a `for…of`
  iterator in `CrowdDraws.sync`, and a closure's context made on entry to `GiViewPass.ensure`, before its early
  return. A third (copy descriptors built per frame) was hidden by the test's fake encoder being inlined. Both
  tests fail on the old sources and pass now. **Lesson: an allocation test that fails in a folder run and passes
  alone is the engine allocating in another tier, not a flake; run it with `--no-maglev` and
  `--no-turbo-inlining` to see it.**
- **The editor log's tests (`fix/f6-messages-test`, merge `ef1656d56`, Sonnet).** `messages.test.ts` was emptied
  by accident in `9f20a4946`; its 10 tests are back, with 2 for the engine's info lines.
- **UI capture specs (`85bb5a67e`).** Only Linux baselines were committed, so the 8 specs failed on Windows. The 10
  Windows captures were compared with their Linux twins by eye and committed.
- **Ticket 3, mirrored thin instances (`fix/f3-mirrored-instances` from `c45492699`, merge `fda2cab40`, Opus).**
  Babylon turns the front face for a whole mesh, never for a thin instance (its lines are cited in
  `mirroredSources.ts`). As Unreal does, a batch's mirrored instances draw through a twin batch whose sources
  Babylon is told mirror, so every pass turns their front face; an instance whose matrix changes sign moves between
  the two at the next flush; ranges the render core lists are split by sign; a batch with none mirrored pays one
  set-size check a frame. Relies on a Babylon internal (`_getWorldMatrixDeterminant`): re-check on upgrades. All 5
  new tests fail on the old `meshBatches.ts`. **Seen on the GPU** (the 3D playground in play, its crates given a
  thin-instanced material, crates 2 and 4 mirrored in the scene file for the run): before, crate 2 shows its inner
  faces, dark; after, it is lit like the others (`docs/design/0827-render-core/proof-data/mirrored-thin-instance-
  {before,after}-2026-12-24.png`). A first try that changed the material and scale from script in play showed no
  difference before and after, so it was not drawing thin batches; the scene-file version is the one that counts.
- **The cascade feed's steady-frame test (`fix/f7-cascade-steady` from `47ed8baef`, merge `0523da9e2`, Opus).**
  Intermittent in folder runs (2 of 5), reported by the allocation agent above. Two real allocations in
  `coreCascades.ts`, seen only in V8's mid tier: `casterKind` wrapped a single material in a list on every claim
  (about 56 B a frame), and `writeRows` hashed each pass key again every frame, the 32-bit hash boxed as a heap
  number (about 33 B a frame). A single material is read as itself; the hashes are kept in a `Uint32Array`. The old
  source fails every time with `--no-turbofan`; the new passes there, with `--no-turbo-inlining` and with
  `--no-maglev`. **Open, same signature, not ours:** `lightingVirtualSteadyFrame` (`lighting.ts:intensityOf <-
  syncLight`, about 4 KB a run) failed in 2 of the agent's 9 folder runs.

**Checks on the merged tree (`0523da9e2`, quiet):** `npm run typecheck` passes (with the declarations check);
**`npm test`, all of it: 1,940 files, 19,466 tests, none failing** (4 files failed before this round); `cargo test`
in `native/render`: 214 pass; the harness's tests: 102 pass.

### The browser suite (2026-12-24 and 25, coordinator, no agent running)

The round's first whole run of the browser suite on the merged tree: **270 pass, 39 fail** (17.1 min, 8 workers; 261
and 48 before the engine fixes above). Every one was followed to a cause. The last run on `48f9ddb28`: **309 pass,
none fail, none flaky, 1 skipped, 6.2 min**; `npm test` on the same tree: **1,940 files, 19,472 tests, none failing**;
`npx tsc --noEmit` clean.

**The test browser.**
- **Shaders compile with DXC (`6c34b712c`).** Playwright's headless shell has no `dxcompiler.dll`, so the suite ran
  Chromium with FXC, and a quality tier chosen in a spec stalled frames for about 14 s while the GPU process
  compiled. Playwright's full Chromium build ships the DLL: the local GPU run now uses it (`channel: "chromium"`).
  The same tree went from 270 pass in 17.1 min to 297 pass in 6.5 min. `E2E_FXC=1` runs the old way (FXC still
  catches WGSL that DXC lets through).
- **Two browsers of one executable stall each other (open, not ours to fix).** On the reference machine (Radeon
  8060S, driver 32.0.32031.5009 of 2026-12-12), when two browser processes of the same executable each play a 3D
  game at the High tier, both GPU processes stop for good: no animation frame in any tab of either browser (a blank
  tab included), no CPU and no GPU use, and no recovery after the other browser closes. Measured: 5 of 5 pairs when
  the second starts 10 s after the first; the headless shell and the full build alike; **Chromium beside Edge: no
  stall**; two at Low and Medium: no stall; 65 GB of dedicated memory, so not memory. The page makes no pipeline,
  shader or bind group on a steady frame at High (counted with a wrapper in the spec): High adds 13 compute
  passes, 3 buffer read-backs and a query resolve a frame over Medium. So the suspect is the driver, keyed by
  executable name. The suite gets **one retry on the local GPU run** (`a711f7eb9`; a failed test's worker starts
  a new browser; the report lists it as flaky; `E2E_RETRIES=0` turns it off). **For the owner to check: the
  desktop editor playing beside an exported desktop game, both in WebView2 (one executable name).**

**Defects in the product, each with a test that failed before.**
- **Shader Graph (`4bebcab53`).** Hue and Saturate called `saturate` on a vector, which Babylon's WGSL includes
  declare for a scalar only: the material didn't compile. Reciprocal's unconnected input was 0, a constant division
  by zero that WGSL refuses; it is 1, as in Unity. A new node landed under the preview card. A preview hidden in one
  graph came back in the next.
- **A paused game's view (`42bc2821d`).** A paused game drew one frame after a change, and its temporal passes
  blend each frame into the ones before: a pose scrubbed in the animation debugger left a ghost of itself after
  Live (500 to 940 pixels off). Pausing, a step and a redraw are now followed by 96 frames of the same instant, as
  Unreal's paused viewport keeps drawing (57 pixels off the settled image after 50 frames, 24 after 75, none after
  96). In the pre-proof baseline.
- **Occlusion on a playing World (`af729d814`, ADR 0795).** A view that had backed off never woke: its retry frame
  sends the request, the answer comes a frame later, and the retry frame, having no answer, counted as a low frame
  and paused the view again. Only a frame with an answer (or with nothing to test) is judged now. It showed as an
  object that stayed drawn behind a wall after its `occlusion` went from "none" back to "auto" (2 of 4 runs). In
  the pre-proof baseline.
- **The message log (`ae500521d`).** Its focus and Escape key were set in an effect, a frame or more after the log
  appeared: on a busy page Escape pressed in between left it open (8 of 16 runs across 8 workers). A layout effect
  now.
- **Mesh batches (`48f9ddb28`).** The sweep compared `now - used` in code V8 doesn't optimise (it runs twice a
  second), which boxes three numbers, 48 bytes: the mirrored-instance steady-frame test failed 1 run in 3. Last-use
  stamps are whole sweep periods now (a pass, a query and a view are kept their time and up to half a second more).
  10 of 10 runs pass.

**Specs that were wrong.** The component spec read a data badge without its row size (ADR 0680); the snap spec
compared views with the pointer over the popover's checkbox (its 13 by 13 pixels were the whole difference); the
rhythm spec required a lower *output* latency, which is the device's own moving measurement; the shader preview
helper read one centre pixel; the LOD and particles specs read a value once before the thing it measures had
arrived. `upscaling.spec.ts:114` and `three-d.spec.ts:252` were the stall above.

**Still open from this round:** `lightingVirtualSteadyFrame`'s intermittent allocation (not seen in the two whole
runs here); the instanced casters' box, not yet looked at on a GPU; `lod-fade.spec.ts:92` failed once in the first
DXC trial (a silhouette 4,655 pixels against at least 4,729 at 0.1 s of the fade) and not since.
