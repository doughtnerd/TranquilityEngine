# Render core, proof stage: the build plan

## 1. Purpose and authority

This plan breaks the **proof stage** of the render core into milestones and waves that parallel agents can run without
colliding. It covers tasks P1 to P9 and nothing after them: the owner decides on the proof's results whether the rest
goes ahead (ADR 0827, ADR 0828).

- **The task table is the source:** [`api-and-models.md` §11.2](../design/0827-render-core/api-and-models.md). It owns
  task ids, days, dependencies and acceptance criteria. Every task appears here once, with its id unchanged.
- **This plan owns** order, file ownership, seams, single-writer files and gates.
- Records: [ADR 0827](../decisions/0827-stage-5-takes-path-b-a-rust-render-core-on-wgpu-webgpu-only-that-also-runs-on-a-native-gpu.md),
  [ADR 0828](../decisions/0828-adr-0827s-technical-design-is-accepted-and-frame-pacing-is-part-of-the-render-core.md).
  Design: [`docs/design/0827-render-core/`](../design/0827-render-core/README.md). Evidence: `spikes/render-core/`.
- Who fills each task (leads and leaves): [the task tree](2026-12-render-core-proof-tree.md).
- An independent review found 23 problems in this plan's first draft
  ([the review](2026-12-render-core-proof-review.md)). Section 13 lists each with what was done.

Every day count that is not the source's is marked **est.**

## 2. State at planning (checked 2026-12-23)

