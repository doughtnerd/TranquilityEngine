# The core frame, milestone CM1, wave 2: the briefs

Wave 2 of [the core frame's plan](2026-12-core-frame.md) (section 10). Each agent reads this page from the top, then
its own section. The sections "First", "Read before you write", "Rules", "Checks you run" and "Report" of
[the wave 1 page](2026-12-core-frame-wave1.md) bind this wave too, with the changes below.

## Changes to the wave 1 page's shared sections

- **Read** "What wave 1 left" here in place of "What wave 0 left".
- **Checks:** the Rust workspace is 594 pass, 1 ignored at wave 1's first batch (your launch message gives the figure
  at your base). **Check that every test target printed a result:** a target that aborts (an allocation refused, a
  stack overflow) prints `error: test failed` and no `test result` line, so a sum of the result lines looks clean.
  Grep the run for `^error` as well as summing.
- **`node_modules`:** `npm ci` in your worktree; never link or junction to another checkout's.
- **Who writes which shared file now:** nobody writes `render-abi/**` or `abi.generated.ts` in this wave (layout
  revision 8 is frozen; a column or constant you need goes in your report). Nobody writes `render-device/**`,
  `render-wgpu/**` or `render-null/**` (a need goes in your report). `frame/CoreSurface.ts`, `CoreRenderHost.ts` and
  `cannotDraw.ts` are the coordinator's from this wave on: a row that leaves the "cannot draw yet" table at your
  task's merge is a line in your report.

## What wave 1 left

