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
| **CM1** | f1, and W1 | the playground and Night City as lit, opaque, unshadowed, tone-mapped geometry; a warning for each thing missing; the same from a worker in an exported playground | 74.4 + 5 | `core-frame.md` §3 f1's exit: geometry outputs equal Babylon's under §10.2 (i) on the playground and Night City's four views; the magenta-clear check; frame stats on Babylon's keys; the smoke spec's cases; both browser projects against the baseline |
| **CM2** | f2, and W2, W4′, W5′, W8′, W9′, W10 | shadows from the sun and local lights; recovery from a lost device; the worker paced | 40 + 18 | each cascade layer and local face within one depth step; `GPUDevice.destroy()` recovers; the timing station's A/A run; **the first two timed rows** |
| **CM3** | f3 | every object kind in depth, shadows and the G-buffer, drawn lit by the basic pass; GPU instance culling | 123.5 | kind by kind against Babylon's targets; F12's profile |
| **CM4** | f4 | Night City and the tech demo lit as today, basic materials | 70.5 | each input's own target; the picture rule on samples whose every feature is drawn |
| **CM5** | f5 | every material; the transparent and transmissive queues, subsurface, SSGI; the 2D samples | 89 | about 56 material captures; tier change within 250 ms at 400 shaders |
| **CM6** | f6, and W3 | the whole frame, MSAA included; the "cannot draw yet" table empty | 56 + 3 | the picture rule on every sample's seeded views at every tier |
| **CM7** | f7, and W6′, W7′ | the cut-over: each row that passes takes the core frame by default; Babylon out of the game build | 18 + 6 | F13's table on every row; no `@babylonjs` module in an exported game on WebGPU; the worker's gate on the exported Night City |
| **CM8** | (e) | the editor on the core, its scene view's draw modes included | 77 | no `@babylonjs` import on the editor's WebGPU path |

Total 580.4 raw days, 163.1 calibrated person-weeks, with 181.8 as the upper figure (ruling R71), the audit's twelve
tasks included (`core-frame.md` §5.5). **Waves are cut in detail for CM1 only;** each later milestone's waves are cut at its start,
from that milestone's baseline and the files as they then are, by the same audit (section 7).

## 5. The critical path

- **The pure dependency chain** (`core-frame.md` §7): F1 (2) → F2 (6) → F3 (8) → C7b (3.5) → F5 (5) → D13 (15) → D4
  (10) → D18″ (7.5) → F13 (8) → F14 (5) → F15 (5) → E5 (10): 85 raw days, about 138 calibrated. Inside CM1 it is
  F1 → F2 → F3 → C7b → F5, 24.5 raw days, so CM1 cannot be shorter than four waves.
- **The next two chains start in CM1 and are not on its exit:** the kernels (C6 → D1 → D8a → D8b′ → D8b″ → D8b‴, 45
  raw days) and the composer (C16 → D2 → D5a → D5b, 42.5). **D1 and D2 therefore start in CM1's wave 2,** as soon as C6
  and C16 merge, though they belong to CM2 and CM3; they merge when done and gate no CM1 exit.