| Fact | Checked |
|---|---|
| Branch `claude/zen-neumann-0c5df7`, HEAD `708d767ad` plus this plan's commits; `origin/master` is `af6b14e42` and is an ancestor of HEAD | `git fetch`, `git log` |
| Newest record on master is 0825; this branch adds 0827 and 0828; 0826 is taken on `worktree-agent-a67f925a2479726e3`. Next free: **0829** | `git ls-tree origin/master docs/decisions` |
| `native/render/` and `src/engine/render/core/` do not exist | `ls` |
| `native/common/` holds `wire` (`myco-wire`), `curve`, `tween`; no `simd`. `myco-wire` is used by `anim-wire`, `native/common/tween` and `native/tween` | `ls`, `Cargo.toml` files |
| **The animation module's source hash covers all of `native/common/`, and the tween module's covers `common/wire`.** A change under either makes a committed wasm stale and fails `src/plugins/animation/runtime/wasm/sourceHash.test.ts` or `src/engine/tween/wasm/sourceHash.test.ts` | `native/anim/crates/anim-wasm/source_hash.rs:46`, `native/tween/source_hash.rs:34` |
| `native/visibility` is its own workspace: `vis-raster` (holds `f4.rs`: 266 lines, 14 operations, three backends chosen by target, **no tests**), `vis-cull`, `vis-wasm` (with `source_hash.rs`), `vis-trim`, `vis-editor-wasm`, `vis-bench`; pinned to Rust 1.97.0; its wasm is committed with `hash.json` and `sourceHash.test.ts` | `ls`, `grep` |
| Toolchains on LudumVitae: 1.97.0, 1.97.1, 1.99.1, and `stable` as default (1.99.1 today; `rustup update` moves it). `native/common/wire`, `curve`, `tween` and `native/anim` pin 1.99.1. `wasm-bindgen` 0.2.130. **`wasm-opt` is not installed** and `binaryen` is not in `package.json` | `rustup toolchain list`, `where` |
| `package.json` has `build:nav`, `build:audio`, `build:anim`, `build:tween`, `build:visibility`; `postinstall` runs `patch-package`; the Babylon patch is `patches/@babylonjs+core+9.32.0.patch` (1,426 lines) | `grep`, `wc` |
| `createEngine.ts` is the one way a Babylon engine is made: for a World's surface **and for every editor preview and thumbnail engine**, and it holds the WebGL2 fallback | its header |
| `@babylonjs` imports are allowed only under `src/engine/render/babylon/` and `src/engine/tests/` | `src/engine/tests/babylonImports.test.ts` |
| Babylon's shadow-map task is `shadowPasses.ts`, added from `frameGraph.ts`; cascades are cached through `cascadeCache.ts`. The virtual shadow maps' caster feed is `virtualShadowCasters.ts`, built and called from `virtualShadowTask.ts`. A drawable exists only inside `MeshBatches` (`meshBatches.ts`), created from `meshes.ts` | file headers, the review's findings 6, 7 and 13 |
| **Night City Low draws cascades; High and Ultra draw virtual shadow maps and no cascades.** The bench's `shadows=cascades` sets `Graphics.virtualShadows = false` | `samples/nightcity/project.json`, recorded pass lists, `BenchPath.ts:113` |
| The bench pairs sides in one page by flipping a public `Graphics` setting between runs (`pairs=N`, alternating order); station names are closed lists in `benchFlags.ts` and `run.mjs` | `FeatureStation.ts:132`, the review's finding 17 |
| wgpu: the v31.0.1 backport of asynchronous pipelines is pushed to `https://github.com/doughtnerd/wgpu.git`, branch `myco/v31-async-pipelines`, commit `572386141d498821ceefde9d134a6e3cc5ba49a7` (owner, 2026-12-23) | `git ls-remote` |
| `src-tauri/tauri.conf.json` sets no cross-origin headers; Tauri is 2.12.5, which has `app.security.headers` | `grep` |
| The hottest adapter files change often on master: in the last 30 days `frameGraph.ts` 74 commits, `meshes.ts` 53, `meshBatches.ts` 28, `shadowPasses.ts` 18, the Babylon patch 14 | `git log --since` (the review) |
| Not checked: the e2e suite on this branch (master's was red on LudumVitae before this work); whether `wasm32-unknown-unknown` is installed for 1.97.0; whether moving `f4.rs` leaves the visibility module byte-identical | wave 0 |

## 3. What shippable means

Every merge into the branch passes:

- `npm run typecheck` (with `NODE_OPTIONS=--max-old-space-size=6144`) and `npm run check:filenames`;
- the Vitest files of the modules it changed, the guard tests (`src/engine/tests/babylonImports.test.ts`,
  `domainImports.test.ts`, `coreImports.test.ts`) and the four source-hash tests (visibility, animation, tween, and the
  render core's once it exists);
- `cargo test` in every Cargo workspace it touched (`native/render`, `native/common/wire`, `native/common/simd`,
  `native/visibility`; `native/anim` and `native/tween` when `myco-wire` changed);
- at each wave merge, run by the coordinator alone: the full Vitest suite and `npm run build`;
- **at each milestone's end only** (the owner's rule, 2026-12-23): the e2e specs, compared against wave 0's baseline
  (the same failures or fewer). They take 19 minutes and are not run at wave reviews or for a single task.

**What keeps working in between.** Babylon draws every frame and the TypeScript extraction feeds it, exactly as today.
Everything the proof adds is **off by default** behind one developer switch (owner item O2):

| Value | Turns on | Used by |
|---|---|---|
| `extraction` | the core builds the per-pass instance lists `meshBatches.ts` consumes | P5 |
| `casterFeed` | the core's caster lists feed the virtual shadow maps' caster table | P4c |
| `cascades` | the core draws the main light's shadow cascades for the caster kinds it supports | P7b |

Rules that follow:

- **No default flips in the proof.** A flip is a stage (b) or (c) task, after the owner's go-ahead.
- **The switch is live:** it is read each frame, so the bench can pair sides in one page. `cascades` alone is also read
  at engine creation, because it decides who makes the device (next rule).
- **Device sharing is gated.** The host makes the device, and Babylon takes it through the provider, only for a World's
  surface created with `cascades` on. Editor previews, thumbnails and the WebGL2 fallback never take that path. The
  shim that hands the device to wgpu is installed only around the core's attach, and removed after it.
- **With the switch off the core's module is not loaded.** It is still committed, so the engine builds without Rust
  (next rule).
- **The core's wasm, its glue and `hash.json` are committed from wave 1,** and again at every wave merge that changes
  `native/render/**`, by the coordinator only. `check:render-hash` fails a wave merge whose build is stale. This is
  stricter than the design's "at stage gates" (§7.4), which assumed a committed file already existed.
- **Three shipped modules are rebuilt once, at wave 2's merge, by the coordinator:** the animation and tween wasm
  (their hashes cover `native/common/`, which P2 and P2b change) and the visibility wasm (P2b moves its vector type).
  The check: each module's own Vitest suite passes, and the visibility module is byte-identical or its difference is
  explained in the log.
- **Cross-origin isolation is never turned on for the editor or the player.** P8 runs its page through a separate
  Tauri configuration file passed with `--config`.
- **Master.** The coordinator merges `origin/master` into the branch at the start of each wave. Each milestone is
  shippable by these rules, so it is offered to the owner for merging to master (owner item O5); P7a's patch hunk is
  offered the day it merges, because the patch file changes often on master.

## 4. Milestones

Each milestone is one of the proof's results. They overlap in time; the waves of section 10 give the order.

| Id | Name | Tasks (pure critical path in bold) | Exit check a person can run | Days (source) |
|---|---|---|---|---:|
| PM1 | Foundations | **P1**, **P2**, P2b, P7a | `npm run build:render` writes the wasm; `npm run test:render` passes natively and for wasm; the visibility, animation and tween modules are rebuilt and their suites pass; a layout mismatch throws at start; with `cascades` on, the core draws into a Babylon texture through the device provider; an A/A run of the new bench station gives the noise floor | 10 |
| PM2 | Check 1: extraction in place | **P3**, **P4a**, **P4b**, P4c, **P5**, **P6** | Night City High renders the same picture with `extraction` and `casterFeed` on; the report gives 5 interleaved runs an arm: renderer CPU at least 1.0 ms lower, and the moved code's stage timers at least 1.8 times faster than TypeScript's, scalar and SIMD; renderer CPU per pass listed | 23 |
| PM3 | Check 2: the seam | P7b, **P7c** | With `cascades` on, on Night City Low and on Night City High with `shadows=cascades`: the picture within noise, renderer CPU lower, `passMs` and GPU time no higher, one seam at most 0.1 ms; the report says which caster kinds each side drew | 7 |
| PM4 | Check 3: the worker, and pacing | P8 | The proof page under Tauri's WebView2 presents from a worker at the display rate with at most one frame of added latency, fed by packets; `crossOriginIsolated` is true with the proof's configuration and the shared-memory consumer runs; a packet costs the page at most 0.3 ms; paced against unpaced frame intervals recorded | 5 |
| PM5 | The report | **P9** | `docs/design/0827-render-core/proof.md` holds the three checks' numbers against their pass rules, each traced to a raw result file | 2 |
| | **Total** | 14 tasks | | **47** |

```mermaid
flowchart LR
  P1 --> P2 --> P3 --> P4a --> P4b --> P5 --> P6 --> P7c --> P9
  P1 --> P2b --> P4a
  P1 --> P7a --> P7b --> P7c
  P4b --> P7b
  P4a --> P4c --> P9
  P1 --> P8 --> P9
  P3 -. store .-> P8
  P5 -. instance order .-> P4c
  P4c -. casterFeed .-> P6
```

Dotted edges are this plan's, not the source's: P8 waits for P3's store (seam S1 and finding 14); the TypeScript half
of P4c waits for P5 (finding 7); P6's run needs `casterFeed`.

## 5. The critical path

**The pure dependency chain** (the source's dependencies):
P1 3 → P2 3 → P3 4 → P4a 3 → P4b 4 → P5 4 → P6 4 → P7c 2 → P9 2 = **29 days**.

**P6 sits on that path only because of how it is written.** Its harness needs the switch, the result file's shape and
the stage timers' names, not P5's code. Built in wave 2 and proved by an A/A run there, P6 is left with a
measurement run after P5 (about 1 day, est.), and P7c's station can be written in wave 6. The chain is then
P1 … P4b (17) → P5 (4) → P4c's feed (1.5, est.) → P6's run (1) → P7c's run (1) → P9 (2) = **about 27 days (est.)**.

**Two tasks have no slack on it:** P5 with P4c's feed (ends day 22.5), and P7b (5 days from day 17, ends day 22).
P7b is also the task most likely to overrun its days (section 12).

**The staffing queue.** Senior work is 30 days (P1 3, P3 4, P4a 3, P4b 4, P4c 4, P7a 2, P7b 5, P8 5); mid-level work
is 17 (P2 3, P2b 2, P5 4, P6 4, P7c 2, P9 2). One senior worker in sequence would take 30 days and make P4c, P7a and
P8 critical, though none is on the pure chain. So senior tasks run as parallel leads: P7a beside P2; P8 beside P4a and
P4b; P4c beside P4b.

**Start early, because of the pure chain:** P6's harness (wave 2), P7a (wave 2), P7c's station (wave 6).

**Measurements come early, not only at the end.** The design's stop rules need them: the coordinator measures P3's
write time in wave 3's review and P4a's two arms in wave 4's review (finding 8). If the writer costs more than 1.5
times the spike's in-place write, or the cull's speed-up is under 1.3, the plan stops there and goes to the owner
before P4b, P4c, P5 and P7b are built on it.

**Timed runs need an idle machine,** so no agent works while the coordinator measures: each wave's review holds its
measurement, and wave 7 holds nothing else.

## 6. Who does what

- **Coordinator (the main session):** wave 0; the pre-wave hunks of section 10; contracts and seams; merges; the
  single-writer files of section 7; wave reviews; the full checks; **every timed run**; the committed wasm of four
  modules; the index and status rows (the status table at each milestone merge); P9's numbers.
- **Leads:** the strongest model for the source's S tasks, the mid model for M tasks. **Leaves:** the cheapest model,
  only where the tree's criteria hold. See [the tree](2026-12-render-core-proof-tree.md).
- **Isolation:** each lead works in its own git worktree, branched from the wave's base commit. Agents run
  `npm run typecheck`, their own Vitest files and `cargo test` for their crates. They never run Playwright, the full
  Vitest suite, the production build or a timed bench.
- **Dispatch is flat:** the coordinator starts each lead and each leaf (whether a subagent can start its own is not
  verified in this tool).
- **Owner items:**
  - **O1. The wgpu pin: settled** (2026-12-23). P1 writes the commit of section 2 into `native/render/Cargo.toml`.
  - **O2. A developer switch on `Graphics`, needed before wave 2.** The bench pairs sides in one page through public
    `Graphics` settings, and paired runs are the measurement method. The switch of section 3 is a public API addition
    and so needs a record (0829): marked experimental, off by default, removed in stage (e). Recommendation: accept.
    The alternative, a page load per side, hides gains of a few milliseconds.
  - **O3. The frame-time stability gate's numbers,** from P8's pacing measurement (ADR 0828).
  - **O4. Go or no-go,** on P9's report.
  - **O5. Merging milestones to master** as each passes its exit check, and P7a's patch hunk when it merges.
    Recommendation: yes, since everything is off by default and the files it touches change often on master.

## 7. Single-writer files

| File | Writer |
|---|---|
| `package.json` (scripts `build:render`, `test:render`, `check:render-hash`; dev dependency `binaryen`), `package-lock.json` | P1; later edits by the coordinator |
| `native/render/Cargo.toml`, `Cargo.lock`, `.cargo/config.toml`, `rust-toolchain.toml` (pins 1.99.1) | P1 for everything that exists in wave 1 (the wgpu pin included); **the coordinator at wave 2's merge** adds the `myco-simd` dependency and the use of `myco-wire`'s `gen` feature, and regenerates the lock |
| `native/render/build.mjs` | P1; the coordinator wires `--scalar` at wave 2's merge (seam S7) |
| `native/render/crates/render-core/src/lib.rs`, `frame.rs`, `placeholders.rs`, `tests/frame.rs`, `tests/plan_allocates_nothing.rs`; `native/render/crates/render-wasm/src/lib.rs`; `native/render/tests/smoke.test.mjs` | P1 (seam S2), then **the coordinator**: the fixes of wave 1's review before wave 2, and at wave 2's merge the swap of `placeholders.rs` for `render-abi`'s generated types (P2 keeps the type, field and flag names). Later tasks fill their own module files and write **their own test files** (one a task under `render-core/tests/` and `native/render/tests/`) |
| `native/render/crates/render-core/src/results.rs` (rings, diagnostics) | P3 |
| `native/render/crates/render-abi/src/**`, `src/engine/render/core/abi.generated.ts` | P2 (seam S1); the two planned revisions go through the coordinator |
| `native/common/wire/**` | P2 |
| `native/common/simd/**`, `native/visibility/**` | P2b (seam S3) |
| `src/engine/render/visibility/occlusion/wasm/**`, `src/plugins/animation/runtime/wasm/**`, `src/engine/tween/wasm/**`, `src/engine/render/core/wasm/**` (committed builds) | the coordinator |
| `patches/@babylonjs+core+9.32.0.patch`, `src/engine/render/babylon/createEngine.ts`, `src/engine/tests/createEngine.test.ts` | P7a |
| `src/engine/render/Graphics.ts` (the switch), `src/engine/render/core/flags.ts`, the `drawListsMs` timers (ADR 0830) in `viewVisibility.ts`, `virtualShadowTask.ts` and `BabylonRenderer.ts` | the coordinator, before wave 2 (seams S4a and S5): done |
| `src/engine/render/core/CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`, `MeshWriter.ts`; the per-frame call site in `src/engine/render/babylon/BabylonRenderer.ts` | P3 (seam S4) |
| `src/engine/render/babylon/meshes.ts`, `meshBatches.ts` | wave 3: P3, one named hunk (a `row` field on the drawable, written where it is acquired, moved and released). Wave 6: P5. Both edits are additive |
| `src/engine/render/babylon/virtualShadowCasters.ts`, `virtualShadowTask.ts`, `coreCasterFeed.ts` | P4c |
| `src/engine/render/babylon/coreBatchFeed.ts` | P5 |
| `src/engine/render/babylon/shadowPasses.ts`, `frameGraph.ts`, `cascadeCache.ts`, `coreCascades.ts` | P7b |
| `native/render/crates/render-device/**`, `render-wgpu/**`, `render-null/**` (it implements the device trait, so whoever changes the trait changes it) | wave 2: P7a (also `render-wasm/src/device.rs` and the texture import in `seam.rs`). Waves 4 and 5: P8 (a surface on an `OffscreenCanvas` and presenting). Wave 6: P7b |
| `tools/nightcity-bench/**`, `samples/nightcity/scripts/bench/benchFlags.ts`, `CoreStation.ts`, `SeamStation.ts` | P6 registers both stations; P7c fills `SeamStation.ts` |
| `src-tauri/tauri.proof.conf.json` (new), `spikes/render-core/worker/**` | P8 |
| `docs/**` | the coordinator |

## 8. Contracts

| Id | Contract | Lands | Lets run in parallel |
|---|---|---|---|
| S0 | **The proof's layouts, written down.** A field table for each layout the design leaves open: mesh, view and frustum, per-pass instance ranges, caster rows, cascade views, the packet header, `FrameSettings` and capacities, a material's cutout state and alpha texture, the per-view level and visibility each drawable gets from the TypeScript visibility service (which keeps selection, LOD and occlusion in the proof), and result and diagnostics records. In `docs/design/0827-render-core/proof-layouts.md` | the coordinator, during wave 1 | P2 transcribes a written spec instead of designing one |
| S1 | **The whole proof layout, generated first.** P2 declares every table and record of S0 with `wire_columns!` and `wire_record!`, unused fields zero. **Two revisions are planned,** at the start of waves 5 and 6, through the coordinator, for what P4b and P7b learn. P8 pins the layout version it was built against | P2, wave 2 | P3, P4a to P4c, P7b and P8 don't edit `render-abi` |
| S2 | **Crate and module skeleton.** P1 commits every crate of the proof with `render-core`'s modules as stub files (`scene/`, `cull/`, `batch/`, `casters/`, `passes/`), each exposing the pair `reserve(capacities)` and `run(frame)`, which `frame.rs` calls in a fixed order; the device trait's signatures; and `render-wasm`'s full export list (the design's §5.1 plus the texture import of architecture §3.2), delegating to stub files `device.rs`, `seam.rs`, `worker.rs` | P1, wave 1 | P4b and P4c fill their own module files in wave 5 and open neither `lib.rs` nor `frame.rs` |
| S3 | **The vector type's whole surface.** P2b moves `f4.rs` to `myco-simd`, one file a backend, with a `scalar` feature and a backend-equality harness (**neither exists today:** the lead writes both), and adds every operation the proof's loops need (architecture §1.2) | P2b, wave 2 | P4a, P4b, P4c and P7b don't edit `myco-simd` |
| S4a | **The switch and its state.** `Graphics`' developer switch (O2), `flags.ts` holding its live state, inert | the coordinator, before wave 2 | P7a gates device sharing on it; P6 writes its station against it |
| S4 | **The TypeScript host.** P3 commits `CoreHost.ts` with every method the three feeds need (`batchRanges`, `casterRows`, `cascadeViews`, the texture import), `CoreMemory.ts`, `feeds.ts` (interfaces with stub implementations), and the `row` field on the drawable | P3, wave 3 | P4c, P5 and P7b each write one new file under `render/babylon/` and don't edit `CoreHost.ts` |
| S5 | **The bench contract.** The arms (`ts`, `core`; core scalar against core SIMD by two exports of the player, section 10); the result file's shape (renderer CPU p50 and p99, whole-thread busy time, **the moved code's stage timers on both paths**, `passMs`, renderer CPU per pass, GPU time, 5 runs an arm, profiler off, a p99 trace); the station names `core` and `seam`, with `shadows=` allowed as a fixed setting; the bench page served cross-origin isolated for its clock; the report's sections. The moved code's time on both paths is the public frame stat `drawListsMs` (ADR 0830), whose timers sit at call sites both paths go through; the core's own stage times (`stage_us`) are internal diagnostics | P6's harness and the coordinator's timer hunk, wave 2 | P7c fills its station without touching the runner; P9 has its template; early measurements in waves 3 and 4 |
| S6 | **Device sharing.** The external-device provider in the Babylon patch, the shim for wgpu, the gate of section 3, and the flush rule at a seam (architecture §3.2) | P7a, wave 2 | P7b writes passes without touching `createEngine.ts` or the patch |
| S7 | **Two builds.** `build.mjs` writes the SIMD module to `src/engine/render/core/wasm/` and, with `--scalar`, a scalar module of the same name to `test-results/render-core/scalar/` (never committed, never shipped). The harness exports the player twice, the second with the scalar module in place of the first; scalar against SIMD is compared between the two exports by the stage timers | P1, completed by the coordinator at wave 2's merge | every measurement of moved code has its scalar arm, with no loading hook in the engine |

