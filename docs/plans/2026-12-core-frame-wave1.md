# The core frame: milestone CM1, wave 1

Eight tasks, each one agent in its own worktree: **C6, C15, C16, F28, C24, C26** (first batch, beside the TypeScript
seam agent) and **F2, C4b** (after the TypeScript seams merge). The plan is [the core frame's plan](2026-12-core-frame.md);
the task table is [`core-frame.md`](../design/0827-render-core/core-frame.md) §5. E6 is not in this wave (below).

## First

- Make sure HEAD is the commit your launch message names, or a descendant; if not, make your branch from it. Your
  branch is `cm1/<task id in lower case>`.
- Work from the worktree root with relative paths. Write files with the edit and write tools. One command a call.
  Never `cd /abs && ...`, never `git -C`, never a heredoc that writes a file, never a path under another checkout.
- Commit early and often; a WIP commit is fine.
- Node is not on PATH: `export PATH="/c/Users/chris/AppData/Roaming/fnm/aliases/default:$PATH";` before a node
  command. `cargo` is on PATH; run it from `native/render`.
- If a TypeScript check cannot find a package, run `npm ci` in your worktree (about 1 GB) and remove `node_modules`
  before your last commit. Never link or junction to another checkout's.
- Run `cargo clean` in `native/render` before your last commit (a `target/` is about 3 GB).

## Read before you write

1. `CLAUDE.md`, then [the ground rules](2026-12-render-core-stages-ground-rules.md) (binding).
2. [The plan](2026-12-core-frame.md) sections 3, 7 (who writes which file), 8 (the seams), 9 (the rules added).
3. `core-frame.md` §2, §3's f1, your task's row in §5.2, §5.4 or §5.5, and the rows of the tasks that build on yours.
4. [ADR 0834](../decisions/0834-the-render-cores-frame-is-built-whole-behind-one-switch-and-cut-over-once-with-no-further-hand-over-stages.md).
5. What wave 0 left (below), and the files it names.

## What wave 0 left for you

- **The exports f1 adds are declared, with stub bodies** (`render-wasm/src/exports/graph.rs`, `present.rs`, `warm.rs`,
  `drawlog.rs`, and `device_attach_null` in `device.rs`): `execute_frame(surface)`, `present_surface_attach(canvas)`,
  `present_surface_configure(surface, w, h)`, `present_surface_release(surface)`, `warm_request(keys_ptr, n)`,
  `warm_progress(out_ptr)`, `draw_log(out_ptr, cap)`. `ABI_VERSION` and every table are revision 7's still.
- **The core frame's wiring exists and does nothing:** `render-core/src/frame.rs` (`execute_frame`), `passes/mod.rs`
  (`execute_core_frame`: `graph::begin`, each pass's `setup` in order, `graph::compile`, the pipelines' service, each
  pass's `execute`), `passes/{gbuffer,colour,tonemap,present}.rs` (a state with `Default`, `reserve`, `setup`,
  `execute`, a `PipelineSource`), `passes/sources.rs` (one dispatching source), `pipeline/keys.rs` (a key is
  `pass << 24 | local`; 0 cascades, 1 gbuffer, 2 colour, 3 tonemap, 4 present), `graph/mod.rs` and `graph/names.rs`.
  `CoreFrame` carries the frame context, the device, the graph, the GPU context, the pipelines, the surface and the
  mesh geometry.
- **A third module, `myco_render_null.wasm`,** is the same module over the null device (`render-wasm`'s `null-device`
  feature), built and committed by `native/render/build.mjs`.
- **The hybrid path is unchanged** and must stay so: the cascades' pass, the seam and group exports, every existing test.

## Rules

- **Your files are the plan's section 7 row for your task. Everything else is read-only.** A line you need in a
  coordinator's file (`render-core/src/{lib,frame}.rs`, `passes/mod.rs`, `render-wasm/src/lib.rs`, `CoreHost.ts`,
  `CoreMemory.ts`, `frame/hooks.ts`, `build.mjs`, `Cargo.toml`, `docs/**`) goes in your report as exact text and where
  it goes; build against a local copy if you must and do not commit it. C16 alone writes `render-abi` and
  `abi.generated.ts`; F28 alone writes `render-device`, `render-wgpu/src/backend.rs` and `render-null`.
- **Nothing under `src/engine/render/babylon/` or `src/engine/render/visibility/service.ts` is edited, and no new code
  imports from them.** Read them to learn what Babylon's frame does.
