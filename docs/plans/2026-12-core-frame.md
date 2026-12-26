# Render core: the build plan for the core frame (ADR 0834)

Written 2026-12-25 by the coordinator, after milestone SM3's merge. It replaces milestones SM4 to SM9 of
[the stages plan](2026-12-render-core-stages.md), which ADR 0834 withdrew.

## 1. Purpose and authority

- **The task table is the design's:** [`core-frame.md`](../design/0827-render-core/core-frame.md) §5 owns task IDs, raw
  days, classes, dependencies and acceptance. This plan owns the order, who writes which file, the seams and the gates.
  A change to a task's days, class or acceptance is made in the design first, with its reason.
- **The decisions it builds:** [ADR 0834](../decisions/0834-the-render-cores-frame-is-built-whole-behind-one-switch-and-cut-over-once-with-no-further-hand-over-stages.md)
  (the core's frame built whole behind `Graphics.renderCore.frame`, one cut-over), what stands of ADR 0832 (its
  decisions 2, 3, 5, 8, 9), rulings R70 to R77 (`rulings.md`), and the owner's cuts of 2026-12-25 (section 3).
- **The ground rules for every brief** are [the stages ground rules](2026-12-render-core-stages-ground-rules.md),
  unchanged, plus section 9 here.
- **Every number derived here** (wave sizes, the chains, model shares) is an estimate. Days are raw human-days unless
  a line says calibrated.

## 2. State at planning (checked 2026-12-25)