## 9. Wave reviews

After each wave, before the next starts, the coordinator:

1. merges the wave's branches (a conflict means a boundary is wrong: fix the boundary, not the conflict);
2. runs typecheck, the touched Vitest files, the guard and hash tests and `cargo test` in the touched workspaces;
   rebuilds and commits the core's wasm when `native/render/**` changed;
3. reads each diff where two tasks meet: ids, indices and units across the Rust and TypeScript sides of a table; the
   memory rule (views re-acquired after every call that can grow memory); a matrix's handedness and layout;
4. checks the rules: no test-only export or hook, no Babylon outside `render/babylon/`, no navigation file touched, no
   per-drawable heap object or hash lookup on a per-frame path (architecture §1.2);
5. runs the wave's measurement, if it has one, on an idle machine;
6. has a fresh agent review the wave's diff against the design, findings into
   [the log](2026-12-render-core-proof-log.md), each fixed or answered before the next wave;
7. records what the wave cost in the log.

A review is about half a day (est.), a day when it holds a measurement.

## 10. Waves

Days are the source's. Calendar days are the longest task in the wave plus its review (est.).

### Wave 0: baseline (coordinator, 1 day, est.)

- Record the state of typecheck, the full Vitest suite, `cargo test` in `native/visibility`, `native/common/wire`,
  `native/anim` and `native/tween`, and the e2e specs. Failures already there are the baseline.