- **The switch and the surface.** `Graphics.renderCore.frame` (read once when a World's renderer is made);
  `createRenderSurface` gives a `"runtime"` World the core's surface (`frame/CoreSurface.ts`); the render host every
  plugin draws through is `frame/CoreRenderHost.ts`; what the frame cannot draw yet warns once from
  `frame/cannotDraw.ts`'s table, naming the task.
- **The hooks** (`frame/hooks.ts`, the coordinator's): a task's TypeScript half is a new file under
  `src/engine/render/core/frame/` and one registration line in `frame/parts.ts` (since wave 2's first merges; it
  was the bottom of `hooks.ts`), which the coordinator uncomments at merge. `parts.ts` is imported where a World's
  surface is chosen (`render/createRenderSurface.ts`), so a test that loads the engine gets every registered part and
  must not register one again (a one-part slot throws, a row writer would run twice); a test of a `CoreSurface` made
  alone fills the slots itself. Slots: `registerRowWriter` (many; `sync(world)`, `prepare?(capacities, settings)`, `write?()`,
  `apply?(summary)`, `release?(component)`, `releaseWorld?()`), `registerPresenter` (`configured?(surface, w, h)`,
  `frame?(world)`, `released?(surface)`), `registerFrameStats` (`frame(out, summary, status)`), `registerWarmWait`,
  `registerDraws`. Each factory gets a `CoreFrameContext { host, renderHost, cannotDraw, settings, pixelGrid() }`.
  The frame's order: the writers' `sync`; `CoreHost.frame` (prepare, `frame_begin`, write, `plan`, apply); the
  presenter's `frame`; `executeFrame(presentSurface)`; the frame stats.
- **The null-device build.** `CoreHost.create(feeds, { device: "null", wholeFrame: true })` and the surface's
  `{ device: "null" }` run the real core over `render-null` in a unit test: no GPU, every draw logged. Use it; a
  TypeScript test of a row writer or a pass's host half goes through it.
- **Layout revision 8** (`layouts.md`; ABI `0x28a6d418`): view columns 24 to 29 (`prev_view_projection`, `viewport`,
  `prev_jitter`, `origin_shift`, `geometry_targets`, `present_surface`), `ViewRequest.presentSurface` and
  `geometryTargets`; material columns 8 to 21 (`MeshWriter.writeMaterialSurface(handle, MaterialSurface)`); records
  `QueryRay`, `RayHit`, `QueryRect`, `DownGrid`, `DrawLogEntry`; `FrameSettings.palette_bytes`;
  `Diagnostics.pipeline_fallback_draws` and `pipeline_skipped_draws`; frame flag bit 10 `CORE_FRAME`;
  `PASS_KIND_GEOMETRY` 7; `PASS_NAME_GEOMETRY`, `COLOUR`, `TONEMAP`, `PRESENT`.
- **The frame graph, v0** (`render-core/src/graph/`; its `mod.rs` documents the API with a worked example). A pass
  declares in `setup`: `graph.add_pass("name")` gives a builder with `.create(name, TextureDecl)`, `.colour(name,
  load, store)`, `.depth(name, load, store)`, `.sample(name)`, `.access(name, Access)`, `.id()`. In `execute`:
  `graph.targets(pass_id)` gives the colour and depth attachments, the reads, the size and the sample count. A read
  or a load of a name no earlier pass wrote makes the frame `BadArgument` and no pass runs; a surface-sized
  declaration needs `graph.set_surface_size(w, h)` first. The declaration API is frozen (seam T17): a pass's calls
  do not change when task D1 completes the graph.
- **A pass's shape** (`passes/{gbuffer,colour,tonemap,present}.rs`): a state with `Default`; `reserve(&mut S,
  &Capacities) -> Status`; `setup(&mut S, &mut GraphState, &FrameContext, &mut Pipelines)`, which declares the
  pass and asks for its pipeline keys (a key asked in `setup` is served the same frame); `execute<D: Device>(&mut S,
  &mut CoreFrame<'_, D>) -> Status`; `impl PipelineSource for S`. Keys: `pipeline/keys.rs` (`pass << 24 | local`).
  The dispatcher (`passes/mod.rs`, the coordinator's) attaches the mesh geometry to the device's epoch, then runs
  `graph::begin`, every `setup`, `graph::compile`, the pipelines' service, every `execute`. `execute_frame` answers
  `NotReady` for a frame `plan` did not run over.
- **The declared chain** (seam T17, in the four pass files as stubs): the names and formats in `graph/names.rs` and
  the table in `core-frame.md` §3. The geometry pass creates and clears its targets and the depth; the colour pass
  creates and clears the scene colour; the tone map reads it and writes the finish; present reads the finish. A task
  that owns one of those files replaces its stub and keeps its names.
- **The geometry template** (`native/render/shaders/geometry.wgsl`, `render_shader::geometry`): 136 variants
  (`GeometryVariant::new(bits)`, `.compose()`), entry points, bind groups (0 the view, 1 the material, 2 the
  instances), the records `ViewValues` (224 bytes), `MaterialValues` (64) and `write_instance` (144), `TARGETS`. It
  expects, beyond revision 8's columns: `reactive` a material (a column exists), the dielectric F0 factor (1 for the
  basic materials), per-instance geometry flags (no drawable column: the material's `geometry_flags` stands in).
  The view's `jitter` and `prev_jitter` are in NDC units.
- **The device layer:** `TextureFormat::R16Float` and `Rg16Float`; pass timings (`timestamps_take`, a few frames
  late; the null device's are deterministic: `PASS_NANOS` + `DRAW_NANOS` a draw, readable at the second poll after
  the frame); the null device makes a present surface from any target and refuses a pipeline whose targets do not
  match its pass.
- **Warm-up:** `warm_request` and `warm_progress`, and the wait behind `registerWarmWait`.
- **From the wave's review:** the material uniform carries the texture transform, one sampler a texture, the vertex
  colour and green-down normal variants and the F0 factor (a material column, `f0_factor`); the colour targets'
  locations are fixed (view depth 0, normal 1, velocity 2, reflectivity 3, albedo 4; blur velocity 5 when a later
  task makes it) and f1 always makes the first five; `finish` is **drawn** over the canvas by present, never copied;
  a page has one core, and a second core-frame surface waits for it; a frame the core refuses logs one error a
  status (`CoreSurface.ts`).
- **The hybrid path is unchanged** and must stay so.

---

## F3: the World's rows on the core frame's path (8 days)

- **Files:** `src/engine/render/core/frame/worldRows.ts`, `meshBytes.ts`, `viewRows.ts`, `lodRows.ts`,
  `visibilityAnswer.ts` (new), their tests.
- **Build, as F3's row in `core-frame.md` §5.4 says:** the row writers that give the core a World's mesh renderers,
  meshes (bytes, with the normals rule), views (every camera, in camera order, with revision 8's columns: the
  viewport, the previous view-projection and jitter are the core's own history, `present_surface`,
  `geometry_targets`) and LOD groups, without Babylon: from the engine's components and the render host's records
  only. **Gap G7 closes here:** a World with no LOD group is listed (today the core's lists exist only with one);
  measure it on the null device (rows written, ranges out) and say the numbers. The core's visibility answer is read
  on the core frame's path (`visibilityAnswer.ts`), for scripts that ask what is visible.
- **Leaves (Sonnet, briefed by you if you split):** mesh bytes with the normals rule; view and LOD group rows.
- **Not yours:** materials (`materialRows.ts`, another agent), lights (`lightRows.ts`), present, `hooks.ts`.
- **Acceptance:** through the surface on the null device, a World with mesh renderers, two cameras and no LOD group
  plans with the rows the test's oracle expects, a steady frame writes nothing new and allocates nothing in the
  writers, a destroyed renderer's row is released, and a World claimed again starts clean. The coordinator's smoke
  case: the playground (no LOD group) is listed.

## F4: light rows (3 days)

- **Files:** `src/engine/render/core/frame/lightRows.ts` (new), its tests.
- **Build:** the row writer for a World's lights (sun, point, spot; colour, intensity, range, cone, the shadow flags
  as columns only: shadows are CM2), from the engine's components, as the hybrid path's light feed writes them
  (read `src/engine/render/core/` for the existing light writer and reuse it; do not import Babylon's).
- **Acceptance:** on the null device, the core's light list for a view matches the test's oracle for a World with
  each light kind; a moved light rewrites one row; a removed light's row is released.

## C15's host half: material rows (part of C15's 6 days)

- **Files:** `src/engine/render/core/frame/materialRows.ts` (new), its tests.
- **Build:** the row writer for the basic materials (the engine's standard material component: base colour, metal,
  roughness, normal scale, emissive, alpha cutoff, two-sided, the four textures and their sampler choice) into
  revision 8's material columns through `MeshWriter.writeMaterialSurface`, with the texture handles from
  `render/core/assetsTextures.ts` (you are its first caller: read `assets.ts` and say what was missing). Read C15's
  section "What the template expects" in [the log](2026-12-core-frame-log.md) and the template's `MaterialValues`:
  the values a column lacks (the F0 factor) are the template's defaults and you say so. A material kind the core
  frame has no surface for warns once through `ctx.cannotDraw` and draws with the default surface.
- **Acceptance:** on the null device, a material's columns equal the test's oracle (with the Babylon file and line
  each rule was read from: sRGB to linear for colours, emissive times intensity, the texture transform); a changed
  property rewrites one row; an unloaded texture's handle is the fallback's and the row is rewritten when it loads.

## C7b's lists half: the lists under the core frame (C24's finding 3; about 1.5 days)

- **Files:** `native/render/crates/render-core/src/batch/**`, `cull/**`, their tests under `render-core/tests/`.
- **The defect:** batching and culling still decide by the hybrid frame's flags and list only pass kinds 0 and 1
  (`batch/mod.rs` near lines 193 and 1104, `batch/delta.rs` near 160, `views_listed` near `batch/mod.rs:384`,
  `culls` near `cull/mod.rs:187`), so on a core frame the geometry pass would get no ranges.
- **Build:** pass kind 7 (`PASS_KIND_GEOMETRY`) is a view pass in the batch walk and its delta path; under the frame
  flag `CORE_FRAME` the lists are built and the cull runs for every view whatever the hybrid switches say; with the
  flag clear nothing changes (every existing test passes unchanged). Keep SIMD paths as they are.
- **Acceptance:** tests that plan a core frame with views and drawables and read the geometry pass's ranges (through
  the published outputs, as the existing batch tests do), one that shows the hybrid frame's outputs are unchanged
  bit for bit, and the steady-frame allocation test extended to a core frame.

## D23: the core presents (4.9 days)

- **Files:** `src/engine/render/core/frame/present.ts` (new), `native/render/crates/render-core/src/passes/present.rs`,
  `native/render/crates/render-wasm/src/exports/present.rs`, their tests.
- **Build, as D23's row says:** the canvas context attached to the core (`present_surface_attach(canvas)`,
  `configure`, `release`), resize, every camera in camera order, each camera's finish drawn over the canvas in its
  viewport; the presenter's hook (`registerPresenter`) that attaches the surface's canvas, configures on a pixel
  grid change and gives the frame its present surface. `present::setup` calls `graph.set_surface_size(w, h)` from the
  configured surface. **From the review (C24's finding 6):** a present surface's handle keeps the device epoch, the
  device's `SurfaceId` and the canvas, and is made again when the device is replaced; a handle from an old epoch is
  never given to the device. The null build attaches with no canvas (`device.surface_create` takes `undefined`
  there).
- **Acceptance:** on the null device, the log shows one present pass a frame, one draw a camera in camera order with
  its viewport, the surface's view acquired and ended; a resize reconfigures once and the next frame's targets have
  the new size; a replaced device remakes the surface. The coordinator's smoke case: a cleared, tone-mapped canvas
  presents; a split-screen sample presents in camera order; a resize keeps the picture.

## D11a′: the tone map and the finish's encode (2 days)

- **Files:** `native/render/crates/render-core/src/passes/tonemap.rs`, `native/render/shaders/tonemap.wgsl` (new),
  their tests.
- **Build:** the tone map pass: reads the scene colour, writes the finish with the tone curve and the sRGB encode
  Babylon's frame applies with post otherwise off (read `src/engine/render/babylon/` for which curve and exposure
  rule: cite the file and lines; the shader's maths is tested against an oracle written from them, evaluated as C15's
  tests evaluate WGSL expressions with naga). One pipeline, asked for in `setup`.
- **Acceptance:** naga validates the shader; the oracle test covers black, mid grey, white, an over-range value and
  a saturated colour; on the null device one fullscreen draw a view, skipped and counted while its pipeline is
  pending.

## C9: `Graphics.frameStats` on the core frame (3 days)

- **Files:** `src/engine/render/core/frame/frameStats.ts` (new), `src/engine/render/core/FrameStatsWriter.ts`,
  `Results.ts`, their tests.
- **Build, as C9's row says:** the frame-stats hook fills `Graphics.frameStats` on a core frame with the keys
  Babylon's frame fills, for the same names: `passMs` (from the core's pass timings, `PassRecord.ts` has the four
  core-frame names), `gpuMs` (the sum of the timed passes, a few frames late; 0 where the device has no timestamp
  queries), `drawCalls`, `triangles`, `pipelinesMade`, `drawListsMs` (ADR 0830). Chrome quantizes timestamp
  queries to 100 µs unless its developer flag is on: say so where `gpuMs` is documented, and never treat a pass that
  reads 0 as untimed. A timed pass counts only when its encoder was submitted (a slot may otherwise read its last
  use's values). List every key Babylon's frame
  fills (read where `Graphics._frameStats` is written) and say which the core frame fills now and which wait on a
  later task. No allocation a frame.
- **Acceptance:** on the null device (its clock is deterministic), `passMs` holds the expected ms for a frame with a
  known number of draws, `gpuMs` their sum, and the record's object identity never changes. The coordinator's smoke
  case: `Graphics.frameStats` has Babylon's keys, `gpuMs` above zero.

## C10: Babylon's arm of the harness (4 days)

- **Files:** `tools/render-core-frame/babylon/**` (new).
- **Build, as the plan's review re-cut it (ruling R74):** the script and page that capture Babylon's frame's targets
  for a scene at a fixed camera and clock (the geometry targets, the scene colour, the tone-mapped finish), read back
  through WebGPU in the harness page, written as files the core's arm (task F6, wave 3) compares against; and the
  Babylon-against-Babylon control (two captures of one scene: the differences are the noise floor a comparison is
  judged against). Model it on `tools/render-core-proof/` (read `run.mjs`, `picture.mjs`). Pure parts (naming, the
  comparison's statistics, the report) have `node --test` tests.
- **Do not** start a browser, a server or a build: say the exact command the coordinator runs and what it should
  print.

## D1 (CM2's, an early start): the frame graph complete (15 days)

- **Files:** `native/render/crates/render-core/src/graph/**`, its tests. Nothing else: a pass's calls must not change.
- **Build, as D1's row and `architecture.md` §4 say:** the 36 pass kinds declared, the resource pool with aliasing,
  history textures, culling of a pass nothing reads (a pass that writes no graph resource is never culled).
- **Merges at a wave boundary only.** Leaves (Sonnet): the pass-kind declarations; the culling and aliasing tests.

## D2 (CM3's, an early start): the composer (17.5 days)

- **Files:** new files in `native/render/crates/render-shader/` only (`geometry.rs` and `shaders/geometry.wgsl` are
  C15's: read, do not edit; `shaders/colour.wgsl` is F5's).
- **Build, as D2's row and `api-and-models.md` §6 say:** slots with the half column and shading models, variants,
  keys, the pipeline cache. Leaves (Sonnet): the shading-model tables; the pipeline cache's tests.
