# Render core, proof stage: handoff from planning to build

Written 2026-12-23. For the session that runs the plan (`run-milestone-build`).

## Where things are

- **Branch:** `claude/zen-neumann-0c5df7`, in the worktree `.claude/worktrees/scripting-gaps-a49e1a`. Not pushed.
  `origin/master` is `af6b14e42` and is an ancestor.
- **Records:** [0827](../decisions/0827-stage-5-takes-path-b-a-rust-render-core-on-wgpu-webgpu-only-that-also-runs-on-a-native-gpu.md)
  (the direction) and [0828](../decisions/0828-adr-0827s-technical-design-is-accepted-and-frame-pacing-is-part-of-the-render-core.md)
  (the design accepted, frame pacing in scope), both accepted. 0826 is taken on another branch. **Next free: 0829.**
- **wgpu:** `https://github.com/doughtnerd/wgpu.git`, branch `myco/v31-async-pipelines`, commit
  `572386141d498821ceefde9d134a6e3cc5ba49a7`. Upstream pull request: gfx-rs/wgpu#11548, not merged.
- **No code exists yet:** no `native/render/`, no `src/engine/render/core/`.

## Read, in this order

1. [`CLAUDE.md`](../../CLAUDE.md).
2. [The plan](2026-12-render-core-proof.md): sections 3 (shippable), 7 (single-writer files), 8 (contracts), 10 (waves).
3. [The task tree](2026-12-render-core-proof-tree.md): section 2 (the audit), 3 (the leaf brief), 4 (the tree).
4. The source of each task you start: [`api-and-models.md` §11.2](../design/0827-render-core/api-and-models.md),
   then the sections it cites. For the proof's rules: [`architecture.md` §8](../design/0827-render-core/architecture.md).
5. [The rulings](../design/0827-render-core/rulings.md), R32 and R33 first.
6. [The review](2026-12-render-core-proof-review.md), for the evidence behind a rule of the plan that looks odd.

## Settled: don't reopen

- Path (b): a Rust core on wgpu, WebGPU only. A proof stage first, then the owner's go or no-go.
- Everything the proof adds is off by default; no default flips in the proof.
- The seam check is measured on Night City Low and on Night City High with `shadows=cascades` (R32).
- The wgpu pin above. `native/render` pins Rust 1.99.1.
- The core's wasm is committed from wave 1; the coordinator is its only writer.
- Adapter files that import Babylon live under `render/babylon/`.
- Timed runs are the coordinator's alone, on an idle machine, interleaved, 5 runs an arm.
- Agents run typecheck, their own Vitest files and `cargo test`. Never Playwright.

## Gotchas found while planning

- A change anywhere under `native/common/` makes the committed animation wasm stale; under `common/wire`, the tween
  wasm too. Their hash tests fail until both are rebuilt and committed.
- `createEngine.ts` makes every Babylon engine: a World's, each editor preview's and each thumbnail's.
- `f4.rs` has no tests, and its scalar backend is compiled on no host target today.
- `wasm-opt` is not installed; P1 adds `binaryen`.
- Node is not on PATH: `C:\Users\chris\AppData\Roaming\fnm\aliases\default\node.exe`. Typecheck needs
  `NODE_OPTIONS=--max-old-space-size=6144`. The e2e specs need Node 22 and their own `E2E_PORT`.
- The bench's exported player may be a profiling build: rebuild the release player before a timed baseline.
- Master's e2e suite was red on LudumVitae before this work (56 failures, cause not investigated). Wave 0 takes the
  baseline; a failure already there is not this plan's.
- Navigation is frozen. Babylon is imported module by module.
- wgpu's contribution rules ask for hand-written text and reject AI co-author lines: nothing goes upstream from here
  without the owner.

## Open, for the owner

| Id | Decision | Needed by | Recommendation |
|---|---|---|---|
| O2 | A developer switch on `Graphics` for the proof's three switches (record 0829) | before wave 2 | accept: paired runs in one page are the measurement method |
| O5 | Merge each milestone to master as it passes, and P7a's patch hunk when it merges | wave 2's merge | yes: everything is off by default, and the same files change weekly on master |
| O3 | The frame-time stability gate's numbers | after P8's pacing run | from the measurement |
| O4 | Go or no-go | after P9 | from the report |
| | Push this branch | any time | the owner's call; nothing here is pushed |

## Not verified

- Whether a subagent can start its own subagents in this tool (the plan dispatches flat).
- Whether the cheapest model writes correct SIMD intrinsics (the pilot tests it).
- Whether moving `f4.rs` leaves the visibility module byte-identical.
- Whether a core linking `std` and wgpu builds with shared memory on stable Rust.
- Whether WebGPU runs in a worker, and cross-origin isolation holds, under Tauri's WebView2 (that is P8).
- Per-pass renderer CPU cost, and Night City's drawable count (P6 measures both).
- Every day count marked est. in the plan and the tree.

## Kick-off

1. Read the list above. Confirm the branch state with `git log` and `git fetch`.
2. Wave 0 (plan §10): baselines of typecheck, Vitest, `cargo test`, the e2e specs; a fresh Night City baseline on
   the release player; the wasm target for both toolchains. Log them in [the build log](2026-12-render-core-proof-log.md).
3. Raise O2 and O5 with the owner.
4. Wave 1, the pilot: start P1's lead (strongest model) in its own worktree with the brief of the tree's section 3,
   the plan's seams S2 and S7, and the pin above. Beside it, write `proof-layouts.md` (seam S0).
5. At P1's merge: build, commit the wasm, run the wave review of the plan's section 9, log the pilot's measures.