- Check `wasm32-unknown-unknown` is installed for 1.97.0 and 1.99.1.
- Rebuild the release player (not the profiling build) and record a fresh Night City baseline on an idle machine,
  frame limit off: Low, High, High with `shadows=cascades`, Ultra.
- Owner items O2 and O5 raised.

### Wave 1, the pilot: P1 (3 days, review 0.5)

| Task | Level | Files |
|---|---|---|
| P1 | S | `native/render/**` (workspace, every crate's skeleton, `build.mjs`), `package.json`, `package-lock.json` |
| S0 (coordinator, beside P1) | | `docs/design/0827-render-core/proof-layouts.md` |

Seams set up: S0, S2, S7 (first half). Exit: `npm run build:render` and `npm run test:render` pass with stub bodies;
the wasm, glue and `hash.json` are committed.

**Before wave 2 (coordinator, 0.5 day, est.):** record 0829 and the switch on `Graphics` (after O2), `flags.ts`, and
the frame stat `drawListsMs` (ADR 0830), whose two timers sit in `viewVisibility.ts` and `virtualShadowTask.ts` (S4a, S5). Done.

### Wave 2: P2, P2b, P7a, and P6's harness (3 days, review 1)

| Task | Level | Files |
|---|---|---|
| P2 | M | `native/common/wire/**`, `native/render/crates/render-abi/**`, `src/engine/render/core/abi.generated.ts`, `abi.ts`, `abi.test.ts` |
| P2b | M | `native/common/simd/**` (new), `native/visibility/**` |
| P7a | S | `patches/@babylonjs+core+9.32.0.patch`, `src/engine/render/babylon/createEngine.ts`, `src/engine/tests/createEngine.test.ts`, `native/render/crates/render-device/**`, `render-wgpu/**`, `render-wasm/src/device.rs`, `src/engine/render/babylon/sharedDevice.ts` (new) |
| P6 (harness; its run is wave 7) | M | `tools/nightcity-bench/**`, `samples/nightcity/scripts/bench/benchFlags.ts`, `CoreStation.ts`, `SeamStation.ts` (registered, empty), `tools/render-core-proof/**` (new) |

Seams set up: S1, S3, S5, S6. No file is in two rows.

**At the merge (coordinator):** the `myco-simd` dependency, the `gen` feature and the lock file; `--scalar` wired
(S7); the animation, tween and visibility modules rebuilt and committed once. **In the review:** an A/A run of the
`core` station on Night City High, both sides TypeScript: it proves the harness end to end and gives the noise floor
that the 1.0 ms rule is read against.

### Wave 3: P3 (4 days, review 1)

| Task | Level | Files |
|---|---|---|
| P3 | S | `native/render/crates/render-core/src/scene/**`, `src/engine/render/core/` (`CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`, `MeshWriter.ts`, their tests), the `row` hunk in `src/engine/render/babylon/meshes.ts` and `meshBatches.ts`, the call site in `BabylonRenderer.ts` |

Seam set up: S4. **In the review:** the write time (the source's acceptance: at most 1.5 times the spike's in-place
write). Over that, stop and go to the owner with the design's fallback (api §3.1).

### Wave 4: P4a, and P8 starts (3 days, review 1)

| Task | Level | Files |
|---|---|---|
| P4a | S | `native/render/crates/render-core/src/cull/**`, `src/engine/render/core/cullOracle.test.ts` (new: both paths in one Vitest file, as `casterCulling.test.ts` does) |
| P8 (5 days, through wave 5) | S | `spikes/render-core/worker/**` (new), `src-tauri/tauri.proof.conf.json` (new), `native/render/crates/render-wasm/src/worker.rs`, `render-device/**` and `render-wgpu/**` (a surface on an `OffscreenCanvas`, presenting) |

**In the review:** P4a's speed-up in place, scalar and SIMD. Under 1.3, stop and go to the owner (the source's rule).

