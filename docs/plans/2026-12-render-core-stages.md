# Render core, the stages after the proof: the build plan

> **2026-12-25: milestones SM4 to SM9 as written here are withdrawn by ADR 0834** (the owner: "Switch to c"). No
> further hand-over stage with Babylon is built; the rest of the core is built as a frame the core draws alone and cut
> over once. This plan stands for SM1 to SM3 (through stage (b)'s gate). The stages after SM3 are re-planned in their
> own document once SM3 is merged; until it exists, start no task of SM4 or later from this one.

## 1. Purpose and authority

This plan breaks the render core's remaining stages into milestones and waves that parallel agents can run without
colliding. It covers every task of stages (a), (b), c1, c2, d1 to d4, (w) and (e). **Waves are planned in detail for
stages (a) and (b) and for the c1 tasks that can start beside them** (milestones SM1 to SM3). The later milestones are
cut and ordered here, and each gets its waves planned at the gate before it, because its file lists rest on numbers that
gate measures (section 4).

- **The task table is the source:** [`api-and-models.md` §11.3 to §11.6.1](../design/0827-render-core/api-and-models.md).
  It owns task ids, days, classes, dependencies and acceptance criteria. Every task appears here once, with its id
  unchanged (section 4's table).
- **This plan owns** order, file ownership, seams, single-writer files and gates.
- Records: [ADR 0832](../decisions/0832-the-render-cores-stages-after-the-proof-are-c1-c2-d1-to-d4-then-the-worker-on-an-estimate-that-carries-the-proofs-overruns.md)
  (the stages, the ship rule, the estimate the plan is held to), 0831, 0829 (the developer switches), 0830, 0828, 0827.
  Design: [`docs/design/0827-render-core/`](../design/0827-render-core/README.md).
- Who fills each task: [the task tree](2026-12-render-core-stages-tree.md). Rules for every agent:
  [the ground rules](2026-12-render-core-stages-ground-rules.md). What happened: the build log,
  `2026-12-render-core-stages-log.md`, started at wave 1.
- An independent review of this plan's first draft is answered in section 13.

Every number that is not the source's is marked **est.** Days are the source's raw days; "cal." is raw × the class
factor of §11 (R 1.3, I 2.5, M 1.75), itself an estimate. Person-days measure work: the proof's 47 raw days were built
in two calendar days by agents, and no calendar factor is derived from that.

## 2. State at planning (checked 2026-12-25)

| Fact | Checked |
|---|---|
| Branch `claude/zen-neumann-0c5df7` at `07babd489` plus this plan's commits; local `master` fast-forwarded to `07babd489`; `origin/master` is `af6b14e42`, 359 commits behind. **Nothing is pushed**, and the owner has not asked for a push | `git log`, `git status -sb` in the main checkout |
| Newest record is 0832. Next free: **0833** | `ls docs/decisions` |
| The proof is in the product, off by default: `native/render/crates/` holds `render-abi`, `render-core` (modules `batch`, `casters`, `cull`, `passes`, `scene`, `frame.rs`, `results.rs`), `render-device`, `render-null`, `render-plan` (one `lib.rs`, with an inline `query` module), `render-wasm` (`lib.rs`, `device.rs`, `seam.rs`, `worker.rs`, `panic.rs`), `render-wgpu`. **No `render-shader` crate** (C5 makes it). The workspace's members are `crates/*`, so a new crate needs only its `[workspace.dependencies]` line | `ls`, `Cargo.toml` |
| `render-abi/src/tables.rs` is **one file of 1,385 lines** that every layout change edits; `ABI_VERSION` is a hash of the layouts | `wc`, `lib.rs:42` |
| `src/engine/render/core/` holds `CoreHost.ts` (733 lines), `CoreMemory.ts`, `MeshWriter.ts`, `feeds.ts`, `flags.ts`, `rings.ts`, `abi.generated.ts`, `wasm/` (committed, with `hash.json` and `sourceHash.test.ts`). `src/engine/render/feature/` **does not exist** (A1 makes it) | `ls` |
| `BabylonFeatureHost` is declared in `src/engine/render/babylon/feature.ts:245`; there is no `featureHost.ts` yet | `grep` |
| `meshes.ts` is 1,832 lines and `meshBatches.ts` 2,494 (the source's §11.1 says 1,635 and 1,255: both grew in the proof) | `wc` |
| **Plugin source files that import Babylon: 28, in 15 plugins.** Five are in no task of stage (a): `audio/runtime/babylonLive.ts`, `audio/runtime/babylonVoice.ts`, `audio/testing/babylonMocks.ts` (audio is E6, stage (e)), `lightmaps/runtime/index.ts` and `water/editor/shorelineBake.ts` (finding G1, section 12). Plugin tests import it too (`decals.test.ts`, `linesRenderer.test.ts`, `src/plugins/renderPlugins.test.ts` among them) | `grep -rlE "@babylonjs|render/babylon" src/plugins` |
| **43 source files use `MycoMaterialPlugin`**, all under `src/engine/render/babylon/` (two in `terrain/`, one in `previews/`); the source's A12 to A14 say about 43. Two tests outside it name the class too (`src/engine/tests/replayedMaterialValues.test.ts`, `steadyMaterials.test.ts`) | `grep -rl` |
| 18 engine source files name `HTMLCanvasElement`; A9 says 12 are surface-typed. A9's lead lists them first | `grep -rl` |
| `src/engine/render/babylon/coreMeshRows.ts` (989 lines) **is the proof's drawable writer on the Babylon side**: it holds each renderer mesh's row, its `level_batch` and `fade_batch` and the matrix writes. `coreViewRows.ts` writes the view rows. `CoreHost.ts` holds the handle pools (`alloc`, line 475) and the results reader | the files' headers |
| The hook signatures A2 changes are implemented or called outside its four files: `meshBatches.ts:806` (`owns(mesh: AbstractMesh)`), `BabylonRenderer.ts:405` to `407` and `743` to `744`, `lighting.ts:1257`, and about ten feature implementers under `render/babylon/` | `grep` |
| `native/common/simd` exists (`scalar.rs`, `sse.rs`, `wasm.rs`); no NEON backend (C14) | `ls` |
| No browser spec turns the core's lists on (only the audio parity helpers name `renderCore`) | `grep -rl renderCore tests/e2e` |
| Checks on `48f9ddb28`: `npm test` 1,940 files, 19,472 tests, none failing; the browser suite (full Chromium, DXC, 8 workers, one retry) 309 pass, 1 skipped, none flaky, 6.2 min; `npx tsc --noEmit` clean | the proof log's last section |
| B21 (the instanced casters' box) is done; not yet seen on a GPU (c1's first capture checks it) | task table |
| The machine: 32 logical processors, 79 GB free on `C:`, 72 git worktrees registered, most of them other sessions' | `nproc`, `df`, `git worktree list` |

## 3. What shippable means

**The owner's cuts (2026-12-25, "Yes, apply those cuts"), which change what follows in this section and the gates of
section 4 from wave 6 on:**

1. **A stage's gate times two rows, not the table:** Night City and the tech demo at High, a control launch and the A/B
   loads each, as a tripwire. The full table (every sample at every tier) is run only when a default is about to turn
   on.
2. **Every default stays off.** No row of a default table turns on at a stage's gate (B19 and the later flips wait);
   defaults are proposed together, later, each with its full table. ADR 0832's "no row slower" is unchanged: it binds
   when a flip is proposed.
3. **Merge checks run once a batch.** A wave's tasks on disjoint files are merged in batches and the checks below run
   once per batch; a failure is bisected over the batch's merges. The coordinator's lines and the wasm rebuild are
   once per batch too.
4. **The core's own LOD selection is not timed apart** (the log's finding about B14's design); it is timed when a
   default is proposed.
5. **Both browser projects are baselined at a milestone's start** (the regular and the slow one, on the milestone's
   base), so a failure that predates the milestone is known before its exit.

Kept: picture equality and the oracle tests, the agents' unit tests, the independent review of each wave, and the
smoke spec at each wave's merge.

Every merge into the branch passes (from wave 6 on: every batch of merges, cut 3):

- `npx tsc --noEmit` (with `NODE_OPTIONS=--max-old-space-size=6144`) and `npm run check:filenames`;
- the Vitest files of the modules it changed, the guard tests (`src/engine/tests/babylonImports.test.ts`,
  `domainImports.test.ts`, `coreImports.test.ts`; from A10, the plugin guard) and the four source-hash tests;
- `cargo test` in every Cargo workspace it touched (`native/render`; `native/common/simd` with `native/visibility`,
  `native/anim` and `native/tween` when `native/common/` changed);
- at each wave merge, run by the coordinator alone with no agent running: the full Vitest suite and `npm run build`;
- at each wave merge, the smoke spec of seam T7 alone, in both arms (one spec; it is how B20's and A12 to A14's
  "picture unchanged" is seen before the next wave builds on them);
- **at each milestone's end only** (the owner's rule): the whole browser suite (about 7 minutes), compared with
  section 2's baseline. One exception, because timed runs are dear: **before wave 6's timed runs** the suite runs with
  the lists forced on and with them off, so B7's "every baseline unchanged" is known before B14 measures it.

**What keeps working in between.** Babylon draws every frame. Everything this plan adds is off until a field of
`Graphics.renderCore` (ADR 0829) or a row of the default table turns it on, and with everything off the engine behaves
as before and does not load the core's module. That holds for the tasks that could break it quietly: **B2's writer and
B15's `scene_reserve` calls run only while a core host runs** for the scene, and **C1's device is made by the core's
host only for a surface created with a switch that needs it** (as the proof's provider is today); otherwise Babylon
makes its own device. A test at SM2's exit shows both: with every switch off, Babylon makes the device and the core's
module is never imported. Stage (a) changes no behaviour: its acceptance is the same pictures through new types.

**B7 keeps the TypeScript list builders.** The source's B7 says "delete the TS builders", and its acceptance says "per
row, on or off by B19's default": a row that is off draws from those builders, B14 measures against them, and ADR 0832
item 6 keeps them for every row where the core's lists are not faster. They are deleted at d4's cut-over (D29), when
no row can be off. The table's B7 row carries a note.

**The default flips, each its own task, each after its safety net:**

| Flip | Task | Not before |
|---|---|---|
| The main view's lists read from the core, on the rows where that measures faster (ADR 0832 item 6) | **B19** | B14's report complete for every row (a row that fails stays off; it does not block the others); the browser suite green with the switch forced on and with it off; the smoke spec's exported-player case green (the shipped form); the proof's fallback when the core's module fails to load shown by a test; **the owner's yes** (O-1) |
| The core's host makes the device for every surface (today: only with a switch that needs it) | c1's gate, with the group's flip | C22's lost device recovered on the reference machine; C26; record 0833 built (C13), so a game can tell its player; the owner's yes |
| c1's group on, per row | C11a's gate, then the coordinator's commit | C22 (the failed group, `leave`, a lost device, on the reference machine); C26 (the product runs with the core's files absent); the owner's yes |
| c2's geometry pass on, per row | C11b's gate | C28's go on that row; C29's rung recorded; the owner's yes |
| d1 to d4, (w), (e) | each step's gate | planned at the gate before |

A row that fails "no row slower" (ADR 0832 item 3) ships switched off on that row. Nobody who fails a gate loosens it.

**Gates, classified.** *Hard:* "no row slower" and the picture rule for anything on by default (ADR 0832); the 2 GB
memory run of B13 (wasm32's address space); the steady-frame allocation tests (project rule). *Tripwires* (raised with
a logged reason, never traded against speed or quality): the core's wasm size recorded by `native/render/build.mjs`;
this plan's day counts. **B13's 2 GB run is the coordinator's, in wave 6**, on a quiet machine.

## 4. Milestones

Each milestone ends with its exit check, the browser suite, a log entry with human-day equivalents, and a fast-forward
of local `master` (the owner's standing instruction; nothing is pushed).

| Milestone | Tasks | Exit check a person can run |
|---|---|---|
| **SM1** Contracts (the pilot, wave 1) | A1, B1 with layout revision 6 declared whole (seam T1), B22; seams T2 to T4 | layout tests and `cargo test` in `native/render` pass; `npx tsc --noEmit`; the 14 features load through the adapter (A1); B22's answer is in the log |
| **SM2** The scene fills (waves 2 and 3) | A2, A3, A4, A9, A11, B4, B5, B6a, B9, B11, B15, B16, B17, B20; then A5 to A8, A12 to A14, B2, B6b, B13, C1, C5, C14, C18. (B21 is done: the fix round after the proof) | every oracle test equal (LOD, occlusion, lists, light lists, views); the smoke spec's picture equal with the lists on and off; the browser suite unchanged after the material plugin move; with every switch off, Babylon makes the device and the core is never imported |
| **SM3** Stage (b)'s gate; stage (a) done (waves 4 to 6) | A10, B3, B8, B10, B12; then B7, B18; then B14, B19; beside them C2, C3; then C4a, C8, C12, C13, C19, C25 | **B14's report** in §11.4's words for every row, the per-row CPU table filled; B13's 2 GB run; no Babylon import under `src/plugins/**` (audio excepted until E6); B19's default table, every row backed by a reading and no row on that is slower; the owner's yes to O-1 |
| **SM4** c1, the shadow maps | C4b, C7a, C9, C10, C17, C20, C21, C22, C23, C24, C11a, C26 | c1's gate (§11.5): one hand-over pair a frame, maps equal Babylon's face by face, no row slower |
| **SM5** c2, the geometry pass | C28, C6, C15, C16, C7b, C29, C30, C11b; (w) starts: W1, W4′, W5′, W8′, W9′, W10 | c2's gate; the worker's test-frame job green with the early pacing check |
| **SM6** d1, the end of the frame | D30, D1, D23, D10′, D11a, D11b′, E1, gate; W3 | d1's gate; the core presents |
| **SM7** d2, the remaining object kinds | D2, D3′, D5a, D6, D22, D8a, D21′, D8b′, D8c′, D14, D17a, D24, D18′, gate | d2's gate |
| **SM8** d3, the lighting inputs | D8b″, D8b‴, D8c″, D9′, D11c, D12a, D15a, D25, D28, gate | d3's gate |
| **SM9** d4, the colour pass | D4, D5b, D9″, D11d, D12b, D13, D15b, D16, D17b, D18″, D19, D20, D7′, D8c‴, D29, gate | d4's gate: no hand-over; Babylon draws nothing in a game frame |
| **SM10** (w), the worker for exported games | W2, W6′, W7′ | §10.7's gate on the game |
| **SM11** (e), the editor | E2, E3, E4a, E4b, E5, E6 | the editor and its previews without Babylon |

The source's order runs SM10 beside SM11. D-packages that are class R (the composer, the post chain, the colour
packages) are built beside the step before theirs, on the core's own test frames, as §11.7.1 assumes; the wave plans
written at each gate say which.

**Why SM4 onward has no waves yet.** c1's files depend on what C2 makes of the group call and on B14's per-row
numbers; c2's go on each row is C28's measurement; d1's order is reopened by D30 if the cache's fallback frames are
frequent. Each of those milestones gets its wave plan, collision audit and review at the gate before it, appended to
this file.

## 5. The critical path

**The pure dependency chain through (b), with the files counted** (raw days, then cal., est.):

A1 (4) → A2 (4) → B2 (5) → B3 (8) → B7 (5) → B14 (3) → B19 (2): 21 R, 5 I, 5 M = 27.3 + 12.5 + 8.75 = **48.6 cal.
days, 9.7 weeks** (est.).

The source's §11.7.1 gives (b)'s chain as B2 → B6a → B6b → B7 → B14, 6.9 weeks. Three links are missing from it:

- **A1 before B2:** §11.3 says B2 uses A1's and A3's host types. Seam T2 has A1 land A3's service interfaces as types,
  so B2 waits for A1 only and A3 comes off the path.
- **B3 before B7:** B7's acceptance (every browser baseline unchanged) cannot hold until the parity list is on the
  writer, and both edit `meshes.ts`.
- **A2 before B2:** only because both edit `meshes.ts` (seam T5). It is on the path for the file's sake, not for a
  dependency; it costs 4 raw days there.

B6a → B6b (8 raw days) runs beside A1 → A2 → B2 → B3 (21) and is not on the path.

**c1's chain starts inside (b).** C1 (5, I) → C2 (8, I) → C17 (6, I) → C22 (2, M) → C11a (3, M): 19 I and 5 M, 47.5 +
8.75 = **56.25 cal. days, 11.25 weeks** (est.). §11.7.1 counts 6.3 weeks after B7 and puts C20 after C17; §11.5 gives
C20's only dependency as C2, so it and C7a run beside C17. The difference from 6.3 is C1 and C2, which the source says
run beside (b). So **C1 starts in wave 3 and C2 in wave 4**, as soon as B20 and C1 are merged; neither
touches a file of (a) or (b) once A9 is merged.

**The coordinator's queue** (what waits for one session, est.): a wave's merges and review (half a day each, six
waves); the seams it writes (T3, T4, their refresh before wave 4, T10); the rebuilt wasm after every Rust merge;
record 0833 before C13 (drafted, Proposed); B22's run in Edge and WebView2; B14's timed
runs (a quiet machine, no agent running; the proof's A/B table took hours) and B19's table. **Nothing that an agent can
do waits for the coordinator except the timed runs**, so wave 6 is the coordinator's alone and waves 4 and 5 leave it
free to write B14's harness rows first.

**Start early because of the pure chains:** A1 (the pilot), A2 at the head of wave 2, C1 in wave 3, the harness rows
for B14 (the Ultra tier and the tech demo, which the proof did not measure) in wave 4.

## 6. Who does what

The owner's tiers (2026-12-24): the coordinator is the main session; **a lead is on Opus** unless the tree says
otherwise; Sonnet or Haiku take leaves, lookups and simple, fully specified edits; every launch names its model. The
strongest model takes a lead only where the tree marks a task as a candidate and the log says why at launch.

At most **8 agents at once, at most 4 of them building Rust** (est., from 32 processors and the typechecker's 6 GB a
run; lowered if the machine's load shows in a wave's check times). A wave with more tasks than that is launched in the
order its row gives, the next task starting as a slot frees. Timed runs and the browser suite run with no agent
running.

## 7. Single-writer files

| File | Writer |
|---|---|
| `docs/**`, `package.json`, `package-lock.json`, `playwright.config.ts`, `native/render/Cargo.toml`, `Cargo.lock`, `native/render/build.mjs` | the coordinator |
| Every committed wasm folder (`src/engine/render/core/wasm/`, `src/engine/render/visibility/occlusion/wasm/`, `src/plugins/animation/runtime/wasm/`, `src/engine/tween/wasm/`) | the coordinator, rebuilt after each merge that changes its sources |
| `native/render/crates/render-abi/src/**`, `src/engine/render/core/abi.generated.ts`, the layout tests | wave 1: B1 (seam T1). Wave 3: C14, `src/bin/` only (the C header's emitter). Revision 7: the coordinator, before wave 4 (seam T10). Revision 8 at C16, through the coordinator. B13 adds new test files (`tests/layout_properties.rs`) and edits none of B1's |
| `render-core/src/results.rs` | wave 1: B1 (the rings, `Diagnostics`). Wave 2: B17 (its two counters in `diagnostics()`) |
| `native/render/crates/render-device/src/lib.rs` (the device trait) | wave 4: C2. C3 reports a change it needs; it lands after C2's merge, as C3's last step |
| `native/render/crates/render-wgpu/**` | wave 2: B20 (`backend.rs`). Wave 5: C4a. C25 reads it and writes its finding; any code of C25's follows C4a's merge |
| `render-core/src/lib.rs`, `frame.rs`; `render-wasm/src/lib.rs`; `render-plan/src/lib.rs` | the coordinator (seam T3): tasks own module files, never these |
| `src/engine/render/core/CoreHost.ts`, `CoreMemory.ts`, `feeds.ts`; `BabylonRenderer.ts` | the coordinator (seam T4), but one named hunk in wave 2: A2 changes the hook calls at `BabylonRenderer.ts:405` to `407` and `743` to `744` |
| `src/engine/render/Graphics.ts`, `src/engine/render/core/flags.ts` | the coordinator. C13's member lands after record 0833 is accepted |
| `src/engine/render/babylon/meshes.ts` | wave 2: A2. Wave 3: B2. Wave 4: B3. Wave 5: B7 (seam T5) |
| `src/engine/render/babylon/meshBatches.ts` | wave 2: A2, one named hunk (the signature of `owns`, line 806). Wave 5: B7 |
| `src/engine/render/babylon/coreMeshRows.ts` (the proof's drawable writer) | wave 3: B2. Wave 4: B3. Wave 5: B7 (seam T5) |
| `src/engine/render/babylon/coreViewRows.ts` | wave 2: B16 |
| `src/engine/render/babylon/feature.ts`, `featureSet.ts`, `skinnedMeshes.ts`, `lighting.ts` (`fit`), and the feature implementers whose hook signatures change (`clusterDraws`, `crowdDraws`, `dynamicMeshes`, `environmentRig`, `sky/BabylonSky`, `terrain/*`, `viewVisibility`, `coreCasterFeed`: A2's lead lists them first) | wave 1: A1 (`feature.ts` only). Wave 2: A2 |
| `src/engine/render/babylon/featureHost.ts` (new) | wave 1: A1. Wave 2: A3 |
| `src/engine/render/babylon/pbrInjection.ts`, `mycoMaterialPlugin.ts`, `src/engine/render/feature/slots.ts` | wave 2: A11 |
| The 43 material plugin files | wave 3: A12, A13, A14, by A11's three lists (seam T6). A14 also owns the two tests under `src/engine/tests/` that name `MycoMaterialPlugin` |
| `src/engine/render/babylon/coreCascades.ts` | wave 2: B20. Then nobody until C17 (SM4) |
| `src/engine/render/babylon/createEngine.ts`, `sharedDevice.ts`, `src/engine/render/core/gpu/**`, `patches/@babylonjs+core+*.patch` | wave 2: A9 (the canvas type only). Wave 3: C1. Wave 4: C2. Wave 5: C8 and C13 read the loss path C2 leaves; neither edits these |
| `src/engine/render/babylon/coreFeeds.ts`, `coreBatchFeed.ts` | wave 5: B7. Wave 6: B19 (`coreFeeds.ts`, the default table) |
| `src/plugins/animation/runtime/features/skinning/**` | wave 3: A8. Wave 4: B8 |
| `native/common/simd/**` | wave 3: C14 |
| `tools/render-core-proof/**`, `tools/nightcity-bench/**`, `samples/nightcity/scripts/bench/**` | wave 1: B22 (one new page). Wave 4: B14's rows (seam T8). The coordinator runs them |
| `tests/e2e/render-core-lists.spec.ts` (new, seam T7) | the coordinator |

## 8. Contracts

| Id | Contract | Lands | Lets run in parallel |
|---|---|---|---|
| T1 | **Layout revision 6, whole, declared first** (half a raw day of B17's and B20's work moves into B1 with it, est.). B1's lead declares in `tables.rs`, beside B1's own tables (lights, views, settings, environment, probes, overlay, the two rings, `Diagnostics`), what B17 and B20 need: the `MERGED` flag, `packets_dropped`, `packets_merged`, `seam_texture_release`, `Capacities.import_slots`, `alpha_slot`. Unused fields are zero. The generator's output and the layout tests come with it | B1, wave 1 | B9, B11, B16, B17 and B20 in wave 2 without touching `render-abi` |
| T2 | **The host types, services included.** A1 commits `render/feature/` with the hook types A2 moves to (ids, no `AbstractMesh`) and every service interface A3 implements (drawables, meshes, materials, textures, passes, lighting, `makeBuiltin`), as types with the adapter's stubs | A1, wave 1 | A2, A3, A4, A9 and A11 in wave 2; B2 against types in wave 3 |
| T3 | **Module files.** After wave 1 merges, the coordinator commits stub modules, each with the proof's `reserve(capacities)` and `run(frame)` pair and its line in `lib.rs` and `frame.rs`, **and the output struct each stage leaves in `FrameContext`, with the fields the next stage reads** (`LodOut`'s levels and fades and `OcclusionOut`'s visible lists, which B6a consumes while B4 and B5 are being written): `render-core/src/{lod,occlusion,lights,skin}/`; `render-plan/src/views.rs` and `query.rs` (the inline `query` module moved to its file); `render-wasm/src/exports/` with one file an export group (lists, lights, queries, packets, skin); the `render-shader` crate with its dependency line. **Refreshed before wave 4** for `render-core/src/{gpu,pipeline}/` (C3, C4a) and for C2's call beside `execute_seam` in `frame.rs`, its exports and its `CoreHost` methods | the coordinator, between waves 1 and 2, and again between waves 3 and 4 | B4, B5, B6a, B9, B16, B17 and C5 each in files of their own; C2, C3 and C4a likewise |
| T4 | **The page host's surface.** Between waves 1 and 2 the coordinator moves the handle pools and the results reader out of `CoreHost.ts` into `Handles.ts` (B15) and `Results.ts` (B11), behaviour unchanged; adds the methods waves 2 and 3 call, as signatures with stub bodies, with a new file a task: `ViewRequests.ts` (B16), `ImportSlots.ts` (B20), `DrawableWriter.ts` (B2); and adds `seam_texture_release` to `CoreMemory.ts`'s glue calls. **Refreshed before wave 4**, once B2's writer exists, for `Transforms.ts` (B12), `Palettes.ts` (B8), `Queries.ts` (B10) and the asset files (C8) | the coordinator, between waves 1 and 2, and again between waves 3 and 4 | every TypeScript task of (b) without touching `CoreHost.ts` |
| T5 | **`meshes.ts` and `coreMeshRows.ts` have one writer a wave:** A2 (`meshes.ts` only), B2, B3, B7, in that order. A2's edit is the hook signatures; B2 leaves a call for B12's transform columns and B8's palettes, so neither edits either file | waves 2 to 5 | B12 and B8 beside B3 in wave 4 |
| T6 | **The material plugin move, in three lists.** A11 commits the move script and three disjoint lists of the 43 files. The coordinator checks them against wave 3's other tasks before A12 to A14 start | A11, wave 2 | A12, A13 and A14 beside one another |
| T7 | **The smoke spec.** `tests/e2e/render-core-lists.spec.ts`: the 3D playground and Night City played with the lists on, their captures equal to the lists off under the picture rule of `tools/render-core-proof/picture.mjs`; an exported player doing the same (tagged `@slow`). It grows a case a wave: B6a's lists, B9's lights, B10's picking, B7's feed, a forced memory growth | the coordinator, wave 2 | integration faults between the Rust and TypeScript halves seen at each milestone, in the shipped form too |
| T8 | **The bench's rows for (b).** The proof's result shape (seam S5 of the proof plan), with the Ultra tier and the tech demo added as rows and §11.1's stage (b) columns; one writer | B14's lead, wave 4 | the coordinator's timed runs in wave 6 start on a finished harness |
| T10 | **Layout revision 7, whole, declared before C2.** The coordinator declares §4.5's group call records (the masks block, `seams_last_frame` as pairs, `groupFailures`) between waves 3 and 4. C19 (wave 5) is then the generator's tests and `layouts.md`. The source has C19 after C2; with one writer for `render-abi`, the declarations come first and C2 fills them | the coordinator, between waves 3 and 4 | C2 without editing `render-abi` |
| T9 | **The device.** C1 owns the device's creation and loss path; C2 builds the group call on it; nobody else touches `createEngine.ts` or `sharedDevice.ts` after A9 | C1, wave 3 | C3 in wave 4 beside C2; C8 and C13 in wave 5 on the loss path C2 leaves |

## 9. Wave reviews

As the proof plan's section 9, which held up: after each wave the coordinator merges its branches (a conflict means a
boundary is wrong), rebuilds and commits the wasm, runs the checks of section 3, reads each diff where two tasks meet
(ids, indices and units across the Rust and TypeScript sides of a table; views re-acquired after a call that can grow
memory; a matrix's handedness), checks the project rules, has a fresh Opus agent review the wave's diff against the
design, and logs what the wave cost in human-day equivalents beside its raw days. Two additions from the proof's
record:

- **A fix's test is run against the old source by the coordinator,** not taken from the report.
- **An allocation test that fails in a folder run and passes alone is a defect** (run it with `--no-maglev` and
  `--no-turbo-inlining` before calling it anything else).

## 10. Waves

Files are each task's own; a file in section 7 is touched only by the writer named there. "Launch order" is the order
slots are filled under section 6's limit.

### Wave 1, the pilot: A1, B1, B22 (4 + 4 + 1 raw days; review 0.5, est.)

| Task | Owns | Checks |
|---|---|---|
| A1 | `src/engine/render/feature/**` (new), `babylon/featureHost.ts` (new), `babylon/feature.ts` | typecheck; the 14 features load through the adapter; seam T2's types complete |
| B1 with T1 | `native/render/crates/render-abi/src/**`, `abi.generated.ts`, the layout tests, `render-core/src/results.rs` (the rings, `Diagnostics`) | layout tests; `cargo test` in `native/render`; `ABI_VERSION` changes once |
| B22 | one new page under `tools/render-core-proof/` | the coordinator runs it in Edge and in WebView2 (`src-tauri/tauri.proof.conf.json`) and logs the answer |

Then the coordinator lands T3 and T4, and writes the smoke spec's first case (T7).

### Wave 2 (after wave 1): fourteen tasks

Launch order: A2, B20, B6a, A3, B16, B4, then A11, B5, B9, B17, A4, A9, B11, B15.

| Task | Owns |
|---|---|
| A2 | `babylon/feature.ts`, `featureSet.ts`, `skinnedMeshes.ts`, `meshes.ts` (the hook signatures), `lighting.ts` (`fit`), the implementers it lists first, and two named hunks: `meshBatches.ts:806` and the calls in `BabylonRenderer.ts` (section 7). Where a plugin implements a changed hook (skinning, terrain), A2 changes the signature there and nothing else |
| A3 | `babylon/featureHost.ts`. Its acceptance ("nine drawer features built through `makeBuiltin`") closes at wave 3's merge, when A5 to A8 have moved the plugins' factories; in wave 2 a unit test builds each kind |
| A4 | `src/plugins/decals/**`, `lines/**`, `tilemaps/**`, their tests included (G4) |
| A9 | `RenderSurface.ts`, `BabylonSurface.ts`, the canvas-typed preview files it lists first, the canvas type in `createEngine.ts` |
| A11 | `render/feature/slots.ts`, `babylon/pbrInjection.ts`, `mycoMaterialPlugin.ts`, the move script and its three lists (T6) |
| B4 | `render-core/src/lod/**`, its oracle vectors under `native/render/testdata/lod/` |
| B5 | `render-core/src/occlusion/**` (links `vis-raster`; `native/visibility` is read, not changed) |
| B6a | `render-core/src/batch/**` |
| B9 | `render-core/src/lights/**`, `render-wasm/src/exports/lights.rs` |
| B11 | `src/engine/render/core/Results.ts` |
| B15 | `src/engine/render/core/Handles.ts`, the `scene_reserve` calls in the loaders it lists first |
| B16 | `render-plan/src/views.rs`, `src/engine/render/core/ViewRequests.ts`, `babylon/coreViewRows.ts` |
| B17 | `render-core/src/scene/packet.rs`, `render-wasm/src/exports/packets.rs`, its two counters in `render-core/src/results.rs` |
| B20 | `render-wasm/src/seam.rs`, `render-wgpu/src/backend.rs`, `src/engine/render/core/ImportSlots.ts`, `babylon/coreCascades.ts` |

### Wave 3 (after wave 2): fourteen tasks. SM2 ends here

Launch order: B2, C1, B6b, A12, A13, A14, then A5, A6, A7, A8, B13, C5, C18, C14.

| Task | Owns |
|---|---|
| B2 | `src/engine/render/core/DrawableWriter.ts`, `MeshWriter.ts`, `babylon/coreMeshRows.ts`, `babylon/meshes.ts` (the `Synced` logic). It runs only while a core host runs |
| B6b | `render-core/src/batch/**` |
| B13 | `native/render/testdata/**` (but `lod/`), new test files for the layout properties and the arena growth (none of B1's). Its 2 GB run is the coordinator's, wave 6 |
| A5 | `src/plugins/lights2d/**`, `animation/runtime/features/sprites2d/**`, `environment/**`, `meshes/**`, and `lightmaps/runtime/index.ts` (G1) |
| A6 | `src/plugins/sprites/**`, `particles/**`, `terrain/**` |
| A7 | `src/plugins/sky/**`, `water/**` (with `editor/shorelineBake.ts`, G1), `ui/**` |
| A8 | `src/plugins/animation/runtime/features/skinning/**` |
| A12, A13, A14 | the files of their lists (T6) |
| C1 | `src/engine/render/core/gpu/**` (new), `babylon/createEngine.ts`, `sharedDevice.ts`, the Babylon patch |
| C5 | `native/render/crates/render-shader/**`, the shader pack's loader file T3 names |
| C14 | `native/common/simd/**` (a NEON backend), `render-abi/src/bin/**` and the generator module in `native/common/wire` (the C header) |
| C18 | `render-core/src/casters/**` (local lights' lists) |

C14 changes `native/common/`, which the animation, tween and visibility modules' source hashes cover: the coordinator
rebuilds all four wasm folders at its merge. Its acceptance asks for `cargo test` on aarch64 (owner item O-3).

### Wave 4 (after wave 3, the seams' refresh and T10): eight tasks

Launch order: B3, C2, B14's harness rows (T8), then B8, B10, B12, A10, C3.

| Task | Owns |
|---|---|
| B3 | `babylon/meshes.ts`, `babylon/coreMeshRows.ts`, `DrawableWriter.ts`, and the files the parity list names that no other task of this wave owns |
| B8 | `render-core/src/skin/**`, `src/engine/render/core/Palettes.ts`, `plugins/animation/runtime/features/skinning/**` (the palette path) |
| B10 | `render-plan/src/query.rs`, `render-wasm/src/exports/queries.rs`, `src/engine/render/core/Queries.ts`, the editor's picking file it names first |
| B12 | `src/engine/render/core/Transforms.ts` |
| A10 | the plugin guard test (tests count; audio allowed until E6), `src/plugins/renderPlugins.test.ts`, stage (a)'s docs notes for the coordinator |
| C2 | `src/engine/render/core/gpu/**`, `createEngine.ts`, `sharedDevice.ts`, `render-wasm/src/seam.rs`, `render-device/src/lib.rs`, the injected task's file in `babylon/` it names first; revision 7 is declared (T10) |
| C3 | `render-core/src/gpu/**` (T3's refresh); a trait change it needs is its last step, after C2 merges |
| T8 | `tools/render-core-proof/**`, `tools/nightcity-bench/**`, the bench scripts |

### Wave 5 (after wave 4): eight tasks

| Task | Owns |
|---|---|
| B7 | `babylon/meshBatches.ts`, `meshes.ts`, `coreBatchFeed.ts`, `coreMeshRows.ts`, `coreFeeds.ts`, the quads' file. **It keeps the TypeScript builders** as the off arm (section 3) |
| B18 | the page-side module's build target (the coordinator applies the `build.mjs` change it specifies), `render-plan` |
| C4a | `render-core/src/pipeline/**`, `render-wgpu/**` |
| C8 | `src/engine/render/core/assets*` (T4's refresh) |
| C13 | the `Graphics.deviceState` member to record 0833's text (the coordinator applies it to `Graphics.ts`), once the record is accepted |
| C12 | `render-null/**`, the `diagnostics().draws` reader in `RenderSurface.ts` |
| C19 | revision 7's generator tests and `layouts.md` (the coordinator applies the docs file) |
| C25 | a finding in the log; it reads `render-wgpu` and edits nothing in this wave |

### Wave 6, the gate (the coordinator, a quiet machine; 3 + 2 raw days)

**After the owner's cuts (section 3):** B14 is two rows (Night City and the tech demo at High); B19 turns nothing on
and its table waits for the full run; SM3's exit is those two readings, B13's run, the browser suite and the report.
The paragraph below is the plan as first written.

First, with no agent running: the browser suite with the lists forced on and with them off, and B13's 2 GB run.
Then B14: the interleaved A/B over every sample and tier, both arms, toggled inside one page, on the built player in Edge.
Every wait has a time limit; a reading is copied out of `test-results/` before the browser suite runs. B19: the
default table from those readings. Then SM3's exit: the smoke spec's exported-player case, the report to the owner,
and O-1.

## 11. The pilot

Wave 1 measures, and the log records:

- **A1's human-day equivalent against 4 raw days, and B1's against 4.5** (its own 4 and the half day of declarations
  T1 moves into it, est.). Both are class R (1.3). If either comes in above
  1.6, section 5's chains and the remaining total are recomputed with the measured factor and the owner is told
  before wave 2 is half launched.
- **What the coordinator fixed at merge** in each (count and kind). More than two fixes of one kind becomes a line in
  the ground rules.
- **Tokens by model** for an Opus lead on an S task (A1) and an M task (B1), so the tree's later choices between Opus
  and Sonnet rest on a reading.
- **Whether seams T1 and T2 were enough:** wave 2 starts only when a dry read of each wave 2 brief finds no file two
  tasks need.

## 12. Risks and findings

- **G1, a gap in the source.** Five plugin files that import Babylon are in no stage (a) task (section 2). This plan
  gives `lightmaps/runtime/index.ts` to A5 and `water/editor/shorelineBake.ts` to A7 (half a day together, est.), and
  A10's guard allows the three audio files until E6. A10's acceptance in the source reads "no Babylon import in
  `src/plugins/**`"; the table should say "but audio, which is E6".
- **G2, record 0833** (`Graphics.deviceState`, ADR 0832 item 9) must be accepted before C13 in wave 5. **Accepted by
  the owner on 2026-12-25.** It drops the design's "event": the engine has no event system (ADR 0017).
- **G4, the plugin guard and tests.** The design's guard is "no `@babylonjs` or `render/babylon` import under
  `src/plugins/**`", which counts tests. Each of A4 to A8 moves its plugins' tests with them; A10 takes
  `src/plugins/renderPlugins.test.ts`; audio's tests wait for E6 with its sources.
- **G5, B7's deletion** is moved to d4 (section 3), against the source's wording.
- **G3, the proof's hand-over figures were High-tier readings.** B14 adds Ultra and the tech demo; a row measured for
  the first time has no expected figure to compare with, and the report says so.
- **G6, a gap in the source, found at wave 4's end (2026-12-25): no task makes the core's LOD selection, occlusion or
  light lists the product's path.** Stage (b) "adds light lists (clustered culling, many-lights feed) and LOD
  selection" (`architecture.md` §11, the (b) rows); B4, B5 and B9 built those stages to "equals the TypeScript's
  vectors" and nothing on the page feeds them or reads them: the host sets none of `LOD_SELECT`, `OCCLUSION`,
  `LIGHTS`; the design's `LightWriter` (`api-and-models.md` §9's (b) row) does not exist; the page has no handles
  for table 19; and seven exports revision 7 declared are stubs no task fills (`occlusion_geometry`,
  `occlusion_occluder`, `occlusion_block`, `lights_block`, `local_casters`, `batch_writes`, `batch_written`).
  Without them B14 would measure the proof's lists again, not (b)'s column. **This plan adds three tasks to wave 5,
  each behind the `extraction` switch** (no new switch: ADR 0829's set is the owner's): **B23** the core's LOD
  selection feeds the lists (3 days, est.), **B24** the light writer and the core's light lists feed Babylon's
  clustered buffers (4 days, est.), **B25** the occluders reach the core and its occlusion feeds the lists (4 days,
  est.). `batch_writes` and `batch_written` go to B7 (the upload of dirty ranges is its); `local_casters` to C17
  (SM4: the group that draws them). **11 days (est.) more in SM3.** Also for SM4's plan: nothing calls the palette
  arena B8 built (skinned drawables have no core rows until a core pass draws them: C7a's casters).
- **G8, found by C12 (2026-12-25): no TypeScript test can reach the null device.** The built module links only the
  GPU device and has no export that reads a draw log, so the design's "a first test group asserts on the draw log
  instead of NullEngine" is not met. It needs a `draw_log(out_ptr, cap) -> count` export (revision 8; records of pass
  label, pipeline label, first instance, instance count), a second build of the module over `render-null`
  (`render-wasm`, `build.mjs`: the coordinator's), and the `diagnostics().draws` reader in the host. First group to
  move: the cases of `coreCascades.test.ts` whose rig answers the group call as the core does. Estimated 2 days; for
  SM4's plan, before the first pass that draws through the core alone.
- **G9, the core's LOD state cannot be seeded** (found at wave 6, from B23's in-step rule). The core selects LOD only
  while it has run every frame the visibility service selected; a frame it missed (the switch off, a refused frame, a
  feed that threw) leaves it on the service's levels until the next host, because nothing writes the service's
  current levels and fades into the core. It made B14's in-page A/B time the following path, not the core's own
  selection. In the core frame of ADR 0834 the core is the only selector, so the gap matters only while the hybrid
  switches exist. **Not kept (ruling R70, `core-frame.md` §5.2): the core frame has one selector.**
- **G7, found by the browser check of C2 (2026-12-25): the core's lists run only in a World with an LOD group.**
  `VisibilityService` is made for a World that has an `engine.LODGroup` (`neededBy`); without it
  `viewVisibility.apply` returns before the features' `prepareViews`, so the mesh feature records no view and offers
  no batch feed, and the core plans a frame nothing draws from. A game with no LOD group (the 3D playground) draws on
  the TypeScript path with every switch on: no regression, and no gain. SM3's gate is not touched (B14's rows are
  Night City and the tech demo, which have LOD groups). **It must be closed before Babylon's lists retire** (stage
  (c)): per-view visibility in every World while `extraction` is on, with its cost for a World that needs no LOD
  measured first. **For SM4's plan; no task added to SM3.** In SM3: B7 corrects the host's warning for such a World
  (it says "its feed is not built (task P5)"), and the smoke spec gets a case that shows the lists ran (wave 6).
- **The I-class tasks are where the proof overran** (3.4 and 3.75 times). In SM1 to SM3 they are B7, B20 and, beside
  them, C1 and C2. Each gets a coordinator read of its diff before merge, and B7 and C2 are candidates for the
  strongest model as lead (the tree).
- **`meshes.ts` carries four tasks in four waves.** If A2 or B2 slips, everything behind it on the file slips; the
  chain of section 5 says by how much.
- **Two browsers of one executable stall each other's GPU process** on this machine (the proof log, 2026-12-25).
  Timed runs and captures use one browser at a time; the suite keeps its one retry. Whether the desktop editor beside
  an exported game does the same is the owner's to check (O-2).
- **Disk.** Each Rust worktree builds a `target/` of 1 to 2 GB. A worktree's build output is deleted when its task
  merges, and the worktree and its branches are removed.

**For the owner** (asked at the milestone that needs each, not before):

- **O-1** (SM3): turn the core's lists on by default on the rows where B14 measures them faster.
- **O-2** (any time): play a game in the desktop editor while an exported desktop game runs, and say whether either
  freezes.
- **O-3** (before SM2's exit): which aarch64 machine or CI job can run C14's tests. Without one, C14 is built and its
  equality check stays open.
- **O-4** (before wave 5): record 0833's acceptance. **Done 2026-12-25.**

## 13. The independent review, and what was done

A fresh Opus agent, read only, reviewed the first draft (`1d0e2ef46`) against the task table, ADR 0832 and the code. It
found nothing in dependency order (every task of waves 1 to 6 follows what its "Depends" column names), none missing or
duplicated among the ids, and no navigation file touched. Its findings, each checked against the code before it was
taken:

| # | Finding | Done |
|---|---|---|
| 1 | B7 deletes the TypeScript builders that B14's off arm and B19's off rows need | B7 keeps them; deletion at D29 (section 3, G5); the table's row noted |
| 2 | `coreMeshRows.ts` is the drawable writer and had one owner, in wave 5; `coreViewRows.ts` had none | B2, B3, B7 in turn (T5, section 7); `coreViewRows.ts` to B16 |
| 3 | C2 needs layout revision 7, which C19 declared a wave later; C2's exports and `frame.rs` call were in no seam | Seam T10; T3 and T4 refreshed before wave 4; C19 is the tests and `layouts.md` |
| 4 | Wave 2's missing contracts: the stage outputs B6a reads; B17's counters in `results.rs`; `GLUE_CALLS`; handles and results still inside `CoreHost`; wave 4's signatures asked for before B2 exists; no `skin` export group | T3 declares the output structs and the `skin` group; `results.rs` to B17 in wave 2; T4 moves the code out, adds the glue call, and is refreshed before wave 4 |
| 5 | A2's acceptance reaches beyond its four files; A3's needs plugin files of wave 3 | A2's list and two named hunks (sections 7 and 10); A3's acceptance closes at wave 3's merge |
| 6 | C1 changes who makes the device with no flip row; B2 and B15 could load the core when off | A flip row for device ownership; both stated as running only with a core host; a test at SM2's exit |
| 7 | "Picture unchanged" acceptances need a browser no agent runs; B13's 2 GB run had no runner | The smoke spec at every wave merge; the suite in both arms before wave 6's timed runs; the 2 GB run in wave 6 |
| 8 | Possible collisions: C8 and C13 on C2's loss path; the device trait; `render-wgpu` between C4a and C25 | C8 and C13 to wave 5; the trait is C2's in wave 4; C25 reads only |
| 9 | c1's chain put C20 after C17 against §11.5; the tree's counts were wrong; B1's pilot reading is biased by T1 | 56.25 cal. days (section 5); the tree recounted; B1 measured against 4.5 |
| 10 | B13 and B1 both on the layout tests; C14's emitter file unnamed; 18 canvas-typed files, not 17; two tests name `MycoMaterialPlugin`; plugin tests import Babylon; B21 absent from the table; B19's "gate passed on every row" against ADR 0832 item 3 | each corrected where it stands (sections 2, 3, 4, 7, 10; G4) |

**Not reviewed:** SM4 onward beyond ids and dependencies; `architecture.md` §11; the device trait's contents.