- **Branch:** `claude/zen-neumann-0c5df7`, head `cb5a5eba4`. Local `master` is `7d0d73931` (SM3's exit); the two commits
  after it are documents (the design revision and its rulings). Nothing is pushed; no pull request is open or asked for.
- **Built (SM1 to SM3):** stage (a), plugins on the render interface; stage (b), the core's scene tables, lists, LOD,
  occlusion, light lists; the device owner (`src/engine/render/core/gpu/DeviceOwner.ts`); the pipeline manager
  (`render-core/src/pipeline/`), the GPU context's pools (`render-core/src/gpu/`), texture and mesh assets
  (`render/core/assets*.ts`), the null device's draw log (`render-null`), the page-side module (`render-page`): the
  last five have no caller in the product yet. The sun's cascades drawn by the core behind a hybrid switch
  (`render-core/src/passes/cascades.rs`, `native/render/shaders/caster.wgsl`).
- **Not built:** anything of the core frame. `createRenderSurface.ts` always returns `BabylonSurface`;
  `render/core/flags.ts` has three switches; `render-core/src/` has no `graph/`; `native/render/shaders/` holds only
  `caster.wgsl`.
- **Layout revision 7** is frozen; revision 8 is task C16.
- **The checks at this base** (the log, "Milestone SM3's exit"): `npm test` 2,006 files, 19,971 tests, none failing;
  `cargo test --workspace` 507 pass, 1 ignored; the browser suite 310 pass, 3 on their retry, 2 skipped; the slow
  project 52 pass, 5 fail (all five fail before the render core's first commit; the owner's items), 1 on its retry.
  **This is the baseline for milestone CM1** (the owner's cut 5: both projects baselined at a milestone's start).
- **Watch list** (tests that pass alone and fail under load): the log's last entry.

## 3. What shippable means

Every milestone merge to local `master` satisfies:

1. **With `Graphics.renderCore.frame` off, nothing changes:** no behaviour, no fetch of the core's module
   (`tests/e2e/render-core-device.spec.ts:114`), no time (the unit and browser suites as at the baseline). Babylon
   draws every default frame until the cut-over (CM7).
2. **The switch is a developer switch** (ADR 0829): experimental, off by default, not saved, not in a tier. No default
   changes before task F14, and F14 is gated on F13's table and on F7 (device loss) having passed.
3. **With the switch on,** a World draws what the milestone's step says, and warns once for each thing it cannot draw
   yet, naming the task. It never falls back to Babylon inside a frame.
4. **The checks:** `npm run typecheck`, `npm test`, `cargo test --workspace --locked` in `native/render`,
   `node native/render/build.mjs --check`, `npm run build`; at a milestone's end both browser projects; at a wave's
   end the core frame's smoke spec (seam T13) only.

**The owner's cuts (2026-12-25), binding here:** two timed rows a milestone (Night City and the tech demo at High),
from the milestone that builds the timing station (CM2; CM1's frame has no shadows and is not timed); the full table
only at F13; merge checks once a batch of merges; both browser projects baselined at a milestone's start. **Kept:**
picture and oracle tests, agents' unit tests, an independent review of each wave, the smoke spec at each wave's merge.

## 4. Milestones

| Milestone | Step | What a developer sees with the switch on | Raw days (est.) | Exit check |
|---|---|---|---:|---|
| **CM1** | f1 | the playground and Night City as lit, opaque, unshadowed, tone-mapped geometry; a warning for each thing missing | 77.4 | `core-frame.md` §3 f1's exit: geometry outputs equal Babylon's under §10.2 (i) on the playground and Night City's four views; the magenta-clear check; frame stats on Babylon's keys; the smoke spec's cases; both browser projects against the baseline |
| **CM2** | f2, and W1, W2, W4′, W5′, W8′, W9′, W10 | shadows from the sun and local lights; recovery from a lost device; the worker paced | 40 + 23 | each cascade layer and local face within one depth step; `GPUDevice.destroy()` recovers; the timing station's A/A run; **the first two timed rows** |
| **CM3** | f3 | every object kind in depth, shadows and the G-buffer, drawn lit by the basic pass; GPU instance culling | 123.5 | kind by kind against Babylon's targets; F12's profile |
| **CM4** | f4 | Night City and the tech demo lit as today, basic materials | 70.5 | each input's own target; the picture rule on samples whose every feature is drawn |
| **CM5** | f5 | every material; the transparent and transmissive queues, subsurface, SSGI; the 2D samples | 89 | about 56 material captures; tier change within 250 ms at 400 shaders |
| **CM6** | f6, and W3 | the whole frame, MSAA included; the "cannot draw yet" table empty | 56 + 3 | the picture rule on every sample's seeded views at every tier |
| **CM7** | f7, and W6′, W7′ | the cut-over: each row that passes takes the core frame by default; Babylon out of the game build | 18 + 6 | F13's table on every row; no `@babylonjs` module in an exported game on WebGPU; the worker's gate on the exported Night City |
| **CM8** | (e) | the editor on the core, its scene view's draw modes included | 77 | no `@babylonjs` import on the editor's WebGPU path |

Total 583.4 raw days, 163.9 calibrated person-weeks, with 182.7 as the upper figure (ruling R71), the audit's twelve
tasks and the review's one included (`core-frame.md` §5.5). **Waves are cut in detail for CM1 only;** each later milestone's waves are cut at its start,
from that milestone's baseline and the files as they then are, by the same audit (section 7).

## 5. The critical path

- **The pure dependency chain** (`core-frame.md` §7): F1 (2) → F2 (6) → F3 (8) → C7b (3.5) → F5 (5) → D13 (15) → D4
  (10) → D18″ (7.5) → F13 (8) → F14 (5) → F15 (5) → E5 (10): 85 raw days, about 138 calibrated. Inside CM1 it is
  F1 → F2 → F3 → C7b → F5, 24.5 raw days, so CM1 cannot be shorter than four waves.
- **The next two chains start in CM1 and are not on its exit:** the kernels (C6 → D1 → D8a → D8b′ → D8b″ → D8b‴, 45
  raw days) and the composer (C16 → D2 → D5a → D5b, 42.5). **D1 and D2 therefore start in CM1's wave 2,** as soon as C6
  and C16 merge, though they belong to CM2 and CM3; they merge when done and gate no CM1 exit.
- **E6** (Babylon's audio separated) stays in stage (e): removing the dependency waits on the owner's record about
  players without WebGPU. Until then a page of core-frame Worlds that plays sound still loads Babylon's audio.
- **The staffing queue** is the coordinator's: the wiring at each merge (section 9), the wave review's fixes, the
  smoke cases and the gates. F1 is taken as a seam in wave 0 so F2 starts in wave 1 rather than wave 2; the seams are
  the one place the path waits on a single writer.

## 6. Who does what

- **The coordinator (the strongest model):** the seams, every single-writer file, merges, reviews' fixes, the gates,
  the owner's reports. It writes product code only for seams.
- **Opus agents (the default):** every task lead. Each brief names the model.
- **Sonnet:** C26 (the isolation check), and leaves that fill a lead's skeleton to a quoted spec (the tree, section 10).
- **Haiku:** look-ups only.

## 7. Single-writer files (CM1)

| File | Writer |
|---|---|
| `docs/**`, `package.json`, lockfiles, `playwright.config.ts`, `native/render/Cargo.toml`, `Cargo.lock`, `native/render/build.mjs`, every committed wasm folder | the coordinator |
| `native/render/crates/render-abi/src/**`, `src/engine/render/core/abi.generated.ts`, the layout tests, `layouts.md` | wave 0: the Rust seam agent (the exports). Wave 1: C16 alone (revision 8, with everything f1's passes need: pass kind 7 and `load_mask`, the pass-name constants, the core-frame flag). Waves 2 to 4: the coordinator, on a task's report |
| `render-core/src/lib.rs`, `frame.rs`, `passes/mod.rs`; `render-wasm/src/lib.rs`, `device.rs`; `render-plan/src/lib.rs` | wave 0 (seam T14), then the coordinator: tasks own module files, never these |
| `native/render/crates/render-device/**`, `render-wgpu/src/backend.rs`, `render-null/**` | wave 1: F28. After it: the coordinator, on a task's report |
| `render-core/src/pipeline/**`; `render-wasm/src/exports/warm.rs` | wave 0: the key ranges and the one dispatching source (seam T16). Wave 1: C4b. After it: the coordinator |
| `src/engine/render/core/flags.ts`, `src/engine/render/Graphics.ts`, `src/engine/render/createRenderSurface.ts` | wave 0 (seam T12, task F1) |
| `src/engine/render/core/CoreHost.ts`, `CoreMemory.ts`, `feeds.ts` | wave 0 (T12: the canvas attach; T15: the module choice), then the coordinator; a task reports the member it needs |
| `src/engine/render/core/Results.ts` | wave 1: C16 (its new `Diagnostics` fields decoded). Wave 2: C9 |
| `src/engine/render/core/frame/hooks.ts` (the registries: row writers, present, frame stats, the warm-up wait, draws) | wave 0 (T12). A task delivers a function; **the coordinator adds its line at merge** |
| `src/engine/render/core/frame/CoreSurface.ts`, `CoreRenderHost.ts`, `cannotDraw.ts`; `src/engine/tests/coreFramePath.test.ts`; `src/engine/render/feature/host.ts` if the host's interface must grow | wave 0 (T12: stubs), then wave 1: F2. After it: the coordinator (a row in `cannotDraw.ts`'s table leaves at each task's merge) |
| `src/engine/render/core/frame/worldRows.ts`, `meshBytes.ts`, `viewRows.ts`, `lodRows.ts`, `visibilityAnswer.ts` | wave 2: F3 |
| `src/engine/render/core/frame/lightRows.ts` | wave 2: F4 |
| `src/engine/render/core/frame/present.ts`; `render-core/src/passes/present.rs`; `render-wasm/src/exports/present.rs` | wave 2: D23 |
| `src/engine/render/core/frame/frameStats.ts`; `FrameStatsWriter.ts` | wave 2: C9 |
| `src/engine/render/core/frame/warmWait.ts` | wave 1: C4b |
| `render-core/src/graph/**`; `render-wasm/src/exports/graph.rs` | wave 1: C6. From wave 2: D1, which **keeps v0's declaration API (frozen by T17) and merges only at a wave's boundary, after that wave's pass tasks** |
| `native/render/crates/render-shader/**`, `native/render/shaders/geometry.wgsl` | wave 1: C15. From wave 2: D2, **new files only; it does not edit `geometry.wgsl` or `colour.wgsl` until F5 has merged** |
| `render-plan/src/views.rs`, `render-core/src/scene/**`, the TypeScript writers' new columns (`DrawableWriter.ts`, `ViewRequests.ts`, `MeshWriter.ts`) | wave 1: C16 |
| `render-core/src/passes/tonemap.rs`, `native/render/shaders/tonemap.wgsl` | wave 2: D11a′ |
| `render-core/src/passes/gbuffer.rs` | wave 3: C7b |
| `native/render/shaders/colour.wgsl` (the lit fragment, its own file beside C15's template) | wave 3: F5's shader half |
| `render-core/src/passes/colour.rs` | wave 4: F5 |
| `render-wasm/src/exports/drawlog.rs`; `src/engine/render/core/DrawLog.ts`; the first tests on it | wave 3: F10 |
| `tools/render-core-frame/babylon/**` (Babylon's arm: its targets captured, Babylon against Babylon) | wave 2: C10 |
| `tools/render-core-frame/**` (the rest) | wave 3: F6. The coordinator runs it |
| `tools/render-core-frame/isolation/**` | wave 1: C26 |
| `src/engine/render/core/worker/**` | wave 3: W1 (CM2's, started early) |
| `src/engine/render/core/frame/materialRows.ts` | wave 2: C15's host half |
| `render-core/src/gpu/textures.rs`, `render-wasm/src/exports/textures.rs`, `src/engine/render/core/frame/materialTextures.ts` | wave 3: C15's texture half |
| `src/engine/render/core/frame/parts.ts` (the parts' registrations) | the coordinator |
| `render-core/src/batch/**`, `render-core/src/cull/**` | wave 2: C7b's lists half |
| `render-core/src/gpu/**`, `render-core/src/passes/geometry.rs` | the coordinator (wave 1: C24's fixes, `gpu/bind.rs`) |
| `tests/e2e/render-core-frame.spec.ts` (new, seam T13) | the coordinator |
| Everything under `src/engine/render/babylon/`, `src/engine/render/visibility/service.ts`, and the hybrid switches' code | nobody (ADR 0834 decision 6) |
| `native/nav/`, `src/engine/nav/`, `src/plugins/navigation/`, the navigation samples | nobody (frozen) |

## 8. Contracts and seams (CM1)

| Seam | What lands | When | What it lets run in parallel |
|---|---|---|---|
| **T11** | The exports f1 adds, declared with stub bodies in their own files (`exports/graph.rs`, `present.rs`, `warm.rs`, `drawlog.rs`), with the surface attach (a canvas for the core's own context) and the null build's attach; the generated TypeScript for them | wave 0 (Rust seam agent) | C6, C4b, D23 and F10 each fill one file; none edits `render-abi` |
| **T14** | `render-core/src/lib.rs`, `frame.rs` and `passes/mod.rs`: the modules `graph`, `passes::{gbuffer, colour, tonemap, present}`, each empty with its entry signature, their fields in `PassesState` and their calls in the frame's dispatcher | wave 0 (Rust seam agent) | pass tasks own whole files and never the wiring |
| **T15** | The second build of the module over `render-null`: `render-wasm`'s feature and `device.rs`, `build.mjs`, the committed and hashed null module, `CoreMemory.ts` choosing it for tests | wave 0 (Rust seam agent; `build.mjs`, the commit and `CoreMemory.ts` the coordinator's) | F10 writes the reader and the tests; `npm test` needs no Rust |
| **T16** | Pipeline key ranges a pass (a table in `pipeline/mod.rs`) and one dispatching `PipelineSource` that calls into each pass's own file | wave 0 (Rust seam agent) | D11a′, D23, C7b and F5 ask for pipelines without editing `pipeline/` |
| **T12** | Task F1: the switch, `renderCoreWanted()`, `createRenderSurface` choosing; `frame/CoreSurface.ts` and `CoreRenderHost.ts` with the final signatures (`RenderSurface`, `RenderHost`), drawing nothing and warning; `frame/hooks.ts`; the canvas attach in `CoreHost.ts` | wave 0 (TypeScript seam agent, after the Rust seams' build) | F2 in wave 1; F3, F4, D23, C9 and C4b's wait on their own files |
| **T13** | `tests/e2e/render-core-frame.spec.ts`: switch off, nothing fetched; switch on, the playground's World runs frames and warns, in the dev player and in an exported build (the switch set before the World exists, as `tests/e2e/fixtures.ts`'s init script does for the lists; the exported case is `@slow`) | wave 0 (the coordinator) | one browser check a wave; the cases it grows are in section 10 |
| **T17** | The graph's declaration API frozen as C6 merged it, and the names and formats of the resources f1's passes share (`depth`, `gbuffer.*`, `scene_colour`, `finish`): constants in `graph/names.rs`, a table in `core-frame.md` §3 | at C6's merge, before wave 2 (the coordinator) | D11a′, D23, C7b and F5's shader half without reading each other's code; D1 beside them |

## 9. Rules added to the ground rules for this plan

- **Nothing under `src/engine/render/babylon/` is edited or imported** by a core-frame task. The guard test
  (`src/engine/tests/coreFramePath.test.ts`, F2) is on every brief's list of named guards, with
  `renderSpaceGuard.test.ts`, `babylonImports.test.ts` and `pluginBackendImports.test.ts`.
- **A comparison with Babylon is a capture, not a call:** a task's test reads Babylon's picture or target from the
  harness's files (F6, C10) or from an oracle written in the test, never by running Babylon's code beside the core's in
  product code.
- **A pass not ready skips its draws and counts them;** nothing waits on Babylon.
- **Wiring is the coordinator's:** a task delivers a function or a module and reports the line that calls it
  (`hooks.ts`, `passes/mod.rs`, `frame.rs`, an export, a device method, an ABI constant).
- **What only a browser shows is the coordinator's smoke case,** named in the task's row below. An agent's own
  acceptance is its unit tests (the null device's draw log from wave 3, oracles before).
- **wasm SIMD on;** per-frame work in the core; no heap object or hash lookup per drawable per frame.

## 10. Waves of CM1, with the tree

Leads are Opus unless named. "Leaves" are Sonnet agents that fill a lead's committed skeleton to a quoted spec; a task
with none has its reason.

### Wave 0: the seams (about 4 raw days, est.)

1. **The Rust seam agent** (Opus, alone): T11, T14, T15's Rust side, T16. Then the coordinator: `build.mjs`, both
   modules rebuilt and committed.
2. **The TypeScript seam agent** (Opus, alone): T12 (task F1) and T15's `CoreMemory.ts` choice.
3. **The coordinator:** T13, run once.

### Wave 1, the pilot: F2, C6, C15, C16, C4b, F28, C24, C26 (6 + 5 + 6 + 5 + 4 + 3 + 2 + 1 raw days)

The briefs are [the wave 1 page](2026-12-core-frame-wave1.md). C6, C15, C16, F28, C24 and C26 touch no file of the
TypeScript seams and launch beside that agent; F2 and C4b launch after its merge. E6 is not started early after all:
removing Babylon's audio waits on the owner's record about players without WebGPU (`api-and-models.md`, E6's row).

| Task | Lead keeps | Leaves | Files | The coordinator's smoke case |
|---|---|---|---|---|
| F2 | the surface's lifecycle, the render host's routing, the "cannot draw yet" table, the guard test | one: the table's rows and warnings, from the lead's list | `frame/CoreSurface.ts`, `CoreRenderHost.ts`, `cannotDraw.ts`, the guard | every sample's World runs with the switch on and warns once a missing thing |
| C6 | all (one data structure) | none | `graph/**`, `exports/graph.rs` | – |
| C15 | the template and its variants | one: the per-output tests against written oracles | `render-shader/**`, `shaders/geometry.wgsl` | – |
| C16 | the layout and `layouts.md` §9 | one: the layout tests, one a column | `render-abi/**`, `render-plan/src/views.rs`, `scene/**`, the writers' columns, `Results.ts` | – |
| C4b | all | none: 4 days, one module | `pipeline/**`, `exports/warm.rs`, `frame/warmWait.ts` | the loading screen waits (wave 4, when a pass has pipelines) |
| F28 | all | none: one trait and its two backends | `render-device/**`, `render-wgpu/src/backend.rs`, `render-null/**` | GPU time non-zero (with C9, wave 2) |
| C24 | a read-only review; a report | none | none | – |
| C26 (Sonnet) | all | none | `tools/render-core-frame/isolation/**` | the coordinator runs its script |

### Wave 2 (after wave 1 and T17): F3, F4, D23, D11a′, C9, C10; early starts D1, D2 (8 + 3 + 4.9 + 2 + 3 + 4; 15 + 17.5)

| Task | Lead keeps | Leaves | Files | The coordinator's smoke case |
|---|---|---|---|---|
| F3 | the mesh renderer rows, the G7 measurement, the core's visibility answer read on the core frame's path | two: mesh bytes with the normals rule; view and LOD group rows | `frame/worldRows.ts`, `meshBytes.ts`, `viewRows.ts`, `lodRows.ts`, `visibilityAnswer.ts` | the playground (no LOD group) is listed |
| F4 | all | none: 3 days | `frame/lightRows.ts` | – |
| C7b, the lists half (C24's finding 3) | pass kind 7 as a view pass in the batch walk and its delta; the lists and the cull under the core-frame flag | none | `render-core/src/batch/**`, `cull/**` | – |
| C15, the host half | material rows for the basic materials, from C16's columns and C15's report; the first caller of `assetsTextures.ts` | none | `frame/materialRows.ts` | – |
| D23 | all | none: one path from canvas to present | `frame/present.ts`, `passes/present.rs`, `exports/present.rs` | a cleared, tone-mapped canvas presents; a split-screen sample presents in camera order; a resize keeps the picture |
| D11a′ | all | none: 2 days | `passes/tonemap.rs`, `shaders/tonemap.wgsl` | with D23's |
| C9 | all | none: 3 days | `frame/frameStats.ts`, `FrameStatsWriter.ts`, `Results.ts` | `Graphics.frameStats` has Babylon's keys, `gpuMs` above zero |
| C10 | Babylon's arm of the harness | none | `tools/render-core-frame/babylon/**` | the coordinator runs it: Babylon's targets captured, Babylon against Babylon measured |
| D1 (CM2's, early) | the pass kinds and the resource pool | two: the pass-kind declarations from `architecture.md` §4; the culling and aliasing tests | `graph/**` | – |
| D2 (CM3's, early) | slots, variants, keys | two: the shading-model tables; the pipeline cache's tests | new files in `render-shader/` | – |

### Wave 3 (after wave 2): C7b, F6, F10, F5's shader half, C15's texture half, layout revision 9; early start W1 (3.5 + 8 + 2 + 2 of F5's 5 + 5 + 2, the last two estimates; 5)

| Task | Lead keeps | Leaves | Files | The coordinator's smoke case |
|---|---|---|---|---|
| C7b | all: the first caller of `Pipelines` and `GpuContext` | none | `passes/gbuffer.rs` | its targets against C10's captures, judged at wave 4 through F6 |
| F6 | the station, seeding, hiding what the core cannot draw yet in Babylon's arm, the compare and its report | two: own-target readback by label; the whole-frame capture set | `tools/render-core-frame/**` | the coordinator runs it |
| F10 | all (it cites ADR 0128 and 0540) | none: 2 days | `exports/drawlog.rs`, `DrawLog.ts`, tests on C7b's pass | – |
| F5, shader half | the lit fragment | none | `shaders/colour.wgsl` | – |
| W1 (CM2's, early) | all: a thread boundary | none | `src/engine/render/core/worker/**` | the dev player's page presents from the worker; the exported case waits for W8′ (CM2) |
| C15's texture half (a gap found at wave 2's end: C15's row names material textures, no task built the core's texture table; about 5 days, an estimate) | the core's texture table (`texture_alloc`, `texture_write` filled; formats by use: sRGB colour, linear data; mips made on the GPU; released and made again on a new device) and the engine's `MaterialTextureSource` (image and model textures decoded and sent, the handle a material column holds, a row rewritten when its texture loads) | one: the mip chain's pass and its oracle | new files: `render-core/src/gpu/textures.rs`, `render-wasm/src/exports/textures.rs`, `src/engine/render/core/frame/materialTextures.ts`, their tests | the playground's textured materials in the albedo target, at wave 4 through F6 |
| Layout revision 9 (the items waves 1 and 2 collected; about 2 days, an estimate) | view columns `tone_curve` and `exposure` (a camera's, as Babylon's finish reads them); a mesh vertex layout with colours; the texture rotation's column; `shadersMade`; the LOD stage's level a group, readable by the host | none | `render-abi/**` and its generated files, `layouts.md`, the writers' new columns; then `passes/tonemap.rs` reads the two view columns | the playground's tone map matches Babylon's (no curve without a post component) |

### Wave 4 (after wave 3): F5, then CM1's exit (3 of F5's 5; the exit about 2, est.)

F5's pass (`passes/colour.rs`); the smoke spec's lit case; f1's exit through F6 (the geometry outputs on the
playground and on Night City with what the core cannot draw yet hidden in both, the magenta-clear check, the whole
picture recorded); both browser projects against the baseline; the log's entry; the merge to local `master`.

## 11. The pilot (wave 1)

Measured, and what changes if it falls short:

- **Human-days against raw days for the tasks ruling R71 moved from class I to R** (C16 here; C7b in wave 3). If they
  run past 1.6 times raw, the plan is held to 182.7 calibrated person-weeks, and the owner is told.
- **F2's size.** It is the widest new task (a render host for every plugin). If it runs past 9 days or its review finds
  a plugin it cannot route, F2 is split by plugin group before wave 2 and the chain's figure is re-derived.
- **First-pass review findings a task,** and **merge conflicts on the seam files** (expected: none on `render-abi`,
  `lib.rs`, `frame.rs`). A conflict there means a seam was cut wrong; it is re-cut before wave 2.
- **Leaves' first-pass success** (a leaf's files merged without the lead rewriting them): below two in three, later
  waves drop leaves for tasks under 8 days.

## 12. Risks, gaps and findings

- **G7** (the core lists only in a World with an LOD group) is closed by F3. **G8** (no TypeScript test reaches the
  null device) by F10 and T15. **G9** is not kept (ruling R70).
- **The timed comparison** needs a second World in one page (F9, CM2). If the public API cannot make one, it falls
  back to interleaved page loads and each report says so (ruling R73).
- **Effects with no task.** The design's author could not find tasks for subsurface, the scene colour copy and
  half-resolution transparency. An audit of the code against the table found twelve (the blended queues, the scene colour
  copy, subsurface, SSGI, half-resolution transparency, MSAA, chromatic aberration, additive decals, depth write-back,
  GPU instance culling, the scene view's draw modes, render textures) and scope seven tasks did not name: `core-frame.md`
  §5.5, 59 raw days. None is in CM1. The work was missing from ADR 0832's table too.
- **The core's list-building cost** (+0.88 and +1.33 ms at stage (b)'s gate, with the TypeScript passes still
  running) is F12's, in CM3; CM2's two timed rows will show it first.
- **For the owner, not blocking CM1 to CM6:** how a row's default is expressed at the cut-over (F14); the floor for a
  player without WebGPU (F15; ADR 0827 item 9).

## 13. The independent review, and what was done

A fresh agent that did not write the plan reviewed it against the design, ADR 0834, the ground rules and the code
(2026-12-25). Its twelve findings, each checked against the code and taken:

| Finding | What was done |
|---|---|
| The device layer had no writer: no timestamps in the wgpu backend, two target formats missing, the null device unowned; "native WARP captures" needs a native backend that does not exist | task **F28** added (wave 1, the one writer of the three crates); **C10** re-cut as Babylon's arm of the harness (`core-frame.md` §5.5) |
| `passes/mod.rs` and the pipeline source were wiring nobody owned | T14 covers `passes/mod.rs`; seam T16 (key ranges, one dispatching source) |
| Nobody wrote the core's surface after F2, and present, stats, the warm-up wait and draws all need a hook there; the host passes no canvas | `frame/hooks.ts` and the canvas attach in T12; the coordinator wires at merge |
| No ABI writer after wave 1; `Results.ts` unassigned | C16's revision 8 carries all of f1's needs; `Results.ts` to C16 then C9; the coordinator after |
| F10 ran beside C16, with no pass to assert on, and the null build's loading was unowned | F10 moved to wave 3, on C7b's pass; T15 covers the feature, `device.rs`, the attach, the committed module, `CoreMemory.ts` |
| The worker's exported case needs W8′ (CM2) | W1 is an early start of CM2; CM1's exit has no worker case |
| F5's shader half collided with D2 in `render-shader` | F5 owns `shaders/colour.wgsl`; D2 writes new files only until F5 merges |
| D1 rewrites C6's graph under the passes | v0's declaration API frozen (T17); D1 merges at a wave's boundary |
| The exit could not be run: nothing captures Babylon's G-buffer, Night City holds kinds f1 does not draw, C7b could not check itself in its wave | C10 captures Babylon's targets (wave 2); F6 hides what the core cannot draw yet in both arms; C7b is judged at wave 4 |
| F3's wording reached into frozen code | F3 adds readers on the core frame's path only |
| Acceptance only a browser shows, for agents that may not start one | each such task names the coordinator's smoke case (section 10) |
| F10 could read as a test-only member | its brief cites ADR 0128 and 0540 |

**Not determined by the review, carried into the briefs:** whether F2 must grow `feature/host.ts` (it may; it is F2's
file in wave 1); whether E6 needs Babylon's scene from the renderer (E6 reports); which G-buffer targets Babylon makes
for the playground at the exit's tier (C10 finds out and chooses the tier).