### Wave 5: P4b, and P4c's Rust half; P8 finishes (4 days, review 0.5)

**Before it (coordinator):** the first planned layout revision (S1), for what P4a's lead and P4b's field table need.

| Task | Level | Files |
|---|---|---|
| P4b | S | `native/render/crates/render-core/src/batch/**`, `src/engine/render/babylon/batchOracle.test.ts` (new) |
| P4c (Rust half) | S | `native/render/crates/render-core/src/casters/**` |

`vis-cull` is a path dependency P1 declared, so P4c edits nothing under `native/visibility`.

### Wave 6: P5, P7b, then P4c's feed; P7c's station (6 days, review 0.5)

**Before it (coordinator):** the second planned layout revision (S1), for P7b's cascade views and GPU-side structs.

| Task | Level | Files |
|---|---|---|
| P5 (days 1 to 4) | M | `src/engine/render/babylon/coreBatchFeed.ts` (new, with its test), `meshBatches.ts`, `meshes.ts` |
| P7b (days 1 to 5) | S | `native/render/crates/render-core/src/passes/**`, `render-wasm/src/seam.rs`, `render-device/**`, `render-wgpu/**`, `native/render/shaders/caster*.wgsl` (new), `src/engine/render/babylon/coreCascades.ts` (new), `shadowPasses.ts`, `frameGraph.ts`, `cascadeCache.ts`, `src/engine/render/core/casterGeometry.ts` (new) |
| P4c (feed, after P5 merges; about 1.5 days, est.) | S | `src/engine/render/babylon/coreCasterFeed.ts` (new, with its test), `virtualShadowCasters.ts`, `virtualShadowTask.ts` |
| P7c (station only, 1 day; its run is wave 7) | M | `samples/nightcity/scripts/bench/SeamStation.ts` |