- **Navigation code is frozen:** `native/nav/`, `src/engine/nav/`, `src/plugins/navigation/`, the navigation samples.
- **No new public API** (anything exported from `src/engine/index.ts` or shown on `Graphics`) without it being in ADR
  0834 or 0829; no Babylon, three.js, Rapier or Howler type in a public signature (ADR 0010).
- **No test-only members, exports, getters or flags.** A test goes through the interface callers use.
- **Per-frame work is the core's:** no heap object and no hash lookup per drawable per frame; columns, not objects;
  wasm SIMD on.
- **A pass that is not ready skips its draws and counts them.** Nothing waits on Babylon, and nothing falls back to it.
- **A comparison with Babylon in a test is an oracle written in the test** (the value Babylon's code computes, with
  the file and line you read it from), never Babylon's code run beside yours.
- **Prove a test can fail:** for each new behaviour, say in your report which test fails with the behaviour removed
  and how you checked.

## Checks you run

- Rust: `cargo test -p <your crate>` while you work; `cargo test --workspace --no-fail-fast --locked` once before you
  report (520 pass, 1 ignored at the base); `cargo check -p render-wasm --target wasm32-unknown-unknown` with and
  without `--features null-device`. At most four Rust builds run at once on this machine: do not loop on the workspace.
- TypeScript, if you touch it: `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit`; `npx vitest run` on your
  files and on the guards by name: `src/engine/tests/babylonImports.test.ts`, `pluginBackendImports.test.ts`,
  `renderSpaceGuard.test.ts`, and `coreFramePath.test.ts` once it exists; `npm run check:filenames`.
- `node native/render/build.mjs --check` fails once a Rust source changes (the committed modules are stale): that is
  expected. Do not rebuild or commit a wasm folder; the coordinator rebuilds at merge.
- **Never Playwright, a browser, a dev server or `npm run build`.** What only a browser shows is the coordinator's
  smoke case (the plan's section 10 names it for your task).

## Report (under 500 words)

Branch and commits; what you built, with each public signature another task will call; every file touched; numbers
(tests, sizes, timings you measured); checks run with their results; which test fails without each behaviour;
deviations from your section and why; exact lines for the coordinator's files; what you could not verify; a
human-day figure (what a person would have taken) beside your task's raw days.

---

## C6: frame graph v0 (5 days)

- **Files:** `native/render/crates/render-core/src/graph/**`, `native/render/crates/render-wasm/src/exports/graph.rs`,
  new test files under `render-core/tests/`.
- **Build:** the graph the core frame's passes declare themselves to and run from. A pass declares, in its `setup`,
  the resources it makes (by name from `graph/names.rs`, with format, size relative to the surface or absolute,
  sample count, mips, layers), reads and writes, and its attachments' load and store operations. `compile` allocates
  what is declared through the GPU context's pools (`render-core/src/gpu/`, task C3: read `pool.rs`, `bind.rs`,
  `label.rs`) and the device, labelled by name, re-allocates on a size change, and releases what a frame no longer
  declares after the context's keep-frames. `execute` gives a pass its attachments and the views of what it reads.
  Fill `execute_frame`'s export body (its one line is in the stub's comment).
- **Keep wave 0's signatures** (`graph::begin`, `graph::compile`, the passes' `setup(&mut S, &mut GraphState,
  &FrameContext)`); if one cannot hold, change it in `graph/**` only and put the lines `passes/mod.rs` needs in your
  report.
- **The declaration API is frozen when you merge** (seam T17): D11a′, D23, C7b and F5 build on it in waves 2 to 4
  while D1 extends the graph beside them (36 pass kinds, history textures, aliasing, culling of a pass nothing
  reads; `architecture.md` §4). Shape it so D1 adds without changing a call a pass already makes. Write the API's
  description at the head of `graph/mod.rs`, with an example: a pass that draws to a colour target and depth, and a
  later pass that samples that colour target and draws to the surface.
- **Not yours:** the passes' files, `passes/mod.rs`, `frame.rs`, `pipeline/**`, `render-device` (a format the trait
  lacks is F28's; say which you needed).
