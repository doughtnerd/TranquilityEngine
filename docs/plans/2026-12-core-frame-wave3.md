# The core frame, milestone CM1, wave 3: the briefs

Wave 3 of [the core frame's plan](2026-12-core-frame.md) (section 10). Each agent reads this page from the top, then
its own section. The sections "First", "Read before you write", "Rules", "Checks you run" and "Report" of
[the wave 1 page](2026-12-core-frame-wave1.md) bind this wave too, with the changes of
[the wave 2 page](2026-12-core-frame-wave2.md)'s first section and the ones below.

## Changes to the shared sections

- **Read** "What wave 2 left" here after the wave 2 page's "What wave 1 left".
- **Shell:** run from your worktree's root with relative paths; one command a call where you can; write files with
  the edit tools, not heredocs; never write under another checkout's path.
- **Checks:** your launch message gives the Rust workspace's and the unit tests' counts at your base. Sum the
  `^test result` lines and grep `^error|FAILED|panicked`: a target that aborts prints no result line.
  `cargo fmt -p <crate>` reformats files that are not yours: format your files only (`rustfmt <file>`).
- **Prove each test fails without its behaviour:** revert the source (not the test), run, restore, and say what
  failed in your report.
- **Who writes which shared file:**
  - `render-abi/**`, `abi.generated.ts`, `include/render.h`, `layouts.md`: **layout revision 9 only**. Anybody else
    who needs a column, a record or a constant puts it in their report.
  - `render-wasm/src/lib.rs`: nobody. An export goes in a file of your own under `render-wasm/src/exports/`; the one
    `mod` line that registers it is granted to you, by name, in your section.
  - `passes/mod.rs` (the dispatcher), `frame/parts.ts`, `frame/CoreSurface.ts`, `CoreRenderHost.ts`,
    `cannotDraw.ts`, `native/render/build.mjs`, the committed modules under `src/engine/render/core/wasm/`: the
    coordinator. A line you need there goes in your report, exact.
  - `render-core/src/graph/**`: D1 (running since wave 2; it merges at this wave's boundary). Keep to the
    declaration API as it stands.
  - `render-device/**`, `render-wgpu/**`, `render-null/**`: C15's texture half may add what a texture needs (its
    section says what); nobody else.
- **Disk:** delete your worktree's `native/render/target` before your report.
- **Report:** add an estimate of the human-days the work was.

## What wave 2 left

- **The frame presents.** With `Graphics.renderCore.frame` on, a played World's canvas shows the cleared scene
  colour, tone-mapped and presented by the core (smoke spec `tests/e2e/render-core-frame.spec.ts`, the
  coordinator's). Passes in the dispatcher's order: geometry (empty), colour (a clear), tone map, present.
- **The World's rows** (`frame/worldRows.ts`, `viewRows.ts`, `lodRows.ts`, `meshBytes.ts`): every mesh renderer is a
  drawable with shared mesh, submesh and batch rows and a run of material rows; every canvas camera is a view
  request with `geometryTargets` 0x37 and one pass row of kind 7 (`PASS_KIND_GEOMETRY`). The material rows' surface
  columns are written by `frame/materialRows.ts` (through `materialRunsOf(host)`), which also resolves the surface's
  kind, flags and cutoff from the material asset (wave 2's review fix). Lights are rows of table 14
  (`frame/lightRows.ts`): the sun is row 0's choice by the rule in that file.
- **The lists.** Under frame flag `CORE_FRAME`, a kind-7 pass row is listed by the view rule: the pass's row in
  `frame.frame.batch.spans()[pass_row]` gives its `PassRange` rows (table 10) and their instance streams (table 13),
  as the shadow cascades pass (`passes/cascades.rs`) already reads them for its own rows. The lists follow the
  view's layers and the `hidden` inputs; **they do not follow the cull's answer yet** (C7b, below).
- **Where a view draws (ruling, wave 2's review):** the frame's targets are surface-sized and shared by the
  canvas's views. Each view draws at its `View.rect` in canvas pixels with a viewport and a scissor, rounded as
  `passes/present.rs` rounds; a target is cleared once a frame, not once a view. `View.viewport` stays the
  dynamic resolution's part of the view's rectangle (1 for now).
- **The tone map** (`passes/tonemap.rs`, `shaders/tonemap.wgsl`): all four curves, the curve a module constant
  (AgX for every camera), exposure from `FrameSettings.exposure`; `begin` brings its layout onto the device.
  **Present** (`passes/present.rs`): one triangle a view into the canvas.
- **Timing:** a pass that should be timed sets `timestamp: Some(super::timing_tag(frame.frame.settings.frame,
  pass_name::X))` on its render pass; the name must be in `frame/frameStats.ts`'s table to reach
  `Graphics.frameStats.passMs` (a line in your report).
- **The composer** (`render-shader/src/{key,layout,context,chunk,fill,variant}.rs`, D2's first part): not linked into
  the core yet; the geometry template (`render-shader/src/geometry.rs`, `shaders/geometry.wgsl`) is still its own
  preprocessor's. C7b uses the template as it stands.
- **Babylon's arm of the harness** (`tools/render-core-frame/babylon/`): captures nine targets of Babylon's frame
  by label or attachment in Edge from an exported player; its report is `test-results/render-core-frame/babylon/`.
  Two known faults for F6: the scene colour is found by a rule that failed (the finish samples no `rgba16float`
  texture), and Babylon against Babylon differs between captures because the scene moves and the jitter differs.
- **The cannot-draw table** has a row a thing the frame does not draw; a row leaves at its task's merge (a line in
  your report).

## C7b: the geometry pass (3.5 days)

**Owns:** `render-core/src/passes/gbuffer.rs` and new tests `render-core/tests/gbuffer_*.rs`. Lead keeps all of it
(the first caller of `Pipelines` and `GpuContext` in the core frame).

- Every camera view's geometry targets from the core's lists: `depth`, `gbuffer.view_depth`, `gbuffer.normal`,
  `gbuffer.velocity`, `gbuffer.reflectivity`, `gbuffer.albedo` (names and formats: `graph/names.rs`; which a view
  wants: its `geometry_targets` column; design `core-frame.md` §3 f1 and row C7b). Declared in `setup`, drawn in
  `execute`, the pipeline keys of `keys::Pass::Gbuffer`'s range described by this file's `PipelineSource` from the
  geometry template's variants (`render_shader::geometry`: the variant a batch needs follows its material row's
  surface kind and flags and its mesh's vertex layout).
- The draws: for each view's kind-7 pass row, its ranges in list order; a range's instances are one instanced draw
  (model on `passes/cascades.rs`: how it binds a mesh's buffers from `state.geometry`, uploads instance data and
  reads `PassRange`); material bind groups a material row (uniform and textures: the texture handles are 0 until
  C15's texture half, so bind the fallbacks the template declares); a batch whose pipeline is not ready follows
  the manager's rule (skipped and counted, `Diagnostics.pipeline_skipped_draws`), never a stall.
- **Where a view draws:** the ruling above (viewport and scissor from `View.rect`, one clear a frame).
- **The lists follow the cull** (carried from wave 2): a drawable the cull's answer hides for a view is not drawn
  in that view. If the lists stage can take the cull's `vis_mask` as an input without touching `batch/**`'s
  ordering rules, do it there (you may edit `render-core/src/batch/**` and `cull/**` for this alone, hybrid path
  unchanged with the flag clear); if it is more than that, skip per instance in the pass and say so.
- Velocity: this frame's and the previous frame's transforms and view-projection (`prev_view_projection`,
  `prev_jitter`); jitter is 0 until anti-aliasing (CM6) and must still be applied as the columns say.
- Tests on the null device (its draw log): a World-less scene written through the core's own writers in Rust tests
  as `tests/core_frame.rs` does; two views side by side draw in their own rectangles; a cutout and an opaque batch
  use different pipelines; a hidden drawable's draw is absent; a batch waiting for its pipeline is counted and
  drawn the frame the pipeline is ready; nothing allocates in a steady frame (the counting allocator other tests
  use).
- **Acceptance** beyond its tests is judged at wave 4 through F6 (its targets against Babylon's on the playground).
- Report: the `timing_tag` name for the pass; the cannot-draw rows that leave ("meshes" stays until F5 draws
  colour); what the material uniform needs that the columns lack.

## F5's shader half: the lit fragment (2 of F5's 5 days)

**Owns:** `native/render/shaders/colour.wgsl` (new) and a test file `render-shader/tests/colour_*.rs`; one `pub mod`
or `include_str!` line in `render-shader/src/lib.rs` to expose the text (granted). It does not edit
`geometry.wgsl` or the composer's files.

- The opaque lit fragment for the basic PBR surface (design row F5, and D3′'s moved part): the surface evaluated as
  the geometry template evaluates it (reuse its text through the template's own include or define mechanism; do not
  fork the surface's maths), the metallic-roughness BRDF exactly as Babylon's PBR draws it for the engine's
  built-in material (read `src/engine/render/babylon/` builtin material code and the Babylon shader includes it
  uses; cite file and line beside each term), one directional sun (colour times intensity, no shadow term yet: a
  `shadow` factor of 1 with the slot named for CM2), the environment's ambient term as a constant ambient colour
  (the sky and image-based light come in CM4: name the slot), emissive. Output linear HDR into `scene_colour`.
  Depth test less-or-equal against the geometry pass's depth, no depth write.
- The uniform block the pass (F5, wave 4) fills: declare it once with documented fields (the sun's direction and
  radiance, the ambient colour, the view's position and matrices as the geometry template already binds them).
  Keep bind group numbering consistent with the geometry template's (`render_shader::geometry`'s `bind::*`).
- Tests: naga parses and validates every variant the pass will ask for (opaque, cutout, with and without each
  texture define); a CPU oracle of the BRDF for three chosen inputs, computed by hand from Babylon's formulas in
  the test's comments, compared with the same terms written in Rust (a pure function in the test, since the shader
  cannot run on the null device): say plainly in the report that the WGSL itself is first run by F5 and F6.

## F10: the draw log through the host (2 days)

**Owns:** `src/engine/render/core/DrawLog.ts` (new), `src/engine/render/core/frame/draws.ts` (new, the
`registerDraws` part), their tests; `render-wasm/src/exports/drawlog.rs` (exists: complete it if it lacks
anything). Cites ADR 0128 and ADR 0540: `RenderDiagnostics.draws` is a public, documented part of the engine's
diagnostics, not a test hook.

- `diagnostics().draws` on a core-frame World over the null device: the last frame's draws in call order as ADR
  0128's `RenderDraw` (read the record `DrawLogEntry` in `abi.generated.ts` and what `render-null` logs; map pass
  labels, pipeline labels, index and instance counts, viewport and scissor if the null device records them: if it
  does not, say exactly what `render-null` would need, since present's and C7b's rectangle tests want it). On a GPU
  device the slot answers `undefined`.
- No per-frame allocation when nobody reads `draws` (the log is drained or bounded as the export documents).
- Tests (Vitest, the null-device host as `frame/worldRows.test.ts` uses it): a World with two cameras shows the tone
  map's and present's draws with their labels and counts; the first cases of
  `src/engine/render/core/coreCascades.test.ts` whose expectation is "what was drawn" rewritten against the core
  frame's draw log where the core frame already draws that thing (list the ones that must wait for a pass).
- Report: the `parts.ts` line; what C7b's draws will look like in the log so the coordinator can add the geometry
  assertions at merge.

## F6: the reference harness (8 days)

**Owns:** `tools/render-core-frame/**` except `babylon/**`'s capture rules (you may fix the two faults named above
there) and `isolation/**`. Lead keeps the station, the seeding, the comparison and its report; two leaves (your
choice of a cheaper model, files of their own): own-target readback by label on the core's side, and the
whole-frame capture set. Design: `core-frame.md` §4.1 to §4.3.

- **Both renderers draw the same frame:** one exported player (the 3D playground first, then the simple samples
  the design lists), loaded once with `Graphics.renderCore.frame` off and once on, the clock stopped at a seeded
  time, the camera at seeded stations, temporal jitter pinned (index 0) and anything animated held, through the
  public `myco` API or the documented developer switches (ADR 0829) only: no test-only hook in product code. If a
  public way to hold something is missing, say what, with the smallest public switch that would do it.
- **Hiding what the core cannot draw yet in Babylon's arm:** the comparison at CM1 is opaque basic materials with
  shadows, post and GI off (design F5's acceptance); set the tier and settings so, by the public settings.
- **Own targets:** the core's targets read back through WebGPU by label (the graph's names appear in the labels;
  read `gpu/label.rs`), Babylon's through `babylon/`'s capture. **Whole frame:** the canvas.
- **The comparison and its report** under `test-results/render-core-frame/` (per target: mean absolute error, max,
  share of texels over a threshold, a difference image), with Babylon against Babylon on the same station as the
  noise floor beside every figure. Fix the scene colour's rule, and show the noise floor is near zero once the
  scene is held (if it is not, find what still moves).
- Tests you run: `node --test tools/render-core-frame/` (the comparison's maths, the report's format, the rules on
  recorded captures). **You do not run a browser:** the coordinator runs the harness; give the exact commands and
  what a healthy report looks like. At this wave's merge the core's geometry targets may be empty or new: the
  harness must report a missing target as a row, not fail.

## C15's texture half: material textures on the core's path (about 5 days, an estimate)

A gap found at wave 2's end: C15's row names material textures, and the core has no texture table.

**Owns:** new files `render-core/src/gpu/textures.rs`, `render-wasm/src/exports/textures.rs` (the bodies of
`texture_alloc` and `texture_write` move there from `lib.rs`: that removal and the `mod` line are granted),
`src/engine/render/core/frame/materialTextures.ts`, their tests; in `frame/materialRows.ts`, only the line that
picks the engine's texture source (`materialRows = materialRowsWith(...)`). It may add to `render-device` and its
two backends what a texture needs and lacks (mip generation needs a render or copy path: read what exists first;
keep the trait's change small and say it in the report).

- **The core's texture table:** `texture_alloc(w, h, depth, format, mips)` and `texture_write(tex, mip, ptr, len)`
  as `layouts.md` and the export table declare them; formats by use (sRGB for colour, linear for data); the handle
  a material column holds resolves to the texture view the geometry template samples, with the sampler the
  material row's sampler columns name; a freed handle's slot is reused with a new generation; on a replaced device
  the textures are made again from bytes the host sends again (read `assetsTextures.ts`: `TextureAssets` is the
  host's re-fetch path, its first caller is this task or F7; wire what is cheap and say what is left for F7).
- **Mips:** the full chain made on the GPU (a downsample pass, box filter in linear space for sRGB data: as Babylon
  and the browsers' `generateMipmap` do; cite what you matched), or sent by the host where the asset already has
  them (compressed formats are CM5's).
- **The engine's `MaterialTextureSource`** (`frame/materialTextures.ts`; the interface is in `materialRows.ts`):
  image and model textures decoded on the page (what Babylon's path uses today for the same asset: reuse the
  engine's asset loaders, no new dependency), sent once, shared by path and import settings, counted and freed with
  their last material; a material row is rewritten when its texture arrives (the fallback until then). The
  `materialTextures` row of the cannot-draw table leaves at merge.
- Tests: Rust, on the null device (alloc, write, mip count, reuse after free, the bind a material row gets); Vitest
  through the null-device host (a material asset with a texture ends with a non-zero handle in its row, two
  materials share one texture, the last release frees it). The mip pass's pixels are first checked on a GPU by F6:
  say so.

## Layout revision 9 (about 2 days, an estimate)

**Owns:** `render-abi/**`, the generated files (`abi.generated.ts`, `include/render.h`, golden test data),
`docs/design/0827-render-core/layouts.md` (a new section, as revision 8's), the writers' new columns
(`ViewRequests.ts`, `MeshWriter.ts`, `DrawableWriter.ts` as needed), `render-plan/src/views.rs` for the view
columns, then `passes/tonemap.rs` and `shaders/tonemap.wgsl` (reading the two view columns), `frame/viewRows.ts`
(writing them) and their tests. `ABI_VERSION` changes; say the new value.

- **View columns** `tone_curve` (none, AgX, ACES, Neutral: the values the tone map's shader already has) and
  `exposure`: a camera's, as Babylon's finish reads them (`src/engine/render/babylon/finishShader.ts` and where the
  camera's post component sets them: a camera with no tone-mapping component draws with no curve). The tone map
  reads them a view; the curve stops being a module constant (the pipeline key's curve bits are already there).
- **A mesh vertex layout with colours** (the geometry template's `VERTEX_COLOR` define has no layout to ask for).
- **Material column:** the base texture's rotation (the uv transform has scale and offset only).
- **`shadersMade`** for `Graphics.frameStats` (a `Diagnostics` counter the pipeline manager fills: the manager's
  file is `render-core/src/pipeline/`; one counter, no behaviour change).
- **The LOD stage's answer a group**, readable by the host (the level drawn, and the "lodCulled" and "occluded"
  states `src/engine/render/visibility/service.ts` answers for scripts today): a results record or a column the
  host reads after the frame; then `frame/visibilityAnswer.ts` answers from it. Wiring scripts to it
  (`meshRenderer.ts`) is the coordinator's at merge: give the lines.
- Tests: one a column, as `tests/scene_revision8.rs` does; the tone map draws a view with its own curve and
  exposure (two cameras, two curves, on the null device: two pipelines); Vitest for the writers.

## W1 (CM2's, an early start): the core in a worker (5 days)

**Owns:** `src/engine/render/core/worker/**` (new) and its tests. Lead keeps all of it (a thread boundary). Design:
`core-frame.md` "The worker (w), from f1", ADR 0834 decision 7, and the proof stage's worker task (P8) in
`docs/plans/2026-12-render-core-proof.md` and its log for what was learned.

- The core frame hosted in a dedicated worker: the module instantiated there, the canvas transferred as an
  `OffscreenCanvas`, the present surface attached and configured there, `executeFrame` run there; the page keeps the
  World and its row writers and sends each frame's packets (the page-side store, `render-page`, is W2's, CM2: for
  W1 the smallest honest path that presents the cleared frame from the worker, with the seam where W2's packets
  arrive named).
- Behind a developer switch read where the surface is made (ADR 0829's pattern; propose the name in your report: the
  coordinator records it); default off; nothing of the worker is loaded when it is off.
- Tests: Vitest for the message protocol and the lifecycle (start, resize, dispose, a worker that fails to start
  falls back to the page with one warning), with a fake `Worker` where the real one cannot run. **You run no
  browser:** the coordinator's smoke case presents from the worker in the dev player; give the steps.