P5 and P7b share no file. P4c's feed starts when P5 is merged and shares no file with P7b.

**P7b's skeleton review (day 1, coordinator):** the lead brings three choices before writing passes: which caster
kinds the core draws (the proof has no skinning in the core, and Night City has skinned walkers, cluster casters,
crossfading casters and transparent casters with a depth prepass); who draws the rest into the same cascades; and
where the cascade matrices come from when Babylon's task no longer computes them. The check's report states the
answer. "Same cascade contents" is shown through frame captures and an existing debug view; a new readback would be a
public debug view with its own record, never a test-only hook.

### Wave 7: measurement (coordinator; 3 days, est.)

Nothing else runs. P6's run (check 1, both exports of the player); P7c's run (check 2: Night City Low, and High with
`shadows=cascades`); P8's runs (check 3 and pacing), unless wave 5's review already held them.

| Task | Level | Files |
|---|---|---|
| P6 (run), P7c (run) | M | `test-results/render-core/**` (raw, not committed), `docs/design/0827-render-core/proof-data/**` (the result files the report cites) |

### Wave 8: P9 (2 days)

| Task | Level | Files |
|---|---|---|
| P9 | M | `docs/design/0827-render-core/proof.md` |

The coordinator then updates the status rows and brings the owner the go or no-go.

