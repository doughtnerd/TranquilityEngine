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