- **Acceptance (your tests, on the null device):** test passes declared through the API make the textures by name,
  format and size the declarations say (the null device's log); a resize re-allocates and nothing else does; a
  resource no longer declared is released after the keep-frames; passes run in declared order with the attachments
  declared; a read of a resource no pass wrote is a status, not a panic; a steady frame allocates nothing (count the
  device's creations over 100 frames).

## C15: the PBR surface template's geometry outputs (6 days)

- **Files:** `native/render/crates/render-shader/**`, `native/render/shaders/geometry.wgsl` (new).
- **Build:** the template the geometry pass (C7b, wave 3) draws basic materials with: the vertex stage for a static
  mesh instance (the core's instance and view data; read `native/render/shaders/caster.wgsl` and
  `render-core/src/passes/shader.rs` for how the cascades' shader takes them, and `render-shader`'s `slots.rs`,
  `compose.rs`, `pack.rs`, `check.rs` for the crate's shape), and the fragment stage writing the geometry outputs:
  albedo, the shading normal (with normal maps), reflectivity from metal and roughness, cutout (alpha test),
  geometry flags, the reactive mask, velocity (from this and the previous frame's view-projection and jitter).
  Encodings and target formats are Babylon's, so the targets can be compared: read
  `src/engine/render/babylon/geometryPasses.ts` (formats near lines 223 to 238) and the Babylon shader code those
  outputs come from, and cite file and line for each encoding in a comment. Variants by key: cutout, normal map,
  each texture present or not, two-sided. Depth is written `@invariant` so a later pass matches it (the colour pass
  tests less-or-equal).
- **The lit fragment is not yours** (F5 owns `native/render/shaders/colour.wgsl`, wave 3); leave the surface
  evaluation (albedo, normal, metal, roughness, alpha from material and textures) as a function F5's file can use
  without editing yours, and name it in your report.
- **Material textures' host side** (the first caller of `render/core/assetsTextures.ts`) is not in this wave: a
  wave 2 task writes material rows. Say in your report exactly which material values and texture bindings the
  template expects, by name and type, so C16's material columns and that task agree. C16 runs beside you: the
  material columns it declares are in its section below; build against those names.
- **Acceptance (your tests):** every variant validates (naga, as `check.rs` does); for each output, a test computes
  the expected value for chosen inputs from the formula you cite (an oracle in the test) and compares it with the
  shader's expression evaluated the way the crate can evaluate it (if the crate cannot evaluate WGSL, test the
  formula's Rust twin that the shader text is generated from, and say so); velocity is zero for a still object and
  camera and matches a hand-computed value for a moved one.

## C16: layout revision 8 (5 days)

- **Files:** `native/render/crates/render-abi/**`, `src/engine/render/core/abi.generated.ts` (by its generator:
  `cargo run --locked -p render-abi --bin render-abi-gen` from `native/render`; the C header with `-- --c-header`),
  `native/render/crates/render-plan/src/views.rs`, `native/render/crates/render-core/src/scene/**`, the TypeScript
  writers' new columns (`src/engine/render/core/DrawableWriter.ts`, `ViewRequests.ts`, `MeshWriter.ts`),
  `src/engine/render/core/Results.ts`, the layout tests, and `docs/design/0827-render-core/layouts.md` (granted: a new
  §9 for revision 8, written as declared, and §6's rows where an export's record changes).
- **Build, as `core-frame.md` §5.2's C16 row says:** the view rows' `prev_view_projection`, `viewport`,
  `prev_jitter`, `origin_shift`, `geometry_targets`; the material surface columns (base colour, metal, roughness,
  normal scale, alpha cutoff, emissive, the texture handles of the core's texture table for base colour, normal,
  metal-roughness and emissive, sampler choice; `target_slots` dropped) and `surface_flags` with `core_composes`
  read as "the core frame can draw this surface"; the collected items (`FrameSettings.palette_bytes`; the queries'
  argument block with `QueryRay` 32, `RayHit` 16, `QueryRect` 32, `DownGrid` 48 bytes;
  `Diagnostics.pipeline_fallback_draws` and `pipeline_skipped_draws`; the three `Mesh.residency` values as
  constants; the `draw_log` record's layout). **And everything f1's passes need, so nobody edits the ABI in waves 2
  to 4:** pass kind 7 (the geometry pass) and `load_mask`; names or ids for the core frame's passes that frame stats
  report under (`passMs` keys: read `src/engine/render/frameStats.ts` or wherever `Graphics.frameStats` is typed, and
  `FrameStatsWriter.ts`, `Results.ts` lines 29 to 30 for `FrameDone` and `PassTime`); a frame flag that says the frame
  is the core's own; the surface handle where a view names the surface it presents to. `ABI_VERSION` changes.
  Gap G9's LOD seed is not carried (ruling R70).
- **Readers:** each new column is written by its TypeScript writer and readable in the core (a getter or the column
  itself where the plan's stages read it); the passes that consume them come later. `Results.ts` decodes the new
  `Diagnostics` fields.
- **C15 runs beside you** and names the material values its template expects; the list above is the contract. If a
  name must differ, both reports say so.
- **Not yours:** `CoreHost.ts`, `CoreMemory.ts` (a version check or a reserve call that must change: exact lines in
  your report), the passes, the committed wasm.
- **Acceptance:** layout tests, one a column, as `render-abi/tests/revision7_additions.rs`; `layouts_doc.rs` and
  `generated.rs` pass; the writers' unit tests write each new column and read it back through the core's memory
  where the existing writer tests do; every existing test passes with the version changed. The committed modules are
  stale after your change, so TypeScript tests that load the module will fail on the version until the coordinator
  rebuilds: run them, list which fail for that reason alone, and do not rebuild.

## F28: the device layer for the first frame (3 days)

- **Files:** `native/render/crates/render-device/**`, `native/render/crates/render-wgpu/src/backend.rs` (and the
  host stand-in `host.rs` only to keep it compiling), `native/render/crates/render-null/**`.
- **Build:** (1) the target formats the first frame needs and the trait lacks: at least `Rg16Float` and `R16Float`
  (`render-device/src/lib.rs` near line 177); read `src/engine/render/babylon/geometryPasses.ts` (lines 223 to 238)
  and the scene colour and depth targets Babylon makes, list every format they use, and add what is missing, in the
  trait, the wgpu backend and the null device. (2) Timestamp queries: `backend.rs`'s `timestamps_take` returns 0
  today (near line 1389; `render-wgpu/src/lib.rs` line 14 says pass timings are not built). Build them: a query set,
  a pass's begin and end writes, resolve and an asynchronous read-back that never stalls a frame, results a few
  frames late, off when the device lacks the feature (then `timestamps_take` returns 0 and nothing breaks). Do not
  change the wgpu pin. (3) The null device in step: it accepts the new formats, records colour passes' draws in its
  log (read `render-null`'s log from task C12: `log().made_of(kind)`, `draws()`), answers timestamps with a
  deterministic clock so a test can assert on pass times, and makes a present surface without a canvas (the null
  build's `present_surface_attach` has no canvas to give: say what `surface_create` takes there and what
  `surface_acquire` returns).
- **Not yours:** `render-wasm/**` (the lines `exports/present.rs` or `device.rs` need for the null surface: in your
  report), `render-core/**`.
- **Acceptance:** null-device tests for each format, a colour pass's draws in the log, the deterministic
  timestamps; `cargo check` of the wasm target with and without `null-device`; the wgpu backend's timestamp path
  cannot run natively (the host stand-in refuses every call), so say exactly what the coordinator's browser smoke
  case should see (which export or stat reads above zero after how many frames).

## C24: a review of the Rust side as built (2 days, read-only)

- **Files:** none. Do not edit anything.
- **Read** `native/render/crates/**` as it is (the scene tables, the lists, LOD, occlusion, the light lists, the
  cascades' pass, device loss in `render-wasm/src/device.rs`, the pipeline manager, the GPU context, the null
  device, wave 0's seams), with `docs/design/0827-render-core/architecture.md` §4 to §9 and `layouts.md` beside it.
- **Find, with file and line:** anything the core frame is about to build on that is wrong, unsound or will not
  scale to a whole frame: `unsafe` blocks whose safety argument does not hold; a per-frame allocation or a hash
  lookup per drawable; an index or length taken from host-written memory and used unchecked; integer overflow in a
  size or offset computed from counts; a panic path reachable from an export (the module must answer a status); a
  status that is dropped; device-loss paths that leave a handle dangling; stale assumptions that only hold for the
  hybrid frame (the seam, the group, import slots) inside code the core frame will reuse; missing SIMD where a
  per-row loop is hot. Rank them: must fix before the first frame builds on it, should fix in CM1, later.
- **Report (up to 900 words):** the ranked findings, each with the smallest fix and which CM1 task's files it falls
  in; what you read and found sound; what you did not read.

## C26: the isolation check (1 day; Sonnet)

- **Files:** `tools/render-core-frame/isolation/**` (new).
- **Build:** a Node script the coordinator runs, as `tools/render-core-proof/run.mjs` is run (read it for how it
  starts a built player in a browser with Playwright's library, and `tools/render-core-proof/README.md` if there is
  one). Given a built export of a sample (`npm run export -- samples/<name> --out <dir>`, made by the caller) and the
  built editor (`dist/editor/`), it copies each to a scratch directory, deletes every file of the render core from
  the copy (`myco_render*.wasm`, their glue and anything else `src/engine/render/core/wasm/` ships: find the names
  from the build output, do not hard-code a guess), serves the copy, opens it, and checks that the game runs frames
  and the editor opens a scene with every `Graphics.renderCore` switch off, with no console error and no failed
  request; it records each copy's size with and without the core's files, and what `crossOriginIsolated` reads in
  each page. It writes a short report file. Pure parts (finding the core's files, the size sums, the report's text)
  are functions with unit tests (`node --test`); the browser part is not run by you.
- **Do not** start a browser, a server or a build. Say in your report the exact command the coordinator runs.

## F2: the core's surface and render host (6 days; after the TypeScript seams)

- **Files:** `src/engine/render/core/frame/CoreSurface.ts`, `CoreRenderHost.ts`, `cannotDraw.ts`;
  `src/engine/tests/coreFramePath.test.ts`; `src/engine/render/feature/host.ts` only if the host's interface must
  grow (say why); new test files beside them.
- **Build, as `core-frame.md` §2 and F2's row say:** the surface's whole lifecycle on the stubs wave 0 left (the
  device owner with no guest, the core attached, `Graphics.deviceState` following the owner, the canvas and its
  pixel grid, resize, `releaseWorld`, `dispose`, a World claimed again; a device that cannot be made: `started`
  false, one error); the render host every plugin draws through (`src/engine/render/feature/`: drawables, meshes,
  materials, textures, passes, lighting services), each member routed to the core's writers where the core frame
  has the piece and to the "cannot draw yet" table where it has not, so **a World with every plugin loaded runs
  frames with the switch on and warns once for each missing thing, naming its task**; the table itself, one row a
  feature, object kind, material surface or pass that `core-frame.md` §3 gives a later task; `diagnostics()` with the
  memory report (the first caller of `Assets.memory()`, `render/core/assets.ts`).
- **The hooks are the seam:** `frame/hooks.ts` (the coordinator's) has a slot for row writers (F3, F4), present
  (D23), frame stats (C9), the warm-up wait (C4b) and draws (F10). Call them; do not fill them. A slot you need
  that is not there: its exact signature in your report.
- **One leaf** (Sonnet) may fill the table's rows and warnings from your list once your skeleton is committed.
- **Acceptance (your tests, over the null-device module):** a World made with the switch on and each built-in
  plugin's components present runs 100 frames with no throw, each missing thing warned once and only once; with the
  switch off no core-frame module is loaded; the guard passes; `dispose` releases every handle it took (the core's
  counts return to their start); a second World after `releaseWorld` works.

## C4b: the warm-up API and readiness (4 days; after the TypeScript seams)

- **Files:** `native/render/crates/render-core/src/pipeline/**` (but `keys.rs`'s existing ranges),
  `native/render/crates/render-wasm/src/exports/warm.rs`, `src/engine/render/core/frame/warmWait.ts` (new), tests.
- **Build:** `warm_request(keys_ptr, n)` asks the pipeline manager (`pipeline/manager.rs`, `pacing.rs`, task C4a)
  for pipelines ahead of their first draw; `warm_progress(out_ptr)` writes four words (asked, ready, failed,
  drained); the host side, `warmWait.ts`, is what the surface's `warmUp`, `loadReadiness`, `activationReadiness` and
  `settingsReadiness` await through the hook in `frame/hooks.ts` (read `RenderSurface.ts`'s contract for each:
  deadlines, progress, never rejecting; and ADR 0616, 0821 as cited there). The existing internal `RenderHost.warm`
  is the API (`api-and-models.md`, search "warm"): no new public member. **The decision on the wgpu fork** (C4b's
  row): read the log of the stages plan for task C4a and C25 on what the fork is pinned for, state whether the core
  frame still needs it, and put the recommendation in your report; change no pin.
- **Not yours:** `frame/hooks.ts` (your one line: in your report), `CoreSurface.ts` (F2's), `CoreHost.ts`.
- **Acceptance (your tests):** on the null device, a request of n keys reports asked n, then ready as the manager's
  pacing serves them, failed for a key no pass owns, drained when none is pending; the wait resolves at drained, at
  the deadline, and after 5 s without progress, and never rejects; no pipeline is made twice.

## Not in this wave: E6

E6 (Babylon's audio separated) was to start here. Its row in `api-and-models.md` makes removing the dependency wait on
the owner's record about players without WebGPU, so it stays in stage (e).