**Calendar (est.):** 1 + 3.5 + 0.5 + 4 + 5 + 4 + 4.5 + 6.5 + 3 + 2 = **34 working days**, just under seven weeks.
That is over ADR 0827's 4 to 6 weeks: the first draft's 30 left out the wave reviews, the early measurements and the
ordering of P4c's feed after P5.

## 11. The pilot

Waves 1 and 2 are the pilot. Measured, and logged in the build log:

- **Leaf first-pass success:** of the leaves in P2 and P2b, how many were merged without a second run.
- **Lead overhead:** the share of each lead's time spent on the skeleton and the leaf briefs.
- **Tokens by model,** a wave.
- **The Rust loop in a worktree:** a cold and a warm `cargo build` of `render-wasm`, and the disk a worktree's `target/`
  takes with wgpu in it.

What changes if it falls short: a kind of leaf that needed more than one re-run goes back to its lead for the rest of
the plan; if lead overhead passes a third, tasks under 3 days run unsplit; if a worktree's `target/` passes about
10 GB, leads share one `CARGO_TARGET_DIR` and the waves' Rust tasks stop building at the same time.

## 12. Risks

| Risk | Where it shows | Response |
|---|---|---|
| **P7b is larger than its 5 days.** It replaces a cached, shared, frame-graph task: cascade caching, cluster casters, crossfade dithering, transparent casters, the cascade matrices, and a device interface well past P7a's one draw | wave 6, on the critical path | The skeleton review narrows it to named caster kinds on day 1. If it runs over 7 days, check 2 is reported on the kinds done and the rest is a named finding of the proof |
| The first gate's margin is thin (the model gives 1.0 to 1.2 ms against 1.0) | P6's run | The pass rule is ADR 0827's; between 0.5 and 1.0 ms the owner decides, with the bridging share beside it (architecture §8) |
| A measurement fails early | waves 3 and 4 | The stop rules of section 5: the owner decides before more is built |
| The source has no days for extending the vector type or writing its equality harness (architecture §1.2: 2 to 3 days) | wave 2 | P2b's leaves and lead carry it; P4a is not blocked until day 10 |
| P7a is 2 days for a Babylon patch, a device trait, a gate and a first draw | wave 2 | Off the pure chain until day 17; the first draw may finish in wave 3 |
| P5 edits the two hottest adapter files at mid level | wave 6 | It works behind the feed interface and the switch; the coordinator reads the diff line by line; the picture check is the gate |
| Master changes the same adapter files and the Babylon patch weekly | every wave | Master is merged in at each wave's start; milestones and P7a's hunk go to master early (O5) |
| The layouts change after P2 | waves 5 and 6 | Two revisions are planned through the coordinator (S1); a third is a finding for the wave review |
| A core that links `std`, wgpu and wasm-bindgen may not build with shared memory on the pinned stable toolchain | P8 | The shared-memory half uses the spike's `no_std` consumer, which is all the source's acceptance asks; the packet transport carries the worker check |
| WebGPU in a worker fails under WebView2 | P8 | A result, not a slip: ADR 0828 says what the owner then decides |
| A timed run on a busy machine | every measurement | The coordinator runs them alone, interleaved, 5 runs an arm, with the spikes' idle check, against wave 2's noise floor |