- **E6** (Babylon's audio separated, 5 days, no dependency) starts in CM1's wave 1: it settles whether a page of
  core-frame Worlds still loads Babylon.
- **The staffing queue** is the coordinator's: the seams before each wave (section 8), the merges, the wave review's
  fixes and the gates. F1 is taken as a seam (the coordinator's, before wave 1) so F2 starts in wave 1 rather than
  wave 2; that is the one task on the path only because of who does it.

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
| `native/render/crates/render-abi/src/**`, `src/engine/render/core/abi.generated.ts`, the layout tests, `layouts.md` | seam T11 (the coordinator: the new exports), then wave 1: C16 alone |
| `render-core/src/lib.rs`, `frame.rs`; `render-wasm/src/lib.rs`; `render-plan/src/lib.rs` | the coordinator (seam T14): tasks own module files, never these |
| `src/engine/render/core/flags.ts`, `src/engine/render/Graphics.ts`, `src/engine/render/createRenderSurface.ts` | the coordinator (seam T12, task F1) |
| `src/engine/render/core/CoreHost.ts`, `CoreMemory.ts`, `feeds.ts` | the coordinator; a task reports the member it needs |
| `src/engine/render/core/frame/CoreSurface.ts`, `CoreRenderHost.ts`, `cannotDraw.ts`; `src/engine/tests/coreFramePath.test.ts` | seam T12 (stubs), then wave 1: F2. Later tasks add a row to `cannotDraw.ts`'s table through the coordinator at merge |
| `src/engine/render/core/frame/worldRows.ts`, `meshBytes.ts`, `viewRows.ts`, `lodRows.ts` | wave 2: F3 |
| `src/engine/render/core/frame/lightRows.ts` | wave 2: F4 |
| `src/engine/render/core/frame/present.ts`; `render-core/src/passes/present.rs`; `render-wasm/src/exports/present.rs` | wave 2: D23 |
| `src/engine/render/core/frame/frameStats.ts`; `FrameStatsWriter.ts` | wave 2: C9 |
| `render-core/src/graph/**`; `render-wasm/src/exports/graph.rs` | wave 1: C6. From wave 2: D1 (it keeps v0's signatures; a pass task reports a change it needs) |
| `native/render/crates/render-shader/**`, `native/render/shaders/geometry.wgsl` | wave 1: C15. From wave 2: D2 (the composer; new files beside C15's) |
| `render-core/src/pipeline/**`; `render-wasm/src/exports/warm.rs` | wave 1: C4b |
| `render-plan/src/views.rs`, `render-core/src/scene/**`, the TypeScript writers' new columns (`DrawableWriter.ts`, `ViewRequests.ts`, `MeshWriter.ts`) | wave 1: C16 |
| `render-core/src/passes/tonemap.rs`, `native/render/shaders/tonemap.wgsl` | wave 2: D11a′ |
| `render-core/src/passes/gbuffer.rs` | wave 3: C7b |
| `render-core/src/passes/colour.rs`, `native/render/shaders/colour.wgsl` | wave 3: F5's shader half (against C15's template); wave 4: F5 |
| `render-wasm`'s second build over `render-null` (its `Cargo.toml` feature, `build.mjs`) | the coordinator (seam T15) |
| `render-wasm/src/exports/drawlog.rs`; `src/engine/render/core/DrawLog.ts`; the first tests on it | wave 1: F10 |
| `native/render/crates/render-wgpu/src/capture.rs`, `tools/render-core-frame/native/**` | wave 2: C10 |
| `tools/render-core-frame/**` (but `native/`) | wave 3: F6. The coordinator runs it |
| `src/engine/render/core/worker/**` | wave 3: W1 |
| `src/plugins/audio/**` | wave 1: E6 |
| `tests/e2e/render-core-frame.spec.ts` (new, seam T13) | the coordinator |
| Everything under `src/engine/render/babylon/`, and the hybrid switches' code | nobody (ADR 0834 decision 6) |
| `native/nav/`, `src/engine/nav/`, `src/plugins/navigation/`, the navigation samples | nobody (frozen) |

## 8. Contracts and seams (CM1)

| Seam | What lands | When | What it lets run in parallel |
|---|---|---|---|
| **T11** | The exports f1 adds, declared with stub bodies in their own files (`exports/graph.rs`, `present.rs`, `warm.rs`, `drawlog.rs`), the generated TypeScript for them, `ABI_VERSION` not yet changed (C16 changes it with revision 8) | before wave 1 | C6, C4b, F10 and, in wave 2, D23 each fill one file; none edits `render-abi` |
| **T12** | Task F1: the switch, `renderCoreWanted()`, `createRenderSurface` choosing; `frame/CoreSurface.ts` and `CoreRenderHost.ts` as classes with the final signatures (`RenderSurface`, `RenderHost`) that draw nothing and warn; `frame/rows.ts`, the registry F3 and F4 each add one writer to | before wave 1 | F2 in wave 1; F3, F4, D23 and C9 on their own files in wave 2 |
| **T13** | `tests/e2e/render-core-frame.spec.ts`, first cases: switch off, nothing fetched; switch on, the playground's World runs frames and warns, in the dev player and in an exported build | before wave 1 | each wave's merge has one browser check; it grows a case a wave (a picture from wave 2, geometry from wave 3, the lit frame from wave 4, the worker from wave 3) |
| **T14** | Module declarations in `render-core/src/lib.rs` and `frame.rs` for `graph`, `passes::{gbuffer, colour, tonemap, present}`, each an empty module with its entry signature | before wave 1, refreshed before each wave | pass tasks own whole files |
| **T15** | The second build of the module over `render-null` in `build.mjs` and `render-wasm`'s feature | before wave 1 | F10 writes the reader and the tests |
| **T16** | The names and formats of the graph's resources the f1 passes share (`depth`, `gbuffer.*`, `scene_colour`, `finish`), as a table in `core-frame.md` §3 and constants in `graph/names.rs` | with C6's merge, before wave 2 | D11a′, D23, C7b and F5's shader half without reading each other's code |

## 9. Rules added to the ground rules for this plan

- **Nothing under `src/engine/render/babylon/` is edited or imported** by a core-frame task. The guard test
  (`src/engine/tests/coreFramePath.test.ts`, F2) is on every brief's list of named guards, with
  `renderSpaceGuard.test.ts`, `babylonImports.test.ts` and `pluginBackendImports.test.ts`.
- **A comparison with Babylon is a capture, not a call:** a task's test reads Babylon's picture or target from the
  harness's files (F6, C10) or from an oracle written in the test, never by running Babylon's code beside the core's in
  product code.
- **A pass not ready skips its draws and counts them;** nothing waits on Babylon.
- **Every new export is declared by the coordinator** (T11's pattern); a task that needs one reports its signature.
- **wasm SIMD on;** per-frame work in the core; no heap object or hash lookup per drawable per frame.

## 10. Waves of CM1, with the tree

Leads are Opus unless named. "Leaves" are Sonnet agents that fill a lead's committed skeleton to a quoted spec; a task
with none has its reason.

### Before wave 1: the seams (the coordinator; about 3 raw days, est.)

T11, T12 (task F1, 2 days), T13, T14, T15.

### Wave 1, the pilot: F2, C6, C15, C16, C4b, F10, C24, C26, E6 (6 + 5 + 6 + 5 + 4 + 2 + 2 + 1 + 5 raw days)

| Task | Lead keeps | Leaves | Files |
|---|---|---|---|
| F2 | the surface's lifecycle, the render host's routing, the "cannot draw yet" table, the guard test | one: the built-in drawers' table rows and their warnings, from the lead's list | `frame/CoreSurface.ts`, `CoreRenderHost.ts`, `cannotDraw.ts`, the guard |
| C6 | all of it (one design, small) | none: 5 days of one data structure | `graph/**`, `exports/graph.rs` |
| C15 | the template and its variants | one: the per-output tests against written oracles | `render-shader/**`, `shaders/geometry.wgsl` |
| C16 | the layout and `layouts.md` §9 | one: the layout tests, one a column, as `revision7_additions.rs` | `render-abi/**`, `render-plan/src/views.rs`, `scene/**`, the writers' columns |
| C4b | all | none: 4 days, one module | `pipeline/**`, `exports/warm.rs` |
| F10 | all | none: 2 days | `exports/drawlog.rs`, `DrawLog.ts`, tests |
| C24 | a read-only review; findings as a report | none | none |
| C26 (Sonnet) | all | none | a script under `tools/render-core-frame/isolation/` (it lands before F6 takes the folder) |
| E6 | all | none: one plugin | `src/plugins/audio/**` |

Hotspots found and resolved: C6 and C16 both wanted `exports.rs` (T11 declares first; C16 is the wave's only writer of
`render-abi`); F2 and F1 both wanted `createRenderSurface.ts` (F1 is seam T12); F10 needed `build.mjs` (T15).

### Wave 2 (after wave 1, T16): F3, F4, D23, D11a′, C9, C10, and early starts D1, D2 (8 + 3 + 4.9 + 2 + 3 + 4; 15 + 17.5)

| Task | Lead keeps | Leaves | Files |
|---|---|---|---|
| F3 | the mesh renderer rows and the G7 measurement | two: mesh bytes with the normals rule (from `modelVertices.ts`); view and LOD group rows | `frame/worldRows.ts`, `meshBytes.ts`, `viewRows.ts`, `lodRows.ts` |
| F4 | all | none: 3 days | `frame/lightRows.ts` |
| D23 | all | none: one path from canvas to present | `frame/present.ts`, `passes/present.rs`, `exports/present.rs` |
| D11a′ | all | none: 2 days | `passes/tonemap.rs`, `shaders/tonemap.wgsl` |
| C9 | all | none: 3 days | `frame/frameStats.ts`, `FrameStatsWriter.ts` |
| C10 | all | none | `render-wgpu/src/capture.rs`, `tools/render-core-frame/native/**` |
| D1 (CM2's, early) | the pass kinds and the resource pool | two: the pass-kind declarations from `architecture.md` §4's table; the culling and aliasing tests | `graph/**` |
| D2 (CM3's, early) | slots, variants, keys | two: the shading-model tables; the pipeline cache's tests | new files in `render-shader/` |

Hotspots: D1 writes C6's folder (C6 merged; D1 keeps v0's signatures, and T16's names are frozen); D2 writes beside
C15's files (C15 merged). F3 and F4 each add one line to `frame/rows.ts` (T12's registry: the coordinator adds both
lines at merge).

### Wave 3 (after wave 2): C7b, F6, W1, F5's shader half (3.5 + 8 + 5 + 2 of F5's 5)

| Task | Lead keeps | Leaves | Files |
|---|---|---|---|
| C7b | all | none: it is the first caller of `Pipelines` and `GpuContext`, one reader | `passes/gbuffer.rs` |
| F6 | the station, seeding, the compare and its report | two: own-target readback by label; the whole-frame capture set | `tools/render-core-frame/**` |
| W1 | all | none: a thread boundary (class I) | `src/engine/render/core/worker/**` |
| F5, shader half | the lit fragment against C15's template | none | `shaders/colour.wgsl` |

### Wave 4 (after wave 3): F5, then CM1's exit (3 of F5's 5; the exit about 2, est.)

F5's pass (`passes/colour.rs`), the smoke spec's lit case, f1's exit captures through F6, both browser projects, the
milestone's entry in the log, the merge to local `master`.

## 11. The pilot (wave 1)

Measured, and what changes if it falls short:

- **Human-days against raw days for the tasks ruling R71 moved from class I to R** (C16 here; C7b in wave 3). If they
  run past 1.6 times raw, the plan is held to 181.8 calibrated person-weeks, and the owner is told.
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

*(Filled after the review.)*
