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