## 13. The independent review, and what was done

Findings are numbered as in [the review](2026-12-render-core-proof-review.md). All 23 were checked; the ones spot-checked
against the repository (1, 3, 5, 13's tier settings, 19, 20) held.

| # | Finding | Done |
|---|---|---|
| 1 | Wave 2 makes the animation and tween wasm stale | The coordinator rebuilds and commits them once at wave 2's merge; their hash tests and `cargo test` in `native/tween` are in section 3 |
| 2 | The branch doesn't build without Rust until the proof's end | The core's wasm is committed from wave 1 and at each wave merge that changes it |
| 3 | P7a changes device creation for every engine, ungated | The switch lands before wave 2; device sharing is gated to a World's surface with `cascades` on; `createEngine.test.ts` is P7a's |
| 4 | P1 can't declare dependencies that don't exist yet | The coordinator adds them and regenerates the lock at wave 2's merge; `--scalar` is wired then |
| 5 | Three adapter files where the Babylon import guard forbids them | They are under `render/babylon/` (`coreBatchFeed.ts`, `coreCasterFeed.ts`, `coreCascades.ts`) |
| 6 | P3 must edit `meshes.ts`, `meshBatches.ts` and `BabylonRenderer.ts` | A named hunk P3 owns in wave 3; P5 builds on it in wave 6 |
| 7 | P4c needs `virtualShadowTask.ts`, and its feed wants P5 first | Listed; the feed is ordered after P5 in wave 6 |
| 8 | Every timed result waited for wave 7 | P3's and P4a's measurements are in their waves' reviews, with the stop rules |
| 9 | The switch had two homes, and the scalar arm no way into the page | One home (`Graphics`, live), settled before wave 2; scalar by a second export of the player (S7) |
| 10 | No moved-code time in the bench contract | Stage timers on both paths are in S5, added inert by the coordinator before wave 2 |
| 11 | Layouts the design leaves open were given to a mid lead and a leaf | S0: the coordinator writes them down in wave 1; two revisions are planned |
| 12 | The skeleton left a wave 5 hotspot and missed stub files | S2: `reserve`/`run` pairs called from `frame.rs`; `device.rs`, `seam.rs`, `worker.rs`; S4 lists the host's methods |
| 13 | P7b's file list was short, and Night City has casters the core can't draw | Files listed; the skeleton review decides the caster kinds; the risk is first in section 12 |
| 14 | P8 needs P3's store and a present path, and its shared-memory half has no build | P8 starts in wave 4, after P3; `render-wgpu` is in its files; the shared-memory half is the spike's consumer |
| 15 | Twelve leaves missed the criteria | The tree keeps 13 leaves, six of which start only after their lead's signatures, rule or field table; eight are dropped |
| 16 | No rule for master | Section 3, "Master"; owner item O5 |
| 17 | P7c can't add a station without a runner change | P6 registers both stations and allows `shadows=` as a fixed setting (S5) |
| 18 | The wgpu fact was out of date | Section 2 and O1 updated: the branch is pushed and pinned |
| 19 | `wasm-opt` is not installed | P1 adds `binaryen` as a dev dependency |
| 20 | The vector type has no equality tests today | S3 says so; the lead writes the harness and the `scalar` feature |
| 21 | Toolchain facts | Section 2 corrected; `native/render` pins 1.99.1; wave 0 checks the wasm target for both |
| 22 | Critical path | Section 5 recomputed; A/A run at wave 2; the P4c edge; reviews have days |
| 23 | Housekeeping | The log file exists; the status table is updated at each milestone merge; `native/tween` tests added |
