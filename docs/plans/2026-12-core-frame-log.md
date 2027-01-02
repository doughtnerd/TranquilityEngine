# Render core: the core frame's build log

The log of [the core frame's plan](2026-12-core-frame.md). The log of stages (a) and (b) is
[the stages log](2026-12-render-core-stages-log.md); its "Lessons" and "Owner decisions" still bind.

## Owner decisions

- **2026-12-25, option C** ("I see, yes. Switch to c"): no further hand-over stage with Babylon; the core's frame built
  whole and cut over once (ADR 0834).
- **2026-12-25, the cuts** ("Yes, apply those cuts and size the larger lever"): two timed rows a milestone; defaults
  stay off; merge checks once a batch; both browser projects baselined at a milestone's start.
- **2026-12-25, progress reports** say where the current stage sits and list every stage still to come.
- **2026-12-26, overnight** ("I agree with your defaults, keep going"): (1) finish CM1's exit, merge it to local
  `master`, then plan and build CM2 and start CM3 if CM2 closes; (2) **colour textures keep the core's exact GPU
  decode** (sRGB formats, filtered in linear light), which differs from Babylon's builtin materials by up to 2
  levels of 255: now the owner's decision, not to be "fixed" towards Babylon; (3) one core a page stays until CM8
  (the editor): a shipped game draws one World, and the cut-over at CM7 is not affected.
- **2026-12-26, the worker switch** ("Yeah, ok accept/commit/push/build", after asking what it is): **ADR 0835 is
  accepted**; the integration branch is pushed to `origin` (the first push of this build; `master` on `origin`
  is not moved until the owner says which branches "push" covers); keep building.
- **2026-12-26, pushing** ("Yes, push master and commit the harness changes"; "Yes, push it and keep pushing as
  work merges"): `master` was pushed once on that word (CM1 and CM2); **the integration branch
  `claude/zen-neumann-0c5df7` is pushed to `origin` after each merge batch, standing.** Agents' branches are
  never pushed; `master` is pushed again only when a milestone merges to it (the standing "merge each
  milestone to master" plus this push; ask if unsure); no pull request unless asked.
- **2026-12-26, Babylon is not the reference where it is wrong** ("We shouldn't compare our engine against buggy
  Babylon behavior. If Babylons point light shadow map isn't stable, we should instead implement a technically
  correct and stable approach or use guidance from unreal/unity/Godot (or even blender's renderer)"): ruling
  **R107** in the CM3 plan; task **H6** (a reference computed from the scene) in wave 1; every later brief that
  compares pictures names the rule.
- **Standing:** each milestone is merged to local `master` when its checks pass; nothing is pushed; no pull request;
  browser specs at a milestone's end (the smoke spec at a wave's merge); Opus for agents, the strongest model for
  coordination; SIMD unless a significant measured slowdown; no quality traded for speed.

## The baseline for CM1 (2026-12-25, `7d0d73931`, sources unchanged since)

`npm run typecheck` exit 0; `npm test` 2,006 files, 19,971 tests pass, 8 skipped, 1 todo; `cargo test --workspace
--locked` in `native/render` 507 pass, 1 ignored; `npm run build` exit 0; the browser suite 310 pass, 3 on their retry
(`graphics.spec.ts:41`, `shadergraph.spec.ts:208`, `three-d.spec.ts:252`), 2 skipped; the slow project 52 pass, 5 fail
(`lighting.spec.ts:59`, `navsample.spec.ts:60`, `render-bench.spec.ts` forest-thin, `techdemo-sample.spec.ts:146`,
`ui-css.spec.ts:717`; all five fail before the render core's first commit), 1 on its retry, 5 not run.

## The re-plan (2026-12-25)

- **The design revision** (`core-frame.md`, one Opus author): steps f1 to f7, the switch, the reference harness, the
  task table. The coordinator checked its sums and ruled on its open points (R70 to R77).
- **An audit of the code against the table** (one Opus agent, read-only) found twelve things the engine draws with no
  task, in ADR 0832's table as in this one: tasks F16 to F27 and scope named into seven tasks, 59 raw days.
  Spot-checked against the code (the seven files it cites exist; `BabylonRenderer.ts:962`; `postChain.ts:20`).
- **The plan's independent review** (one Opus agent, read-only): twelve findings, all taken (the plan's section 13);
  spot-checked (`backend.rs:1389`, `host.rs:1`, `render-device/src/lib.rs:177`, `passes/mod.rs`). It added task F28.
- **Totals:** 583.4 raw days, 163.9 calibrated person-weeks, 182.7 with the class changes undone. Estimates.
- **Human-days (est.):** the re-plan about 3 (the design 1.5, the audit 0.5, the plan and its review 1).

## CM1, wave 0 and wave 1 (2026-12-25)

- **Wave 0, the Rust seams** (one Opus agent; merged `6c2cadc6b`): the exports (`execute_frame`, three
  `present_surface_*`, `warm_request`, `warm_progress`, `draw_log`, `device_attach_null`), the pass modules and
  `execute_core_frame`, the key ranges (`pipeline/keys.rs`), the dispatching source, the `null-device` feature.
  `cargo test`: 520 pass. About 2 human-days against 4 planned (est.).
- **Seam T15:** `build.mjs` builds, hashes and commits a third module, `myco_render_null.wasm` (466,022 bytes;
  149,800 brotli); the page's module is 586,976 bytes (188,547 brotli) with the new exports. `--check` ok; the
  module's Node tests 39 pass; the core host's unit tests 192 pass; `tsc` clean.
- **C26** (Sonnet; merged): the isolation check's script, 14 unit tests. Its browser part is the coordinator's, at
  CM1's exit. 1 human-day against 1.
- **C24, the review of the Rust side** (Opus, read-only). Twelve findings, checked against the code:
  - *Must fix, taken at once* (one agent, `cm1/c24-fixes`, the coordinator's files granted): 1, published addresses
    stay readable after `frame_begin` and `execute_frame` does not check `plan` ran; 2, the core frame never
    attaches the mesh geometry to the device's epoch; with 7 (a pass's `setup` gets the pipelines), 4 (the
    bind-group cache's linear scan) and 8, 11 (a late attach landing in a new core; a stale comment).
  - *Must fix, a wave 2 task:* 3, batching and culling decide by the hybrid frame's flags and list only pass kinds
    0 and 1, so the geometry pass would get no ranges: **C7b's lists half** (`render-core/src/batch/**`,
    `cull/**`), after C16's flag and pass kind.
  - *Into briefs:* 5, the null device's `ended_views` grows a frame (sent to F28, running) and `draw_log` drains
    the log (F10); 6, a present surface's handle must keep its epoch, id and canvas and be made again on a new
    device (D23).
  - *Later, with their tasks:* 9, one vertex and one index buffer a mesh, labelled as the cascades' (a mesh arena:
    with D24's scale, CM3); 10, two pipeline counts (C17); 12, the per-view walk costs passes times rows when the
    delta path is not taken (F12's profile).

- **Wave 1's first batch, merged** (`7d83bfa6f`; human-days are estimates of what a person would have taken):

  | Task | What | Days, planned | Days, est. |
  |---|---|---|---|
  | T12 (F1) | the switch, `createRenderSurface` choosing, the surface and host as stubs, `frame/hooks.ts`, the null-device choice | 2 | 1.5 |
  | C6 | frame graph v0: declare, compile, targets; `execute_frame` filled | 5 | 4 |
  | C15 | `geometry.wgsl` and `render_shader::geometry`: 136 variants, records, targets | 6 | 5 |
  | C16 | layout revision 8 (ABI `0x28a6d418`): view and material columns, records 21 to 25, the core-frame flag, pass kind 7 | 5 | 1.5 |
  | F28 | `R16Float`, `Rg16Float`; timestamp queries in the wgpu backend; the null device in step | 3 | 3.5 |
  | C24's fixes | findings 1, 2, 4, 7, 8, 11 | 2 | 1.5 |

  Checks on the merged result: `cargo test` 594 pass, 1 ignored; `build.mjs --check` ok; the module's Node tests
  39 pass; `tsc` clean; Vitest `src/engine/render` 315 files, 2,613 pass. Modules: `myco_render.wasm` 627,757
  bytes (201,934 brotli); `myco_render_page.wasm` 50,618 (20,470); `myco_render_null.wasm` 492,257 (158,119).
- **Found at the merge:** F28's null device allocated its query store when made, which aborted `arena_growth` (a
  null device is made there with every allocation refused). F28's own run showed 528 where 534 were expected and it
  did not look: an aborted test target prints no result, so a summed count hides it. The store is now held in the
  device. Two seam tests still expected `execute_frame`'s stub status; they take the real one.
- **Lines agents reported for files outside their own, taken:** the wgpu backend's format tables
  (`checks.rs`), its header; `graph/names.rs` (`gbuffer.normal` is view-space); the four pass names in
  `PassRecord.ts`. **Held for the task that uses them:** `query_args_ptr` (export, static, `CoreMemory.ts`, the
  smoke test) and the query block's wire records (C9's queries); `pipeline_fallback_draws` and
  `pipeline_skipped_draws` in `results.rs` (C7b); `palette_bytes` in the skin stage (D24);
  `render-shader` as a dependency of `render-core` (C7b, which decides how the shader text reaches the module);
  `graph.set_surface_size` from `present::setup` (D23); the material's `reactive`, F0 factor and per-instance
  geometry flags, which no column holds (C15's host half and C7b).
- **Seam T13** written (`tests/e2e/render-core-frame.spec.ts`): switch off, nothing of the core is fetched;
  switch on, the played World runs frames, loads the GPU build and never the null build, names each missing thing
  once with its task, and raises no error. It runs at the wave's end, with F2 merged.

- **Wave 1's second batch, merged:** C4b (the warm-up wait; 4 days planned, 2 est.) and F2 (the core's surface and
  render host; 6 planned, 4.5 est.). Wired by the coordinator: C4b's registration in `hooks.ts`; the core-frame flag
  set by a whole-frame host (`CoreHost.ts`); the surface's warm-up test goes over the real wait (a test that fills
  a one-part slot with a fake collides with the real registration: each such seam test is replaced by one over the
  real part when its task merges; the presenter, frame stats and draws fakes go at D23's, C9's and F10's merges).
- **Seam T17:** the shared targets' formats frozen (`graph/names.rs`, `core-frame.md` §3); the stub colour pass
  makes `scene_colour` at the surface's size and clears it, so the tone map and present have their input; the graph's
  declaration API frozen as C6 documented it.
- **Checks at the wave's end** (HEAD `23fa1fdb6`): `cargo test` 604 pass, 1 ignored, 123 targets;
  `build.mjs --check` ok; the module's Node tests 39 pass; `tsc` clean; Vitest `src/engine/render` and the
  guards, 321 files, 2,658 pass. Modules: `myco_render.wasm` 632,111 bytes (203,170 brotli);
  `myco_render_page.wasm` 50,618 (20,470); `myco_render_null.wasm` 496,581 (159,735).
- **The smoke spec** (`tests/e2e/render-core-frame.spec.ts`, Chromium, a real GPU): 2 pass. With the switch off a
  played World fetches nothing of the core; with it on, the playground's World runs its frames in the core, the GPU
  build is loaded and the null build never, each missing thing is named once with its task, no error. (The spec's
  first run failed on its own pattern for a task id, `D8b″`.)
- **The pilot's measures** (plan section 11): C16, the task ruling R71 moved from class I to R, took about 1.5
  human-days against 5 raw (under 1.6 times raw: the calibrated total stands). F2 took about 4.5 against 6 and routed
  every plugin: not split. Merge conflicts on the seam files: none. Leaves: none were used (every lead kept its
  task whole), so the measure has no data; later waves keep leaves only where a brief names them. The wave: about
  26 human-days of work (est.) against 38 raw planned for wave 0 and wave 1.

- **The wave's independent review** (Opus, read-only; everything by reading). Checked against the code before acting.
  - *Must fix, taken at once* (agent `cm1/w1-fixes-rust`): 1, the template and revision 8's material columns
    disagree (`uv_transform` unread, one sampler bound for four choices, `VERTEX_COLOR` and
    `NORMAL_MAP_GREEN_DOWN` unread); 2, `MaterialValues::default()` is metallic. With them: 8, a column for the
    dielectric F0 factor (Babylon's is the material's specular intensity), revision 8 amended in place since nothing
    consumes it; 3 and 9, the layout's doc rules (normals are view-space; the colour targets' locations are fixed,
    blur velocity last; jitter in NDC, `view_projection` includes it); 7, `finish` is drawn over the canvas by
    present, never copied (`rgba8unorm` to a `bgra8unorm` surface cannot be copied).
  - *Should fix, taken at once* (agent `cm1/w1-fixes-ts`): 4, a second core-frame surface on a page stayed blank
    for ever (`CoreBusyError` logged, never retried; `viewAllocator` makes tiles and prepared surfaces): it now
    waits for the core and starts; 5, a frame the core refuses, and a failed re-attach, said nothing: one error a
    status; 6, the path guard followed only `load: () => import()` and its comment stripper could hide imports;
    `WorldScan`'s allocation every 30th sync and its warnings kept across a World claimed again.
  - *Into wave 2's briefs:* Chrome quantizes timestamp queries to 100 µs unless its developer flag is on, so a small
    pass reads 0 or 0.1 ms (C9 says so, and the timed rows run with the flag); a timed pass whose encoder is never
    submitted may read its slot's last values (C9: a tag counts only for an encoder that was submitted).
  - *On the smoke spec:* until D23 attaches a present surface the frame has no size and no GPU command but the
    frame's end runs, so the wave 1 spec proves the load, the warnings and no error, not GPU work. It now also fails
    on a WebGPU validation message; D23's case is the GPU proof.
  - *Sound, as read:* the graph against the dispatcher and a replaced device; the timestamp ring's slot rules; the
    surface's lifecycle; the warm-up's drain; the hybrid path unchanged; the row writers' strides.
- **Open, for the owner when it matters (CM2 at the latest):** a page has one core, so one core-frame World draws
  at a time and another waits. Prepared (hidden) Worlds and several Worlds on one page need either a core a World or
  several Worlds in one core; the design does not say which.

## CM1, wave 2 (2026-12-25)

- **The review's fixes, merged** (`cm1/w1-fixes-rust`, `cm1/w1-fixes-ts`; every claim held when the agents
  checked it first). The template applies `uv_transform`, binds a sampler a texture, has `VERTEX_COLOR` and
  `NORMAL_MAP_GREEN_DOWN` variants (400 variants, was 136), a dielectric default, and the new material column
  `f0_factor` (revision 8 amended in place; `ABI_VERSION` `0xd0f4312b`). A surface that finds the core busy
  waits for it; a refused frame says so once a status; the path guard walks every dynamic import of a registering
  file; the World scan allocates nothing and forgets a released World. About 2 and 2.5 human-days.
- **First batch, merged:** F4 light rows (Sonnet; 2.5 human-days against 3 raw), C7b's lists half (1 against 1.5),
  C9 frame stats (2 against 3), C10 Babylon's capture arm (3 against 4; nothing run in a browser yet), D11a′ the
  tone map (2.5 against 2), D23 present (4 against 4.9), F3 the World's rows (2.5 against 8; one Sonnet leaf, the
  LOD rows, reviewed by its lead). Running: C15's host half, and the early starts D1 and D2.
- **What the merges needed from the coordinator.**
  - *Registrations moved to `frame/parts.ts`*, imported where a World's surface is chosen
    (`createRenderSurface.ts`). In `hooks.ts` every test of the surface got the real parts beside its own (a
    one-part slot threw, a row writer ran twice). A test that loads the engine now relies on the engine's parts;
    a test of a surface alone fills the slots. The path guard walks from `parts.ts` too. Cost: `hooks.ts` and
    `parts.ts` are in the main chunk (slots and lambdas; each part's module still loads on demand).
  - *A whole-frame host asks for the core's stages* (`CoreHost.beginFrame`): without it no light list was built
    on a core frame (F4's finding).
  - *Pass timings to the results ring* (C9's Rust half): `passes::timing_tag(frame, name)` in a timed pass's
    tag; `execute_frame` drains the device's timings into `PassTime` records dated by the frame they ran in.
    The colour stub, the tone map and present are timed. On the null device's clock `Graphics.frameStats` reads
    `gpuMs` 0.03 and three passes of 0.01 ms (the placeholder test is real now).
  - *The dispatcher begins the present surface before the passes declare* (`present::begin`: the surface's size
    to the graph, the layout on this device); the surface releases its present surface in the core when its device
    is lost (D23's finding: the core kept a dead entry beside the replacement's).
  - *Tests that met at the merge:* present's tests named the tone map's stub label and counted one pipeline and
    two skipped draws; beside the real tone map they are `tonemap/draw/finish`, two pipelines, and four then two
    skipped draws (the tone map's layout is made in its first `execute`, so it draws from frame 3, present from
    frame 2). The packet test's seed moved with the new column (12, was 11). `cargo fmt -p` reformats files it was
    not asked about: only the changed files were kept.
- **Checks on the merged result** (`4d0b393b1`): Rust 645 pass, 0 fail, 1 ignored, 131 targets, no `^error`;
  module Node tests 39 pass; `build.mjs --check` hash ok; `tsc` clean; Vitest `src/engine/render/core` with the
  surface chooser's test and the path guard 43 files, 295 pass (the whole `src/engine/render` folder with five
  guards ran before F3's merge: 327 files, one failure since fixed). Modules: `myco_render.wasm` 673,462 bytes
  (216,566 brotli), `myco_render_null.wasm` 538,493 (173,965), `myco_render_page.wasm` 50,618 (20,520).
- **The smoke spec on the GPU (Chromium): 2 passed.** The first run in which the core frame issues GPU commands.
  With the switch on the game view is the core's own picture: more than 99% of its pixels black (the scene colour
  cleared, tone-mapped, drawn over the canvas; the control with the switch off shows Babylon's scene), the device
  stays ready, no WebGPU validation message, no error, and `Graphics.frameStats.passMs` has `core / colour`,
  `core / tonemap` and `core / present`. With F3's rows registered the playground's meshes, cameras and lights
  reach the core on a real device and the spec still passes.
  - *Not shown yet:* `gpuMs` above zero. It read 0: a clear and two fullscreen triangles take less than Chrome's
    100 µs rounding. The geometry pass's draws (wave 3) are what it can show; the assertion says so.
  - *Two slips of the spec itself, fixed:* its WebGPU pattern matched Babylon's "WebGPU1 engine" banner; and the
    wrong assumption above.
- **F3's G7 measurement** (null device, 1000 renderers, 3 meshes, 2 cameras, no LOD group): first frame 25 ms, a
  steady frame 0.060 ms for sync and render. With the lists merged its oracle test reads 3 ranges and 7 instances
  for its scene.
- **Carried to later tasks** (each goes into the brief of the task named):
  - *Wave 3, the geometry pass (C7b):* the lists follow a view's layers and `hidden` inputs, not the cull's answer,
    so everything on a camera's layers is drawn (the GPU clips; the picture is right, the time is not): feed the
    cull's answer in. The material uniform is read by the vertex stage (its layout entry is visible to both
    stages). `drawCalls` and `triangles` count only the cascades: the geometry pass counts its own. A mesh
    vertex layout with colours before `VERTEX_COLOR` can be used. The "meshes" row of the cannot-draw table stays
    until the pass draws.
  - *The next layout change (one batch, with wave 3's):* view columns `tone_curve` and a camera's `exposure`
    (the tone map draws AgX with the frame's exposure for every camera; Babylon's are a camera's, and a camera
    with no post component uses no curve, so the playground differs until then); `shadersMade`; a texture
    rotation; the core's LOD answer for scripts (`currentLevel`, "lodCulled", "occluded").
  - *F5 or the light rig:* the default sun and ambient a World with no lights gets; IES peak candela; area lights
    (D9″).
  - *CM2, device loss (C17):* no hook tells a row writer of a replaced device, so mesh bytes are not sent again; a
    waiting surface holds its WebGPU device; the failed re-attach has no test; `CoreRenderHost`'s and
    `coreFeatures`' said-once flags do not reset for the next World.
  - *The surface (coordinator, before the wave's end):* `cpuMs`, `frameMs`, the sync and submit times and the
    sizes in `Graphics.frameStats` come from the surface's own clock and present's size; scripts' visibility
    reads the core's answer (`meshRenderer.ts`, F3's `coreVisibility`).
  - *Present:* a camera's rectangle is `View.rect`; dynamic resolution below 1 is not handled; the null device
    records no viewport or scissor, so no test checks a camera's rectangle on the surface (the maths is unit
    tested). The tone map could take its layout in a `begin` like present's and draw a frame sooner.
  - *C10:* Babylon's scene colour is found by a rule (the largest half-float texture the finish samples), not a
    label; its run needs `npm run build` and an exported playground first.

### Wave 2, second batch and the wave's review (2026-12-25)

- **Merged:** C15's host half (`frame/materialRows.ts`: a material asset's surface columns, written into the rows
  the World's rows make, through the port `materialRunsOf(host).runMade/runFreed`; about 2.5 human-days of C15's 6)
  and D2's first part, started early (the shader composer in `render-shader`: variant keys, layouts from one table,
  contexts, chunks, slot filling, the variant cache; about 6.5 human-days of D2's 17.5; new files only).
- **The coordinator's part:** the surface writes `syncMs`, `prepareMs`, `passesMs`, `cpuMs`, `frameMs` and the
  sizes into `Graphics.frameStats` from its own clock (a test with a controlled clock); the "draws nothing yet"
  warning now says the frame is the cleared one; the material writer's five things are rows of the cannot-draw
  table (the smoke spec failed on a warning that named no task).
- **Checks:** tsc clean; Vitest `render/core/frame` 15 files, 93 pass; `render-shader` 17 targets, 114 pass; the
  modules rebuilt (the same sizes: the composer is not linked into the core yet), hash ok; **smoke spec 2 passed
  on the GPU**.
- **Gaps found, given tasks in wave 3 (the plan's table):** (1) the core has no texture table and no task built
  material textures on the core's path ("C15's texture half", about 5 days, an estimate); (2) the layout items
  waves 1 and 2 collected ("layout revision 9", about 2 days, an estimate).
- **Scripts' visibility** (`LODGroup.currentLevel`, a renderer's `visibility`) stays with the World's own
  visibility service on a core-frame World until the core's LOD answer has an export (layout revision 9).
- **C10's capture run (Edge, playground3d, Ultra, GI off, 2 loads × 2 captures):** all nine targets were captured;
  it ended with 4 problems, all the same: the finish pass samples no `rgba16float` texture, so the scene colour
  was taken from the main pass's upscale output. Babylon against Babylon differs a lot between captures (view
  depth up to 993 apart, 20 % of texels over 1e-5): the scene moves and the jitter differs. Both go to F6 (wave 3):
  the scene colour's rule, and holding the scene still (the clock stopped, the jitter index pinned) before any
  comparison means something.
- **D2's measured cost of linking the composer into the core:** about 121 KB raw, 45 KB gzip (an upper bound);
  composing takes 39 µs a lit variant, 84 µs a geometry variant. A build-time table of the geometry template's
  400 variants would be 9.9 MB of text, so the core composes at first use.
- **The wave's independent review** (a fresh agent, read-only) found two things to fix before wave 3 and five
  lesser ones; sound: the presenter's write after the plan, the timing tags, present's device epochs and sRGB
  decode, the tone map's maths against Babylon's, the surface's waiting, and the hybrid path unchanged with the
  flag clear.
  1. *A material asset's surface kind never reached the row or the batch* (the World's rows took kind, casting,
     cutoff and transparency from the model's surface even under an overriding asset). Fix: the material writer
     resolves, the World's rows ask it (branch `cm1/w2-fixes-ts`).
  2. *The planner and the passes disagreed on where a view draws.* **Ruling for wave 3 (the coordinator's, as
     Babylon and Unreal do for split screen):** the frame's targets are surface-sized and shared by the canvas's
     views; each view draws at its `View.rect` in canvas pixels with a viewport and a scissor, rounded as present
     rounds; a target is cleared once a frame, not once a view. The planner's `View.viewport` stays the dynamic
     resolution's part of a view's rectangle. C7b's brief states it.
  3. The tone map could describe a pipeline with a dead device's layout (it gets a `begin`, as present has);
     the surface ignored a failed attach or configure of the present surface; the light rows' sweep missed a
     leaver when another arrived the same frame; a comment in `parts.ts`; present's failed bind group after
     acquire. (`materialRowsWith` is called by the engine once C15's texture half lands, wave 3.)
  - Later: a new World resets the frame count, so one late timing can be mis-dated; no writer makes a scene view
    (kind 2) yet, and present stamps only camera and preview views.

### Wave 2 closed (2026-12-25)

- **The review's fixes merged** (`cm1/w2-fixes-ts`, about 2.5 human-days; `cm1/w2-fixes-rust`, about 1): the
  material writer resolves a surface's kind, flags and cutoff and the World's rows ask it
  (`MaterialRuns.rowState`, `version`); a failed present attach or configure is said once and retried with a
  growing gap; the light sweep counts the lights given a row; the tone map has a `begin` (it draws from frame 2);
  present gives up an acquired texture when a bind or an encoder is refused (untested: the null device cannot
  refuse one). The coordinator checked the material tests fail on the old source (5 of 5).
- **D1's first part merged at the boundary** (the frame graph: history and persistent textures, culling,
  aliasing, the 36 pass kinds and 13 phases, work types, the internal size, a declared resolve; about 7
  human-days of D1's 15). **A pass whose outputs nobody reads is culled in a frame with a present surface:** the
  geometry pass will be until the colour pass loads its depth (F5), so the coordinator makes the colour stub
  read `depth` at C7b's merge.
- **Checks on the merged result:** modules 682,425 / 547,450 / 50,618 bytes, hash ok; cargo 713 pass, 0 fail, 1
  ignored, 144 targets; module tests 39; tsc clean; Vitest `render/core` and guards 45 files, 318 pass; **smoke
  spec 2 passed on the GPU**.
- **Carried to CM2's device loss (F7):** after a device is replaced, every key of the tone map's old generation
  the pipeline manager asks again fails once and posts an error to the results (the manager should forget a dead
  generation's keys); a blended asset with a depth prepass now casts and sets `DEPTH_PREPASS` as Babylon does,
  and no pass reads that flag yet (CM5).
- **Wave 3 launched** (briefs: `2026-12-core-frame-wave3.md`): C7b, F5's shader half, F10, F6, W1 from
  `9038e71a3`; layout revision 9 and C15's texture half from `414a79fb7`.

## CM1, wave 3 (2026-12-25 and 26)

- **Merged so far** (human-days are the agents' estimates): F5's shader half (`shaders/colour.wgsl`, Babylon's PBR
  terms over the geometry template's surface, a CPU oracle; 2.5), C7b (the geometry pass; 3 against 3.5), F10 (the
  draw log as `diagnostics().draws`; 2), F6 (the reference harness; 6 to 8), W1 (the worker host, CM2's, early;
  4.5; **not reachable**: its switch is not wired). Reported and waiting for layout revision 9's export listing:
  C15's texture half (5 to 6). Running: layout revision 9.
- **What the merges needed (the coordinator):** `GraphState::created(name)`, and the colour pass loads the
  geometry pass's `depth` where that pass is in the frame, so the graph does not cull the geometry pass from a
  presenting frame (test `gbuffer_presenting.rs`); the geometry pass's kind; the draws part registered; two
  expected counts moved (the tone map draws a frame sooner; the geometry pass is the frame's first pass in the
  draw log).
- **Checks:** modules 750,574 / 617,127 / 50,618 bytes (the geometry template's variants are linked in: +68 KB
  raw, +21 KB brotli), hash ok; cargo 734 pass, 0 fail, 1 ignored, 149 targets; module tests 39; harness tests 84;
  tsc clean; Vitest `render/core` and guards 48 files, 338 pass; **smoke spec 2 passed on the GPU** with
  `core / geometry` timed and no validation message.
- **The harness's first run (Edge 159, playground3d, 1280x720, the held scene, 2 loads an arm):** every load ran.
  **Babylon against Babylon is exactly 0 at every target, and core against core is 0:** the scene is held, so
  every difference is real or a convention. **The core's geometry pass drew the playground on the GPU.** Core
  against Babylon: velocity equal (both zero); depth, normal, reflectivity and albedo differ in about 25 % of
  texels because the two sides' targets are upside down to each other; view depth differs everywhere (a clear
  value); scene colour, finish and canvas differ by design until F5 draws. An agent is settling the orientation
  rule from Babylon's own targets and listing the real causes (branch `cm1/f6-conventions`).
- **Found by the draw log:** the tone map skipped a second camera's triangle (its room check counted the fixed
  commands for every view). Layout revision 9 fixes it (it owns the file this wave).
- **Carried:**
  - *F5 (wave 4):* the lit pass needs Babylon's BRDF table as data (Apache 2.0: its notice goes into the
    engine's notices); the ambient term has Babylon's hemispheric specular lobe; the shader's group 3 and its
    64-byte `Lighting` block need constants in `render-shader`; `Surface.f90` is fixed at 1.
  - *The geometry pass:* transmissive and transparent surfaces are not drawn (CM5); per-instance geometry flags
    have no drawable column; per-texture samplers and texture handles are joined when C15's texture half merges
    (`gpu.material_binding`); buffer regrowth has no test.
  - *Material textures:* **no coverage-preserving mips for cutout** (the engine's path has them:
    `coverageBuilder.ts`; a quality item that must match before the cut-over: CM5, or sooner if a capture shows
    it); no downscale past the size limit; mip pipelines are made outside the pipeline manager, so warm-up does
    not count them; `materialRows.ts` must release a row's textures (the coordinator's join at merge).
  - *The draw log:* the pipeline's key needs the manager's `key_of`, and the viewport and scissor need
    `DrawLogEntry` fields (both asked of layout revision 9) and `render-null` recording them (the
    coordinator, after the merges); the null device's log grows while nobody reads it.
  - *The harness:* nothing public pins temporal jitter, so it compares with anti-aliasing off; a developer
    switch for that comes with anti-aliasing (CM6).
  - *The worker (CM2):* wiring the switch `Graphics.renderCore.worker`, the Vite worker entry and a browser
    smoke case; `CoreHost` gained a `packets` option (the page packs instead of planning); the plan's answers
    (visibility) do not come back to the page until W2; a frame skipped while the worker is busy makes the next
    packet a full resync (the alternative, merging packets, is B17's).

### Wave 3, second batch: the last merges and the first comparison (2026-12-26)

- **Merged:** the harness's conventions (`cm1/f6-conventions`: every Babylon target but its canvas is flipped top
  to bottom before it is compared, since Babylon draws its render targets with y turned round; `--compare RUN_DIR`
  re-compares a kept run offline; 90 tool tests), layout revision 9 (`cm1/rev9`, ABI `0xfede68a0`: view
  `tone_curve` and `exposure`, material `uv_rotation`, vertex layouts with a colour, the LOD group's `level`
  and `hidden`, the draw log's viewport and scissor, `shaders_made`, `key_of`, the tone map drawing every
  camera; the View table is full at 32 columns), C15's texture half (`cm1/c15-textures`) and the TypeScript joins
  (`cm1/w3-join-ts`). All seven of wave 3's tasks are in.
- **The first comparison against Babylon** (playground, held scene, Edge): Babylon against Babylon 0 and core
  against core 0 at every target. The geometry pass's differences from Babylon, ranked: (1) **the front face was
  inverted** (back faces drawn, the single-sided ground culled): fixed by the coordinator (`gbuffer.rs`: a plain
  instance is counter-clockwise in framebuffer space, as the cascades pass's unflipped target), expectations
  swapped; (2) view depth cleared to 0 where Babylon clears the far plane (the Rust join); (3) the geometry flags
  0 where Babylon writes receives-decals (the TypeScript join, merged); (4) the Pillar's shader-graph material
  draws the default surface (D6, expected). Depth range, view-space normals, linear albedo and reflectivity and
  velocity already agreed.
- **Checks on the merged whole** (before the joins): cargo 769 pass, 0 fail, 1 ignored, 153 targets; modules
  761,620 / 628,892 / 50,455 bytes, hash ok; then 6 unit tests and 1 module test failed at joins, all expected
  (the tone map's second camera in the draws' expectations, the texture source's Node test, the export lists).
  **After the TypeScript joins:** tsc clean; Vitest `src/engine/render` and the guards 337 files, 2,763 pass,
  0 fail, 1 skipped.
- **Human-days (est.):** layout revision 9: 6 to 7; C15's texture half: 5 to 6; harness conventions: 1; the
  TypeScript joins: 2.
- **Carried:**
  - *Per-mesh geometry flags* need a drawable column `geometryFlags` (u8, written by TS, read an instance by
    the geometry pass; default receives-decals; `MeshRenderer.receiveDecals === false` clears bit 0, the planar
    receiver sets bit 1): the next layout revision. Until then every opaque row writes receives-decals.
  - *uv rotation* is written for a model surface's animated texture transform only (Babylon's builtin material
    never sets it); renderer overrides of `textureTransform.*` are not written to rows; the template does not
    read `uv_rotation` yet.
  - *Exposure:* the view column holds the compensation multiplier; automatic exposure is not modelled (CM6).
  - *Vertex layouts 4 to 7* differ from `api-and-models.md:701`: the design file is corrected at CM1's exit.
  - *The LOD answer* is tested for near, culled and behind only, not against Babylon's level numbers.

### Wave 3, the joins and the second comparison (2026-12-26)

- **Merged:** `cm1/w3-join-rust` (the geometry pass binds each material row's four textures and samplers through
  `gpu.material_binding` and follows them with its variant, with the planned key as the fallback so no draw is
  skipped; view depth cleared to the largest far plane of the views drawn; the null device records a draw's viewport
  and scissor and the draw log carries them with the pipeline's own key; the texture exports listed). About 2
  human-days (est.).
- **Checks:** modules 765,805 / 633,863 / 50,455 bytes, hash ok; cargo workspace 773 pass, 0 fail, 1 ignored, 154
  targets; `render-wasm` with `null-device` 35 pass (the draw log's tests are behind that feature: the workspace
  run does not run them, so the batch runs both); module tests 39 pass; tsc clean; Vitest `src/engine/render`
  and the guards 337 files, 2,763 pass after the draws' test took the pipeline's own key (`tonemap/4`,
  `present/101`) and each camera's rectangle; the smoke spec 2 passed.
- **The second comparison against Babylon** (playground, Edge 159, both stations): **the geometry pass agrees with
  Babylon's to rounding** at depth (at most 4 steps of a 32-bit float), view depth (max 1.5e-4 of a far plane of
  1000 on 0.0013 % of texels), normal (max 7e-4 on under 0.005 % of texels: edges) and velocity (0). Albedo and
  reflectivity differ on 0.52 % and 0.65 % of texels: the difference image is the Pillar alone, whose shader-graph
  material the core draws as the default surface (D6). The colour, finish and canvas rows differ by design until F5.
- **Carried:** the group cache in `gpu/mod.rs` is a fixed 128 slots (a frame of more than about 120 distinct
  texture sets would allocate): it should follow `capacities.materials`; the texture table's mip draws log key 0
  and pass name 0; the textured variant appears 1 to 3 frames after its texture is whole.

### Wave 3's review (2026-12-26)

An independent reviewer (read only) on where the pieces meet. **Must fix:**

1. **A cutout drew as a solid card while its base texture was not bound** (the fallback texel is 1 and a cutout's
   base alpha is forced to 1, so nothing was discarded): while a texture streams, on the frame it becomes whole
   with its pipeline not ready, after a device loss. *Ruling:* a cutout draw whose base texture is asked for and
   not bound is skipped and counted; an opaque draw keeps the fallback (as a streaming engine shows a low level).
2. **Cameras whose rectangles overlap share one depth buffer and one set of G-buffers** (the wave 2 ruling's hole:
   a minimap or overlay over a full-screen camera; Babylon gives each camera its own targets). *Ruling for CM1:*
   the World says so (cannot-draw row `overlappingCameras`); **targets a camera when rectangles overlap is a CM2
   task** (a scissored clear a view is not enough: the first camera's later passes would read the second's
   G-buffer in the overlap).
3. **What must move for one plan and two passes** (wave 4): the layouts and their generation, the records, the
   material groups and the maps after binding leave the geometry pass for a shared module; `Draw` keeps its local
   value and each pass its own slots; the colour pass's keys carry the shared layout generation. In F5's brief.

**Should fix in CM1 (all assigned):** `texture_write` without a device dropped the bytes for good (it answers a
status now and the host offers them again); `uv_rotation` written and never read; vertex layouts 4 to 7 read with
the wrong stride, and vertex colours dropped silently (cannot-draw row `vertexColours`, CM3); samplers that do not
match Babylon's (mirror, point with mips, linear without); two test-only members (`materialTexturesOf`,
`GpuContext::textures_allocated`); the tone map's viewport not rounded or scissored as the ruling says (one
rounding function in `passes/rect.rs`); the group cache's fixed 128 slots.

**Later:** view depth is `R32Float`, so a filtered sample of it needs `float32-filterable` (CM2, SSAO);
`Rg16Float` velocity drops the reactive value (CM6); cutout textures get box mips, not ADR 0760's
coverage-preserving mips or ADR 0766's dilation (must match before the cut-over: CM5 or sooner).

**Found sound:** the binding indices and fallback kinds, sRGB against linear a slot, no stale view after a free,
take-before-release and a release mid-decode, the draw log's decode and its absence from the default build, the
visibility port (nothing of the core frame loaded by `meshRenderer.ts`), no Babylon import under `render/core/`,
allocation-free plan and execute, no panic reachable from host input, mirrored normals and velocity. **The View
table is full at 32 columns and needs no split:** later per-view inputs go to `ViewParams` (15 of 32 used).

### Wave 3 closed (2026-12-26)

- **The review's fixes merged:** `cm1/w3-review-host` (the cannot-draw rows `overlappingCameras` and
  `vertexColours`, detected by the World scan; overlap is judged on the cameras' viewport rectangles, not on
  rounded pixels: the scan has no pixel grid) and `cm1/w3-review-core` (a cutout whose base texture is asked for
  and not bound is skipped and counted; `uv_rotation` applied as Babylon's `wAng`, rotate then scale then offset;
  all eight vertex layouts and the colour at location 3 when the material asks; `texture_write` answers 1 or 0 and
  the host offers a refused level again each frame; sixteen samplers with Babylon's mapping and the mirror wrap
  (`material_sampler::MIRROR`, added to revision 9 in place: ABI `0xffbc4a4b`); `passes/rect.rs` `view_pixels`,
  the one rounding of a view's rectangle, used by the geometry pass, the tone map and present; the group cache
  sized from the materials; `materialTexturesOf`, `TextureTable::live` and `textures_allocated` removed). The
  review's ninth point (an image changed in place is not decoded again) is not a difference from Babylon's path:
  both miss it until the surface is remade (an owner item, below).
- **F5's first piece merged early** (`cm1/f5a-data`): `render_shader::colour` (group 3's bindings, the `Lighting`
  block's offsets, `pack_lighting`) and Babylon's BRDF table as committed data (`native/render/data/
  environment_brdf.bin`, 256 by 256 `Rgba16Float`, 524,288 bytes once a pass includes it; made and checked by
  `tools/environment-brdf/make.mjs`; noticed in `THIRD_PARTY_NOTICES.md`). The coordinator added `*.bin` to the
  module's source hash (build script, `source_hash.rs`, `sourceHash.test.ts`).
- **Checks at the close:** modules 766,608 / 634,602 / 50,455 bytes (245,953 brotli for the GPU build), hash ok;
  cargo workspace 798 pass, 0 fail, 1 ignored, 156 targets; `render-wasm` with `null-device` 37 pass; node tests
  (module, page parity, the BRDF tool, the harness) 132 pass; the BRDF data matches the installed Babylon; tsc
  clean; Vitest `src/engine/render` and the guards 337 files, 2,773 pass, 1 skipped; the smoke spec 2 passed.
- **Human-days (est.), wave 3 whole:** F5's shader half 2.5; C7b 3; F10 2; F6 6 to 8; W1 4.5; C15's texture half 5
  to 6; layout revision 9 6 to 7; harness conventions 1; the joins 2 and 2; the review's fixes 2.5 and about 0.5;
  F5's data 1.5. About 39 to 43 against the plan's 33.5 for the wave's tasks (the joins and the review's fixes
  are the difference).
- **Carried:**
  - *CM2:* targets a camera when rectangles overlap; a filtered sample of `R32Float` view depth.
  - *Open, small:* `gpu/textures.rs`'s comment that the texture formats are not in `render-abi` is stale and
    `materialTextures.ts` mirrors them by hand; a model texture with a project path shares its key with the asset
    path, so the first made chooses the mip count; `colour.wgsl`'s comment on the BRDF table's channels (F5's).
  - *Not run on a GPU yet:* uv rotation, the mirror wrap, the cutout skip (the harness has no sample with them:
    CM1's exit adds a sample or says so).
  - *Owner item:* an image edited in place under the same path is not shown until its surface is remade, on
    Babylon's path and the core's alike.

## CM1, wave 4 (2026-12-26)

### F5 merged: the first lit picture

- **Merged:** `cm1/f5-colour` (`passes/scene.rs`: the draw plan, the records, layouts 0 to 2 and the material
  groups, planned once and prepared once whichever scene pass runs first; `passes/gbuffer.rs` the geometry pass
  alone; `passes/colour.rs`: the lit draws with depth Equal and no depth write against the geometry pass's depth,
  group 3's `Lighting` block from the light rows or Babylon's default rig, Babylon's BRDF table written once a
  device, each view's background filled in its rectangle). About 4 to 5 human-days (est.).
- **The coordinator's joins:** the project's background reaches `FrameSettings.clear_color` (`CoreHost.frame`'s
  clock, parsed in `CoreSurface` only when it changes); the `meshes` row left the cannot-draw table and the
  surface's "draws no geometry yet" warning went; the smoke spec expects a lit canvas, not a black one.
- **Checks:** modules **1,332,404** / 1,200,408 / 50,455 bytes (319,825 brotli for the GPU build: the BRDF table
  is 524,288 of the growth, the pass about 45,000; no gate in `build.mjs` is crossed), hash ok; cargo workspace
  811 pass, 0 fail, 1 ignored, 158 targets; `render-wasm` with `null-device` 37; node tests 132; tsc clean;
  Vitest `src/engine/render` 5 failures, all in `draws.test.ts` (the colour pass now draws a fill: expected,
  fixed with the clear's fix below); the smoke spec failed on its black-canvas check (the canvas is lit) and is
  updated.
- **The first lit comparison** (playground, Edge): the picture is right in shape, light direction and material;
  it is not equal. Measured in the HDR scene colour:
  - *The background:* Babylon holds (0.3486, 0.5664, 0.8120) for the project's `#9ec5e8`, which is the sRGB
    numbers raised to 2.2; the core wrote them raw. A defect (the review had read both as raw): assigned.
  - *Lit surfaces are darker on the core* (the ground 0.13 against 0.25, a crate 0.21 against 0.31): Babylon's
    path lights a World with no environment map by the studio room (image-based light, CM4) and the playground
    has a point light (CM4), bloom, ambient occlusion and a vignette (CM6). The comparison cannot separate these
    from a defect in the direct light, so **a fixture project whose Babylon picture uses only what CM1 draws** is
    being built for the exit check (`tools/render-core-frame/fixtures/basic3d`).
  - *The Pillar* is the default surface (its shader-graph material, D6).
- **Wave 4's review** (independent, read only). The lit maths checked term by term against Babylon 9.32 and found
  the same (EON diffuse, GGX with the height-correlated visibility, Schlick, specular anti-aliasing, the
  hemispheric light and its specular lobe, the energy factor from the BRDF table on the specular alone, emissive
  last); the light inputs, the shared plan, depth Equal (one `@invariant` position expression with no define on
  its path) and the BRDF decode sound. **Must fix (all silent gaps, assigned):** transparent materials skipped
  with no warning; the studio room's light missing and not said; a second directional light dropped; per-renderer
  material overrides ignored; lightmaps and baked lights. **Should fix:** light layers not applied (rows with a
  mask of 0 are passed over now; a row says the rest); the default sun ignores the sky's sun and the default rig's
  condition differs for area-light-only and lightmapped Worlds (CM4, with the sky and the lights); the editor's
  background colour (CM8); three test-only constants in `render_shader::colour` (assigned). **Later:** the
  shader slot in the position path must be filled identically in both scene passes or Equal fails (D5a); physical
  materials' F90 (D4).

### Wave 4's fix round and the lit comparison on the fixture

- **Merged:** `cm1/f5-fixes-core` (the clear colour and each fill are written to the power 2.2, as Babylon's clear
  task writes them, `clearTextureTask.js` 83 to 85 with `convertColorToLinearSpace`; the pass clears to transparent
  black behind and beside the views, which is what Babylon's path leaves where no camera draws; a light row whose
  mask is 0 lights nothing but still counts as a light for the default rig, as on Babylon's path; the three
  test-only constants left `render_shader::colour`; about 1.5 human-days, est.), `cm1/f5-fixes-host` (seven
  cannot-draw rows, each said once a World: `transparentMaterials` CM5, `studioLight` CM4,
  `extraDirectionalLights` CM4, `materialOverrides` CM5, `lightmaps` CM4, `lightLayers` CM4,
  `materialVariants` CM5; the table holds 60 rows; about 2 human-days, est.), `cm1/harness-basic` (the fixture
  project `tools/render-core-frame/fixtures/basic3d`, written by `basic3d.mjs`, and `--project`; about 3
  human-days, est.).
- **The coordinator's fixes:** thin glass resolves as a blended surface on the core's path, as Babylon's builtin
  material resolves it (`materialRows.ts` `assetSurface`: it was written as an opaque row; the agent found it);
  the stub frame's clear test; `draws.test.ts` expects the first camera's background fill; **the normal map's
  frame** (below).
- **The fixture** (38 renderers: roughness and metalness steps, each texture slot with mips off and on, tiling, a
  point filter, a two-sided cutout seen from both sides, the three wrap modes, a mirrored scale, grazing surfaces;
  the studio room's light off through the scene's own `Environment` at intensity 0, no post, one sun and an
  ambient) **against Babylon, Edge, both stations** (`docs/design/0827-render-core/cm1-data/`):
  - *Found and fixed:* a normal map's bumps were turned inside out. Babylon draws its targets the other way up, so
    its `dFdy` runs against the core's and the cotangent frame's x and y came out negated (a flat texel gave
    +0.004 on Babylon and -0.004 on the core). `geometry.wgsl` negates the y derivative where its direction is
    read (the frame and the face normal of a mesh with no normals). After it the normal target differs on 5 texels
    of silhouette (0.26 % over 1e-5, all under 0.007 but those).
  - *Equal:* every surface with no colour texture: the spheres, the floor, the plain and mirrored cubes, the
    metal-roughness map, the normal map, the background (the HDR scene colour differs by more than 0.001 on no
    texel of these but a few of the sharpest highlights' edges). Velocity 0; depth and view depth as wave 3 left
    them.
  - *Different by decision (the coordinator's, to revert: sample colour textures as unorm and decode with
    `pow(c, 2.2)` in `geometry.wgsl`):* **colour textures** (base colour and emissive). Babylon's builtin
    materials sample them undecoded, filter in gamma space and decode with `pow(c, 2.2)`
    (`materialResolution.ts` `textureLoad`: `decode: "shader"`); the core binds them as sRGB formats, so
    the GPU decodes exactly and filters in linear light, which is what Unreal and Unity do and what the engine's
    own shader graphs already do on Babylon's path (`decode: "srgb"`). Measured: albedo within 2 levels of 255
    on 6.4 % of texels (the flat texels: 195 against 194, 4 against 5, as the two curves give for texels 226 and
    38), more at texel edges and in the mip-mapped copies (1 %). The cut-over therefore changes a textured
    builtin material's picture by up to 2 levels and removes the dark fringe of gamma-space filtering.
  - *Different, named:* the mip-mapped copies (the core's box filter in linear light against Babylon's chain), the
    cutout card's mips (no coverage-keeping mips on the core yet: carried, before the cut-over).
  - Whole picture: MAE 0.58 levels, 2.5 % of pixels over 8 levels (the edges of colour texels), from 19 levels and
    52 % before the fixes.
- **ADR 0743's check** on the captures of both projects and both stations: of 204,717 to 471,457 texels the
  geometry pass drew, **0** were left at the clear colour by the colour pass, and 0 were lit without geometry.
- **The playground** after the fixes: the background is equal; 22 % of texels differ (every lit surface: the studio
  room's light, the point light, bloom, ambient occlusion and the vignette, each said by a cannot-draw row; the
  Pillar's shader graph).
- **A build note:** `npm run build` ran out of memory in Node's default heap once (the typecheck step); with
  `NODE_OPTIONS=--max-old-space-size=8192` it builds. Playwright empties `test-results/` when it starts, so
  the harness's output is copied out before a spec runs.

### CM1's exit (2026-12-26)

- **Checks, on a quiet machine:** modules 1,333,066 / 1,201,058 / 50,455 bytes (320,865 brotli), hash ok; cargo
  workspace **816 pass, 0 fail**, 1 ignored, 158 targets; `render-wasm` with `null-device` 37; node tests 140;
  the BRDF table matches the installed Babylon; tsc clean; **`npm test` 2,031 files, 20,157 pass**, 8 skipped,
  1 todo (the baseline was 2,006 files, 19,971); the smoke spec 2 of 2.
- **The isolation run (C26):** the game and the editor run with the core's 8 files deleted (4.91 MB of the
  editor's 364 MB) and every switch off: frames step, no console error, no failed request.
- **The exported build with the switch on:** the harness's core arm is the exported player with
  `Graphics.renderCore.frame` on, on both projects; every load ran.
- **Both browser projects, every default off.** *Regular:* 315 pass, 1 skipped, **1 failed**:
  `lod-fade.spec.ts:92` (the crossfade's silhouette at 0.1 s is 4,653 to 4,728 pixels against a floor of about
  4,725). **Not CM1's:** run alone, one worker, it fails 5 of 5 on `master` (`891e3c2c0`, a scratch worktree)
  and 3 of 5 here; nothing CM1 changed reaches Babylon's crossfade with the switches off. It passed in the
  baseline run by a few pixels. An open item for the owner (a floor a few pixels too tight, or a real thinning of
  the fade's first frames: not looked into). *Slow:* 52 pass, 5 fail, 2 on their retry, 4 not run, as the
  baseline but for which render bench case fails: `lighting.spec.ts:59`, `navsample.spec.ts:60`,
  `techdemo-sample.spec.ts:146`, `ui-css.spec.ts:717` as before; `render-bench` forest-auto-lod failed and
  forest-thin passed on its retry (the baseline had forest-thin failing: the same assertion, a reading with
  triangles and no draw calls, on either case from run to run); `export.spec.ts:449` passed on its retry.
- **Night City, four views (scene, yaw 90, 180, -90), geometry outputs:** depth differs on 0 to 0.0065 % of texels
  (silhouettes), velocity 0, reflectivity on about 0.01 %, the normal's xyz equal where sampled; the albedo on 9 to
  13 % (colour textures: the decode and the mips, as on the fixture). **One named difference:** the geometry flags
  in the normal's alpha read 3 on Babylon and 1 on the core over 98 % of the frame: the planar-receiver bit
  (`geometryFlags.ts` `GEOMETRY_FLAG_PLANAR_RECEIVER`), which belongs with planar reflections (cannot-draw row
  `planarReflections`, D13) and the per-mesh geometry flags column already carried. The lit targets differ
  everywhere (the sky, fog, local lights, the environment, post: CM3 to CM6), and Babylon against Babylon is not
  still there in colour (something animates while the clock is held: looked into when Night City is first judged
  lit, CM4). Night City draws on the core without an error.
- **Human-days, wave 4 whole (est.):** F5's pass 4 to 5, the core fixes 1.5, the host rows 2, the fixture 3, the
  coordinator's joins and fixes about 1.5: about 12 to 13 against the plan's 5 (3 of F5 and 2 of exit). CM1 whole,
  from the waves' entries: about 95 to 105 against the table's 77.4 raw days.
- **Carried into CM2** (its plan: `2026-12-core-frame-cm2.md`): the worker's switch, a camera's own targets where
  rectangles overlap, view depth without `float32-filterable`, the lost-device items. **Carried further:**
  coverage-keeping mips for cutouts (before the cut-over), per-mesh geometry flags, renderer overrides of the
  texture transform, auto exposure (CM6), the default sun from the sky and the default rig's condition (CM4), the
  editor's background (CM8), the reactive value in velocity (CM6).

- **CM1 is on local `master`** (`f1e9a7784`, a fast-forward; nothing pushed).

## CM2 (from 2026-12-26)

- **Planned** (`2026-12-core-frame-cm2.md`, from a read-only inventory of the tasks against the code): the seams
  S0a to S0c, two waves, rulings R78 to R85.
- **S0c merged** (the worker's switch; one Sonnet agent, about 1 human-day, est.): `Graphics.renderCore.worker`
  (off by default, not saved, read when a World's renderer is made, nothing without `frame`; ADR 0834 decision 7,
  a developer switch as ADR 0829's are), `createRenderSurface.ts` making a `WorkerSurface` with a fallback to the
  page and one warning where the browser cannot host it, the worker entry in the player's and the engine's Vite
  configs, the background in the worker's clock (the packet already carried `FrameSettings` whole: the page's
  clock lacked the colour), a third smoke case (not run yet). **Left for W5′:** the fallback when a worker fails
  to start after its canvas was handed over leaves input on a removed canvas (`CoreSurface` needs to adopt a
  canvas).
- **S0b merged** (the device and the graph learn layers; one Opus agent, about 3 human-days, est.): layer, mip and
  cube-face views and a texture-to-texture copy in the device trait (wgpu, the null device logging them), the graph's
  `Subresource`, copy passes and `graph::copy`, a persistent texture kept through frames no pass uses it, the shadow
  targets' names (`shadow.cascades` and its saved layers, `shadow.spot`, `shadow.point` with its depth and saved
  layers), `Caps.float32_filterable`. Noted: 4,096² × 16 layers of `Depth32Float` is 1 GiB on the top tier with four
  cascaded suns, as Babylon's path allocates.
- **S0a merged** (layout revision 10 and the stubs; one Opus agent, about 4 human-days, est.): ABI `0xfa850107`; the
  pass and cascade view rows written by both sides (the host's on the hybrid, the plan's on the core frame),
  `graph_target`, cascade `split`, `PlanSummary.cascade_count`, the tier's shadow settings in `FrameSettings`,
  `max_frames_in_flight`, `tier_flags::SOFT_SHADOWS`, `light_flags::CASCADED`, pass names 16 to 79 as `shadow<i>`;
  pass ids 5 and 6 with stubs before the geometry pass (CM1's four passes are now indices 2 to 5); group 3's `Shadows`
  block (1,616 bytes, four lights) with the depth array and two samplers, bound to a 1 × 1 fallback.
- **The seams' check batch:** modules 1,345,477 / 1,214,213 / 50,522 bytes, hash ok; cargo 853 pass, 0 fail, 162
  targets; null-device 37; node 164; tsc clean; Vitest render and guards 2,798. **The smoke spec 3 of 3: the worker's
  case passed on its first run** (a played World's core frame in a worker, the canvas lit, no error), and the
  fallback depth array binds on a GPU.
- **W8′ merged with W10's script** (one Opus agent, about 1.5 human-days, est.): the exported player already ships
  the worker's chunk with its own glue and the shared wasm, found relative to the chunk; no header is needed (no
  shared memory); a node check of a built export and `tools/render-core-frame/worker-build.mjs`. Not run in a browser
  on an export yet (wave 3).
- **Rulings at wave 1's launch:** **R86** the cache's decisions are the plan's (F8 writes the save, restore and
  redraw rows from a port of `cachedCascade.ts`; C17 performs them): amends R82. **R87** a pass module performs the
  copy passes it declares; the dispatcher performs none for a pass with a module. **R88** a task F8h (one Sonnet
  agent) writes the host's new frame settings, the cascaded flag and the shadow pass names. **R89** D1b is the single
  writer of `passes/mod.rs` and the device crates this wave.
- **ADR 0835 proposed** for the `worker` switch (built, off by default; the owner accepts or it is removed).
- **Wave 1 running (nine agents):** F7, H1, F9 (from `241e1525e`), F8, C17, D1b, V1, W4′ with W9′, F8h (from
  `ce06be127`).

### CM2, wave 1 merged (2026-12-26 to 27)

Human-days are estimates of a person's time, not agent time.

- **F9, the timing station** (about 4): two Worlds in one page through what the engine has (`engine.createWorld`,
  `_attachView`, `_freezeWorld`), no engine change; ABBA blocks of 60 frames, 15 settle frames, a Babylon A/A and the
  A/B run both ways (the core cannot sit in both slots: one core a page), a fallback by page loads. **Not run yet.**
- **H1, the harness's shadow maps** (about 2): layers found by GPU label on both sides, each layer's state (redrawn,
  restored, left) read from the GPU calls seen, a cache sequence driven through the public API, the `shadows3d`
  fixture. **Run once: Babylon's side captures 10 layers, the sequence shows all three states, equal across loads.**
- **F7, a lost device** (about 4) **and its fix** (about 1.5): three gaps closed (old-generation pipelines were asked
  again and raised core error 7; mesh bytes and texture levels were never sent again). The smoke case then found
  what the null device could not: in the first frame on a new device the scene passes asked keys of the dead
  layouts. Fixed (`Pipelines::request_on` with the layouts' epoch), and **the null device now refuses a dead or
  foreign layout**, so this class fails in unit tests.
- **F8h, the host's shadow inputs** (about 1; Sonnet): the tier's settings, the cascaded flag by a rule now shared
  with Babylon's path (`render/lights/cascadedLights.ts`), the lights' shadow columns, `shadow_distance` always
  written, pass names `core / shadow<i>`. Left: Babylon lowers the cascaded lights to 1 on a device with few
  inter-stage variables; the core host does not.
- **D1b, the graph's rest** (about 5): the dispatcher follows the graph's order (a module runs once at its first
  running pass; one that declared nothing does not run), buffers, the resolve target, a resource's instance per view.
- **W4′ with W9′** (about 6): at most two frames in flight (the design's figure, Unreal's and Unity's practice), the
  worker draws one frame an animation frame and answers after the GPU finished, a waiting frame does no work on the
  page; resize carried with a frame so no stretched or cleared buffer shows; input needed no change. `workerMs` is
  in diagnostics, not `frameStats` (a public key needs a record).
- **V1, a camera's own targets** (about 2.5): an overlapping canvas view draws into targets of its rectangle's size
  and the present composes in camera order; split screen shares. **Run on a GPU on `cameras3d`: both insets draw.**
  Left for the follow-up (V1b, running): the rectangle's rounding is a pixel off Babylon's, the no-background
  overlay is 13 % wider than Babylon's (one side projects with the canvas's aspect), the cap of four, the warning.
- **C17, the cascade pass** (about 4) **and F8, the plan's shadow stage** (about 5): F8's matrices and splits equal
  Babylon's bit for bit on 39 oracle cases (it ported Babylon's f32 matrix operations and fdlibm `pow` to get
  there); the cache's rules ported. C17 found the contract's header had kinds 5 and 6 swapped against the ABI (both
  followed the ABI). **Merged together, 10 of C17's 11 tests fail** (its hand-written rows against the plan that now
  owns them): the join task J1 is running, with the device epoch reaching the plan a frame late and the
  moving-casters feed a frame late.
- **Checks through the wave:** each merge batch green but for the lost-device case until its fix; modules now
  1,475,238 / 1,344,870 / 50,522 bytes (the plan's shadow stage and the cascade pass added about 106 KB).
- **A recurring flake under load:** `coreFrameWorld.test.ts` "runs 100 frames" (three agents saw it once each) and
  the steady-frame allocation tests (`meshesSteadyFrame`, `lightRows`): they pass alone. A second milestone end
  with them makes them a work item.
- **Wave 2 running:** J1 (the shadow join), V1b with C-f, W5′, W2. **Waiting on J1:** C7a, D7′.
- **Not cleaned up:** the worktrees and branches of the last three merged agents (a broad branch delete was refused;
  nothing was deleted). They are merged and can be removed.

### CM2, wave 2 (2026-12-27)

- **Check batch on wave 1 merged:** cargo 938 pass and the 10 known failures in `shadows_pass`; null-device 37;
  typecheck clean; Vitest render and guards 2,811 pass. **Smoke spec 6 of 6 on a GPU**: the lost device recovers with
  no error (F7b's fix holds), the worker's resize and pointer cases pass on their first run.
- **J1, the shadow join** (about 2.5), merged: the 10 failures were the tests' own (no `MAIN` view, so the plan
  wrote no cascade); they now drive the pass through the plan. Real disagreements it fixed: a draw the pass skips
  (pipeline not ready, mesh missing, cutout unbound) left a layer cached empty: the pass now tells the plan to forget
  it (Babylon's `drew(false)`); the plan read caster rows a core frame never sets, so it never saw a mover; the
  device epoch reaches the plan at attach; the feed's timing equals Babylon's frame by frame. Cargo 952 pass, 0 fail.
- **V1b with C-f** (about 2.5), merged: Babylon floors a rectangle's x, y, width and height each and rounds a
  camera's texture size; the core does the same. **The 13 % difference is a defect in Babylon's path:** it works out a
  camera's projection before its target is bound, so every camera after the first projects with the canvas's aspect
  (`cameraRig.ts` 297 to 307 never sets a perspective camera's aspect). The core is right and stays; the fixture's
  README records the expected difference. Own sets: six (the graph's 64 resources a frame are the limit). The
  `overlappingCameras` warning is retired. View depth is `R16Float` without `float32-filterable`.
- **A host gap, coordinator's fix:** the host never wrote `FrameSettings.shadow_quality`, so the plan would write no
  shadow row on a real World. Written now (`lightRows.ts` `tierShadows`). The steady-frame allocation test caught
  that the first form made a number object a frame (a value read from a table of constants is boxed in the field; an
  integer coercion fixed it): these tests are real, not noise.
- **W5′, worker restart** (about 4.5), merged: a device lost in the worker recovers there and the page follows
  (`deviceState`, frames in flight dropped, a full resync); an `error`, a failure after presenting, or 600 silent
  page frames restart the worker, three times in a row at most, then the page's own surface. A transferred canvas
  cannot be transferred again and input's listeners cannot move, so a new worker draws on a canvas laid over the
  page's. **Smoke spec 9 of 9 on a GPU**, its three new cases included.
- **W2, the page module** (about 3), merged: a worker page loads `myco_render_page.wasm` (83,617 bytes) in place of
  a whole core (1,475,238). `render-page` compiles the core's `scene` source by path: a hidden coupling, a
  `render-scene` crate is the fix (recorded, not done).
- **H2, the harness's per-camera targets** (about 1.5), merged; the run on `cameras3d` is in progress.
- **Ruling R90: task W11, bytes to the worker.** W2's inventory showed a World's mesh bytes and texture levels never
  reach the worker's core and the LOD and visibility answers never come back: **a worker frame draws its background
  only**, and the smoke case ("not mostly black") could not tell. No task in the plan covered it. W11 (Opus, about
  3 days, an estimate) is running: bytes across, answers back in `framed`, the smoke case made to see meshes.
- **The harness on `shadows3d`, both renderers: the core draws no shadow map on a real World** (four passes a
  frame, no `shadow.cascades` texture, nothing said), though the unit tests pass end to end. Task J2 (Opus) is
  finding what the host does not write; its first deliverable is a failing host test.
- **J2, shadows on a real World** (about 1.5), merged: five causes, all the host's, all one place
  (`lightRows.ts` `shadowRoom`): the pass table had no room for the casters' row and the shadow passes, no
  cascade view table was asked for, the instance and range lists had room for the views only, the casters' feed had
  none, and `settle_frames` was never written. The plan drops what does not fit without a word: **a table too
  short for the plan's rows should be said** (a follow-up). Its test plays a World like the fixture on the null build.
- **D7′, shadow filtering** (about 4), merged: Babylon's `computeShadowWithCSMPCF1/3/5` and PCSS ported line for
  line, chosen by uniform branches (no new pipeline), the blend into the next cascade, the fall-off; biases applied
  once, at the draw; the `sunShadows` warning retired. Only the sun is shadowed (the colour shader lights only the
  sun until the light lists, CM4).
- **C7a, local shadow maps** (about 3.5), merged: a spot map (depth) and a point light's six faces (normalised
  distance in red, its own depth buffer), the face cache with a keep pass, movers over a restored face by a discard
  against the cache layer (the device has no min blend). Nothing samples them until CM4.
- **Check batch on all of that:** cargo 994 pass, 0 fail, 177 targets; null-device 37; typecheck clean; Vitest render
  and guards 2,827 pass. Modules 1,535,595 / 1,404,993 / 83,617 bytes.
- **The harness on `shadows3d`, both renderers, on a GPU: the lit, shadowed picture agrees with Babylon's:** canvas
  MAE 0.019 levels of 255, 0.07 % of pixels over 8 levels, the core equal to itself across loads
  (`cm2-data/shadows3d-core.png`, `shadows3d-babylon.png`, `report-shadows3d.txt`). The spot map: mean 1.5e-4,
  1.8 % of texels over 1e-5. The cascade layers compare as a top-bottom mirror because the harness turned Babylon's
  and the core stores a map as Babylon does: a harness assumption, being corrected (H3), with the unused layers of
  the 16-layer array and the cache sequence's detail. The cache states agreed at drawn, enter and settled on the
  first run; the restore step needs H3's longer sequence to judge.
- **W11, bytes to the worker** (about 3.5), merged: mesh bytes and texture levels are copied once at the page
  module's commit and ride the frame message that names them (transferred), applied before the frame begins; texture
  handles are mapped (two allocators can fall out of step after a restart); sent again after a device replacement or
  a restart; the LOD and visibility answers come back in `framed` (a lag of one to two page frames; the page path has
  none: a script reading `LODGroup.currentLevel` sees it later). Protocol 4. The core has no `mesh_free`: a freed
  mesh's buffers live until its row is reused (a follow-up export). The worker smoke case now requires 5 % of pixels
  away from the clear colour.
- **H3, the harness's shadow assumptions** (about 2), merged: maps compared as stored, layers named by slot, point
  faces paired, repeated sequence steps with each layer's passes, warnings listed.
- **The smoke spec after W11: the page path's lost-device case fails** (core error 7 on a key of the cascade pass):
  shadows draw on a real World since J2, and the shadow passes ask their keys without their layouts' epoch, the class
  F7b fixed for the scene passes. The independent review found the same.
- **The independent review of CM2** (a fresh agent, read only), nine findings:
  1. **Defect:** a casting directional light that is not cascaded gets no map: the Low tier's sun (one cascade) and
     every casting sun past the tier's cascaded lights. Babylon gives each a plain map. The design puts plain maps in
     this milestone's scope; no task had it. **Ruling R91: task C18, plain directional maps** (plan, pass, receiver,
     lookup), after R1.
  2. **Defect:** the host reserves no list room for the local lights' casters; the stage truncates silently and the
     faces are cached empty. (R1)
  3. **Defect:** past the graph's 64 passes the frame fails and the cache keeps layers never drawn. (R1)
  4. **Defect:** the lost-device keys above. (R1)
  5, 6. **Test gaps:** no lost-device test with a casting light; the host shadow test checks local rows by kind only
     and runs no one-cascade tier. (R1)
  7. **Risk:** the worker's hang watchdog counts 600 page frames: 2.5 s at 240 Hz against a 10 s budget. (R3: a
     duration on the page's clock with a minimum of frames)
  8. **Risk:** the laid-over canvas follows the page canvas only on a resize or a style change. (R3)
  9. **Risk:** a spot light with no range takes the camera's near and far, which may be 0 and 0. (C18's plan work)
  Sound, as read: the layer index, the sun's shadow found by light row, the plan's signature resetting every cache
  on a light change, restores after a lost device, the worker's handlers and ids across restarts, own sets past six.
  Not reached: the page path's re-send, `render-page`, the tone map and present with own sets, the `R16Float`
  fallback, cached layers across a render-origin move, pacing's meaning for `Time`.
- **R3 merged** (Sonnet, about 1.5): the watchdog is `HANG_MS` = 10 s of shown, unanswered time on the page's clock
  **and** at least `HANG_MIN_FRAMES` = 120 stalled page frames (one long page stall or a debugger pause is one frame,
  not a hang); the laid-over canvas is put on the page canvas's box at the top of each page frame's `sync` (two
  layout reads, a style written only when it changed). Not seen in a browser yet: sub-pixel drift (`offsetLeft` is
  whole CSS pixels), a transform on an ancestor, fullscreen on the page canvas itself.
- **A worker test failed in file order after R3's merge** (`a worker that lasted no longer counts…`: "the render
  core is already in use"). Not the product: the test file's fake workers share this process's one core where a
  browser's worker has its own module, and a worker told to `dispose` at one test's end was still letting go when
  the next test started (the new tests changed which test came before). The file's `afterEach` now waits for each
  fake worker's core to let go. 79 of 79 twice. **Lesson for briefs:** an agent's "already order-dependent at the
  base" is checked on the base before it is believed (it was not: the file passed whole at the base).
- **The shadow fixture on a GPU after H3** (`cm2-data/report-shadows3d.txt`, difference images beside it), the
  sequence `drawn,enter,restore,restore,restore,next,still,settled`:
  - **Cascades 0 and 1 equal Babylon's bit for bit**, and their cache states agree at every step (left; redrawn and
    saved with the movers over it; restored with the movers over it; left again once settled). The restore-step
    difference of the earlier run was the harness's.
  - **Cascades 2 and 3:** 1,145 and 111 texels of 1,048,576 differ: the core draws five and six small casters Babylon
    leaves out (the local bay's, behind the camera). Cause, read in the code: Babylon's caster list also tests the
    view's sides the light does not shine in through (`shadowCulling.ts` `shadowedSides`, 2 m out); the plan writes
    a cascade's six box planes only (`render-plan/src/shadows/mod.rs` 516, 910). Same picture, more draws. **R92,
    task C19.**
  - **The spot map** is equal wherever both sides drew it in the armed frame. At the first station Babylon's reads
    1.0 everywhere while "left" and the core's holds its casters: Babylon's side to explain (a light whose reach is
    out of the view may not be drawn until something moves in it), not the core's.
  - **The point light's +X face is empty in the core through the sequence** (all 1.0 where Babylon has a 50 × 50
    texel caster at 0.30 and the mover): the review's finding 2 seen on a GPU (no list room for the local lights'
    casters, the truncated list cached). R1 has it; the fixture is run again after R1.
  - At `still` the core redraws the spot map one armed frame longer than Babylon. To C19.
- **The smoke spec's six worker cases pass** (run alone, before R1: the worker draws the scene's meshes, resize,
  pointer input, a device lost in the worker, a worker that throws, a worker that hangs replaced in 19.6 s): the
  first browser run of W11's bytes and of R3's watchdog.
- **R1 merged** (Opus, about 4): (A) both shadow passes ask their keys with `request_on(key, NO_SLOT, state.epoch)`;
  the other device objects were already dropped at an epoch change. (B) the host's `shadowRoom` reserves instances
  for drawables × (1 + views) and ranges for batches × (1 + 2 × views), views counting cascades, spot maps and point
  faces; `cascades::build` names each pass whose list was cut short and the stage tells the plan to forget that
  layer or face; one `BadArgument` error a stage lifetime for the first list cut short or the first row the plan
  left out (`ShadowPlanner::left_out()`, which was silent). (C) the shadow passes declare only the rows the graph
  has room for after the scene's passes (4 + 3 × own target sets), whole layers, each light's nearest cascade first,
  the main light first; the local pass takes what remains (at most half); what does not fit is forgotten and drawn on
  a later frame; a failed compile forgets every layer (`forget_all`, the one line in `passes/mod.rs`). Agent's
  checks: cargo 1,003 pass, 0 fail; null-device 37. Coordinator after the merge: modules rebuilt and committed
  (1,541,396 / 1,410,833 / 85,483 bytes), tsc clean, Vitest core 434 pass.
- **What R1 left, and its tasks:** never deferring on Ultra with 8 point lights needs 215 graph passes (the graph's
  pass sets are `u64` masks): **task G1** (Opus, running) makes the graph hold 256. A layer waiting for room is
  sampled as whatever it held (a new texture reads as shadow): **in C18** (a layer never drawn reads as lit).
  `passes_after_shadows` hard-codes the scene modules' pass count (a module that adds a pass makes the graph refuse
  a frame; `forget_all` keeps the cache right): carried.
- **The smoke spec after R1: 9 of 9** (2.2 min): the page path's lost-device case passes again.
- **The shadow fixture after R1** (`cm2-data/report-shadows3d.txt`; drawn texels of the point light's +X face and
  the spot map at every step, each side: `cm2-data/shadows3d-local-map-texels.txt`). **A correction to the entry
  above:** the core's +X face is not empty; a scratch script of the coordinator's mislabelled the sides. What the
  files say:
  - **When both sides draw a local map in the armed frame, it is equal bit for bit** (the `drawn` step: 2,929 and
    4,619 drawn texels each side; the spot map at every moving step; both at `settled`).
  - **At the first station Babylon's point face and spot map hold nothing** (0 drawn texels, "left") and the core's
    hold their casters: Babylon has not drawn the maps of lights whose reach is out of the view until the sequence
    touches them. Either Babylon skips such a light's map (then the core draws maps Babylon saves: a cost to match)
    or the harness reads Babylon's texture before its first draw. To C19.
  - **A mover in a point face:** at `enter` Babylon redraws the face with the mover (2,886 texels) and the core
    restores it without (2,500); at the moving steps Babylon's face reads 2,500 ("redrawn, movers drawn over it")
    and the core's 2,792 to 2,874 ("restored", the mover over it). One of the two reads is a frame apart from the
    other, or Babylon's read is its cache cube; and at `enter` the core draws no mover into the face. To C19, with
    the question put exactly: in the frame a mover first moves, is its shadow in the core's point face?
  - At `still` the core's spot map is redrawn and its point face restored one armed frame after Babylon left them.
- **W10's check on a real export: PASS** (`cm2-data/report-worker-build-playground3d.txt`): the exported
  `playground3d` in Edge runs the core frame in its worker (the worker chunk 112 KB, the module 1,541,396 bytes
  served as `application/wasm`, the page's 78 start-up chunks name none of the core, 211 frames, device ready,
  27 draws, the canvas 99.8 % lit, no console error, no failed request, no fallback line). Its first run in a browser.
- **G1 merged** (Opus, about 2): the graph holds 256 passes a frame (a private `PassSet` of four words; resource
  sets stay `u64`); +24 KiB reserved once; a 30-pass compile 2.7 → 2.85 µs, the 215-pass shadow frame about 24 µs;
  tests at the 63/64, 127/128 and 191/192 bit boundaries; nothing a frame allocated. **Coordinator after it:**
  `MAX_ACCESSES` 512 → 1024 (the agent's open risk: a layer's restore, draw and save declare about seven accesses,
  so Ultra's first frame passes 512 and the whole frame would be refused; +110 KiB, the project's own number);
  R1's room test assumed 64 passes and now uses 44 point lights (264 faces, more than 256 passes hold). Cargo
  workspace 1,013 pass, 0 fail; null-device 37; modules rebuilt (1,542,581 / 1,411,925 / 85,483 bytes); Vitest
  core 428 pass. With 256 passes the product's worst frame (215) is never deferred; the deferral stays as the guard.
  **Left:** the shadow passes' budget counts passes, not accesses (a frame over 1024 accesses is refused whole and
  every layer forgotten): a real Ultra first frame through the real passes as a test, in C19.
- **C18 merged** (Opus, about 3): a plain map is a layer of `shadow.cascades` after the cascade layers (layer 0 on
  a one-cascade tier; no layout change: a row is plain by its layer); at most 4 (`PLAIN_MAPS_MOST`), main light
  first, drawn every frame, no kept copy; `fitShadowArea`, the 0.1 ortho scale, the normal bias and the caster
  rule ported value for value (reference numbers from a scratch run of `shadowFit.ts` and Babylon on its null
  engine; the fit matches bit for bit); the colour pass shadows the sun from it (`plain_pcf1/3/5`, `plain_pcss`:
  lit outside [0, 1], no fall-off); **the shadowed sides** go after a cascade's six box planes (up to ten planes),
  only when the frame has one view, as Babylon; **a layer never drawn reads as lit** (an array's first frame clears
  every layer it does not draw; a restore from a newly made saved array is skipped); a spot light with no range
  takes the camera's near and far, an infinite far as 10,000, and gets no map with no camera. Outside its list:
  `render-shader/src/colour.rs` (a `plain` field at `light.y`). Coordinator after the merge: its room test, too,
  assumed 64 passes (now 44 point lights); cargo workspace 1,026 pass, 0 fail; null-device 37; layout checks 37;
  modules rebuilt (1,565,549 / 1,434,770 / 85,483 bytes); tsc clean; Vitest core and guards 444.
- **A recurring allocation failure given its fix** (`pageFrame.test.ts` "a steady frame allocates nothing in the
  packet's path": it failed in two merge batches and, run alone with nothing else running, one run in ten): V8
  now and then charges a builtin under `collect` a few hundred bytes once (976 under `get length`), which the
  test read as the packet's path. The assertion is now less than the smallest object a frame (200 × 16 bytes over
  the 200 frames); with a view made each frame it fails at 20,696 bytes; 12 of 12 after.
- **After C18 on a GPU:** the smoke spec 9 of 9 (2.1 min). The shadow fixture (`cm2-data/report-shadows3d.txt`,
  replaced; the earlier difference images removed as out of date): **cascades 2 and 3 no longer hold the casters
  Babylon leaves out** (0 % of texels over 1e-5; what is left is 5e-7 at most, seven to nine depth steps of float
  difference in the far cascades, where cascades 0 and 1 are bit for bit); the cache sequence's counts as before
  (the local maps' steps are C19's).
- **The plain map on a GPU, by its picture** (`cm2-data/report-shadows3d-low-tier.txt`: the fixture with
  `--tier Low --sets colour`, one cascade, so the sun's shadow comes from its plain map on both sides): the canvas
  differs from Babylon's in 0.07 % of pixels over one level, all of them on the striped sphere's texture (the
  known texture filtering difference; the difference image shows nothing at any shadow). The map itself is not
  yet compared texel for texel (H4's `plain` set).
- **H4 is not merged: held for the owner.** The agent finished (187 harness tests pass by its report; a harness
  defect found: Babylon's render bundles were not followed, so its cache fills were invisible) but its
  `git commit` was refused twice by the permission system and it asked the coordinator to commit for it. The
  coordinator did not (an action refused to an agent is the owner's to allow); the work is staged in the agent's
  worktree, branch `cm2/h4-harness-plain`.
- **The timing station's first run in a browser (F9), a dry run, not a measurement** (an agent was building; one
  short `ab` launch of Night City at High, 240 path frames): it works end to end (two Worlds in one page, both
  slots settled after 212 warm-up frames, every stat and each pass's GPU time read on both sides, the report
  written; it rightly refuses a claim from one unbalanced launch). **One defect found: on the core frame
  `Graphics.frameStats.drawCalls` and `triangles` read 0** (Babylon's slot 239 and 42,540): `passes/mod.rs`
  `run` fills the summary's counts from the proof stage's cascade planner alone, which plans nothing on the core
  frame; the scene passes and the shadow passes count nothing. Task S1, after C19 (its files): the frame's real
  draws and triangles, every pass. Also seen, expected: the core's slot draws at scale 1 where Babylon's is at
  0.667 (no upscaling until CM6), so the rows are not like for like and stay "recorded, not gated".
- **C19 merged** (Opus, about 4): **the mover missing from a point face** was a pipeline, not a list: a face's
  movers draw with a pipeline of their own (`key::OVER`), first asked for in the frame a mover first moved, so
  that frame's draws were skipped; a point face now asks for it with its own key. **Local maps go by Babylon's
  local rule** (a mover is a caster that moved within the settle frames, 30, never doubled; a spot map is not
  split and is redrawn only on a frame something in its reach came, went or moved); the cascades keep theirs.
  The moving list applies the small-caster rule as Babylon's. **No change for the first station's empty maps:**
  Babylon has no rule that skips a local light's map by view or budget (`lighting.ts:589`, `shadowPasses.ts`
  180 to 189); the agent's reading is a Babylon defect (a face drawn while its pipelines compile is kept empty:
  `localShadowFrame` never learns the draw was skipped), reported, not fixed. **Ultra's worst frames through the
  real passes** (4 × 4 cascades, 4 plain maps, 8 point lights, 32 spots, 7 cameras): first frame 122 passes and
  232 accesses; every layer drawn, saved and drawn over 250 passes and 520 accesses; a shadow pass declares at
  most 3 accesses, so the worst is about 786, under 1,024: accesses need no budget. The scene's pass count stays
  hard-coded with a guard test (the graph cannot know this frame's later passes). An unannounced device reaches
  the restore-skip and the first-frame clear: both tested. Left: Babylon draws a point face whole the first time
  it sees a mover and refills every face the next frame; the core splits at once. Coordinator after the merge:
  cargo workspace 1,034 pass, 0 fail; null-device 37; layout checks 37; modules rebuilt (1,568,467 / 1,437,692 /
  85,483 bytes); tsc clean; Vitest core and guards 444.
- **After C19 on a GPU:** the smoke spec 9 of 9 (1.8 min). The shadow fixture (`cm2-data/report-shadows3d.txt` and
  `shadows3d-local-map-texels.txt`, both replaced): **the core's point face now holds the mover on its first
  moving frame** (`enter`: 2,886 drawn texels on both sides, where the core's was 2,500) **and at `still` the
  core leaves the spot map and the face as Babylon does** (the sequence's counts equal at `drawn`, `still` and
  `settled`); the spot map is equal at every step. Two differences are left and in both the core holds what the
  scene has: (1) at the later moving steps Babylon's +X face reads the still caster alone (2,500) while the core's
  holds the mover (2,874, 2,826, 2,792): Babylon's defect or the harness's read, which H4's draw counts decide;
  (2) at the first station Babylon's point face and spot map are empty and the core's are drawn (C19's reading:
  Babylon keeps a face it drew while its pipelines compiled). Neither is to be matched; both go to the owner as
  Babylon findings.
- **S1 merged** (Opus, about 1.5): the count is made at execute: every device pass goes through one wrapper
  (`passes::render_pass`), which counts a pass's draw commands only if the device took the pass, so a draw skipped
  for a pipeline not ready is not counted; the summary's two fields are written again after `execute_frame` and
  the host reads them there, on the page path and in the worker; no layout change. The meaning is Babylon's (one a
  device draw whatever its instances; triangles are count / 3 × instances, shadow maps and fullscreen passes
  included; `BabylonRenderer.ts` 1044 and 1045). The core's numbers will be lower than Babylon's for the same
  scene: one instanced draw a batch, one triangle a fullscreen pass, and the passes it does not draw yet.
  Coordinator after the merge: cargo workspace 1,038 pass, 0 fail; null-device 37; modules rebuilt (1,570,402 /
  1,439,609 / 85,483 bytes); tsc clean; Vitest core and guards 446; node tests 288 pass, 2 skipped.
- **The CM3 plan is drafted** (`2026-12-core-frame-cm3.md`, rulings R93 to R102) from a read-only audit; it is
  checked again and reviewed by a fresh agent before its wave 0.
- **CM2's exit, the two timed rows (F11; recorded, not gated: the core draws less than Babylon's frame and at
  scale 1 where Babylon's is at 0.667).** Quiet machine, no agent running, built player in Edge, 1920 × 1080, High,
  two Worlds in one page, 4 balanced A/B launches of 4 measured passes of 960 frames
  (`cm2-data/timing-nightcity-high.txt`, `timing-techdemo-high.txt`). Medians, Babylon then the core, and the
  difference with its 95 % interval:
  - **Night City:** renderer CPU 12.64 → 2.25 ms (−10.15, −10.87 to −9.43); the engine's whole step 15.66 → 4.72;
    GPU 8.43 → 0.88; the World's sync 3.64 → 0.22; draw lists 3.78 → 0.10; passes 6.43 → 0.73. One A/A launch gave
    the floor (CPU 1.05 ms, GPU 0.97). Draw calls 231 → 280 and **triangles 42,195 → 128,894: the core draws three
    times Babylon's triangles** (F12's subject in CM3: local shadow maps drawn though not yet received, R78; no
    GPU culling; clusters not drawn as clusters).
  - **The tech demo:** renderer CPU 8.14 → 0.95 ms (−6.84, −7.10 to −6.59); step 10.88 → 2.75; GPU 8.02 → 0.21;
    draw calls 116 → 12; triangles 5,865,578 → 120,002 (the terrain, foliage and the rest are CM3's and later). No
    A/A floor (below).
  - Both renderers present at 20 ms a frame (`frameMs`, `pageMs`) on this display, so the frame time itself
    shows nothing yet.
- **The A/A control cannot run on the tech demo, and failed once of twice on Night City:** two Babylon Worlds in one
  page lose both devices ("A valid external Instance reference no longer exists", then `createBuffer` failures)
  and the page crashes: 6 of 6 launches on the tech demo (one at 1280 × 720, which got further), 1 of 2 on Night
  City. Babylon's side, not the core's (one core, one device). **Open for F13 (CM7), where the floor gates:** the
  station needs a control that does not hold two Babylon Worlds of a large scene (its `loads` method, or a
  smaller control scene). Also an owner item: a game with two Worlds of this size on Babylon would fail the same way.
- **CM2's exit, the rest of the checks** (quiet machine, every default off, at `34d61fdc3` and the log commits
  after it):
  - The smoke spec 9 of 9 (2.1 min).
  - *Regular browser project:* 321 pass, 2 skipped, **1 flaky**: `render-core-device.spec.ts:124` (the proof's
    cascades switch: two owner devices where one was expected on its first try, as after a lost device; passed on
    its retry). `lod-fade.spec.ts:92` passed this time.
  - *Slow project:* 50 pass, 6 fail, 1 flaky, 6 not run. Five are the baseline's (`lighting.spec.ts:59`,
    `navsample.spec.ts:60`, `techdemo-sample.spec.ts:146`, `ui-css.spec.ts:717`, a render bench case: forest-thin
    failed and forest-auto passed on its retry). **One new: `audio-mix-listening.spec.ts:156`** (a fade on its
    stamp): run alone it passes (2 of 2 cases, 1.7 min); nothing CM2 changed reaches audio; a timing case under
    the suite's load. First seen: a work item if it recurs at CM3's exit.
  - *`npm test`:* 2,038 files, 20,232 pass, 8 skipped, 1 todo, **1 failed**:
    `babylon/coreCasterFeed.test.ts` "writes nothing and allocates nothing in a frame where nothing moved" (880
    bytes once under `coreMeshRows.ts:readPart`, the proof stage's hybrid); alone it passes 6 of 6. The same class
    as the page-frame allocation test fixed today (a one-off V8 charge read as a frame's path): **second
    allocation test of this kind to fail under load: task T1 in CM3's wave 0** gives the engine's sampled
    zero-allocation tests one rule (a rate a frame, not zero bytes), rather than one fix a test.
  - *The isolation run (C26):* PASS (`cm2-data/report-isolation.txt`): the exported Night City and the editor run
    with the core's files deleted (3.03 MB of the player's 66.70 MB, 6.06 MB of the editor's 366.63 MB) and every
    switch off: frames step, no console error, no failed request.
- **The exit's first criterion is not met yet: the far cascades.** "Each cascade layer within one depth step":
  cascades 0 and 1 are bit for bit; in cascade 2, 15,221 of 19,319 drawn texels differ with the core's depth 4 to 9
  float steps lower (5e-7 at most, a twentieth of §10.2's tolerance), and in cascade 3, 2,933 of 2,962 by −6 to +8
  steps. The same casters, vertex data and instance matrices give equal bits in cascades 0 and 1, so the cascade's
  own matrices differ in their last bits. The criterion is the design's and is not loosened: **task C21 (Opus,
  running):** the cascade matrices bit for bit against Babylon's (f64 in Babylon's order, rounded once), with
  reference bits from Babylon's null engine.
- **C21 merged** (Opus, about 2): the plan's arithmetic was already Babylon's; **two inputs differed.** (1) A
  cascade's depth range was fitted to the cull's `world_bounds`, which are summed in f32 and rounded outwards, a
  few steps wider than the box Babylon fits to (the engine's `InstanceBounds`: each mesh box under its world
  matrix, in f64); cascades 0 and 1 are too small for the casters' range to tighten them, so they were equal by
  construction. `frame.rs` `casters_box` now builds the box as the engine does (`render_plan::shadows::CasterBox`).
  (2) The camera's near was read as the f32 0.1 (0.100000001…) where Babylon has the decimal; it moved cascade 1's
  texel snap by one step (equal on the GPU by luck). Near and far are now read as their shortest decimals. The
  matrices equal Babylon's bit for bit on the fixture's two stations and a far larger scene, natively and in the
  wasm build (`render-plan/tests/cascade_bits.rs`; `babylon/coreCascadeBits.test.ts` makes the reference again).
  Outside its list and accepted: `frame.rs` `casters_box`, the shadow test vectors. Left, by the agent: a near
  that is not a short decimal can differ (an f64 near in the view row would be a layout change); while a caster
  moves Babylon's box stays loose for up to 30 frames and the core's is tight; the light's direction is an f32 in
  its row. Coordinator after the merge: cargo workspace 1,040 pass, 0 fail; null-device 37; modules rebuilt
  (1,571,411 / 1,440,618 / 85,483 bytes); tsc clean; **the import guard failed**: the new host test builds
  Babylon's generator and sat in `core/frame/`; moved to `render/babylon/`, where tests may import Babylon; Vitest
  core, the moved test and the guards pass. **Lesson: every brief that may add a test names the import guards
  (`babylonImports`, `domainImports`, `coreFramePath`) among its checks.**
- **After C21 on a GPU:** the smoke spec 9 of 9 (2.4 min); **all four cascade layers equal Babylon's bit for bit
  (0 texels differ) at both stations and at every step of the cache sequence**; the sequence's states as after C19;
  the Low tier's picture as before (`cm2-data/report-shadows3d.txt`, `report-shadows3d-low-tier.txt`,
  `shadows3d-local-map-texels.txt`, replaced). After the late fix, as the rule asks: every render-core browser
  spec of the regular project, 13 pass, 1 skipped; `npm test` again: 2,039 files, 20,235 pass, **1 failed**, a
  third sampled zero-allocation test (`babylon/lightingSteadyFrame.test.ts`: 96 bytes once under
  `lighting.ts:syncLights`; alone 5 of 5; CM2 moved one loop of that file into `pickCascadedLights`, which would
  show alone if it allocated a frame).

### CM2's exit (2026-12-26)

Against the plan's seven points (`2026-12-core-frame-cm2.md`, "CM2's exit"):

1. **Each cascade layer and local face within one depth step: met, with one ruling.** Cascades: 0 steps, every
   layer, both stations, every step. The spot map: equal at every step. The point light's faces: equal at `drawn`,
   `enter`, `still` and `settled`. **R103:** at the steps where a caster keeps moving Babylon's face reads the
   still caster alone (2,500 drawn texels) and the core's holds the mover too, and at first load Babylon's point
   face and spot map are empty where the core's are drawn; in both the scene has the casters, so the core's map is
   the right one whichever of Babylon's path or the harness's read is at fault, and it is not changed to match.
2. **The picture:** the fixture with shadows on agrees but for the striped sphere's texture (0.07 % of pixels, the
   owner's decision on colour textures); the Low tier the same.
3. **`GPUDevice.destroy()` recovers,** page and worker: the smoke spec's cases 3 and 7.
4. **The worker runs an exported game, paced:** W10's check, PASS (211 frames).
5. **The timing station and the two rows:** recorded above; the A/A control ran once on Night City and cannot run
   on the tech demo (open for F13).
6. **Review, smoke, both browser projects, `npm test`:** the wave's review and its nine findings' fixes (R1, R3);
   smoke 9 of 9; regular 321 pass and one flaky; slow as the baseline plus one audio timing case that passes
   alone; `npm test` twice, each time one failure of about 20,240, **a different sampled zero-allocation test each
   time, three today, each passing alone**: read as load (V8's optimiser starved while the suite's workers run, so
   a few boxed numbers are charged once), not as CM2's; **T1, first in CM3's wave 0, gives those tests one rule.**
   This is the one check that is not plainly green.
7. **The status row** (0834) is updated; the merge to local `master` follows this entry.

**Human-days (est.), this milestone's tasks since the last figures:** W11 3.5, H3 2, R3 1.5, R1 4, G1 2, C18 3,
C19 4, S1 1.5, C21 2, the coordinator's fixes and exit about 3; H4 about 2 (not merged). Earlier CM2 tasks are in
their own entries above.

**Open at the exit:**
- **For the owner:** H4's commit (refused to its agent by the permission system; its work is staged in the agent's
  worktree, branch `cm2/h4-harness-plain`); ADR 0835 (the worker switch) is still Proposed; three Babylon findings
  (a point light's face without a moving caster while it moves; local maps empty at first load; two large Worlds
  in one page lose their devices); the flaky `render-core-device.spec.ts:124`.
- **For CM3 (in its plan):** the core draws three times Babylon's triangles on Night City (F12); each local light's
  map at its own size (C20); skinned casters; T1.
- **For CM7:** the timing station's control on a large scene.

**CM2 is on local `master`** (`5186e57a2`, a fast-forward; nothing pushed).

### CM3 (every object kind), started 2026-12-26

- **The baseline is CM2's exit** (the same commit): regular browser project 321 pass, 1 flaky
  (`render-core-device.spec.ts:124`), 2 skipped; slow 50 pass, 6 fail (`lighting.spec.ts:59`,
  `navsample.spec.ts:60`, `techdemo-sample.spec.ts:146`, `ui-css.spec.ts:717`, a render bench case,
  `audio-mix-listening.spec.ts:156` under load), 6 not run; `npm test` 20,235 pass, one sampled allocation test
  failing a run; cargo workspace 1,040; smoke 9 of 9.
- **The plan's independent review (Opus, read-only): fourteen findings, all taken** (the plan's last section lists
  them). The largest: the kind table did not carry F25's indirect draws or name `gbuffer.rs` and `colour.rs`; the
  graph's 64 resources are nearly all used (62); the dispatcher runs a module once, so a kind with passes either
  side of another cannot be one module; pipeline keys have no free bits and compute pipelines no home; no task
  carried the kinds' bytes to the worker (the gap R90 found once already: now W12, R105); the `render-scene` crate
  move sat on the critical path for no CM3 task (off the plan, R106). The coordinator checked four claims in the
  code before taking them (`LOCAL_BITS` 24, the dispatcher's `match`, `MAX_OWN`, `scene/mod.rs`'s imports). The
  estimate rose to about 200 to 240 human-days.
- **T1 merged** (`19529a1d8`; Sonnet; about 1 human-day, est., as planned): `steadyAllocations` in
  `src/engine/tests/allocationProfile.ts` (a steady frame's sampled bytes under 8 a frame, half the smallest
  object); 49 test files converted, three left on `allocationsIn` (they allow a bounded residue); the rule shown
  to catch a real per-frame allocation in three files (23 KB, 67 KB, 117 KB reported). Engine source unchanged.
  After the merge: the helper's test and three converted files, 13 tests pass. The full suite's verdict waits for
  wave 0's quiet run.
- **Wave 0, step 1, running (2026-12-26):** S0a layout revision 11 (Opus), S0b the device's compute, indirect
  draws, copies and readbacks with the graph's room (Fable), S0d-1 fixtures `instances3d`, `skinned3d`,
  `terrain3d` (Sonnet), S0d-2 fixtures `clusters3d`, `crowds3d`, `static3d`, `impostor3d` (Opus). S0a and S0b
  are told each other's files; S0c follows both.
- **R97 merged** (`c219c175d`; Sonnet; under 1 human-day, est.): cannot-draw rows and their detection in the World
  scan for clusters, impostors, static blocks, HLOD proxies, LOD crossfade and morph targets; `vertexColours` now
  names D3′ and `materialOverrides` D21′. The coordinator corrected one row at the merge: a cluster mesh is drawn
  as its plain mesh and LOD levels, not left out (the core's rows never read `lods.clusters`). Scan tests and
  guards: 41 pass.
- **S0d-1 merged** (`70a0e3bd0`, fix `99d8c4a04`; Sonnet; about 5 human-days, est., against 3): fixtures
  `instances3d` (two instance groups of 307 and 38, mirrored and out-of-view instances; instances are renderers
  that share mesh, material and shadow settings, ADR 0108), `skinned3d` (4 and 8 influences, two poses of one
  mesh, two morph targets; glTF written by the script), `terrain3d` (2 by 2 tiles, two splat layers, grass).
  `node --test tools/render-core-frame/`: 211 pass, 2 skipped. **On the GPU (Babylon's arm, the coordinator):**
  all three draw their kind; the core warns once for skinned meshes and terrain and draws `instances3d` whole.
  **The first skinned picture showed two rigs straight:** an unanimated skeleton draws the bind pose
  (`plugins/animation/runtime/features/skinning/sync.ts`), not the glTF's rest pose as the fixture assumed, and
  its README had the screen order mirrored; fixed by an Animator with a constant clip on each rig and a test of
  the order; the second picture shows four posed shapes. **Lesson: a fixture is merged only after its picture is
  looked at; a file-level test cannot say what the engine draws.** Open: the helper `viewAt` (shared by the three
  generators' layout checks) may have its right vector mirrored (for H5); whether the 8-influence rig is really
  skinned with 8 at run time (for D14).
- **S0d-2 merged** (`db835eb94`; Opus; about 6 human-days, est., as planned): fixtures `clusters3d` (a ridge
  marked for clusters, twice; the cluster file is built by the export), `crowds3d` (33 agents, 11 as meshes and
  22 as impostors, from the engine's pure crowd builders), `static3d` (2 by 3 partition cells; near row static
  blocks, far rows HLOD proxies; the editor's `buildPartition` and `addHlods` run in Node through
  `src/server/tsLoader.mjs`), `impostor3d` (three LOD groups of a capsule; the atlas written by formula in the
  baker's stored format, since the bake needs a GPU). `node --test tools/render-core-frame/`: 202 pass, 2 not run.
  **On the GPU (the coordinator looked at each of Babylon's pictures):** all four draw. Open, each for its kind's
  task: `impostor3d`'s captures differ between frames (0.13 % of pixels: a dithered silhouette moves; the harness
  reports the noise floor as a problem), and **a still capture cannot hold a crossfade** (fades run on the
  visibility service's real-time clock, which a paused World does not stop): H5 must drive that clock;
  `crowds3d`'s far impostors are much darker than the near meshes (the bake or Babylon's card lighting: D8c′
  finds out which before comparing); `clusters3d`'s ridge shades in streaks (its generated normals: D8b′); a
  picture cannot say whether the cluster path, the static blocks or the proxies were the ones drawn (Babylon's
  draw counts by kind: H5). The exported player predates R97, so the new warnings were not seen in these runs.
- **S0a merged** (`e44940b06`, modules after it; Opus; about 5 human-days, est., against 3): **layout revision
  11**, `ABI_VERSION` 0x2f5aa420, `layouts.md` section 12. Mesh stream flags, morph target counts and the mesh's
  GPU streams; tables 21 to 31: skin instances, morph weights, static blocks (with a 32nd drawable column
  `block` and an occluder role for proxies), cluster models and pages (the core writes back wanted and drawn),
  crowd archetypes and agents, terrain, its patches and details, lightmaps; `frame_flags::GPU_CULLING`,
  `batch_flags::INDIRECT`; the material's shading model and eight parameters; pass names 80 to 90; eight
  diagnostics counters decoded by `Results.ts`; the new tables in the packet's list. All zero by default.
  Handles for cluster data, crowd clips and detail instances are reserved, not shaped (their tasks decide how
  they cross). **Found against the plan:** instance groups are batches (no table); glass and cloth are not
  shading models; material overrides need no column; **the drawable table is full (32 columns) and table ids end
  at 31 in `rows_live_high`**: the next revision that needs either widens them first; the host's
  `ROW_TABLE_IDS` (`CoreMemory.ts`) does not list the new tables (W12, a kind at a time); `PassRecord.ts` does
  not name passes 80 to 90 (S0c). **After the merge:** modules rebuilt (`myco_render.wasm` 1,573,318 bytes;
  hash ok); cargo workspace 1,051 pass, 0 fail; null-device 37; layout node tests 40; tsc clean; Vitest core and
  guards 460 pass in two runs of three, **one run with `pageFrame.test.ts`'s steady-frame test failing while
  an agent's cargo build ran** (alone 3 of 3; its output was not kept: the next occurrence is captured, since
  under T1's rule a failure means at least 1,600 sampled bytes).
- **S0b merged** (`5009eb609`, modules `feaafc29a`; Fable; about 12 human-days, est., against 8): on the device,
  compute pipelines (requested and polled like render pipelines) and compute passes, `DrawIndirect` and
  `DrawIndexedIndirect`, buffer copies, readbacks (a device-owned ring of 16, at most 16 MiB, answered a later
  frame, dropped after 8 frames or with their buffer); compute pipelines in the render key space
  (`Pipelines::resolve_compute`); in the graph, buffers as resources, buffer copies, **256 resources**
  (`MAX_OWN` now from `gpu::TEXTURE_SLOTS`); `compute_pass` and `Drawn::indirect(n)` (the pass states an
  indirect draw's triangles) in `passes/mod.rs`; host buffers (`HostBuffers.ts`, six exports) and **worker
  protocol 5** (the worker's end of buffer uploads and readback answers; the page sends none yet: W12). No
  multi-draw (the pinned wgpu loops it on the web), no texture-to-buffer copy (the pyramid and cluster readbacks
  are buffers). **Open from it:** no GPU has run any of the new calls (the first kernel will); no diagnostics
  counter for dropped readbacks or dispatches, and an indirect draw logs zero counts in the exported draw log
  (rows for the next revision); the design's "3 slots a kind" for readbacks is 16 shared; its
  resource-limit "fails before" showing was weak (the test's opening assertion on the constant).
- **Wave 0, step 1's checks on the merged tree (quiet machine, 2026-12-26):** modules rebuilt (`myco_render.wasm`
  1,590,240 bytes; hash ok; the generated layout files unchanged by regeneration); cargo workspace **1,089 pass,
  0 fail**; null-device 45; tsc clean; Vitest core and guards **469 pass**; node tests 340 pass, 2 skipped, 1
  failed: `static3d`'s size check counted the export's ignored build cache (`.myco/`, 2.7 MB) the coordinator's
  GPU run had left in the fixture's folder; the check now leaves it out (5 of 5). **On the GPU:** the smoke spec
  and `render-core-device.spec.ts`, 12 pass, 1 skipped (2.2 min): the worker runs on protocol 5.
- **Wave 0, step 2, running:** S0c (Fable): the kind table and its draw records in all four passes, the
  dispatcher pass by pass, the pipeline key frozen, the kinds' stubs, the shaders' hooks, the shadow budget's
  pass count; three pilot kinds in tests (a second stream with its own vertex chunk; GPU-written instances
  drawn indirect with passes either side of the geometry pass; casters into all three shadow passes). Beside
  it, on other files: **H5a** (Opus): the harness holds the seven kind fixtures still (the impostor's fade
  clock, streamed kinds' idle wait, the crowd's times), reports which path drew, fixes `viewAt`, and gets a
  fixture registry.
- **ADR 0835 accepted by the owner (2026-12-26)**; the integration branch pushed to `origin` for the first time
  (`3d894539d`); `master` on `origin` not moved (asked).
- **H5a merged** (`9f1b1a7dc`; Opus; about 7 human-days, est.; not in the plan's table as a separate task: H5's
  first half): `tools/render-core-frame/kinds/` (idle waits by public stats with a 600-frame bound and a
  `NOT IDLE` line; what each renderer drew a kind, a named problem when Babylon did not draw the fixture's
  kind); every impostor capture on the same step of the card's 64-frame dither, a crossfade frozen at 0.375 on a
  tier `HarnessFade`; `viewAt`'s right vector corrected (the engine is left-handed) and pinned against the
  engine's own view code; `fixtures/index.mjs`, so `--project <name>` is enough. Node tests 333 pass, 2 skipped.
  Public stats it found missing (proposals, nothing built): a frame index the impostor's dither reads, cluster
  pages in flight, static blocks drawn, draw counts a pass, an LOD group's fade progress.
- **The run sheet on the GPU (the coordinator, the player rebuilt; S0c's agent building beside it):**
  `instances3d`, `skinned3d`, `terrain3d`, `static3d` (idle after 31 frames) and `crowds3d` (33 agents, 11 and
  22) run clean on the checks; the core's new warnings (R97) are said. **Three findings, each caught by the new
  checks:**
  1. **`clusters3d`: Babylon does not take the cluster path** (`clusterTriangles`, `clusters`,
     `clusterInstances` all 0 after 600 frames, every load and station): the fixture does not show its kind yet.
     Back with its author to find which condition fails (the tier, the export's cluster file, a threshold).
  2. **`crowds3d` with shadows on: a Babylon vertex shader does not compile** (`Error while parsing WGSL:
     :1306:20 error: unresolved value 'vNormalW'`; `[myco] a render pipeline didn't compile, so its draws are
     skipped`); with shadows off it is clean. A defect on Babylon's path, so the reference picture of crowd
     shadows is wrong until it is fixed. The harness now prints the browser's own warnings once each
     (`92df587ca`): the `[myco]` line alone did not say which shader.
  3. **`impostor3d`: still within a load now (0 differences), not across loads (0.016 % of pixels):** the
     dither's frame id starts at a different offset each load. The card's dither animates with no temporal
     anti-aliasing to resolve it; Unreal's temporal dither holds its pattern without TAA.
  Task **B1** (Opus) diagnoses and fixes 2 and 3 on Babylon's path with tests that fail before; the coordinator
  reruns the run sheet after both.
- **Owner (2026-12-26): "Yes, push master and commit the harness changes."** `master` pushed to `origin`
  (`af6b14e42..5186e57a2`: CM1 and CM2). **H4 committed** on its branch by the coordinator with that approval
  (`ad5ff4868`; the agent's own commit had been refused by the permission system) **and merged** (`df2f7eb96`):
  nine conflicts with H5a in four files, both sides kept (the plain tier beside the fade tier); the README's
  long command shortened to the registry's form. Node tests 340 pass, 2 skipped.
- **The plain set on the GPU (`shadows3d --sets plain`): the sun's plain map is equal within §10.2 (i) at every
  station and every step of the cache sequence**, texel for texel, which CM2's exit could only argue (R103).
  The spot map and the lit targets differ as before (local lights are CM4's).
- **`clusters3d` fixed** (`bcd7f252c`): the cause is in the engine, not the fixture. Babylon draws clusters
  only with per-view visibility (`meshes.ts` `syncCluster`), the visibility service starts only for a scene
  with an `engine.LODGroup` (`visibility/service.ts` `neededBy`), so **a scene of cluster meshes and no LOD
  group silently draws them as plain meshes**. The fixture carries an empty LOD group as a workaround; on the GPU
  Babylon then draws 182 clusters, 15,849 triangles, 2 instances. Task **B2** (Opus) fixes the engine side.
  Left over: in a browser's first load the cluster counters stayed 0 for 600 frames and read > 0 within 31
  frames of the next tier switch (the second load: 35 frames); B2 is asked which it is, a cold compile or a
  missing re-sync.
- **B1 merged** (`d3af8b7c4`; Opus; about 1.5 human-days, est.), both shown to fail on the old source by the
  coordinator:
  1. **Crowd casters' shadow shader:** `crowdDraws.ts` built the skinned caster twin's `ShadowDepthWrapper`
     without the WGSL remap of `vNormalW` that the graph, terrain and detail wrappers pass. **Shipped games were
     affected:** a light's normal bias is 0.02 m by default, so any WebGPU game with crowds and cascaded shadows
     lost the crowd's shadow draws (Medium and High included).
  2. **Impostor dither:** it moved every frame on every tier; now only under a temporal resolve
     (`temporalDither.ts`: Unreal's `DitherTemporalAA` rule). Low and Medium shimmered. **The core copies the
     rule in D14**, decided a view where it can (the Babylon predicate is the tier's).
  Seen by B1, not fixed (for the owner or a later task): only skinned crowd bins get caster twins, so the
  baked-animation and impostor tiers of a crowd cast no shadow; the temporal predicate is a tier's, not a
  camera's (an orthographic camera on a TAA tier still animates); `cutout.ts` and `hairMaterial.ts` repeat the
  predicate inline.
- **B1 on the GPU (the player rebuilt):** `impostor3d` is now identical within a load and across loads (0
  differences at every target). **`crowds3d`: the shader compiles, and every frame on the shadow tier then
  throws** (`Texture "reflectionSampler" not found in the material context`, the BRDF lookup, the decal
  D-buffer, `Can't find buffer "Light0"/"Light1" in the draw context`, then `[myco] A frame threw: TypeError:
  Required member is undefined`): the caster twin's depth effect keeps the lit shader's bindings and the shadow
  pass binds none of them. Statistics read 0 draws, the cascade layers stay empty, and the crowd is gone from the
  picture after the tier goes back. **So the crowd's caster has never drawn on WebGPU; the remap exposed the
  next defect, and on this branch a game with crowds and cascaded shadows is now worse off than on `master`
  (a thrown frame instead of a skipped draw) until it is finished or the remap reverted.** Back with B1's agent,
  with a size limit: beyond about a day, the remap is reverted and the real fix scheduled.
  Lesson: the harness had filed the thrown frame under "capture notes"; **a frame that threw, or an uncaught page
  error, is now a problem of the run** (`3058dc631`), and a fix of a draw that never ran is looked at on the GPU
  before it is called done.
- **B2 merged** (`c2691aa0c`; Opus; about 3.5 human-days, est.), its four tests shown to fail on the old drawer
  by the coordinator: (1) `requireVisibilityService(world)` (internal): `syncCluster` asks for the stage when
  a renderer would draw clusters and no LOD group started it, drawing classic for that frame (a model loaded
  late and `Graphics.clusters` turned on later are covered; a scene with neither starts nothing); (2) **the
  first-load stall was a second defect:** nothing re-listed a view's renderers when its cluster culling
  compiled, so a still scene kept its classic meshes until an unrelated change; each view's cluster on/off now
  forces its list. Not checked by B2: with `Graphics.renderCore.extraction` on, entries the core lists skip
  that rebuild and may be stale the same way (for D8b′). The fixture's workaround is being removed; the GPU
  check follows.
- **B2 on the GPU (the player rebuilt; `clusters3d` with no LOD group, `1ce8e7932`): clean.** Babylon draws
  182 clusters, 15,849 triangles, 2 instances at every load and station; the first load is idle after 38 frames
  with no tier switch (it was not after 600), the second after 37; no problems, noise floor near zero.
- **B1's second fix merged and seen on the GPU** (`ba27c892a`; B1 in all about 3 human-days, est.): the crowd
  caster's depth wrapper is now standalone over a depth-only material (unlit, no lights, no environment
  lookup, the crowd's fill plugin and the part's cut-out), the pattern of the graph and terrain wrappers; the
  shadow pass asks that material itself. The agent could not reproduce the missing bindings headless (its test
  pins that the depth effect declares no light blocks and no lighting defines, and failed on the remap-only
  source); **the GPU run decided: no page errors, 10 draw calls and 510 triangles on the shadow tier, the near
  agents' shadows on the ground in the picture and in cascades 1 to 3 (cascade 0 does not reach the crowd), the
  crowd still drawn after the tier goes back, noise floor near zero.** The branch is no longer worse off than
  `master`: crowds now cast on WebGPU for the first time. Still open from B1's list: the baked-animation and
  impostor tiers of a crowd cast no shadow.
- **S0c merged** (`b6e4d5454`; the strongest model; 12–14 human-days against 7 planned, est.), no conflicts.
  The record (`DrawRecord`, 80 bytes), the static table `kinds![…]` (tests go through the same
  `execute_frame_with` production calls), the dispatcher (the graph's order cut into runs, one `execute` a
  run), the key (still a u32: an index into a per-pass table of full keys, low 10 bits echoing the variant; key
  numbers are no longer stable across sessions, so D19's warm-up must go by full key), hooks in the four shaders
  (400 variants and the caster subsets byte-identical, the pinned draw log unchanged), three pilot kinds with
  no edit to the four pass files, 0 steady-frame allocations.
  **Checks after the merge (the modules rebuilt and committed):** generated check ok; cargo **1,109/0**;
  null-device **45**; node tests 385 pass, 2 skipped; tsc clean; Vitest core + guards **471**.
  Process slips reported by the agent: edits by Python scripts, a sub-agent ran `rustfmt` on two of its own
  files (the review found no churn outside its scope).
- **Wave 0's independent review (Opus, read-only, where the branches meet): 12 findings, three blockers for
  wave 1,** four claims checked in the code by the coordinator before acting:
  1. *Blocker.* A mesh's extra streams (revision 11's `mesh_streams`) cannot reach a draw (the record has
     buffer 0 and the kind's one stream; slots 0 and 1 are all that is bound), and kinds were given shader
     locations "from 4 on", which tangents, UV2, colours and joints need.
  2. *Blocker for D24.* One kind fills a pipeline's hooks (`FullKey.kind` is one byte), so a crossfade cannot
     be a kind: a fading skinned mesh could not carry both.
  3. *Blocker.* C20, D2's link, D24 and W12a cannot stay in their own files (`graph/names.rs`,
     `scene::full_key`, no stub for static blocks, `ROW_TABLE_IDS` without tables 21 to 31).
  4–7, 9, 12, 13. No test that kind KEYs are distinct; **the index buffer is set again only when the vertex
     buffer changes** (two records sharing a vertex buffer draw with a stale index buffer); the host's draw log
     names 6 of 17 passes and 5 of 18 key ranges; an understated `passes_wanted` fails naming the wrong pass; a
     full key table skips draws silently and generations still wrap at 512; two `pub` items exist only for
     tests; the cascade upload has no once-a-frame guard.
  8, 10, 11. Notes: the worst frame's pass count is not stated; stub headers disagree with the plan on owners;
     **no bind group is free for a kind's own data** (needed by wave 2's clusters, crowds and terrain: to rule
     before wave 2).
  Sound: flags and table accessors agree between S0a and S0c; a draw is ordered after the pass that wrote its
  buffer; `scene::prepare` runs once a frame; unfilled tables read as zero rows; the ABI version is checked on
  both sides.
  **Task S0e** (the seam's fixes: the strongest model, S0c's author) takes 1 to 5, 7, 9, 10, 12, 13 and writes
  proposals for 8 and 11, with the ruling "the crossfade is a template feature, not a kind"; **task T2**
  (Sonnet) gives the host one shared table of pass and key names (6). Wave 1 branches after both.
- **S0c on the GPU (the player rebuilt):** the smoke and device specs **12 pass, 1 skipped (2.2 min)**; on
  `instances3d`, `terrain3d` and `skinned3d` every "core vs Babylon" and "core vs core" row of the report is
  the row of the run before S0c, character for character (Babylon's noise floor is zero there, so an unchanged
  row is an unchanged picture of the core). `shadows3d --sets plain`: the sun's plain map still equal; five
  rows changed, all the point light's face 0 at the cache sequence's restore steps, **and the side that changed
  is Babylon's:** the core's passes and its core-against-core rows are the earlier run's, while Babylon's face
  was "redrawn, saved, movers drawn over it" then and "drawn over" (a load and two draws, the static casters
  missing: 97 % of texels differ) now. A second run, with B2's two files reverted in the working tree for the
  build, gave Babylon one state in load 1 and the other in load 2. **So it is not S0c, B1 or B2: Babylon's
  point map decides from load to load whether a face is redrawn and saved at those steps** (CM2's finding "a
  point face without a moving caster", now seen as load-to-load variance; the first run of the plain set had
  drawn the lucky state twice). Recorded with the owner's open Babylon findings; local shadows are compared in
  CM4, where the harness must hold or report this. Lesson: a row that changes is traced to the side that
  changed (the passes line says which) before a merge is suspected.
- **T2 merged** (`fbcfeaae3`; Sonnet; under 1 human-day): `passNames.ts`, one table of pass names (from the
  generated constants) and of the 18 key ranges (mirrored from `keys.rs`, pinned by a test that reads it), which
  the pass record and the draw log both import. Vitest core + guards 477; tsc clean.
- **S0e merged** (the strongest model; about 4 human-days, est.; unplanned: the review's fixes), no conflicts.
  Rulings **R108 to R110** are what it built (the streams and location bands; the crossfade as a template bit;
  static blocks as drawables, the shader key's seam, the host's row tables 21 to 31, the kind table's test, the
  key table across restores); **R111** (a kind's data in group 2) and **R112** (a kind's passes do not grow
  with the views) are its proposals, ruled; **S0f** builds R111 in wave 1. Also: the index buffer and its format
  are tracked (two records on one vertex buffer drew with a stale index buffer), the cascade and local uploads
  are guarded once a frame, two items narrowed that were public only for a test. Its own counts: cargo 1,129,
  null 45, Vitest 527, goldens and the pinned draw log unchanged. Slips it reported: `sed -i` twice and one
  heredoc on test files; two small additions in `graph/mod.rs`. The coordinator's checks follow.
- **Wave 0 closed (2026-12-26), on a quiet machine with no agent running, at `2ad341aa1` (the modules rebuilt
  and committed, `myco_render.wasm` 1,620,740 bytes):** generated check ok; cargo **1,129 passed, 0 failed** (3
  ignored, as before: the 2 GB run and two timings); null-device **45**; node tests 385 pass, 2 skipped; tsc
  clean; Vitest core + guards **533**; **the smoke and device specs 12 pass, 1 skipped (2.2 min)**; the core's
  rows on `instances3d`, `terrain3d` and `skinned3d` unchanged, character for character; **`npm test`: 2,042
  files, 20,331 passed, 0 failed** (8 skipped, 1 todo): the first full run with no sampled allocation test
  failing, which is what T1's rule was for.
  **Wave 0 in human-days (est.), against the plan's about 30:** S0a 5, S0b 12, S0c 13, S0d 11, T1 1, R97 <1,
  H5a 7, S0e 4, T2 <1, B1 3, B2 3.5, the review 1, the coordinator about 4: **about 65.** The overrun is the
  two seams (S0b, S0c) at nearly twice their estimate, the fixtures, and about 11 days nobody planned: four
  defects of Babylon's path that the fixtures exposed, and the review's fixes.
  **Lessons for wave 1's briefs:** a fixture is merged after its picture is looked at; a fix of a draw that never
  ran is seen on the GPU before it is called done; a changed row is traced to the side that changed; a thrown
  frame is a problem of the run; R107 for every comparison; edit tools only (three agents slipped to scripts).
- **Wave 1 launched (2026-12-26)** from `5de6b429b` ("CM3 wave 1: the briefs":
  [the briefs](2026-12-core-frame-cm3-wave1-briefs.md), the shared rules and each task in one committed file).
  Seven agents, each in its own worktree: **C20** (Opus; first to merge), **S0f** (the strongest model, the seam's
  author; its local-caster part waits for C20), **D8a** (the strongest model), **D21′**, **D24**, **W12a** (Opus),
  **H6 then H5's remainder** (Opus, the harness's author). **D2** (the strongest model) starts when C20 and S0f
  have merged. Eight finished worktrees of this session removed by their ids first (58 GB free; five of the
  seven build with cargo). R101 is read with R107: C20 chooses its storage by the engine's light data and by
  Unreal's and Godot's practice, not "by what Babylon's maps are".
- **H6 merged (`9e4e6db58`; harness tests 308 pass, 2 skipped) and run on the GPU: the reference is not yet
  proven, and the run says so by design.** `shadows3d --sets shadows,plain` on the core before C20: 224 verdicts
  "equal to the scene"; the rest are off **by the same texels on both renderers**, so the reference is what is
  wrong: cascades and the plain map by 2 to 35 texels on casters' surfaces (no caster missing or extra: its
  rule for a rasteriser's depth at steep edges, or the bias at box corners), the spot map by about 7,400 texels
  with missing about equal to extra (its spot view mirrored or rotated; a row flip alone leaves 5,196). Back to
  its author with the evidence. **A finding on the core that the GPU confirms:** cascade 3 comes out two ways
  for one scene by cache history (its still caster list keeps the local-bay casters that the list of every
  caster drops by its shadowed-sides test: 2 texels off one way, 1,147 the other). A defect report is asked
  for; the fix is scheduled when it arrives (R107: one scene, one map).
- **C20 merged (`cd75ad794`; about 2 human-days, est.).** Each local light's map at its own size, **arrays a
  size class** (`shadow.spot.{256..2048}`, `shadow.point.{256..1024}` with `.depth` and `.saved`; made only
  for the classes in use). Why not an atlas: WebGPU copies depth by whole subresource and a pass loads or
  clears a whole attachment, so a light in a rectangle could not be saved or restored alone. Past the limits,
  named and counted (`MemoryRefused`, text 1 drawn smaller, text 2 left out): a size past the largest class
  draws at the largest; a full class (256 layers: 256 spot lights or 42 point lights) demotes to the next
  smaller with room. 6 of its 26 tests fail on the old source. **The coordinator's edit (`e72de5398`):**
  `gpu::TEXTURE_SLOTS` 64 → 72, so `MAX_OWN` stays 6 beside fifteen shadow names (a reserve, not a limit;
  the alternative was five cameras with their own targets). The core crate: 667 pass, 0 fail. Unseen on the
  GPU until the harness follows the new names (asked of H6's author). **Open from it:** `Results.ts` shows an
  error code once, so limited lights after the first are hidden (a counter at the next layout revision);
  `Light` has no map-size field, so every light takes its tier's size (**a public API proposal for the
  owner**); the plan's `target_layer` now names a face within a class.
- **D21′ merged (`161972373`; about 5 human-days, est., against 10).** `frame/materialRows.ts` resolves every
  slot in the library's order (the slot's material, the renderer's, the import settings' map, the model's own
  surface), then layers a script Material's values, an instance's, the renderer's overrides and the slot's;
  a slot that draws an asset unchanged shares the asset's rows, an overridden or instanced one has its own
  key (`port.slotPath`). `materialValues.ts` (how values layer, renderer-neutral), `materialResolvers.ts`
  (the port D6, D5a and D18′ register through; its contract in the header). Coordinator: 26 files, 206 tests
  pass with the three guards; **13 of its 15 new tests fail on the old `materialRows.ts`** (verified).
  **Where it follows the engine's meaning and not Babylon's (R107):** an overridden emission colour keeps the
  asset's emission intensity (Babylon's path drops it: `materialOverrides.ts` 145 against
  `builtinMaterials.ts` 175: **a Babylon defect for the owner's list**; **reversed 2026-12-31, K112**: scripts are
  written for a value that is the whole emitted light). **Not live in a real World yet:**
  `worldRows.ts` (D24's this wave) must take the slot's path from `port.slotPath` (asked of D24); the
  `materialOverrides` cannot-draw row and `worldScan.ts`'s detection go when that merges, and its browser
  case `tests/e2e/render-core-d21.spec.ts` runs then. **Open:** lightmaps (need `Batch.lightmap` and the
  RGBD decode: D24's batch files, D5a); anisotropy and mip bias have no column (hard-coded 4: a sampler
  column at the next layout revision); a per-texture transform (the core has one for a material's four
  textures); `HASHED_ALPHA` is D18′'s; two renderers sharing one instance do not share rows.
- **H6's fix round, the harness on C20's names and H5's remainder merged (`a38d280e7`, `f2e1935e1`; about 3
  human-days, est.). The scene reference is proven.** Re-judging the captured run: "proven: yes"; **the core
  equal to the scene at all 190 judged rows; Babylon off at 20** (the spot map and point faces: 1,760 to 3,480
  texels a face at first load, 196 to 301 on +X at every restore, the mover: the not-the-reference table's
  entries, now measured). The two faults were the reference's: the light's quaternion was not normalised as
  `SceneLoader` does it (for a light pointing straight down a sign of 5e-8 turns the view half a turn), and a
  rasteriser snaps corners to 1/256 of a texel (a derived term: an edge moves at most 1/512 texel times
  |nx|+|ny|; 60 texels a renderer pass by it; nothing else widened). The coordinator first merged the branch
  one commit short and read "NO" again: **merge an agent's branch by its head, not by the last hash its report
  lists.** The cascade defect is ruled: R113, task C21 after D24.
- **W12a merged (about 6 human-days, est.).** `render-page`'s `mesh_alloc` refused every mesh with streams
  (`u16::try_from(layout)`): it takes R108's layout word now. Worker protocol 6 (`meshFree`, spare buffers
  both ways; transfers, no shared memory); `core/coreBuffers.ts` is the port host code asks for buffers and
  readbacks (`pageBuffers.ts` on the page side of a worker, refusing at the call what the core would
  refuse); a steady frame allocates nothing after four fixes (the pacer's queue a ring, the GPU-wait closure
  out of `frame`). It edited `CoreMemory.ts` (a wrapper of `mesh_free` that tells the worker's tap):
  accepted, twelve lines. **Known:** on the worker a readback arrives one or two frames later than on the
  page; a memory or readback-slot refusal happens in the worker and the page does not see it (a counter at
  the next layout revision). D24 is granted the `mesh_free` export.
- **The batch after C20, D21′, W12a and the harness merges (three agents building beside it):** generated check
  ok; cargo **1,137 / 0**; null 45; tsc clean; Vitest core + guards 567 of 568; **the smoke and device specs 12
  pass, 1 skipped**; **`shadows3d` on the GPU with C20's core: the scene reference proven, the core equal to
  the scene at all 190 rows** (the point light in `shadow.point.256`, as before), Babylon off at 20. The one
  Vitest miss is `worker/pageFrame.test.ts`'s sampled steady-allocation case: failed in the batch and once
  alone right after it, then passed 3 of 3 alone; C20's agent saw the same in its full run before W12a
  touched the file. **Second sighting: a work item for the wave's review, not a rerun** (what it sampled is
  to be captured the next time it fails).
- **S0f merged (`ef8f8ee3c`; about 2 human-days, est.): R111 as built is R111a in the plan.** `kinds/data.rs`
  (`DataLayout`, `Groups`), `Kind::data_layout()`, `DrawRecord.data`; group 2 chosen by kind in the four
  passes; both casters share one `ready`. As Unreal's vertex factories: the type declares its bindings, the
  draw binds them, the pass files unaware. Its worktree: 1,145 / 0, goldens unchanged, the pinned draw log's
  digest moved only by four null slots a draw. No engine kind has data yet: **built, unseen**. **D2 launched
  (the strongest model) from this merge.** Running: D8a, D24, D2. The coordinator's batch on this merge
  follows.
- **The batch on S0f's merge:** generated check ok; cargo **1,147 / 0**; null 45; tsc clean; Vitest core +
  guards **568 / 568**; `shadows3d` (the reference proven) and `instances3d` on the GPU without a problem;
  the smoke and device specs and W12a's worker case pass (14). **Two new browser cases failed, and the cases
  were wrong, not the core:** C20's and S0f's asserted a spot's and a point light's shadow on the floor, which
  the colour pass does not receive until CM4 (R78); `Graphics.frameStats.passMs` times no local shadow pass
  either, so there is no public sign of a local map being drawn. Both now switch each local light's shadows
  off and on and assert the page says nothing, with the reason and "assert the floor in CM4" in the file; they
  pass. **For every brief that asks for a browser case: say what the frame cannot show yet.** Open: a public
  sign of the local shadow passes (their timings in `passMs`), or the harness run at each tier, so C20's
  sizes at Low, High and Ultra are seen before CM4.
- **D24 merged (`1a2c81da7`; about 7 human-days, est., against 10).** The mesh arena (a buffer a part: vertices,
  indices, each stream; a freed buffer reused when at most a quarter larger than asked, the pool at most
  64 MiB; `mesh_free`); the byte contract W12a carries (the layout word: vertex layout low 16 bits, stream
  bits high 16; the interleaved block, then TANGENT 16 B, UV2 8 B, COLOR 16 B in bit order; indices at the
  next 4-byte boundary); static blocks (`frame/staticBlockRows.ts`, a block row a content layer, show and
  hide write block rows only); HLOD proxies (`frame/hlodRows.ts`: a block flagged PROXY, its fade minus the
  opacity, its caster texel from the header; a proxy casts only into cascades whose texel is at least it);
  the crossfade's rows (fade twin batches, `DRAWABLE_FLAGS.FADE`); `port.slotPath` in `worldRows.ts`
  (D21′'s overrides now reach a World). Instanced meshes were already drawn by shared batches; the core culls
  each instance where Babylon's thin instances cull the group as one box. Its worktree: cargo 1,148, Vitest
  570, the pinned draw log unchanged. The coordinator added `mesh_free` (A2) to the layout crate's exports
  and regenerated. **Built, unseen; the batch with `static3d`, `instances3d`, `impostor3d` follows; the
  four cannot-draw rows (static blocks, proxies, crossfade, material overrides) leave when they are seen.**
  **Not built, each needing an owner:** proxy occluder geometry is not fed, so role PROXY occludes nothing yet
  (the design's acceptance "HLOD proxies occlude": a task for wave 2); an approximate proxy's baked atlases
  are not bound (D5a or D21's port); statics' decals, lights and distance fields (CM4 and CM5 by their
  kinds); `LODGroup.fade` changed alone takes effect at the next membership change; `scene.rs`'s
  `TEMPORAL_RESOLVE` per view (CM6); `CoreHost.meshFree` so `worldRows` stops casting. **An engine defect
  it found (R107), in shared code, both renderers:** at an HLOD fade-in the cells hide at once while the
  proxy's opacity ramps, a dissolving hole; Unreal keeps both and dithers them in complement. To be scheduled
  as a fix of the engine's selection.
- **C21 launched (Opus) from D24's merge:** R113, one scene one map. Running: D8a, D2, C21.
- **The batch on D24's merge:** cargo 1,157 with one failure of the coordinator's making (`layouts.md` §6 lacked
  `mesh_free`: fixed, the layout crate 104 / 0); null 45; tsc clean; Vitest core + guards **574 / 574**;
  `static3d`, `instances3d`, `impostor3d` on the GPU without a problem. **Browser cases, each written unseen
  and each wrong somewhere, the core right:** D24's read a fixture's `.obj` as text where the importer wants
  bytes (fixed: its three fixtures draw: `static3d` 0.18 levels from Babylon's picture, `impostor3d` 0.44,
  `instances3d` 1.38 with 6.6 % of pixels over 8, to be looked at in the wave's kind comparison); D21′'s acted
  on the editor's current World, not the played one, expected a pure red a tone-mapped frame never shows, put
  its slot override on the ground (already green), and layered a renderer's override over the instance it
  meant to show (the renderer's wins, by design). Rewritten: before and after in both renderers, channel-led
  shares. **Material overrides seen on the GPU: red 0.000 → 0.169 on Babylon, 0.007 → 0.168 on the core; the
  slot's green and the instance's blue show in both.** The worker's device-loss case failed once in the batch
  and passed 3 of 3 alone (first sighting, under three agents' load). **The node tests' counts had not been
  printed by the batches since wave 0's close** (the summary's first character is not ASCII and the filter
  dropped the lines; exit codes were 0): shown now, **433 tests, 431 pass, 0 fail, 2 skipped.**
- **Disk (the owner asked):** 41 GB free of 925. The worktrees folder 132 GB (116 folders, 72 untouched since
  before December; this session's 44, of it 20 the core's cargo target and 12 a Tauri target); Comfy-Desktop 99;
  the recycle bin empty. The coordinator removed its own: about 10 GB of old harness captures and five merged
  agent worktrees (51 GB free). The other sessions' worktrees and the Tauri targets wait for the owner's word.
- **D8a merged (`a752b5046`; about 9 human-days, est., against 10).** `graph/spec/`: `PassSpec` (sources: graph,
  per-view or given buffers; dispatches fixed, counted, sized, indirect or a draw), `SpecRun` (one graph pass
  and one device pass whatever the repetitions, R112, by dynamic offsets; all-or-nothing on pipelines;
  readbacks with an in-flight cap), `HostPasses` (the design's `PassHost.declare`: 8 slots);
  `pass_declare`, `pass_free`, `pass_ran` exported and listed in the layout crate by the coordinator. The
  pyramid is one compute spec in a test; `kinds/pyramid.rs` untouched. A real defect found by its own
  mutation tests and fixed: an idle host draw beside a live pass refused the frame. Its worktree: 1,175 / 0.
  **Everything of it is unseen on a GPU until this batch's `render-core-d8a.spec.ts`.** Open: no storage
  texture binding in the device seam; `CoreMemory.ts`'s call types and `CoreRenderHost.passes`; a named key
  range; the pass record's layout into the layout crate; W12a's several-streams case moved its pass index on
  its larger module in 2 of 5 runs (to be watched).
- **D2 merged (`94f4b0fde`; about 8 human-days, est., against 11 for its rest). The composer is linked; no draw
  can carry a shader of its own yet.** `render-shader/src/frame.rs` (`Shaders::compose`: template bits,
  keywords, features, shading models), unrolled includes, guarded slot calls; `passes/shader_key.rs` makes the
  scene and caster text and modules from the whole full key, exports and imports key sets for D19, and its
  header is the contract D3′, D5a, D6, D18′ and D22 fill (a stand-in of each in tests). Goldens and the
  pinned draw log unchanged; the casters' text lost only empty lines. Shading models as Unreal's (one model
  compiled straight, several switched on the G-buffer's model). **What it needs before wave 2's shader tasks
  can draw, all the coordinator's: layout revision 12 (`Material.shader`, `Material.keywords`), the record's
  shader words in `DrawRecord` and `Of`, `Kinds::shaders()`, a `KeyTable` iterator: wave 2's step 0.**
- **All eight tasks of wave 1 are merged** (C20, S0f, D8a, D21′, D24, W12a, H6 with H5's remainder, D2); C21
  runs. The batch on the whole and an independent review are in progress.
- **The batch on the eight merges (`8fbaf1014`):** cargo **1,201 / 0**; null 47; node 433 (431 pass, 2 skipped);
  tsc clean; Vitest core + guards 574 / 574; the player built; `shadows3d` (the scene reference proven),
  `static3d` and `instances3d` on the GPU without a problem. **Browser: D8a's three cases pass, the first
  time any of the pass runner ran on a GPU** (a kernel writes a host buffer, a full-screen draw reads it,
  readbacks return both; an indirect dispatch runs the groups another pass wrote; four bars on the canvas).
  D2's case made the mistake C20's and S0f's made (a local light's shadow on the floor before CM4, R78):
  corrected the same way, passes; the composed caster modules compile on Tint with nothing said. **Three
  failures in the batch were the coordinator's load, not the code:** the survey of old worktrees (72
  `git status` runs and a content check) ran beside the browser cases; S0f's and D2's "the sun's shadow
  returns in 60 s" read 302,873 changed pixels and W12a's `static3d` read 112 draws against 100; alone and
  quiet all pass (worker against page 0.0000 levels). **Lesson: no disk-heavy work of the coordinator's beside
  a browser run.** The sun's shadows not returning within 60 s under load is noted as a sighting to watch.
- **The independent review of wave 1 (Opus, read-only), seven findings, none a blocker:**
  1. *should fix* — the core's own page path keeps a mesh's CPU copy from the whole vertex block, streams
     included (`render-wasm` `mesh_committing`; W12a fixed only the worker's page module): a mesh with a stream
     and an odd vertex count is refused silently and picking misses it; with an even count the copy holds
     stream bytes as vertices. And the core's `mesh_free` never forgets the CPU copy. **Fix task F-A.**
  2. *should fix* — a pass spec's `each` stride is not checked against the device's dynamic-offset alignment
     (256) nor the buffer's size; the null device accepts it and a GPU would lose the frame with two views.
     **Fix task F-B**, with 5 and 6.
  3. *should fix* — the harness's scene reference copies the core's own bias encodings and cascade fit: a wrong
     bias agrees with itself, and for spot and point maps Babylon is no cross-check. Its rasteriser and
     `SNAP_TEXELS` are independent and derived. **Wave 2 task H7:** a zero-bias fixture row with hand-computed
     depths, and the bias transcribed from the design, not from the shaders.
  4. *note* — an HLOD proxy whose opacity moves writes its block row each frame and any block write makes
     batching re-list the whole World (also every render-origin move). Scheduled with the HLOD fade task.
  5. *note* — two kinds sharing one key kind: the first's data layout wins silently (an assertion, F-B).
  6. *note* — two comments state Unreal's practice as fact where the author said "from memory" (F-B).
  7. *note* — `shader_key`'s export has only test callers until D19 (wave 3) calls it: accepted as the contract.
  Seams it read and found consistent: D24's mesh bytes against W12a's, `mesh_free` with generations, R109's
  dither per view, C20's classes against the cache, S0f's 31 layouts. Unread by it: every test file,
  `scene.rs`, `colour.rs`, `gbuffer.rs`, `shadows.rs`, W12a's spare buffers on device loss.
- **C21 reported (about 2 human-days, est.), not merged:** a kept cascade layer holds every caster of its box
  whichever history drew it; the frame after a whole draw ran 4 still passes and runs 0; local faces of a
  rangeless light are now keyed by the camera's near and far (a stale face before). Babylon has the cascade
  defect too (not the reference there). Its finding became **R113a** (a kept pass's small-caster rule is a
  function of the layer, never of the eye) and it is building that on the same branch.
- **Old worktrees cleared (the owner's word, "Clear old worktrees"):** of 72 folders untouched since before
  December, 38 registered and clean (branches kept), 31 unregistered whose every file is in the repository's
  history and one empty are removed; two are kept because they hold files found nowhere else
  (`game-engine-status-fa5a1d`: 5 skill exports; `great-edison-d2c0a0`: a `launch.json` and one source file).
  Seven of the registered ones held only a `node_modules` junction to the main checkout's: unlinked without
  following (the main `node_modules` intact, 30,993 files). 77 GB free, from 41.
- **F-A and F-B launched (Opus)** on the review's findings 1 and 2 (with 5 and 6), from `5ab38585b`.
- **C21 merged (`ce08b05aa`) and seen on the GPU: not right yet.** Its browser case passes and every row before
  the cache sequence is equal to the scene, but at the sequence's steps the core is off the scene in 14 captures:
  cascade 2 holds 157 to 160 texels the reference says are clear, cascade 3 lacks 15 to 19 texels of
  `mover-sun`. **The coordinator's ruling was the cause (R113a left the moving pass on the eye's rule, while the
  whole pass draws the movers by the layer's): a mover near the threshold is in the layer by one pass and not by
  the other.** R113a corrected: one small-caster rule a cascade, the layer's, for every pass of it. Sent back to
  C21's author with the report and the captured run (re-judged in Node); Babylon's sides cull now shows on
  cascade 2 as well, so its not-the-reference entry widens. Wave 2's step 0 and the tasks the wave's review and
  reports added (S0g, R97b, H7, D24b, E1) are in the plan.
- **F-A merged (`b07896491`; about 1.5 human-days, est.).** Both defects were real. `interleaved_bytes` lives in
  `render-plan` beside `GeometryStore` (the page module's function moved, not copied); the core's copy keeps
  the interleaved block; a refused copy is a record on the error ring; `mesh_free` forgets the copy. Fails
  before: an odd count kept no copy, an index past the vertices hit stream bytes, a freed mesh still answered.
  Its worktree: 1,204 / 0. Left: the page module's own commit still drops a refused copy silently (no error
  ring there): W12b's.
- **F-B merged (`485b75996`; about 1.5 human-days, est.).** A spec's repeated binding is refused when declared
  if its stride is not a multiple of 256 (`Refusal::Unaligned`, by pass, binding and alignment), and a buffer
  too short for the frame's repetitions stops the pass that frame, named and counted (`buffers_short`); the
  null device refuses the wrong number of offsets, an unaligned offset and an offset past the buffer's end, in
  render and compute passes; two kinds with one key kind and different data fail the frame by name; the two
  comments say "from memory". Fails before: 6 of its tests, a seventh does not compile. Its worktree: 1,210 / 0.
  Open, into S0g: the alignment as a constant of the device seam (it has no limits today), a size for a
  buffer a kind gives (`Source::Given`). **What only a GPU shows: that real validation agrees with the null
  device's model.**
- **C21b merged (`81929ddf9`; C21 with its two rounds about 3.5 human-days, est.).** One small-caster rule a
  cascade, the layer's, for every pass. The two GPU symptoms were the reference's (it judged layers drawn whole
  as a moving pass draws them: the eye's rule for `mover-sun`, the camera's sides for `mover-local`); the core
  had the defect the coordinator described as well (a null-device test: cascade 2 held `{1,2,5}` by one pass
  and `{1,2,5,6}` by the other). The reference now reads which passes drew a layer from the capture's state.
  Cascade 2 joins cascade 3 as not the reference for Babylon (its sides cull drops the bay casters, 822 texels,
  and `mover-local`, 103). **The "reference proven" line now rests on cascades 0 and 1** (20 rows, 40 captures,
  both renderers equal to the scene): H7 is what gives the rest an independent check.
- **Wave 1's closing batch, on a quiet machine (`81929ddf9` with the modules rebuilt):** cargo **1,218 / 0**;
  null 47; node 441 (439 pass, 2 skipped); tsc clean; **the full unit suite 2,048 files, 20,372 pass**; the
  player built; `shadows3d`, `static3d`, `instances3d`, `impostor3d` on the GPU without a problem;
  `shadows3d`: the reference proven, **no core row off the scene (90 targets equal to the scene)**; the smoke
  spec with the device spec and the eight new cases: 24 pass, 1 skipped, 1 fail.
- **The one failure, third sighting, was the case and is fixed:** S0f's (and D2's) "the sun's shadow returns"
  read 302,873 changed pixels in runs of several windows and passed alone every time. The picture at the failure
  is the right one (compared with a passing run's); the case's **baseline**, taken at the first steady frame,
  preceded a late change of the whole floor's shade when windows compete. The baseline is now the picture after
  one whole off-and-on; five cases twice each in parallel: 16 of 16. What arrives late in the core frame under
  load (the whole floor 16 levels off for a moment after "steady") is not yet named: to look at with CM4's
  environment, where late inputs are that milestone's subject.
- **Wave 1 is closed.** Tasks merged: C20, S0f, D8a, D21′, D24, W12a, H6 with H5's remainder, D2, C21 (two
  rounds), and the review's F-A and F-B. Human-days (est.): C20 2, S0f 2, D8a 9, D21′ 5, D24 7, W12a 6, H6 and
  H5 6, D2 8, C21 3.5, F-A 1.5, F-B 1.5: **about 51.5**. Seen on the GPU: local maps by size class, a kind's
  data bindings, the composed caster modules, the pass runner (kernel, indirect dispatch, readbacks, a
  full-screen draw), material overrides, static blocks, HLOD proxies, instances, the impostor fixture, the worker
  frame equal to the page's (0.0000 levels), one map by either history. **Unseen:** misaligned or short pass
  bindings on a real device (refused before they reach it), C20's sizes at Low, High and Ultra, the proxy as an
  occluder (D24b), the baked atlases (D24b). Lessons: merge a branch by its head; no disk-heavy coordinator work
  beside a browser run; a browser case's baseline is taken after a cycle, not at the first steady frame; every
  browser case written unseen was wrong somewhere (the rules are in wave 2's briefs); a ruling of the
  coordinator's is checked on the GPU like anyone's code (R113a's first form was wrong).
- **Wave 2, step 0 launched from `bb1e1f70e`:** S0g (the strongest model), R97b (Sonnet), H7, D24b, E1 (Opus).
- **R97b merged (`5dc318fbb`; about 0.5 human-days, est.).** The four rows and what only served them are gone
  from `cannotDraw.ts` and `worldScan.ts`; five tests fail on the base. `coreFrameWorld.test.ts` failed once
  under load in its worktree and passed alone and on rerun (first sighting).
- **H7 merged (`cc39b63b4`; about 2 human-days, est.). An agent that did not read the core wrote the design's
  formulas and found what a self-agreeing reference could not:**
  - *The plain sun map snaps and sizes on the wrong texel:* drawn 1.2 times wider than the fitted box
    (`SHADOW_ORTHO_SCALE`, Babylon's `shadowOrthoScale`, copied into `render-plan`), but snapped and biased
    on the fitted box's texel: the step is 0.833 of a drawn texel (the map shimmers as the camera moves) and
    the normal bias a quarter texel short. ADR 0719 says the map's own texels. Babylon's defect, inherited.
  - *Softness exactly 0.6* takes the wide kernel by an f32 comparison; ADR 0688 puts it in medium.
  - *A design sentence is wrong* (`proof-layouts.md`: the normal bias "along light_dir"; it is against the
    normal by bias × sine, as Babylon's).
  - *Constants with no written source:* the depth-bias factors (1.5, 0.5, 1), the cascade radius rounded up
    to 1/16 m, the cascade depth range, the local near plane 0.05 m, the point face's near term.
  - Equal: the kernels at the fixtures' softness, every cascade's normal bias, the spot's, the plain map's reach.
  - A new fixture, `shadowplane3d`: a sun, a spot and a point light each straight over a plane and a box, zero
    bias, the depths worked by hand in its README (0.5 and 0 for the sun; 0.9946… and 0.9928… for the spot;
    the point face by formula). The report's header gains "the reference's bias and fit checked against the
    design: yes / NO". Node tests 335 (333 pass, 2 skipped). **To run on the GPU: every `shadowplane3d` row
    equal to the scene.**
- **C22 launched (Opus) from `cc39b63b4`:** the plain map's snap and bias on the drawn texel (R107: the core is
  built right, not like Babylon), the 0.6 boundary, the design's sentence, and the constants written down with
  "right on first principles" or "Babylon's value" for each.
- **E1 merged (`97220a00d`; about 1 human-day, est.).** The selection is `src/engine/render/hlod/selection.ts`
  with the streaming service (`scene/partition/service.ts`): a leaving cell stays active and shown until its
  proxy is opaque (a `deactivation` gate), and `cellFade` is the complement of the proxy's opacity. Under ADR
  0786 §2.1 and 0542 §4, no contradiction; `onCellDeactivating` fires up to `hlodFadeFrames` frames later (the
  status row says so). Six tests fail on the base. No renderer edited: **neither reads `cellFade` yet, so the
  cell draws opaque while the proxy dithers in (no hole; the cell's side does not dither).** The core's reader
  (block rows' fade twins) goes to D24b's follow-up in wave 3 with D14's dither; Babylon's is not built (R107's
  default: its path is removed at the cut-over). Its `vitest related` run of 2,048 files had three timeouts
  under load that pass alone (`babylonFrame`, `volumetricFog`, `WorkerSurface`).
- **D24b merged (`2b12316f9`; about 6 human-days, est., against 3).** A block write whose flags, layers and fade
  are unchanged (an origin move) asks the batching rules about 0 rows, a fade about its block's rows only
  (before: every drawable row; a 2,000-frame test holds the lists equal to the whole walk's, and a mutation
  broke it); `LODGroup.fade` alone moves the version; a proxy occludes whatever its width and declares an
  occluder through `Occluders`; the baked albedo, ORM and emissive atlases **were already bound** (D24's own
  note was wrong) and the object-space normal atlas is now withheld instead of read as tangent-space. Asked of
  revision 12 (sent to S0g): an occlusion texture column, an object-space normal flag.
- **A gap the plan did not have, found by D24b: the whole core frame runs no occlusion.** The core's software
  occlusion runs for Babylon's draws (extraction) and is not switched on in `Graphics.renderCore.frame`: no
  view carries `OCCLUDE`, `Occluders` declares only in extraction, the tier is not passed, the frame stats
  have no occlusion figure. No CM1 to CM3 task turned it on. **Task O1 launched (Opus) from `2b12316f9`**:
  the same occluders, tier rule and conservative rules as today, the proxies' occluders with them, proof on the
  null build and a browser case on the draw count with the picture unchanged.
- **C22 merged (`e27ba5949`; about 1.5 human-days, est.).** H7's first finding was real in the core: the plain
  sun map was snapped on `2·half/size` and drawn 1.2 times wider (a step of 0.833 drawn texels; the normal bias
  1.25 drawn texels for 1.5). A second defect found with it: for a sun within 2.6° of vertical the snap took +Z
  as up where the view's look-at takes +Y (0.894 texels a step). **Fixed: the widening is gone** (Babylon's
  margin for a box fitted to casters; the core's square already holds every receiver of the frustum sphere's
  disc, and the widening broke ADR 0719's "at most `shadowArea`"), the snap uses the view's own axes; texels
  are 1.2 times finer. H7's second finding (softness 0.6) was the harness's copy only, not the core. The
  constants are written in `proof-layouts.md` ("Shadow constants as built"): the cascade radius' rounding, the
  cascade depth range and the local near plane are right on first principles; **the depth-bias factors (1.5,
  0.5, 1) and the point face's near term are Babylon's values**, proposals recorded (the bias once in every
  kind; `(d − near)/(far − near)`), not taken: no defect is shown, and a bias change is a picture change to
  decide with CM4's receiving side. Its worktree: 1,220 / 0. The coordinator added the not-the-reference
  entry for `shadow.plain/Sun`. **To see on the GPU: `shadows3d --sets plain`, the core's plain map equal to
  the scene.**
- **O1 merged (`029316583`; about 4 human-days, est., against 2).** The gap was wider than D24b's list: the
  host wrote no occlusion role or occluder id for renderers; the core's stage could not hide a core-frame row
  (no `vis_slot`: a live, visible, slotless row outside a static block is now a member); geometry passes lacked
  `SEEN_ONLY`, so hidden rows were still listed for a GPU test that does not run yet (F25 clears it for the
  views it culls); no tier fields were set. Eight tests (seven fail on the base; the orthographic one cannot
  fail by design). Its worktree: cargo 1,223 / 0. **The coordinator's edit after the merge:** `CoreHost.packets`
  readable, and `Occluders` declares nothing into a packet host (the page module plans nothing); with the
  modules rebuilt, worker and occlusion tests 97 / 97. **A World drawn in a worker gets no occluder
  declarations (it hides nothing, which is safe): a packet section for them goes to W12b (wave 3).**
  Proposed to the owner, not built: `Graphics.frameStats` occlusion figures (`occlusionTested`,
  `occlusionCulled`, `occluders`); no such public field exists on either path. Sent to S0g: `ViewParams.
  layer_mask` read by the occlusion stage too.
- **Found by O1, not its task: with an `LODGroup` in the World the null build draws no sun map, and the sun
  map draws only the ground block.** Unverified by the coordinator; task C23 looks at it.
- **Lesson:** after Rust merges, the coordinator's Vitest runs on a stale module until `build:render`: six of
  O1's tests "failed" on the merged tree for that reason alone. Rebuild before judging a merge's tests.
- **S0g merged (`17290a828`; about 6 human-days, est.). Layout revision 12** (`ABI_VERSION` `0x3ea29ab8`; no
  new table, record or export; `layouts.md` §13), from an audit of what wave 2 and 3's tasks need:
  `Material.shader`, `keywords`, `features` (the audit's find: shader, keywords and shading model were not all
  of a shader's key), `values`, `textures`[8] with samplers; the frame's texture anisotropy and mip bias; the
  pass record's 35 names and the host's key range in the layout crate; counters (`readbacks_dropped`,
  `dispatches_refused`, `host_refusals`, `errors_reported`); an indirect flag in the draw log; D24b's occlusion
  map slot and object-space normal flag (the flag only: its key bit and template line are D3′'s); O1's
  annotation. The material table is full (32 columns). Left out, with reasons: a per-texture transform,
  anisotropy as a column, a `setEnabled` export.
  - **A draw carries its own shader:** `DrawRecord::with_shader(ShaderWords::of_material(…))`, a kind's
    `shaders()`; the host's `CoreRenderHost.passes` (`frame/hostPasses.ts`: declare, ran, free, setEnabled,
    buffer), redeclared after a device attaches; `CoreHost.meshFree`.
  - **Found and fixed by it:** a key the composer refuses had identity 0 and drew with `lit`'s module; it now
    has no module (skipped, counted).
  - Its worktree: cargo 1,239 / 0, null 47, Vitest core and guards 593. Goldens and the pinned draw log unchanged.
  - **Built, unseen on a GPU:** a registered shader's module compiling, a kernel's writes, a full-screen pass's
    picture. **No browser case:** no public path declares a host pass yet (wave 2's D5a and D6 give the first).
  - The coordinator after the merge: modules rebuilt (`f441fd9ac`); `worldRows` frees a mesh through
    `CoreHost.meshFree`; the `featurePasses` cannot-draw row, which nothing said any more, removed. Left: its
    note that `HostBuffers.test.ts` makes a second `HostBuffers` beside the port's (a stale staging address
    risk in the test only).
- **On the merged tree (C23 running beside): tsc clean; Vitest core 582 of 583.** The one failure,
  `WorkerSurface.test.ts`'s several-streams case (a first number 35 for 28), passes alone 3 of 3: **its third
  sighting under load, so it has a task, T1 (Opus), with the two other worker cases that failed once under
  load** (the sampled allocation, the device loss): reproduce under load on purpose, find the cause, fix at
  the cause, no retries or longer timeouts.
- **C23 merged (`26d3e4abd`; about 2 human-days, est.). Both of O1's claims were real, with separate causes:**
  - *An `LODGroup` in the World emptied the sun's maps.* The group turns on the core's LOD stage, which gives
    caster levels only to a view flagged `VIEW_FLAGS.CASTERS`; the core frame flagged none, so every caster
    level was "none", the casters' pass listed nothing, and the empty layers were kept. Fixed in
    `frame/viewRows.ts` (the main row carries `CASTERS`, as Babylon's `coreViewRows.ts`); a caster's level in a
    shadow view is the engine's existing rule (`select.rs`). **The GPU fixtures hid it:** `impostor3d`, the
    one fixture with a group, has its shadow targets marked not-the-reference and nothing judged them against
    the scene. A lesson for the exit's comparison: a not-the-reference target is judged against the scene or
    it is judged by nothing.
  - *The plain sun map sat ahead of the camera.* Its fit was capped at `shadowArea` (20 m by default) but kept
    the centre of the uncapped frustum sphere: a 20 m box 120 m ahead at High's distance, 30 m at Low's; only
    a large ground reached it. Fixed in `render-plan` (`plain_reach`: the distance whose sphere is exactly
    `shadowArea` wide). **The engine's own fit (`src/engine/render/lights/shadowFit.ts`, Babylon's path) has the
    same defect:** a one-cascade tier's sun map there holds no caster near the camera. Not fixed (R107's
    default); for the owner.
  - Four host tests and two `render-plan` tests fail on the base. Its worktree: cargo 1,227 / 0.
  - The coordinator after the merge: the harness's reference takes the reach (`views.mjs` `plainReach`), the
    not-the-reference entry and the design's constants table say it, a stale test comment removed; harness
    tests 335 (333 pass, 2 skipped); modules rebuilt.
- **A read-only survey before wave 2's briefs (Opus) found the six tasks cannot branch as drawn (R117).** The
  geometry template includes no composer contexts and has 13 slot markers; the two caster templates and the
  colour template have none, so plugin, graph and hair code cannot compose, and the templates are D3′'s files.
  No registry of shaders or plugins exists in the core (`Kind::shaders()` is answered by no kind; the host's
  `slots` is a stub). Group 1 binds four textures and no values block. A draw cannot bind a texture (a batch's
  lightmap, a crowd's impostor atlas). The material port lets one resolver speak. A new variant bit breaks an
  assert in `scene.rs`. Also settled: D6's twelve targets cannot all capture in CM3 (R115); glass has no
  geometry output (R116); the clusters' late pass needs a pyramid that was F25's (R114); vertex colours look
  largely built by D24. **Wave 2 becomes: S0h (the second seam) beside D8b′, then the other five.**
  [The briefs](2026-12-core-frame-cm3-wave2-briefs.md).
- **The owner (2026-12-26), on the plain sun map's placement in the engine's own `render/lights/shadowFit.ts`:
  "I'd rather not waste time fixing Babylon stuff unless our renderer will use it."** The core has its own fit
  (`render-plan`), and only Babylon's lighting reads that file: not fixed. R107 item 5 stands without the
  "unless the owner asks" question being put again. The disk question is closed too ("the cleanup we've done is
  good for now"): the two kept worktree folders and the Tauri build folders stay.
- **The owner (2026-12-26): "Can we timebox these load & smoke tests? Hours of running isn't sustainable or
  acceptable."** The limits from now on: an agent's load reproduction or flake hunt 15 minutes in all (T1 told
  to wrap up within 15 minutes with what it has); a check batch between steps 30 minutes, with only the
  fixtures and browser cases the merged work touched; a wave-end batch 45 minutes; every long command under
  `timeout`, an overrun stopped and reported, not rerun. The briefs carry the rule.
- **T1 merged (`81c952cf8`; about 1.5 human-days, est.), stopped at the time limit.** *The several-streams case*
  (reproduced 5 of 24 loaded runs): the first number is the draw log's pass index, counted across the frames
  drawn before, and how many frames that is depends on the pipeline manager's pacing (2 pipelines a frame, 1
  after a gap over 100 ms): the product is right, the test now counts the pass place within its frame (0 of 24
  after). *The sampled allocation* (1 of 24; every time with the optimiser off): `pageFrame`'s answer loop boxed
  mask words over 2^30 until V8 optimised it; **fixed in the product** (one cached `subarray` and `set`, no
  allocation in any tier) and the test holds V8's tiers still while it samples. *The device-loss case:* not
  reproduced in 24 loaded runs, untouched.
- **Step 0's batch, in two boxed parts (about 5 and 13 minutes; no agent running):**
  - cargo 1,241 / 0; null device 47; node tests 452 (450 pass, 2 skipped); tsc clean; Vitest (the core, HLOD and
    partition folders) 690 of 691: `WorldPartition.test.ts`'s "streams HLOD proxies…" read `hlodDrawn` 2 for 1
    in the run and passes alone (first sighting; rerun once, left).
  - The player built. **`shadowplane3d` (H7's hand-computed fixture, first GPU run): every core row equal to
    the scene** (four cascades, the spot map, six point faces, in every load). Babylon's cascade 3 lacks the
    spot and point bays' casters (R113's defect again): recorded as not the reference, and the reference then
    reads proven. **`shadows3d` (shadows and plain sets): no problem, reference proven, 332 rows equal to the
    scene** (C22's and C23's plain map on the GPU). `impostor3d`, `static3d`: no problem.
  - Browser: the smoke spec, **O1's case (first GPU run of occlusion in the core frame: 22 draws occluding
    against 24 with the camera's occlusion off and 24 at Low, the picture unchanged)** and D24b's `static3d`
    case pass (core against Babylon 0.18 levels; draws 100 against 26). D24b's `impostor3d` case failed on its
    own unseen assertion (it bounded core against Babylon by `static3d`'s figure on a fixture whose impostors
    the core does not draw until D14): now it asserts the steady picture is unchanged by the fade change and
    records the other figure; passes.
  - To watch at the exit's timing: `static3d` draws 100 against Babylon's 26 (the core's count is every pass's).
- **Wave 2's step 0 is closed** (S0g 6, R97b 0.5, H7 2, E1 1, D24b 6, C22 1.5, O1 4, C23 2, T1 1.5: about 24.5
  human-days, est., against 10.5 planned for the first five; four tasks were added from findings).
- **D8b′ merged, partly built (2026-12-26; about 9 human-days, est., of a task that now reads about 19).** Its
  report: rows, culls, early draws and the pyramid built; late phase, shadows, streaming, wiring, browser case
  and station not; three holes in revision 12 (R118 in the plan). Read critically: its edits outside its files
  are `lib.rs` (one `pub mod`), a new naga test in `render-shader`, `draw_log_pinned.rs` re-pinned for three
  more group 2 layouts (counts equal) and `kinds_data.rs`'s helper subtracting the one built-in layout; all
  taken. It ran the workspace once before its last fixes; the coordinator ran it on the merged tree with S0h
  building beside: cargo 1,262 passed, 0 failed, no `^error` line; modules rebuilt, `--check` ok; tsc clean;
  Vitest core 587/587. No GPU run: nothing it built can draw yet. **Lesson:** a task this size on a kind
  whose data has no route into the core should have had its route in the seam's audit; the survey before
  wave 3 asks of every kind "how do its bytes arrive" as well as "which files".
- **S0h merged; wave 2's step 1 is closed (2026-12-26; S0h about 7 human-days, est.).** 47 slots, 22 placed;
  a material's block and textures in group 1 of all four passes; variant bits 11 to 14 reserved, 15 free; the
  registry and its four exports; a draw's two textures; no revision 13. Its edits outside its list (the pass
  shader, `gpu/bind.rs`'s 32 entries, the casters' keys, tests) taken. On the merged tree, no agent running:
  cargo 1,282 passed, 0 failed; null device 49; node 452 (450 pass, 2 skipped); tsc clean; Vitest core and
  materials 593/593; modules rebuilt and committed. **GPU, 10 minutes of a 20-minute box:** `shadows3d`
  (shadows, plain), `basic3d`, `static3d`, `instances3d`: every load ran, no problem line; the smoke spec 9
  passed. The colour pass's fragment stage has 2 textures and 1 sampler left: CM4's lighting inputs must fit
  or share.
- **Step 2's survey came before its briefs** (R117's lesson applied) and found the second seam short again:
  no varying for UV2, the tangent or a shader's own data; no view time or size; a plugin could have no
  uniforms or textures; an instance's lightmap rectangle never reached the shader; no route for the crowds'
  bakes. Ruled R119 to R127 instead of a third seam task: D3′'s first part is the contract, the rest run
  beside it.
- **D3′ part A merged (2026-12-26, 31 minutes of agent time): the contract.** The contexts' second half, the
  varyings at 9 to 12, `view.time` and `view.size`, `inst_st` in the instance record (0.0625 texel worst on a
  4,096 atlas), the casters' streams. It edited `frame.rs` (D5a's: `SLOTS_OWN`) and `kinds/tables.rs`; taken.
  With five agents building beside: `render-shader` and `render-core` 947 passed, 0 failed; tsc clean; Vitest
  core 593/593; modules rebuilt. **Found: the casters have no `view` and no `inst_st`** (group 0 there is the
  light's record), so a shadow cannot follow a time-animated displacement of a graph or plugin: D6 reports the
  smallest change; the three readers were told. No GPU run: it changes no picture, judged at the step's batch.
- **The owner's computer went down with step 2 running (2026-12-27); the build continues in a cloud session.**
  The old session's transcript cannot be read from here, so the state was taken from the repository: the
  integration branch on `origin` ends at D3′ part A's merge (`6808d16aa`); the six agents' branches were never
  pushed and stay in worktrees on that computer. **The owner (2026-12-27): "Relaunch here - however, if you need a
  system with a GPU, let me know and I'll run you on my backup laptop."** So D3′ part B, D5a, D6, D18′, D8c′ and
  D8b″ start again from their briefs (a section added to the wave 2 briefs says what changed); the worktrees on
  the owner's computer are superseded and the old session's agents must not be continued or merged without a
  comparison. The integration branch here is `claude/quirky-bell-s3hug7` (the only branch this session may push),
  fast-forwarded from `claude/zen-neumann-0c5df7`. **No GPU here** (the owner's rule for cloud sessions): fixture
  runs, browser cases and timed rows collect into a run sheet for the backup laptop at the step's batch.
  **Baseline in the container (4 cores, quiet): cargo workspace 1,287 passed, 0 failed, 3 ignored, 4 min 38 s.**
- **The container's tools (2026-12-27):** the pinned toolchain, the wasm target and wasm-bindgen 0.2.130 installed;
  null-device tests 49 / 0; `npm run build:render` 2 min 20 s, `--check` ok. **The modules built on Linux are
  not the bytes built on the owner's Windows machine from the same sources** (`myco_render.wasm` 2,046,016
  against 2,052,833 bytes; the crates' symbol hashes differ, as cargo's metadata takes the host): the source
  and tools hashes are equal and `--check` accepts either. The committed modules were left as they were (no
  source changed); from the next Rust merge the committed modules are this container's, and a rebuild on the
  Windows machine will show them as changed without a source change. Agents share one cargo directory
  (`/tmp/myco-target`, 1.2 GB against 9.4 GB a worktree) and run heavy commands one at a time under a lock.
- **Step 2 relaunched (2026-12-27):** six agents from `6be42aba5`. Two grants to D8c′ since: R128 (a kind reads
  the frame's host buffers from `Setup`) and R129 (a crowd's casting agents fed to the shadow plan as movers).
- **Five of step 2's six merged (2026-12-27), D8b″ still building.** In the order merged, each checked on the
  merged tree in the coordinator's own cargo directory (below), human-day figures the agents' estimates:
  - **D18′, hair, skin and eye (about 7; 93 minutes of agent time).** A resolver and three registered shaders: the
    geometry halves. Registered in `parts.ts`. The cannot-draw row is split: the lights of the three (CM4), said of
    every such material whoever draws it, and subsurface materials (CM4). Hair's hashed cut is on only under TAA
    (`material.ts`; the abi's comment says always: the product's doc wins). The eye's block is hand-declared at
    binding 9 (see the open items).
  - **D3′ part B, the reserved variants (about 6; 97 minutes).** Vertex colours, the tangent stream's bytes, the
    second UV set, object-space normal maps, the hashed cutout in both scene passes and both casters (Wyman and
    McGuire 2017, a PCG3D hash, a MikkTSpace frame). The cannot-draw row for vertex colours left. **Base did not
    draw vertex colours at all** (the plan thought it did).
  - **D5a, plugins' own values and textures, coded casters, the lightmap's inputs (about 10; 99 minutes).** The
    registry's record is version 2. Where it met part B in the casters' keys the merge was real: a module is the
    five low text bits, the hashed cutout's, then the attributes' four (10 bits of 16); the names' buffers hold 13.
    Only cutouts cut shadows (Unreal's masked materials). The cloud shadow plugin is ported and unregistered: its
    term waits for CM4's lighting slots.
  - **D6, shader graphs and shader assets (about 8; 112 minutes).** Eleven targets compile to goldens that naga
    validates in all four templates; fog is refused (D12b), unlit draws lit until F5. Registered in `parts.ts`. Its
    id hash was a copy of FNV-1a, which the ADR 0475 guard refused at the merge: it is `core/hash.ts`' now.
  - **D8c′, crowds (about 11; 107 minutes).** Four tiers, the camera and shadow culls, indirect draws, the bakes on
    host buffers, the mover feed (R128, R129). The cannot-draw row for crowds left. Ruled R130 at the merge: which
    tiers cast is the plugin's (ADR 0786 §4.6), so the not-the-reference entry written ahead for `crowds3d`'s
    shadows left as well (no run stands behind it, and on the fixture both renderers cast the same agents).
  - **On the tree after the fifth merge, one agent building beside:** cargo workspace 1,346 passed, 0 failed, 3
    ignored, no `error` line (3 min 53 s); null device 49; node (fixtures, reference, kinds, the render tests) 224;
    tsc and the engine's tsc clean; Vitest, the core folder and the guards, 707 of 710 (the three below); modules
    rebuilt and committed at the three Rust merges (`myco_render.wasm` 2,219,853 bytes). **Shown failing without
    the change, by the coordinator:** a broken golden (D18′), the streams' test on the module before (D3′ B, 4 of
    5), the registry's on the module before (D5a, 9 of 18), the crowd's shadows without the feed line (D8c′, 4 of
    7). **No GPU run yet:** every fixture and browser case of the five is on the run sheet.
- **Three fixes at the merges (2026-12-27), each with a test that failed before.** (1) **A material row past the
  drawables' rows lost its shader's columns, silently** (found by D6; in since S0g): the writer tested a material
  handle against the drawables' generations, so from row 257 of a World of few drawables the shading model, shader
  words, values and further textures stayed unwritten; 344 of 600 rows in the test. (2) A surface whose normal map
  holds object-space normals says so in its row (the HLOD proxy's atlas, part B's gap). (3) A row its resolver
  made blended is said once not to be drawn (a transparent graph).
- **What fails in this container on the base too (2026-12-27; `6808d16aa` in a scratch worktree, quiet):** the
  three sampled-allocation tests (`Results.allocation`, `coreOcclusion`, `pageBuffers`), and Babylon's
  `materialPluginCode` eye snapshot (a double's last digit); `coreFrameWorld` fails 2 runs in 5 there (a lazy
  feature's warning arrives late: `skinnedSprites`). None is the step's. The first four go on the laptop's run
  sheet as plain Vitest runs, to see whether they are the container's (Linux, Node 22.24) or the code's;
  `coreFrameWorld` waits on wall time and wants a task (it has now failed in two sessions).
- **Lessons from the five merges.** (1) **A shared cargo directory goes stale between worktrees** (cargo keys a
  workspace's crates by path inside the workspace, so six checkouts are one crate to it): four agents saw another
  worktree's library and had to touch `lib.rs`. The coordinator's checks run in a directory of their own
  (`/tmp/myco-main-target`); the next wave's agents get one each with debug info off (1.2 GB), or one shared with a
  `touch` rule written into the brief. (2) **`parts.ts` reaches every test that imports the engine's index**, so
  registering a resolver changed three test files that tested the writer's fallback; the coordinator runs the
  whole core folder at each merge, not the task's files (the first merge ran three files and missed one).
  (3) **Name the hash guard** (`src/engine/core/hash.test.ts`) in briefs that mint ids. (4) Two ways to bring a
  resolver now exist (once for good, `parts.ts`; with the first surface and gone with the last, D6): wave 3's
  survey picks one.
- **Open after the five, for D8b″'s merge or wave 3's survey:** tangents never reach the core from a World (four
  lines in `worldRows.ts`, D8b″'s file; part B built the bytes and the variant); with no casting light static
  blocks and HLOD proxies get no instance room (`worldRows.ts` 300, a bug from before the step; needs its test);
  the casters have no time (D6 gives the change: a `frame` vector in the casters' uniforms at bytes 96 to 112,
  and cached maps must redraw animated casters); a graph's cutout casts a solid shadow until its caster is wired
  to D5a's coded casters; D6's and the eye's blocks are hand-declared at binding 9, so a plugin with values of its
  own is left off such a material, by name (they should declare through the registry's version 2); `SurfaceCtx`
  has no `f90` and no `inst_st`, `Material` no `shading_params` (CM4's lobes and the lightmap's decode need them);
  resolvers are not told when a source is freed (two resolvers each found their own way to take blocks back);
  live graph edits use up the 256 shader ids; no public path turns on a plugin's code or a coded caster, so D5a's
  two have no fixture.
- **The review of where the five meet (2026-12-27; a fresh reader, read-only, 5 minutes) found what no task's
  tests could:** (1) a crowd ignores a material's vertex code in a view and applies it, in world space, in its
  shadow (R132: off on such kinds until wave 3's seam, said by name); (2) a graph's cutout on a crowd casts solid
  (the crowd kind lacks the mesh kind's "has code" rule); (3) a graph cutout whose alpha comes from vertex colour
  loses its whole shadow (the casters leave `surface.albedo` 0); (4) nothing refuses a plugin and a shader both
  writing `own0`/`own1`; (5) a graph refused a values buffer draws white and says nothing; (6) an animated
  material value allocates each frame it is rewritten (graphs, the eye); (7) four exports only tests use
  (`HAIR_STRAND`, `SKIN_SURFACE`, `HAIR_SKIN_EYE_SHADERS`, `CROWD_BAKE`); (8) a shader's trial compile never
  tries the casters' `HASHED` and attribute names, and a graph's normal map always uses the derivative frame.
  It also listed the 2.2 power (R131). **Holds, as read:** the casters' merged keys (10 and 12 module bits of 16,
  at most 11 and 12 names in 13), the hashed cut under `Equal`, group 1's bindings (values 9; shaders' textures
  10 to 21; plugins from 21 down; the lightmap 22 to 25), shader ids refused when taken, the capacities, no
  varying or flag bit used twice. A correction to the entry above: a graph's cutout on a mesh with UVs does cut
  its shadow already (`mesh.rs`' coded rule); it is crowds and meshes without UVs that cast solid. **A fix round
  of two tasks runs beside D8b″** (the briefs' last section).
- **Step 2's reviews and fix rounds (2026-12-27 to 28), before any GPU run.** The owner asked for thoroughness on
  the renderer's correctness, so after the review of where the five meet, five more reviews were made, each a fresh
  reader of one area, read-only: shadows (S1 to S8), the scene passes (P1 to P6), culling, LOD and occlusion (C1
  to C7), the host's rows (H1 to H5), device, graph and worker (D1 to D7). **Every finding and its state is in
  [the register](2026-12-core-frame-cm3-review-findings.md)**, which is kept true at each merge; this entry holds
  the figures. The fix tasks' rule was **reproduce first**: a failing test for the stated reason, then the fix,
  and where Babylon is the unstable one the right result is built, not Babylon's (R107). Every finding merged so
  far reproduced; several were wider than read (FX10's D2 and D4, FX4's S8).
  **Merged, in order, each with the whole core folder and the guards, the cargo workspace where Rust changed, the
  module rebuilt and `--check`ed, `tsc`, and one new test run against the code before:**
  FX2 (graphs, hair, skin, eye on the host; about 2 human-days; core folder 718 of 720),
  FX8 (straight-alpha textures decoded by the core's own PNG reader, palettes and 1/2/4-bit greys; fixture
  `straightalpha3d`; about 2; 735 of 736),
  FX7 (occluder geometry counted and freed, LOD fades among the occlusion candidates, an HLOD fade's sign and a
  proxy's readiness; about 4; cargo 1,351 passed, 875 of 876),
  FX1 (crowd kinds and casters against a material's code, the trial compile tries the casters' names, one writer
  for `own0`/`own1`; about 3; cargo 1,358, 732 of 733, node 159),
  FX3 (the shadow planner: S2 to S5 and S7; a still scene redrew 5 passes a frame, now 1; a cascade's size changed
  on up to 448 of 600 camera steps, now never; about 3; cargo 1,366, 735 of 736, node 406; all ten of its new
  planner tests fail on the planner before),
  FX10 (device loss and the worker's handles: D1 to D5; about 3; cargo 1,367, null device 50, 742 of 744),
  **D8b″** (clusters' second half, about 30 by its report: the records' route, a World's cluster meshes drawn by
  clusters, the late phase, streaming, `Graphics.clusters`; tangents reach the core; **without its shadows:
  R133**; cargo **1,394 passed, 0 failed**, null device 53, **core, visibility and guards 905 of 905**, node 408,
  `tsc` clean: the first run of this stretch with nothing failing).
  **The coordinator's own fixes at the merges:** a pass's time crossed a call as a fraction (T-a); a test's clock
  that refilled an array each frame (T-b); `LodRows.sync` held an arrow function, so its context was made every
  frame once inlined, and `LodWriter.frame` took the clock as a parameter, a boxed fraction a frame (T-c: the
  steady occluding frame that had failed since the relaunch allocates nothing now); a sampled test with the
  default 5 s limit (T-f); the `clusters` cannot-draw row removed and `virtualShadows` retasked; the late
  clusters' kernels added to the shader crate's validation.
  **Rulings:** R130 (which crowd tiers cast is the plugin's), R131 (the exact sRGB curve, wave 3), R132 and its
  amendment (a deforming kind runs a material's vertex code for its varyings; the kind's position wins in views
  and casters), R133 (clusters' shadows in the cascades are task D8b4 of wave 3).
  **FX11 (the null device refuses what WebGPU refuses: 106 rules by name, about 5 to 6) reported and found one
  core defect:** the clusters' walk and cut bind 9 and 10 storage buffers in a compute stage, over WebGPU's
  guaranteed 8 (D9). Its rules also fail about a dozen test fixtures that described what no GPU would accept;
  FX11b corrects them on the merged tree before the one merge. **Still building:** FX1b (R132's amendment for
  crowds), FX4 (the casters' feed), FX5 (room), FX6 (the shaders' mathematics), FX11b; the clusters' review;
  then FX9 (the host's rows), the clusters' fixes, the registry's blocks.
- **Lessons from the fix rounds.** (1) **A reviewer that reads finds what a test author cannot see, and a fixer
  that must reproduce first finds how wide it is**: both halves were needed; no finding was fixed from its
  description alone. (2) **A "known failing test" hides the next one.** T-c was carried as known through six
  merges and turned out to be two real allocations a frame, the second masked by the first; a test failing on the
  base gets an owner at once, not a line in a list. (3) **A fraction passed to a function is an allocation
  wherever the optimiser does not inline the call** (three times now: pass times, the LOD clock, and the probe
  that finds them boxes every one): pass whole numbers or let the callee read the field. A closure written in a
  per-frame method is the same trap. (4) **The inlining-off probe needs thousands of warm-up frames**, or it
  reports the interpreter's boxes; its first answer here was wrong for that reason. (5) **Agents share the
  scratchpad**: each keeps its logs in a folder of its own (two overwrote each other's). (6) **A task may ask
  for one named line in another's file and get it at once** (FX4 asked twice: a read-only method, two calls):
  cheaper than a second task, and the grant is by name so the merge stays clean. (7) **A stricter test double is
  a review that keeps running**: FX11's rules found in the cargo tests what five readers had not (the clusters'
  layouts), and what the fixtures themselves got wrong.
- **Fix rounds 2 and 3 as merged (2026-12-28), each with the whole check batch after it** (the Rust workspace,
  the null-device tests, the core folder with the guards, `tsc`, the node tests; every new test spot-checked
  against the sources before its merge). Figures are the workspace's passed tests / the host's.
  - **FX6** (views' rectangles and the shaders' frames; about 4 human-days): 1,400 / 769. **FX1b** (a graph's
    vertex code on crowds): 1,400 / 769. **FX4** (shadow passes; 2 to 3): 1,409 / 769.
  - **FX1c, FX11 with FX11b, FX5** (one batch): 1,532 / 783. FX11 (5 to 6, and its second part): the null device
    refuses what WebGPU refuses, 106 rules each by name; it found the clusters' kernels over 8 storage buffers a
    stage, a NaN clear colour and a whole array used as an attachment. FX5 (about 4): the room for every draw and
    instance counted by the host from a true bound; a cut list is said by name with its count (a mesh of 300
    submeshes drew 1,122 of 1,200 without a word before).
  - **FX12** (the clusters after their review; about 14): 1,550 / 797. Every kernel binds 8; the pool's limit is
    the device's; the cut follows the tier; mirrored instances' winding (found by the fixer). K8 left (a seam);
    five more findings by reading (K13 to K17: FX16, FX9).
  - **FX15** (a material's value blocks through the registry; about 2): 1,551 / 808. A changed override allocated
    686 to 12,620 bytes a frame before.
  - **FX13** (the host survives a core call that throws or traps; about 3): 1,553 / 827. The instance is dead, the
    device taken as lost, the World drawn again from its rows; three restarts in a row at most. The glue is built
    with wasm-bindgen's `--experimental-reset-state-function` (the module's bytes are the same); whether a
    browser allows the synchronous instance on the main thread is the laptop's to say (D12).
  - **Running at this entry:** FX9 (the host's rows), FX14 (host tests reach every pipeline), FX16 (the clusters'
    and the crowd's leftovers).
- **Lessons, fix rounds 2 and 3.** (1) **A capacity bug hides behind pooled slack**: the tables add about 257
  rows, so a test of "one too many" passes; a room test uses several hundred. (2) **A brief that names a
  mechanism the code does not have costs a day** ("the provider that hands out instances": there was none); a
  brief written from a review says which lines the reviewer read. (3) **A fixer that reads beyond its findings
  pays for itself** (FX12's five, FX5's three): every fix brief asks for "what else you read and what you saw".
  (4) **Scripts that write files keep slipping in** (five agents this round, each by heredoc or `sed -i` inside
  its own worktree, each owned up): no harm found, the diffs were read; the rule stays in every brief with the
  reason (the guard cannot prove where a script writes). (5) **A flake three agents report is a work item**
  (`coreFrameWorld`: T-d, with FX9): a warning that arrives by a dynamic import is waited for, never timed by a
  count of frames.
- **Fix round 3 continued (2026-12-28): six more merges, seven independent reviews.** Figures as before (the
  workspace's passed tests / the host's; the host's set grew to the shader graph's, the visibility's and the
  partition's folders at FX9). Every new test was spot-checked against the sources from before its merge.
  - **FX9** (the host's rows follow their inputs: H1 to H4, K16, T-d) **with FX14** (host tests reach every
    pipeline: 110 cells of kind by material by tier; it found crowd-only casters never drawn): 1,559 / 1,093.
  - **FX17** (the restart after its first review; TypeScript only): host 982 in its own set; 14 tests fail before.
  - **FX16** (the clusters' and the crowd's leftovers: K13 to K15, K17): 1,565 / 1,120.
  - **FX18** (a refusal is heard by name; the null device checks a pipeline against its shader by naga's
    reflection; static blocks wait for their pipelines; reloads followed; about 9 to 11 human-days): 1,585 /
    1,146 with one flake (T-h, fixed). **The shader-against-layout rule found no core defect**, over the whole
    workspace and FX14's cells. The shipped module grew 8,050 bytes (2,383,976); the null module about 1 MB
    (naga, a test build).
  - **FX20** (the restart after its second review; 4 to 5), **FX21** (the clusters' streaming; about 4), **FX19**
    (a material's code and values; 4 to 5), one batch: 1,592 / 1,215, node 407, `tsc` clean. FX19 found FX14's
    cells had all run on the High tier (the tier was set before `Engine.create`, which reset it): Plain and
    Medium now run. ADR 0833 completed with the rule FX20 built (the main surface is the newest that draws) and
    with what FX13 added to `"unavailable"`.
  - **The reviews** (read only, an Opus reader each, three to six minutes, nothing run): of FX13 (D11 to D19), of
    FX9 (V1 to V6), of FX15 (B1 to B7), of FX12 with FX16 (K21 to K26), of FX17 (D21 to D27), of FX18 (Q1 to
    Q9), of FX19 with FX20 and FX21 (D30, D31, B11, B12, K30, K31). **Each found a wrong picture, a hole or a
    per-frame cost the tests had passed**: 50 findings; of those fixed so far, none was refuted by its fixer. Running at this entry:
    FX22 (refusals and reloads), FX23 (the worker path and a page half's restart), FX24 (names, cluster reads,
    the crowd's hash).
- **Lessons, fix round 3 continued.** (1) **A read-only review of every merged fix is the cheapest check this
  build has**: five minutes of a strong reader against days of fixing, and the yield has not fallen in seven
  rounds; the prompt that works names the files, lists concrete things to look for by mechanism (lifetimes,
  both paths, what a restart keeps), and asks for a line number with every claim. (2) **Every fix on the page
  path is asked "and on the worker?"**: V2, V5 and the restart were each fixed on one path and found open on
  the other (Q2, V7, D21). (3) **A test double that is stricter than the real device hides a gap as surely as a
  laxer one** (Q4: the null device leaves out one named material where a browser loses the frame): what the
  double refuses, the real device's own checks refuse, or the limit is written down. (4) **Identity comparisons
  of values a function builds anew each call** (Q1: a slice of a model's meshes) are found by a test that uses
  the form real data has (a slice reference), not the simplest one. (5) **A test that waits a fixed count of
  frames for real-time work** (a PNG decode) fails under the coordinator's own load (T-d, T-h): it waits for
  the event. (6) **A matrix of tests must show it ran each cell's condition** (FX14's tier): a cell asserts the
  tier it ran on.
- **Fix round 3, third batch (2026-12-28): FX23, FX24 and FX22 merged; two more reviews.** One batch for the
  three: 1,613 / 1,267, null device 54, node 408 (2 skipped: they need a web export), `tsc` clean. 34 of their
  new tests fail on the sources from before their merges. The shipped module 2,407,651 bytes (the device's
  group rules now run in it); worker protocol 8; `mesh_commit` answers a refusal.
  - **FX23** (4 to 5 human-days): a new page's packet forgets LOD levels and fades (D30; D31 refuted as
    written and closed by it); a cell and a proxy in a worker wait for the worker's pipelines (Q2); a worker's
    refusal names the file (Q9); a re-attach that throws is said, counted, started again (D28).
  - **FX24** (about 3): the name pass keeps the language's own words in every context of the grammar and reads
    Unicode names (B11, B12); a `uniforms` under a keyword (B8); a refused cluster page told to the host
    (K28); reads in flight counted (K31); the crowd's hash before the pose (K30); a running crowd follows its
    model and bakes (H7; the lightmap half refuted: a rebake was already followed).
  - **FX22** (4 to 5): static blocks compare meshes (Q1); a refused mesh is not sent (Q3); the built module
    refuses a bind group by the null device's rules, shared in `render-device` (Q4); a refusal's identity is
    its words (Q5); a World's end reaches every memo (V7).
  - **The reviews** (two readers, three and four minutes): 13 more findings (Q13, Q15 to Q21, D33, D34, H8 to
    H10; Q12 decided: dead code). The worst: the refused-mesh fix holds on the page path only (Q13, Q20); on
    the built module the mesh refusals it names never happen at once (Q15); the re-attach fix, while the parts
    load, tries the device that just threw again and stops after one restart (D33). **63 findings from nine
    reviews**; two were refuted by their fixers (D31 as written, H7's lightmap half). Running: FX25 (the
    worker's refused mesh, the re-attach, what outlives a new page), FX26 (reloads, a refusal said once, the
    names' last limit).
  - **Lesson.** The same one a third time, so it is now a rule of the briefs: **a fix names both paths in its
    acceptance** (Q3 was fixed on the page and its text in `layouts.md` claimed both; the brief had not asked
    for the worker). And: **a test whose double fails once proves one failure** (D33's attach rejected once;
    the bound was never reached on that path): a retry loop's test fails every time, and counts.
- **Fix round 3, fourth batch (2026-12-28): FX26 and FX25 merged; one more review.** One batch: 1,618 / 1,306
  of 1,307 (a sampled allocation test of the partition's failed once beside a reviewer and passes 3 of 3 alone:
  T-k), null device 54, node 409 (2 skipped), **all three compilers of `npm run typecheck` clean**. 23 of
  their new tests fail on the sources from before their merges. The shipped module 2,409,435 bytes; worker
  protocol 9.
  - **FX26** (about 4 human-days): reloads begin when they should and only then (Q10, Q14, H9); a crowd's bake
    and a scene's lightmaps taken up whole (H8, Q11); a draw's own refusal said once (Q16); one aspect of a
    depth and stencil view (Q17); the names' last limit (B13).
  - **FX25** (about 6): in a worker a mesh is sent once the worker's core took it (Q13, Q20); an attach the
    core did not take is a failure, counted, the device never given twice (D32, D33); a buffer past the
    device's limit refused by name (Q15); a new page's packet forgets the occlusion back-off, the casters'
    mover memory and what was said of rows (D34, with a survey of everything kept by row or view key).
  - **The coordinator's own gap (T-j):** the batch had run one of `npm run typecheck`'s three compilers since
    the relaunch; the engine library's had failed since FX14 on a `Buffer` in a test's support file. FX25
    found it by running the script itself. Fixed; the batch runs all three.
  - **The review** (one reader, four minutes): 6 findings and 2 open questions (Q24 to Q29, H11, D37). Three of
    the six are in FX26's way of knowing when a bake is whole: it guessed from which files were announced and
    from their bytes. **69 findings from ten reviews.** Running: FX27 (a bake is a transaction: its writer
    brackets it; outside one, a quiet period; no guess), FX28 (the worker's refused meshes, a re-used row of a
    merged packet, the attach's grace).
  - **Lessons.** (1) **The coordinator runs the project's own check scripts, not his memory of them**
    (`npm run typecheck`, not `tsc`): a gate that is three commands is three commands in the batch. (2) **A
    reader that must infer a writer's transaction from its side effects will be wrong in some order of
    events; the writer says begin and end.** The brief had forbidden touching the writer to keep the task
    small, and bought a heuristic with three defects: a scope limit in a brief is checked against the design
    it forces. (3) The yield of the reviews is falling (13, then 6 of a narrower kind): two more fix tasks,
    one more review, then the laptop.
- **Fix round 3, fifth batch (2026-12-28): FX27 and FX28 merged; the last review.** One batch: 1,623 / 1,398
  of 1,399 (the batch now takes `render/lightmaps` and the two plugins' bake tests in), null device 54, node
  409 (2 skipped), the three compilers clean. 12 of FX27's new tests fail on the sources from before its
  merge (FX28's: not spot-checked by the coordinator; its report names each as red on its base). The shipped
  module 2,410,289 bytes; worker protocol 10.
  - **FX27** (about 3 to 4 human-days): a bake is a transaction (`render/bakeWrites.ts`): the editor's writers
    bracket their writes, the set is read in the first frame after the end, any other change after 30 quiet
    frames; a refused atlas keeps its scene's old bake (Q22, Q24 to Q26, H11). `_reloadLightmaps` is gone;
    ADR 0690's build notes say so.
  - **FX28** (about 6): a row freed and used again between two plans is forgotten (D35); `mesh_commit` tells
    "not now" from "never" and nothing is allocated a frame while a mesh stays refused (Q27); the worker's
    refused buffers named (Q23); a frame owed while a mesh or a mark waits (Q28); a new device takes every
    mesh again (D36); a loss told after the attach it made fail is not the core's fault (D37). Q29 refuted.
  - **T-k settled:** the partition's sampled test failed a second time, so it was read: the 16 bytes a frame
    are the clock's boxed read the test already leaves out, named by another function where V8 inlined it.
    The test leaves it out under either name, bounded.
  - **The review** (one reader, three and a half minutes): no high-severity defect; 7 findings of a narrower
    kind again (Q35 to Q41): an owed frame that can go round without end where the worker answers the same
    failure for good; a kept bake lost at a device loss because its images' URLs were revoked by the write.
    **76 findings from eleven reviews.** Running: FX29 (owed frames that end, a buffer refused for good, D38),
    FX30 (a bake kept through a device loss, a texture write refused, the watch's clock). **No review after
    these two**: their merges are read by the coordinator, and the laptop is next.
  - **Lessons.** (1) **Every "tried again" names what ends it.** Q28's fix asked for a frame while something
    waits and the review found the case where it waits for good; the brief for FX29 asks for the table of
    chains and each one's end. (2) **"Keeps the old one" is a promise about every later event**, a device
    loss among them: the brief for a fallback says what the fallback is drawn from after the source changed.
    (3) A sampled test that fails twice is read, not rerun (the skill's rule): it took ten minutes.
- **Fix round 3, sixth and last batch (2026-12-28): FX29 and FX30 merged; the round is closed for the laptop.**
  One batch, nothing else running: 1,627 / 1,429 of 1,429, null device 55, node 409 (2 skipped), the three
  compilers clean. 17 of FX28's and 32 of FX29's and FX30's host tests fail on the sources from before their
  merges. The shipped module 2,411,027 bytes; worker protocol 11. No review of these two: the coordinator read
  their product diffs (`WorkerSurface.ts`, `owedFrames.ts`, `bakeWrites.ts`, `worldLightmaps.ts`,
  `lightmapRows.ts`, `materialTextures.ts`, the texture export).
  - **FX29** (about 2 human-days): frames a worker World's surface asks for of its own end (Q35, Q39); a
    buffer the device can never make is refused for good (Q38); a LOD group's row re-used while selection is
    off (D38). **What ends each chain of owed frames:** a waited frame or a resize, when sent; a mark with
    pipelines pending, each compile made or failed; a mark under a failing status, a dropped or not-run
    answer, a mesh awaiting its answer, a buffer refused for now: 120 frames; a refused mesh: its cell's 60;
    a device replaced: three in a row, each lost within 10 s of a frame; a worker restarted: three, then the
    page.
  - **FX30** (about 2 to 3): a drawn bake outlives a device loss by keeping each atlas image's PNG (Q36,
    Q31: **35 MB for a scene of four directional 2,048 atlases, beside 134 MB of textures**; the price of
    the promise, taken); `texture_write` tells "not yet" from "never" (Q30); every image encoded before the
    bracket (Q37); the watch counts a World's frame once and gives up by time (Q40). Q41 refuted: the core
    frame draws no probes yet.
  - **Left for wave 3's worker task (W12b), recorded:** the worker's half of Q30 (Q42), three paused-World
    cases in `WorkerSurface.ts` (Q43), V7's rest.
  - **The round in figures:** fix round 3 took FX9 to FX30; eleven reviews, 76 findings, each fixed, refuted
    or carried by name. Nothing of step 2 has drawn on a GPU: the laptop's batch is next and is the first
    evidence that is not a null device's.
- **Step 2's GPU batch, first pass (2026-12-28): the owner's laptop, the first frames of step 2 on a device.**
  AMD Radeon 860M, Windows, Edge 159 for the harness and Playwright's Chromium for the specs, at `4121731c3`;
  the build and `build.mjs --check` (hash `fdf6627d…`) pass there. Nothing was changed in the laptop's copy:
  logs and captures are under its ignored `.myco/gpu-batch/`.
  - **Fixtures (export, then run): all fourteen ran every load, none `NOT IDLE`, no WebGPU complaint, the
    core's only warnings the named not-yet lines.** Canvas, core against Babylon, in levels: `basic3d` 0.29
    to 0.32 (1.2 to 1.3 % over 8; 0.58 at CM2), `shadows3d` 0.023, `static3d` 0.003, `lightmap3d` 0.002,
    `vertexcolour3d` 0.06, `graph3d` 0.022, `crowds3d` 0.065 (42 agents, tiers 8/8/10/16 on both sides),
    `clusters3d` 0.003 at `scene` and `yaw15` and 0.0009 at `low`, `impostor3d` 0.20 to 0.25, `instances3d`
    0.79, `hairskineye3d` 0.62 and `straightalpha3d` 1.4 to 2.1 (the lights of hair, skin and eye, and unlit
    materials, are named not-yet lines), `cameras3d` as its README says (409 against 410 wide, Babylon's
    aspect). `shadowplane3d`: the core's four cascades equal to the hand-computed scene.
  - **K27 settled for these stations:** the clusters' kernels ran for the first time and cut what the twin
    cuts: `render-core-d8b` has the core's clusters 0.0127 levels from its own plain meshes.
  - **The one core row off the scene was the harness's.** `shadows3d` printed the core's cascade 2 as 101 to
    104 texels off at the six moving steps (`mover-local` missing). The judge kept one reference a scene,
    camera and placement, and a cascade's reference also follows the passes its capture says drew it:
    Babylon's capture (redrawn whole: the mover held by the box) made it, and the core's (movers drawn over
    it: the mover outside the camera's shadowed sides, rightly left out) was judged against it. The key now
    holds the passes (`cascadePasses`); a test with the captured pose gives the same 104 before.
  - **Not the reference, from this run:** `shadows3d` cascades 0 and 1 and `shadowplane3d` cascades 0 to 2
    (S3, S4: Babylon's fit and depth range; the core equal to the scene in every capture, Babylon the same
    texels at other depths or a box placed apart). Fixtures without a scene reference keep their cascade rows
    as core against Babylon (the lesson of wave 1: a not-the-reference target is judged against the scene or
    by nothing). With every cascade of the two fixtures set aside the two-renderer proof has no row left: the
    report now says so, and what the reference stands on.
  - **Browser specs: 21 tests of the regular specs and 3 of the slow ones passed as written** (`d5a`, `d6`, `d8c`, `d8b`, `c20`, `c21`, `d2`, `d21`, `d24`,
    `d24b`, `d8a`, `s0f`, `w12a`: worker against page 0.0000 levels; `lists` once on a retry, its nightcity
    case within its own noise). **Six specs written without a GPU were wrong, the renderer right in each:**
    `d3` (a reference reads back without its `asset:`), `fx8` and `d18` (`sceneNodes` are the scenes, not
    their nodes; `d18` also loaded a model as text), `o1` (it photographed the view before anything was
    drawn: a play's first frames are the background alone while pipelines compile; alone, occlusion on and
    off give the same picture to the level, 22 against 24 draws, 1,914 against 7,674 triangles), `frame` (its
    pattern did not take the name `D8b‴`), `device` (two shared devices in 11 runs of 16: a scene view made
    after the switch went on has an owner and a device of its own, as designed; the spec now waits for the
    scene view's device first). Fixed here, then **run fixed there** (the owner had `e1188fb2e` merged into
    the laptop's copy): the six specs 16 passed, 1 skipped, no retries.
  - **The container's sampled failures:** T-i (17 of 17) and T-e (83 of 83) pass on the laptop: the
    container's. T-g: 44 of 45; `coreCascades.test.ts`' steady frame fails three runs of three (about 35 KB
    sampled under `before`): a real allocation in the mixed mode's host, which CM4 removes (D20).
  - **Seen and carried:** `Graphics.frameStats`' cluster figures read 0 on the core's frame (the cut's
    counters are read back and nothing publishes them: K-c, wave 4).
  - **Compared again under the fixed judge** (`--compare`, the kept captures): `shadows3d` 110 targets equal
    to the scene and no row off it (36 above the noise floor: the pictures and Babylon's own rows);
    `shadowplane3d` 22 equal to the scene; neither run has a problem line.
  - **Not done, and step 2 closes without them:** D19's frame times (the owner: no older build on the
    laptop; continue building); the editor checks by hand (FX26, FX27, FX30), Q17's and D37's browser
    questions and K30 by eye stay on the sheet for a later sitting. Wave 3 started with S0i.
  - **Lessons.** A spec nobody could run is a draft: six of eight "never run" specs failed on their own
    mistakes, each within a minute of a probe. A cache key must hold everything its value is made from: the
    judge's reference took a new input (the passes) and its key did not. And a steadiness test accepts a
    steady blank: wait for the thing in the picture, then for steadiness.
- **Wave 3, S0i merged (2026-12-28): the third seam.** Six pieces, each with a test that uses it; nothing a
  frame draws changed (every pinned draw log, composed module and planner output as before).
  - **Its first hour's answer:** a group 1 layout that differs by kind fits the material group cache (the cache
    keys a group by its layout's id; the scene's and the casters' run memos gained the kind's shape; the layout
    is chosen by the key's kind, as group 2's is; no key bit).
  - **The layout did not move:** no revision 13 (`texture_write` gained a last parameter, `layer`; export
    signatures are not hashed). Worker protocol 12.
  - **Built:** `registerBuiltinDrawer`; the kept pyramid as the pyramid kind's (`pyramid.before`, made at the
    head of the frame, filled straight after the pyramid's pass; `pyramid::views` the one list, F25's rule
    already in it); `CasterSource` with the crowds its first source; array textures (a layer count in the
    texture table, a write names its layer, a kind states which of a draw's two own slots is an array); the
    impostors' line; eight uploads named and refused by name until W12b builds them.
  - **The vertex contract** is written in `layouts.md` section 18 with three corrections of the survey (`in`
    stays a pointer; the name `kind_vertex` is today's hook, replaced at once with the casters' two; a caster
    reads `tags.y` alone) and one question left to the vertex seam (the handedness split under a kind).
  - **Checks on the merged result:** cargo 1,646 passed, 0 failed (259 result lines); Vitest 127 files, 1,450
    passed; the three compilers clean; node's tests 413 (411 pass, 2 skipped); the file names clean. The wasm
    rebuilt (2,426,702 bytes; the page module 88,736). Spot-checked: with the GPU cull's rule taken out of
    `pyramid::views`, two of `pyramid_kept.rs`' four tests fail.
  - **Ruled:** R141 (the clusters' shadow counters by index, no revision for them alone).
  - **For a GPU, when one next runs:** `clusters3d`, `crowds3d` and `shadows3d` as in the first pass (0.003,
    0.065, 0.023 at `scene`), and `render-core-d8b`, `-d8c`, `-w12a`: nothing drawn should change.
  - **Estimate against actual:** about 6 days estimated; one agent, about two and a half hours.
- **Wave 3 step 1, D22 merged (2026-12-28): the old renderer's shader names at load.** A shader asset's or a
  Custom Function's text over Babylon's names is drawn, not refused whole: `scene.view`, `scene.vEyePosition`,
  `fragmentInputs.vPositionW` and `.vNormalW`, `finalWorld` and the two shared uniforms are written as the
  core's (a token pass by WGSL's scopes, `shaderGraph/oldNames.ts`; a comment, a name of the project's own and
  a struct's member are left alone); Babylon's five are said once with file and line; any other old name
  (`mesh.*` among them) refuses the material with file and line, and the two main light names say CM4.
  - **Ruled:** R142 (the documented shared uniforms are rewritten unsaid; the coordinator changed the one line
    and its test after the merge).
  - **Checks:** naga composes the new golden with every rewritten name into the four templates
    (`graph_goldens`, 2 passed); the core frame's Vitest folder with the four guards 58 files, 656 passed; the
    three compilers and the file names clean.
  - **Carried (register T-o):** `fragmentInputs.*` read in vertex code gives zero, not an error;
    `scene.vEyePosition.w` is -1 in a mirror's view too; a caster reads zero for the eye, the view and the
    time. Never drawn: no sample uses the names.
  - **Estimate against actual:** 5 days estimated; one agent, eleven minutes.
- **Wave 3 step 1, W12b part a merged (2026-12-28): the calls only a core has cross to the worker.** Shader,
  plugin and feature registrations, host passes, cluster records and pages, occluder declarations: each an
  upload of protocol 12 with a builder in the worker, a sender on the page (`worker/pageCalls.ts` behind the
  port `core/workerCalls.ts`), a free, and sent again once after a device or a worker is replaced.
  `framed.hostRefusals` reaches `Results.hostRefusals`. No Rust changed.
  - **Q42:** a texture level the worker has no room for is kept and tried each frame until taken, freed or
    sent again; one the device refuses for good is named and counted once. **Q43:** the three paused-World
    cases (a redraw that builds no packet, a failing status, a refused present surface) each end at a drawn
    frame or 120 asks, said once; 7 of its 8 tests failed first.
  - **Gaps it reported, ruled R143 (part b, protocol 13):** `framed` carries no cluster marks (pages fill
    coarsest first within 128 MB, the finest left out and said), no cluster counters, no `pass_ran`, no
    waiting textures or pages; no upload carries the pixel error (the worker keeps 1 px, said); a cluster mesh
    whose records are refused is not drawn (the page path draws it plain).
  - **Checks (the agent's, the base):** cargo 1,646 passed; Vitest's core folder with the guards 1,213 passed;
    on the merged result (with D22): Vitest 133 files, 1,500 passed; the three compilers clean; node's tests
    411 pass, 2 skipped; the file names clean. Spot-checked: with the refusal count's hand-over taken out, two
    worker tests fail.
  - **Estimate against actual:** 5 days estimated; one agent, 65 minutes.
- **Wave 3 step 1, the vertex seam merged (2026-12-28): a kind says its vertex once.** `KindVertex` and
  `kind_vertex(in)` in the scene templates and the two casters'; the templates read it wherever they read the
  bound instance, fill the slots' context from it and write every built-in varying from the slots' result;
  the kinds' `*_slots.wgsl`, `kind_hashed`, `kind_caster_vertex` and `SlotFrame` are gone. **An ordinary
  mesh's modules are pinned byte for byte** (`plain_mesh_pinned.rs`, written before the first edit).
  - **Decided by the task:** a split range's handedness is tested by `project` on the kind's matrix, after
    `kind_vertex`. **Kept against the contract's draft:** `KIND_WORLD`, now the composer's and declared by the
    templates (a graph's `mycoWorldMatrix` reads it).
  - **Closed:** K18 for clusters (the stored tangent is pulled) and the crowds' skinned tiers (a tangent in
    the bake's part record, no saved-file version); the rest position a hashed cutout hashes (K30, and K29's
    half that needs no cluster shadows); the lightmap rectangle reaches a kind's slots (0 until K12).
    **Not built:** K20 (R144); a vertex animation's tangent (`.crowdvat` would need a new version).
  - **Found:** K33 (a graph's normal map on a tangent-less mesh in a mixed bin gives the vertex normal).
  - **For a GPU:** `crowds3d`, `clusters3d`, `graph3d` as before the seam; the new `clustertangents3d` (three
    normal-mapped cluster balls, one mirrored: the domes agree with Babylon's; its report's
    `frame.clusterTriangles` is not to be asked above 0, K-c).
  - **Estimate against actual:** about 5 days estimated; one agent, a little over two hours.
- **Wave 3 step 1, F25 and Q34 merged (2026-12-28).**
  - **F25, instances culled on the GPU against the frame before's pyramid: built and tested, off on real
    frames.** The records, the CPU twin, the kernel (`cull` and `spread`, one pass of two steps a view), the
    plan, the kind, the host's stage and `SEEN_ONLY`; every "no pyramid, no cull" case a test; a range with
    no room drawn whole and counted. **Why off:** an indirect draw starts at instance 0 and the scene passes
    bind the instance buffer whole, so a culled draw past a frame's first region would read the wrong
    records; the binding is in the coordinator's `passes/scene.rs`, so the task left `GPU_CULL` false and said
    so first. **F25b** (step 2) makes the binding, fills the two counters and turns it on. R146.
  - **Q34, an allocation the device refuses:** error scopes in the device trait (`scope_open`, `scope_close`,
    `scope_take`, `scope_forget`; the null device refuses on a stated budget), around a mesh commit's new
    buffers and each table texture; a refusal is named once with its size, counted, tried again each frame
    until yes, a free or a new device. New export `texture_answer` (no layout change). The first try stays
    optimistic (R145). **Owed to W12b part b:** the worker's retry.
  - **A lesson with teeth: the agents' shared cargo directory served another worktree's crates as fresh**
    (both agents met it; one saw test binaries of a removed worktree run). From step 2 each agent has its own
    build directory; the coordinator's checks on the merged result, in a directory of its own, are what a
    merge stands on, and every merge of this wave was checked there.
  - **Step 1's checks on the merged result (the vertex seam, F25, Q34, W12b part a, D22; a quiet machine):**
    cargo 1,698 passed, 0 failed (null device 56); Vitest 135 files, 1,512 passed; the three compilers clean;
    node's tests 424 pass, 2 skipped; the file names clean. The wasm rebuilt (2,482,475 bytes).
  - **Estimate against actual:** F25 6 days estimated, one agent, 2 h 20 min; Q34 2 days, one agent, 75 min.
- **Wave 3 step 2, F25b merged (2026-12-29): the GPU cull is on, and turning it on showed three things.**
  - **Built:** a culled draw binds its region of the records kept (a group a region from the context's cache;
    `region_of` in `passes/scene.rs`), `Diagnostics.gpu_culled_instances` and `indirect_draws` are filled, and
    `GPU_CULL` is true. A frame of two regions whose second draw read the first's records is the test.
  - **What the switch showed, each a ruling and F25c's work:** (1) the batch stage listed rows the CPU's
    occlusion had hidden for the GPU's test alone, and the GPU tests nothing that moved, so a moving thing
    behind a wall was drawn again (R147: the CPU's answer stands in every view); (2) a region's group had the
    region's length in its key, so a batch whose listed instances changed made a group, every frame a camera
    turns (R148: bound to the buffer's end, measured by a test); (3) the cull's kernels were started before the
    colour pass's pipelines, two a frame, so a first picture came at frame 9 where it came at frame 2 (R149).
    None is a wrong pixel; each would have been found on a GPU as a slow frame, later and dearer.
  - **A meeting of two tasks nobody owned:** the cull's kind claims every opaque batch before the mesh kinds and
    draws the mesh's own buffers, so a skinned mesh under D14 would have drawn its rest pose in any camera that
    occludes. D14 was told while it ran (R150: such a batch is not `GPU_CULLED`).
  - **Checks on the merged result (two agents running beside):** cargo 1702 passed, 0 failed, 3 ignored; Vitest  135 passed (135) files,  1514 passed (1514); the three compilers clean; node's tests (# pass 424 # skipped 2); the file names clean. The wasm rebuilt (2,482,451 bytes).
  - **Estimate against actual:** F25b 2 days estimated, one agent, 69 min.
- **Wave 3 step 2, D17a part 1 merged (2026-12-29): a terrain lit in the views and cast into the shadow maps.**
  - **Built:** the terrain's kind (key 9): the plugin's patch list drawn in runs of one terrain and one stitch
    mask over one shared grid; eight layers from two array textures in the draw's own slots, two splat maps,
    triplanar on slopes; the height map carries the surface's normal, read a pixel, so a hillside is shaded the
    same whatever patch level is drawn (Babylon's a-vertex normal moves with the level: not the reference).
    Shadows choose their own patches a map, by the map's texel, nothing of the camera (R136), and a
    `CasterSource` tells the planner when a terrain comes, goes, moves or is rewritten (R137).
  - **Deviations accepted:** all five maps are textures (the brief said storage buffers for three: the layout's
    columns hold texture ids, and the fragment code wants the hardware's filter); the three that do not fit the
    draw's two own slots are the terrain's material row's.
  - **Not built:** the details (part 2: a task of its own now). **Short, in the register:** no matrix (K34), the
    material found by a scan (K35), a sculpt rewrites the map whole (K36), two counters unfilled (K37).
  - **The coordinator's wiring at the merge:** the two lines in `parts.ts`, the table's row moved to
    `terrainDetails`, and four host tests that used the terrain as their example of a thing not drawn now use
    the water.
  - **Checks on the merged result (three agents running beside):** cargo 1,726 passed, 0 failed (null device
    exit 0); Vitest 137 files, 1,526 passed and 1 failed (`worker/workerWorld.test.ts`, "are drawn by their
    bins": no bin after 6 frames; it passes alone, and it failed the same way once in F25b's own run: a fixed
    count of frames against a pipeline budget that halves after a slow frame; F25c's item 4); the three
    compilers clean; node's tests 424 pass, 2 skipped; the file names clean. The wasm rebuilt (2,531,931 bytes).
  - **Estimate against actual:** D17a 12 days estimated for both parts; part 1, one agent, 1 h 42 min.
- **Wave 3 step 2, D14 part 1 merged (2026-12-29): skinned and morphed meshes drawn by the core.**
  - **Built:** one compute dispatch a frame (`skinFrame`, before the shadow maps) with a CPU twin pinned by
    vectors from the old kernel's CPU path (4 and 8 influences, unnormalised and zero weights, a mirrored
    tangent, morphs with and without normal deltas); outputs of 48 bytes a vertex now and 16 previous (R138:
    seeded on a skin's first frame, on a reused range and on a new device), grown under one memory scope (Q34:
    a refusal is named once and the rest pose drawn). The skin kind draws a skinned mesh's ranges in the views
    and as casters; the mesh's own streams stay bound as the rest position (K30). The host's `SkinHost`.
  - **A real bug its own test found:** a caster read the kind's table at an instance index the shadow pass had
    shifted. The kind keeps its own copies of the casters' worlds until the plan gives the base (K41).
  - **Not built, each in the register:** posed bounds (K40: a skinned mesh is culled by its rest box, a
    correctness gap), LOD levels (K42), deforming only what is drawn (K39), two counters (K43). D14b takes them.
  - **R150 held:** a skinned or morphed batch is never `GPU_CULLED`; a test asserts the batch row's flags.
  - **The coordinator's wiring at the merge:** `parts.ts`' line, the table's `skinning` row gone, three host
    tests' example of a thing not drawn moved to the water.
  - **Checks on the merged result (three agents running beside):** cargo 1,747 passed, 0 failed (null device
    exit 0); Vitest 139 files, 1,533 passed; the three compilers clean; node's tests 433 pass, 2 skipped; the
    file names clean. The wasm rebuilt (2,567,276 bytes). **Seen to fail by the coordinator:** with
    `culledFlags` flagging a skinned batch `GPU_CULLED`, `skinDrawer.test.ts`' first case fails (134, not 6).
  - **Estimate against actual:** D14 part 1, 5 days estimated, one agent, 1 h 52 min.
- **Wave 3 step 2, F25c merged (2026-12-29): the three things the switch showed, fixed and measured.**
  - **R147:** a geometry pass lists no row the CPU's occlusion hides; the GPU tests what is left (a moving
    instance behind an occluder, a still one, a view's first frame: each a test). The hybrid frame's view
    passes keep the old rule (the host's own cull tests those rows against the planes too; changing them
    re-records two digests of a mode CM4 removes).
  - **R148, measured on the null device** (a camera turning a degree a frame for 90 frames over 233 to 241
    culled ranges; bind groups asked of the device in total): F25b as merged **18,621** (worst frame 241, no
    frame with none); bound to the buffer's end **8,790**; with the cache's share reserved **709**; with the
    region groups kept while their buffer lives **131**, all for start places not seen before, none in 84 of
    the 90 frames. No dynamic offset was needed. The cost is memory (K44).
  - **R149:** a key the picture is whole without (`Pipelines::defer`: the cull's two kernels always; the
    pyramid's twelve when no cluster view reads the pyramid) starts only when no other key waits. The colour
    pass draws from frame 3 with or without the cull (frame 10 before).
  - **The test that failed twice in full runs** (`workerWorld`, "are drawn by their bins"): the pipeline
    manager's pacing reads the wall clock and halves its budget after a frame gap over 100 ms, and the case
    asked at a fixed frame. The cases wait for the bins now, and a new case holds a frame late on purpose.
    **The rule of section 1.10 again: a count of frames is not a clock the product keeps under load.**
  - **Checks on the merged result, with D17a part 1 and D14 part 1 (three agents running beside):** cargo
    1,754 passed, 0 failed (null device exit 0); Vitest 139 files, 1,536 passed; the three compilers clean;
    node's tests 433 pass, 2 skipped; the file names clean. The wasm rebuilt (2,568,729 bytes). **Seen to fail
    by the coordinator:** with R147's rule taken out of `batch/lists.rs`, `tests/batch.rs`' case of the pass
    the core's cull takes fails.
  - **Estimate against actual:** F25c 2 days estimated, one agent, 70 min.
- **Wave 3, K27 merged early (2026-12-29): the kernels' arithmetic runs in a test for the first time.**
  - **Why early:** the cull's and the skin's kernels had run nowhere, and no GPU is attached. Tests only.
  - **Built:** a helper that walks naga's tree and hands each operator to naga's constant evaluator
    (`render-shader/tests/kernel_eval/`), so a function that branches and loops is evaluated, with memory,
    `arrayLength` and `bitcast` supplied. The twins' answers cross from `render-core`'s tests as text files
    (`tests/kernel_cases/`; regenerate after a twin or layout change with `MYCO_WRITE_KERNEL_VECTORS=1 cargo
    test -p render-core --test kernel_vectors_<clusters|instance_cull|skin>`).
  - **Result:** 2,404 calls, the same bits as the twins everywhere but one: the clusters' `still` on a zero
    that changed its sign (K46, harmless). The skin kernel's whole entry point is evaluated (145 threads).
  - **Not reached (K47):** entry points with atomics, texture reads. Of 72 wrong formulas the agent tried, 69
    were caught and 2 were not (no input tells them apart yet).
  - **Seen to fail by the coordinator:** the cull kernel's `+ 0.05` made `- 0.05` fails
    `kernels_instance_cull`.
  - **For every merge that touches a kernel or a twin from now on:** the coordinator runs these tests on the
    merged result and regenerates the cases when the twin changed with its kernel.
  - **Estimate against actual:** K27 3 days estimated, one agent, 21 min.
- **Wave 3 step 2, D8b4 merged (2026-12-29): cluster meshes cast into the cascades by their clusters.**
  - **Built against R133's four needs:** the plan flags every cascade row or none from one input (whether the
    clusters can draw), and a change forgets every layer; the store, the pool's growth and the frame's uploads
    moved before the shadow passes, with three shadow kernels (walk, cut, bin) a shadow view; the casters stage
    says who casts by clusters and who moves, so a kept layer is redrawn when its casters change; the rooms
    follow the last read-back (1.5 times, a power of two).
  - **R137:** the cut counts what it wanted and did not have; a layer drawn while something was wanted is
    forgotten and redrawn when the store next changes, and kept once a draw wanted nothing.
  - **K29:** a hashed cutout's bins cast hashed at the rest position. **R141:** the two counters by index.
  - **K46 fixed by the coordinator at this merge** (the clusters' twin compares numbers as its kernel does),
    and K27's cases regenerated: the merged kernels answer as the merged twin on every evaluated call.
  - **Unseen on a GPU:** every kernel answer, the read-back counters, the shadow images, a hashed hole standing
    still, the first rooms sufficing. The fixture `clustershadows3d` is what shows them.
  - **Checks on the merged result (two agents running beside):** cargo 1,792 passed, 0 failed (null device
    exit 0); Vitest 139 files, 1,535 passed and 1 timed out at its 5 s limit
    (`scene/partition/WorldPartition.test.ts`, "allocates nothing in a steady streaming frame": not the render
    core's; it passes alone in 11 of 11; first time seen: watch for a second); the three compilers clean;
    node's tests 438 pass, 2 skipped; the file names clean. The wasm rebuilt (2,597,915 bytes).
  - **Estimate against actual:** D8b4 6 days estimated, one agent, 1 h 55 min.
- **Wave 3 step 2, D14b merged (2026-12-29): what skinning's first part left.**
  - **K40 (correctness):** a skinned drawable is culled, cast and occluded by its posed bounds (a mesh row of
    its own that holds `setBounds`' box). **Found on the way:** part 1 set neither `SKINNED` flag, so a still
    skinned caster froze in a kept shadow map. **K42:** LOD levels (a batch a level over the skin's one range).
    **K39:** only skins a view or a shadow map draws are deformed (1,000 live with 10 drawn dispatch 20 groups,
    2,000 before), and one that comes back has its previous seeded. **K43:** the counter.
  - **A port changed:** `SkinHost.create` takes the drawable's LOD member as an optional third argument (the
    engine's own port to its plugins, not the public API), so the drawer finds the drawable's group.
  - **Checks on the merged result (one agent running beside):** cargo 1796 passed, 0 failed, 3 ignored (null device exit 0); Vitest
    139 files, 1,541 passed and 1 failed, **a real failure of the merge and the test's own fault**:
    `skinDrawer.test.ts`' level case held a table's view across frames, and on the merged core (cluster shadows'
    larger buffers) the memory grew between, which detaches the view (`undefined`, not a wrong value). The case
    asks for the table anew at each read now; the file passes (9 of 9). The three compilers clean; node's tests
    438 pass, 2 skipped; the file names clean.
  - **A rule for every host test from here:** a table's view (`host.table(...)`) is not held across a frame.
  - **Estimate against actual:** D14b 3 days estimated, one agent, 1 h 44 min.
- **Wave 3 step 2 complete: D17a part 2 merged (2026-12-29), a terrain's details.**
  - **Built:** grass and scattered meshes from one host buffer of 64-byte slots, written when the plugin hands
    a chunk over and never in a steady frame; bent by the wind (the previous position bent with the frame
    before's eye, time and wind; the rest position unbent, K30); thinned and faded by distance from the main
    camera; casting only in the moving shadow passes, so no kept layer holds a detail (R137). K37's counters.
    R152: the gusts' hash is the core's own.
  - **At the merge:** the design section is 23 (21 and 22 were taken); the host has words for what the details
    leave out (`listShort.ts`, the id pinned on both sides); the results' three counters kept side by side.
  - **Checks on the merged result (three agents starting beside):** cargo 1814 passed, 0 failed, 3 ignored (null device exit 0);
    Vitest 142 files, 1,557 passed, 0 failed; the three compilers clean; node's tests 439 pass, 2 skipped; the
    file names clean. The wasm rebuilt (2,644,557 bytes). K27's twin vectors unchanged.
  - **Spot-checks of "fails before":** the skinned drawable's `SKINNED` flag removed fails two cases of
    `skinDrawer.test.ts` (D14b); the wind's pulse not handed over fails `terrainDetails.test.ts` (both restored).
  - **Estimate against actual:** D17a part 2 5 days estimated, one agent, 2 h 3 min. Step 2 whole: 37 days
    estimated (F25b 3, F25c 2, D17a 12, D14 5 + 3, D8b4 6, K27 3, with the merges' own fixes), about 14 hours
    of wall time with up to four agents at once.
  - **Step 3 launched:** S0j (the layout's revision 13: K34, K35, K41, K54), D14 part 2 (impostors, the fade
    twins), W12b part b (a worker draws every kind; protocol 13).
- **Wave 3 step 3 merged (2026-12-29): S0j, W12b part b, D14 part 2. The GPU run comes before R131.**
  - **S0j (revision 13):** a terrain follows its node's whole matrix (patches, bounds, shadows by texel, normals,
    details); `Terrain.material` (the scan gone); table 30's own columns (the head slot gone); the casters'
    base on `CasterPlan` (the skin's copies gone: 72 to 8 bytes an instance of capacity); `createDetails` told
    its terrain. ABI `0x634ed689` to `0xdf9e2d41` (its top bit set: a raw wasm export reads it negative, and
    one test read it so).
  - **W12b part b (protocol 13):** a worker draws terrain with details, skinned and morphed meshes, cluster
    shadows; `framed` carries marks, counters, passes run, late answers; Q34's answers honoured; a refused
    cluster mesh draws plain. **A bug found:** `interleaved_bytes` refused a skinned or morphed mesh's bytes
    (the worker's upload and the core's picking copy). C5 decided (R153). The harness's counter lines were not
    built: they need a public key (K48, the owner's).
  - **D14 part 2:** the impostor kind (a card, two atlases, lit as a surface; never GPU-culled; casts through
    the last mesh level); the fade twins (R154), a static block against its HLOD proxy. **K50 fixed** (found
    by D14b, confirmed by the coordinator, handed over mid-task).
  - **Checks on the merged result (no agent running):** cargo 1,853 passed, 0 failed, 3 ignored (null device
    exit 0); Vitest 147 files, 1,592 passed, 0 failed; the three compilers clean; node's tests 440 pass, 2
    skipped; the file names clean; K27's twin vectors unchanged. The wasm rebuilt (2,670,345 bytes). The two
    first merges were checked together before the third (cargo 1,838, Vitest 1,581, all clean).
  - **Spot-check of "fails before":** K50's two calls put back to the bare row fail its test with the bound of
    a point (restored).
  - **Estimate against actual:** S0j 3 days, W12b part b 5, D14 part 2 5 estimated; three agents side by side,
    about 2 h 3 min each.
  - **Next:** the GPU run ([its list](2026-12-core-frame-cm3-wave3-gpu-run.md)) at this commit; R131 is built
    on its own branch meanwhile and not merged until the run is back.
- **R131 built and held (2026-12-29):** branch `cm3/r131-srgb` (4 commits on "K55's brief"), not merged until
  the GPU run of step 3 is back. One function a side with a shared table; the material rows, hair, skin and
  eye, the light rows with the ranking, the fog and the clear colour moved. Its own checks: cargo 1,855 passed,
  Vitest core 1,294, the compilers clean, node 440. The two curves differ by up to 8.5 levels of 8 bits before
  tone mapping (darker in Babylon near byte 16) and about 17 after AgX on saturated colours, more under strong
  light: per-sample no-reference entries are written from the run that follows the merge (K62 has what the
  merge owes). Estimate 3 days; one agent, about 1 h.
- **K55 merged (2026-12-29): rows freed and taken again.** No fault of K50's class in any kind, on the page or
  in a worker; the audit of every word that names a row or an asset is pinned by a test; K58 fixed (a terrain
  map lost for memory is sent again); K61 passes. **Checks on the merged result (no Rust changed, the wasm
  identical):** Vitest 152 files, 1,619 passed; the three compilers clean; node 440 pass, 2 skipped; names
  clean. Spot-check: K58's fix taken out fails its test (restored). Estimate 4 days; one agent, 1 h 47 min.
  **The GPU run's commit moves to this merge** (tests and one host fix past step 3's).
- **Wave 3's review (2026-12-29), a reader who built none of it:** no fault it could show on the null device;
  three argued from the code (K64 a kept shadow layer whose readback was never asked or was dropped; K65 a
  skin row renewed within a frame; K66 two cluster-shadow limits never said) and four of eighteen source
  mutations that no test fails (K67). Sound by its reading: the cull against the kinds that are not culled,
  its lateness, skinned casters, the terrain's sculpt and uploads, the details' casters and wind, the
  impostor's casters. Not done: an allocation sample of its own; two worker traces. **A lesson:** the null
  device answers a readback at its second poll, so a late or dropped answer cannot be reached in a test:
  FX31 gives the device a latency. The fix round: FX31 (core), FX32 (host).
- **FX31 merged (2026-12-29): the review's fixes in the core.** The null device's readback latency is its
  caller's to set (default 2 as before; `None` never answers). K64: a still or whole shadow row whose draw
  is not asked, does not fit, or is older than the device keeps a readback forgets its layer; the ledger of
  asked frames is as long as the device keeps a readback (8, was 4: an answer 6 frames late was dropped
  unseen); a device that answers none of 8 draws of a layer in a row is taken not to answer, and the layer
  is then drawn once per change of the store. K65: a skin's range is its row's generation's, and a page made
  again un-writes every range. K66: the shadow plan's two limits are said (`0x636c0010`, `0x636c0011`), with
  words on the host. K67: the core's three tests, each failing under its mutation. K63: the diagnostics
  count the meshes held and the textures live (`reserved_kinds` words 2 and 3, by index); the host's
  buffers need a layout word. No WGSL and no CPU twin changed. Checks on the merged result (the host's
  agent running beside them): cargo 1,866 passed, 0 failed, 3 ignored; null device exit 0; Vitest 152
  files, 1,618 passed and 1 timed out, `frame/staticBlockFade.test.ts`' allocation case at 163 s against
  its 120 s; alone the file passes 4 of 4 in 87 s, and in 89 s with the wasm of before the merge, so the
  time is the test's own and not this merge's. **It is a work item, not a flake:** a case that takes most of
  its limit alone fails under any load (the second such in this wave, after `WorldPartition.test.ts`).
  tsc clean three times; node 440 passed, 2 skipped; names clean; wasm 2,672,721 bytes. Spot-check: K65's
  generation branch removed fails its test (restored). **Nothing of it was seen on a GPU.**
- **Wave 4 cut (2026-12-29) from a survey of what the exit needs built first**
  ([survey](2026-12-core-frame-cm3-wave4-survey.md), [briefs](2026-12-core-frame-cm3-wave4-briefs.md), R155 to
  R157): F12 needs no Rust (the timing tool runs the core's own frame; it lacked a profile mode); neither
  timed row uses clusters or crowds; terrain, skinning and the GPU cull had no smoke case on the page and
  seven kinds none in the worker; two kinds had no fixture. **Merged so far, none of it run in a browser:**
  X5 (`tools/render-core-frame/all.mjs`: export and run every fixture, one table; 11 tests), X4 (18 smoke
  cases in `tests/e2e/render-core-x4-{kinds,clustershadows}.spec.ts` and W12a; `tsc -p tsconfig.node.json`
  clean), X2 (`tools/render-core-timing/run.mjs --profile`: each stage's share of the core's CPU time and a
  draw table against Babylon at four path frames; 117 tests; it uses the Engine's `_setTiming`, `@internal`,
  as the tool uses its other underscored methods). Node tests of both tools on the merged result: 194
  passed. Spot-checks: the runner's exit code and the profile's setup figure, each broken, fail 3 tests.
  **The coordinator's mistake, corrected before any merge:** R156 and X4's brief let a Playwright spec read
  the surface's diagnostics, which `tests/e2e/README.md` forbids; X4 flagged it and reworked its cases to
  captures and `Graphics.frameStats`' keys. **A lesson:** a brief that grants a way to read something is
  checked against the test folder's own README first. What it costs: a spec cannot tell that a kernel ran
  (the GPU cull from the CPU's, a cluster's shadow from a stand-in's); only the tools print the counters,
  unless the owner gives them public keys.
- **FX32, X3 and X7 merged (2026-12-29).** FX32, the review's fixes in the host and the worker: a fading
  twin's pipelines asked for when its batch is made (K60, `frame/fadeTwins.ts`); the worker's missing test
  (K67); a cluster page's late refusal heard, which had left a hole for good (K57); the pipelines' counts,
  always 0 before, replaced by whether the core has one left to make (K45, `pipelinesSettled`); the leak
  counts read and a lost free shown (K63); a writer that learns its row count inside the write window asks
  and makes the rows next frame (`Handles.room`, the first-use warning); T-o's first item; K33 in the host.
  X3: the clusters' counters say zeros once when clusters stop (the host kept the last counts for ever), and
  the draw log flags an indirect draw (K-c; the record itself was published since W12b). X7: the fixtures
  `plugin3d` and `lodfade3d` with null-device tests. **Two findings of X7:** K68, the core's LOD crossfade
  runs on the game's clock where the old path and the LOD stage's own notes say real time (a paused World
  never finishes a fade: the coordinator read the same in `CoreSurface.ts`, `lod/mod.rs`,
  `visibility/service.ts`), which needs a field of its own, so revision 14 (S0k); K69, a project cannot
  reach a plugin's slots on the core (`defineRenderFeature` is not exported: the owner's). **Where two
  branches met:** X7's new test read `pipelinesPending` and `pipelinesFailed` from the diagnostics, which
  FX32 removed: three of its four cases never became ready and `tsc` failed, on the merged result only. The
  coordinator changed the two reads (`pipelinesSettled`; a failed pipeline is an error, already listed).
  Checks on the merged result, no agent running: cargo 1,870 passed, 0 failed, 3 ignored; null device exit
  0; Vitest 155 files, 1,639 passed and those 3 failed, the file 4 of 4 after the fix; `tsc` clean three
  times after it; node 463 passed, 2 skipped, and the timing tool's 117; names clean; wasm rebuilt.
  FX32's own batch before X3 and X7: Vitest 154 files, 1,638 passed. Spot-check: K67's mutation fails the
  worker's new test (restored). `staticBlockFade.test.ts` did not time out in either batch on a quiet
  machine. **Nothing of it was seen on a GPU.**
- **X6 merged (2026-12-29): the slow fade test.** As the survey read it: the sampler took 14, 1 and 40
  samples in the case's three calls, the third never under the helper's 8 bytes a frame while the case
  accepts 64. `steadyAllocations` takes the caller's `rate` (default 8, so no other caller changes); the
  assertion is unchanged, and a frame made to allocate still fails it. The file alone: 99 s to 18 s; with
  three agents running, the two files and the helper's own test pass in 25 s. `WorldPartition`'s steady
  case has a 20 s limit of its own (1.6 s alone). X6 also ran all 73 callers of the sampler by name: ten
  cases fail in the container on the base too, none in the core's frame (register T-p).
- **X1 merged (2026-12-29): R156 built.** `features.coreFrame` (page) and `features.coreWorker` (worker)
  carry `counters` (nine), `stagesUs` (the plan's twelve by name) and `passUs`, made when the diagnostics
  are asked for (`coreReport.ts`); worker protocol 14 (`framed` carries them). The harness's report prints
  a counters line a core station, which `all.mjs` reads unchanged; `skinned3d`, `skinmorph3d`, `terrain3d`
  and `occluded3d` wait on their counter above 0 on the core's arm as well as on pixels (`occluded3d`'s
  rests on its README's count: if a station culls nothing the wait runs to its bound and is a PROBLEM
  line). The clusters' three public keys have their host test. Checks on the merged result (two agents
  running): Vitest 155 files, 1,648 passed; `tsc` clean three times; node 467 passed, 2 skipped, and the
  timing tool's 117; names clean. Spot-check: the report left out of the diagnostics fails
  `CoreSurface.test.ts` (restored). K48 is closed for the tools; a spec still has no key.
- **FX33 merged (2026-12-29): the core's halves of three host fixes.** K57, the cluster kernels asked
  for ahead of the first draw; K60, the `FADE` key asked beside a batch's own in the geometry, colour,
  cascade and local shadow passes; K33, `KIND_OWN_TANGENT` in slot code. No kernel's WGSL or twin changed;
  five golden shaders of the graph's placement changed a line each. **K57 is not closed:** with a mesh's
  pages in memory the host flags it clustered in the frame it writes the rows, so a hole can still show
  while the kernels are made (the register says what would close it). Checks on the merged result (one
  agent running): cargo 1,879 passed, 0 failed, 3 ignored; null device exit 0; Vitest 155 files, 1,648
  passed; `tsc` clean three times; node 467 passed, 2 skipped; names clean; wasm rebuilt. Spot-check: the
  twin's mark removed fails `fade_warm`'s first-frame test (restored). **A lesson from its report:** in
  `vitest run`, `-u` goes after the path; before it, it takes the path as its value and the whole suite
  runs. The laptop's run list for the exit is drafted
  ([the exit's runs](2026-12-core-frame-cm3-exit-gpu-run.md)); its run commit is named when S0k merges.
- **FX34 merged (2026-12-29): a cluster mesh is drawn plain until its kernels are made** (K57's kernel
  gap, the host's). Left for FX35: a bin's own pipelines are asked for only by its first clustered draw,
  and a failed kernel leaves a hole. Checks on the merged result (S0k running): Vitest 156 files, 1,655
  passed and 1 failed, `coreClusterDraws.test.ts`' steady-frame allocation case (146 s; 9.5 KB sampled
  under `clusterRows.ts` `write` and 6.5 KB under `viewRows.ts` `write`); alone the file passes twice in
  12 s, and the core folder again under the same load passes whole (129 files, 1,356). Read as load
  (the optimiser starved, as at CM2's exit), **once: a second time it is a task**. `tsc` clean three
  times; node 467 passed, 2 skipped; names clean. Spot-check: the wait removed fails `clusterWait.test.ts`
  (restored).
- **S0k merged (2026-12-29): layout revision 14** (ABI `0xc2957da5`), **worker protocol 15.** K68:
  `FrameSettings.fade_time`, the crossfades' own clock, written by both surfaces from the World's real
  seconds (a 60th where real time did not move), so a fade takes its time paused and at any time scale;
  a caller that gives none (the mixed mode) gets `time` as before. K63: what the core holds by name, with
  the host's buffers. K45: the diagnostics' pipeline counts are the pipeline manager's as well as the
  cascade cache's. No kernel's WGSL or twin changed. `lodfade3d` holds its fades by real time on both
  arms; `impostor3d`'s `@fade0.375` station holds the core's arm at 0.375 where it stood at 0. Checks on
  the merged result, **no agent running**: cargo 1,886 passed, 0 failed, 3 ignored; null device exit 0;
  Vitest 158 files, 1,664 passed (the cluster allocation case that failed under load at FX34's merge
  passes); `tsc` clean three times; node 467 passed, 2 skipped, and the timing tool's 117; names clean;
  wasm rebuilt. Spot-check: the host writing the game's time into the fade clock fails
  `coreFadeClock.test.ts`' two cases (restored). Left with the owner: the stale comment at
  `babylon/coreViewRows.ts:264` and a fade clock of the mixed mode's own (Babylon's folder);
  `lodfade3d` on a worker would hold past 0.375 if a frame is skipped (the harness does not run it there).
  Next: FX35 (K57's end), then the laptop's run 1.
- **FX35 merged (2026-12-29): K57 closed on the page.** A cluster bin's pipelines are asked for while
  its mesh still draws plain, by the keys its first clustered draw uses; the host flags a row once what
  was asked since its mesh row named the model is made; a refused kernel keeps the cluster meshes plain.
  FX34's third gap was real (clusters off still reached "made"; a cascades tier asked shadow kernels
  late) and is fixed. Outside its grant, accepted on review: `frame/worldRows.ts` (the mesh row names the
  model at once, without which the core cannot ask ahead) and five lines of `passes/shadows.rs` (a warm
  record is skipped by the cascade pass as a scene pass skips it). Checks on the merged result, no agent
  running: cargo 1,892 passed, 0 failed, 3 ignored; null device exit 0; Vitest 158 files, 1,667 passed;
  `tsc` clean three times; node 467 passed, 2 skipped, and the timing tool's 117; names clean; wasm
  rebuilt. Spot-check: `to_come` not called fails four of `clusters_frame`'s tests (restored). Left
  (FX36): the worker's refusal word, and a hidden renderer shown later.
- **FX36 merged (2026-12-29): K57's two leftovers; worker protocol 16.** A hidden renderer's cluster bins
  are asked for while it is hidden (Unreal's rule: pipelines precached at registration, seen or not); the
  worker's `framed` says a refused cluster kernel and the page half keeps the cluster meshes plain. Left,
  small and in the register: a hidden caster's cascade bin where every layer is kept. Checks on the merged
  result, no agent running: cargo 1,893 passed, 0 failed, 3 ignored; null device exit 0; Vitest 158 files,
  1,672 passed; `tsc` clean three times; node 467 passed, 2 skipped, and the timing tool's 117; names
  clean; wasm rebuilt. Spot-check: the worker's word withheld fails `workerWorld.test.ts`' two FX36 cases
  (restored). **Wave 4's building is done in the container; what is left is the laptop's.**
- **The laptop's run 1 is ready (2026-12-29)** at the commit titled "CM3 wave 4: the laptop's run list
  (run 1)": [the exit's runs](2026-12-core-frame-cm3-exit-gpu-run.md), sections 1 to 4. R131 stays on
  its branch until that run is back.
- **Run 1, sections 1 to 3, on the laptop at `a91494b60` (2026-12-30).** All 22 fixtures ran on both arms. Specs:
  all pass but `terrain3d` on Babylon's path (K72, two specs) and one flake (K73). Allocation tests: 66 of 67;
  `coreCascades.test.ts`' steady frame, T-g's, still fails there. Two real faults of the core, both only when
  shadows are switched on during play, which no spec did and the harness does: K70 (FX39: skinned Worlds not drawn)
  and K71 (FX40: clusters and terrain missing from the kept cascades). Fixed; `render-core` 1,096 passed. The other
  differences of section 1 are judged after the rerun, since K71 may be in any capture of a shadow set. Section 4
  (by eye): the owner asked for it to be driven and captured for them, and watches (2026-12-30).
- **The fix round: FX37 and FX38 merged beside FX39 and FX40 (2026-12-30).** FX37 (K57's review): the core asks for
  every key a bin's meshes may come to, at any number of materials; a row resolved again with the clusters, the run
  and the batch it had keeps its flag or its wait; a worker's wait is not put off by later ones; surfaces past the
  bins are said (`0x636c0012`). FX38 (revision 14's review): `meshes_held` with no device; a restarted worker's
  report is not the dead one's (and the page half's counts, the coordinator's); a key refused for want of room is
  pending, so `pipelinesSettled` waits for it. Left: K74 to K76.
  Checks on the merged result, no agent running: cargo 1,902 passed, 0 failed, 3 ignored; null device 57; Vitest 159
  files, 1,686 passed; `tsc` clean three times; node 467 passed, 2 skipped, and the timing tool's; names clean; wasm
  rebuilt. Next on the laptop: the scenes and specs these touch, then section 4.
- **Two tasks that meet at a table need one end-to-end test owned by someone.** F8 wrote the rows, C17 read them,
  each tested alone against the frozen contract, and the merge drew nothing. A seam that freezes a contract also
  commits one failing end-to-end test both tasks must turn green.
- **A contract's prose and its constants can disagree** (kinds 5 and 6). Briefs say: the named constants win.
- **The null device must refuse what a real device refuses** (dead layouts): a smoke case found in two minutes what
  the unit tests had passed.
- **A Rust test that writes its own rows proves the pass, not the feature.** Twice now (the join, then the real
  World) everything passed below the host and nothing drew above it. Every feature gets one host-level test on the
  null build from a real World, written before the tasks branch.
- **"Not black" is not a picture check.** A smoke case that would pass on a cleared canvas checks nothing about
  drawing; compare against the same frame from the path that is known to draw.
- **Never delete branches by a pattern** in a repository other sessions share: by exact name only.
- **A fixture that uses only what a milestone draws** (the studio light off, no post) turned a comparison that
  could not tell a missing feature from a defect into one that found two defects in an hour (the clear colour's
  space, the normal map's frame). Each later milestone gets its fixture with its first wave, not at its exit.
- **Babylon draws its targets the other way up:** anything that reads the direction of a screen-space y derivative
  (cotangent frames, face normals, later parallax and anisotropy) is negated against it. Briefs for shader ports
  say so.
- **Playwright empties `test-results/` when it starts:** harness output is copied to the design's data folder
  before any spec runs. `npm run build` needs `NODE_OPTIONS=--max-old-space-size=8192`.
- **A browser failure is checked on `master` in a scratch worktree before it is called pre-existing** (20
  minutes for `lod-fade`).

- **Check that every test target printed a result.** A target that aborts (an allocation refused, a stack
  overflow) prints an error line and no `test result`, so a sum of the result lines looks clean. Every brief from
  wave 1's second batch on says so; the coordinator greps for `^error` beside the sum.

- **A task table made from a design's pass list inherits the list's holes.** The old group of screen-space passes had
  no task in two successive tables; only an audit from the code found it. Audit from the code before cutting waves.
- **A plan's "files" column is a claim until someone reads the wiring.** The review found four files every pass must
  touch (`passes/mod.rs`, the pipeline source, the surface, `Results.ts`) that no task owned.

- **Run 1's rerun, judged (2026-12-30, laptop at `f257edc40`):**
  - *Browser cases:* `skinned3d`, `skinmorph3d` and `occluded3d` 0.000 % over 8, shadows included; the cluster
    shadows 0.006 % on the page, and the worker's picture is the page's exactly.
  - *`terrain3d`'s grass:* the core turned the clump's normals into the ground on back faces (K77): fixed, with
    `ABI_VERSION` `0x69e90505`. The ground's small offset (red -0.3, green -0.8, blue +1.3 levels, up to 4 in blue)
    is Babylon's decode of the layers' colours by a power of 2.2 where the core's is the sRGB curve: by design
    (`terrain_surface.wgsl`'s notes, R107).
  - *`clusters3d` on the High tier* (what `render-core-d8b` compares): 17.7 % over 8 is Babylon's virtual shadow
    maps' (K78). On the harness's tiers it is 0 %.
- **R131 merged (2026-12-30, the owner's word: everything merged and pushed),** before `terrain3d` was taken again
  with K72's and K77's fixes: the laptop was away. The wasm is rebuilt from the merge; `ABI_VERSION` stays
  `0x69e90505`. **Still owed on the laptop:** `terrain3d`; the rest of `render-core-w12a`; section 4's views by eye;
  then run 2.
- **`master` fast-forwarded to R131's merge (`8bfeda5fb`, 2026-12-30), the owner's explicit yes,** before CM3's exit:
  the exit run (timed rows, both browser projects) is still owed, and what it finds in the default path is fixed on
  `master`.
- **CM4 begins in the cloud (2026-12-30, the owner's word: "other work overnight"):** two read-only surveys at
  `8bfeda5fb` (the core's side; what Babylon does today) before the waves are cut. `master` is not moved.
- **CM4 cut (2026-12-30):** [the plan](2026-12-core-frame-cm4.md), rulings R158 to R168, from two surveys. The seam's
  reason: the colour pass's fragment stage has 2 textures and 1 sampler left at WebGPU's floor, and lighting needs 11.
- **CM4 S0 merged (2026-12-30):** the fog shaders' neutral text is in `src/engine/render/fog/`. Reviewed line by line:
  no shader line differs, and the composed texts' hashes are the same before and after.
- **CM4 H8 merged (2026-12-30):** 15 lighting fixtures (`lights3d`, `localshadows3d`, `lightrig3d`, `nolights3d`,
  `environment3d`, `environmentexr3d`, `probes3d`, `planar3d`, `occlusion3d`, `fog3d`, `volumetric3d`, `sky3d`,
  `decals3d`, `gi3d`, `lightmapdir3d`), each with a test that works out from the committed scene that its effect shows.
  Not one is drawn yet. For later briefs: `reference/scene.mjs` writes a point light's distances the old way, so **D9a
  changes it with R162**; a World's pause does not stop a sky's clouds (`sky3d` holds them at speed 0); Babylon
  multiplies probes and mirrors by the Environment's intensity (D13b, D13c: say which is right). Not covered by any
  scene: a night sky, a sky under a Fog (D12b adds them).
- **CM4 S1 and S2 merged, the wasm rebuilt (2026-12-30).** S1: storage textures, volumes, cube arrays, integer and
  compressed formats, region copies, each limit refused by name. S2: layout revision 15 (`ABI_VERSION` `0x893ab733`,
  worker protocol 17): table 32 (decals), seven frame records, `tier_flags` as 16 bits. The batch on both: cargo 1,961
  passed, 0 failed, 3 ignored; null device 57; Vitest 166 files, 1,734 passed; the three compilers, timing, names and the
  wasm hash clean; node 3 failed at first, none in the renderer: `device.test.mjs`' stand-in GPU said none of the texture
  limits every device says, and its unknown format was one S1 added. Corrected with a test of the limit in the built wasm
  (51 passed). **For every later brief: a task that changes the device or an export runs `node --test
  native/render/tests/*.mjs` on its own build.** Nothing of either is seen on a GPU.
- **CM4 D15a merged, not wired, the wasm rebuilt (2026-12-30).** Decals drawn into a DBuffer after the geometry pass,
  packed for the colour pass, and patched into the normal, reflectivity and albedo later passes read (`ABI_VERSION`
  `0x8653244d`; kind 17, key range 18, pass name 91). S3 joins it; until then the graph culls it. K76 is fixed, at the
  merge for static blocks too (`NO_DECALS` was read by nothing on this path). Refused by name: additive decals (F23)
  and those of a shader graph (K83). The batch: cargo 1,996 passed, 0 failed, 3 ignored; node 562, 0 failed, 2 skipped;
  Vitest 1,751 passed, 2 failed, both the tests': `DrawLog.test.ts` pinned 18 key ranges, and `deviceLoss.test.ts`
  gave a cell five frames for the core's pipelines, which take eight on a loaded machine. It now waits for them, with
  a bound; under load it passed four times of four. **For later briefs: a new pass or key range runs
  `src/engine/render/core/*.test.ts` whole.** Nothing of it is seen on a GPU.
- **CM4 S3 merged, with the decals joined, the wasm rebuilt (2026-12-30).** Group 3 is one layout of 20 bindings (11
  textures) for every lit pipeline; a view's `Lighting` row is 656 bytes; the lit shader is in chunks, one an input, and
  every lighting slot has its point; the instance record is 160 bytes; `LIGHTMAP` is variant bit 15; the frame records
  travel behind the settings, in a packet too (worker protocol 18). The colour pass now reads the DBuffer: decals are
  drawn, by the null device's word. The picture is meant to be unchanged: the whole fragment over 100 cases gives the
  colours it gave before, bit for bit. Pins that moved are in S3's commits, each with why. The batch: cargo 2,020
  passed, 0 failed, 3 ignored; null device 57; node 563, 0 failed, 2 skipped; Vitest 169 files, 1,760 passed; compilers,
  timing, names and the wasm hash clean. **Known:** the decals' patched normal, reflectivity and albedo have no reader
  until D11c, so the graph culls that pass; at the floor of 16 sampled textures a surface with four maps is drawn
  without its lightmap (R160's open question of phones). Nothing of it is seen on a GPU.
- **D9a cut in two (2026-12-30):** the lights (D9a) and their shadows (D9s) touch different files, joined by one function
  (`local_shadows::record_of`). Wave 1 is D9a, D9s and LM side by side.
- **CM4 D13a merged and wired, the wasm rebuilt (2026-12-30).** An `Environment`'s map, or the studio room, is filtered by
  GGX into a cube of 256 texels a face and projected to nine harmonics, and every lit surface takes its light and its
  reflection from them. Read: `.hdr`, `.exr` (ZIP, PIZ, PXR24), PNG and JPEG, `.env` (PNG and WebP), `.dds` (floats, DXT1, 3
  and 5), cubemap assets; what Babylon refuses is refused by name. A load waits for the light
  (`Diagnostics.environment_settled`, `ABI_VERSION` `0xedce452b`; worker protocol 19). A first map takes four frames, one in the
  place of another some thirty with the old light meanwhile; the panorama's texture is let go after. Against a CPU oracle:
  harmonics 2.5e-5, the filtered levels 2 %, the last 5 %. Reviewed line by line; no fault found. The batch: cargo
  2,049 passed, 0 failed, 3 ignored; null device 57; node 563, 0 failed, 2 skipped; Vitest 1,816 passed, 1 failed:
  `WorldPartition.test.ts`' allocation case ran out of its 20 s. The merge changes no engine file outside `render/core`; alone
  the case takes 2 s and passed three times of three, beside six busy processes 7 to 11 s, four of four. The batch
  now runs that file by itself. **Known:** the map is not drawn behind the World yet (scan row `skybox`, D12b); a World drawn in a worker does
  not hold its load for the light (W2); the studio's key light stands on Babylon's side (K82, the owner's). Every lit
  fixture's picture changes, towards Babylon's. Nothing of it is seen on a GPU.
- **D11c and the kernels' spike SP1 started beside wave 1 (2026-12-30):** neither needs anything of it.
- **SP1 read and ruled (2026-12-30):** [the findings](2026-12-core-frame-cm4-kernels.md), rulings R170 and R171. The proof stays
  on the local branch `cm4/sp1-kernels` for S4. **For the owner:** virtual shadows, the distance field, many lights and GI are
  about 27 days (est.) where the plan had 12.5; GI goes last so it can leave the milestone.
- **CM4 D9s and LM merged, the wasm rebuilt (2026-12-30).** The batch on both: cargo 2,062 passed, 0 failed, 3 ignored; null
  device 57; node 561, 0 failed, 2 skipped; Vitest 176 files, 1,816 passed; compilers, timing, names, hash clean.
  Nothing of either is seen on a GPU.
  - **D9s (local shadows), read by nothing until D9a joins it** (`local_shadows::record_of`). One `depth32float` array for
    spot lights and one of cubes for point lights, true projected depth, no bias in the map. The receiver compares each
    tap with its own plane's depth along the tap; the bias is in texels at the receiver, as in Unreal.
    `Light.shadowBias` and `shadowNormalBias` are scales over their defaults (0.0005, 0.02) on this path, not lengths.
    PCF and PCSS for both kinds. Texture slots of the pool 86. At Ultra 42 point lights' maps are 2,016 MiB.
    **For the owner:** a soft point light is softer here (PCSS) than in Babylon, which has only PCF for it.
  - **LM (baked light).** RGBD, the direction term, `filtering: "point"` (nothing read it before), and the lightmap shown
    alone (`lightmap_alone`, called; no host asks for it yet). `baked` lights light nothing once every atlas drawn is on
    the device, and light until then. Ambient Lights still light a lightmapped surface: the bake does not trace them.
    **D8c3 must set `TIER_FLAGS.GLOBAL_ILLUMINATION` in its writer's `prepare`,** or `baked` lights stay out under GI.
  - **K84 (open):** a terrain has no lightmap on this path (said once by name), yet its `baked` lights go out with the
    others'. It needs a column, a variant bit and two texture slots where it has none left at 16; after D8c.
  - **Differs from Babylon on purpose:** a World lit by `baked` lights alone gets no default rig here; Babylon's turns on
    over the lightmaps.
- **The laptop's run, part 1 (2026-12-30, at `1901c8446`, Edge on an AMD RDNA 3).** The user's own machine; it signed off before
  the end.
  - **Limits:** 48 sampled textures, 16 samplers, 16 storage buffers and 8 storage textures a stage, 4 bind groups, tier-1
    formats, timestamps, filterable 32-bit floats. All of R171 can run there.
  - **Older scenes: no regression** in basic3d, shadows3d, instances3d, cameras3d, skinned3d, clusters3d, crowds3d, static3d,
    impostor3d, hairskineye3d, vertexcolour3d, graph3d and terrain3d. All that moved is R131's exact sRGB curve (at most 2
    levels). skinned3d's cascades agree now, which were 100 % off; terrain3d's picture went from 6.3 levels off to 3.3, and
    K72 and K77 are confirmed. straightalpha3d, clustertangents3d, occluded3d, skinmorph3d, shadowplane3d, clustershadows3d and
    plugin3d ran without a problem; their rows are still to be compared. **lodfade3d failed (K85).** To look at once:
    cameras3d's largest single difference rose, by the numbers one pixel at an edge.
  - **CM4 on the core:** localshadows3d's maps are the same in 80 rows of 80. lightmap3d, lightmapdir3d, nolights3d and decals3d
    are right, by the exact values where Babylon's are not (K86, K88). environment3d and its EXR twin stand the right way
    round; the radiance needed the bent reflection (R172).
  - **CM4's scenes on Babylon,** for later tasks: lights3d, lightrig3d, planar3d, occlusion3d, volumetric3d, fog3d and sky3d show
    what their READMEs say. probes3d is Babylon's own fault (K87) and gi3d shows no GI (K90), so neither is a reference yet.
  - **Differs by design (R107):** the outcrop's ground in terrain3d is tiled in the terrain's own metres, as Unreal's landscape
    is; Babylon tiles it in the World's, with a seam where the mound is steep. The right half's gusts differ too.
  - **Owed:** the row comparisons above, `sky3d --tier harness`, `gi3d --tier GIGather`, K78's test, the worker specs, section
    3's unit tests, the by-eye views (the owner watches), timing, the exit suites.
- **CM4 D9a, D11c and S4 merged, the wasm rebuilt (2026-12-30).** The batch on all three with the two entries below: cargo
  2,141 passed, 0 failed, 3 ignored; node 561, 0 failed, 2 skipped; Vitest 178 files, 1,831 passed; the null device, compilers,
  timing, names, the partition case and the wasm hash clean.
  - **D9a (lights):** every point and spot light through clusters; four suns, each with its map; light layers; ambient light
    as irradiance (R159). **Joined with D9s here:** each light's record names its map, held by a test.
  - **D11c (occlusion, contact shadows):** GTAO before the colour pass, darkening indirect light alone. **Joined here:** a sun had no
    place for its channel; it is `Sun.which.w`, held by a test. What bounces between surfaces that shut light out
    (`bounced_occlusion`) was a hair over 1 where nothing is: bounded.
  - **S4 (the kernels' seam):** chains of kernels in one pass, the four modules' texts generated and compared in `npm test`.
    `ABI_VERSION` `0x2bd0406d`, worker protocol 20. **The rooms were short of what a view can ask for** (D11c's and the decals'
    targets were not counted): 21 textures a target set, 264 slots in the pool, 448 resources in the graph, summed when the
    crate compiles. `froxelSunEntry` in `render/vsm/marking.ts` is a `for` now, which Babylon runs too: look at virtual
    shadows there once.
  - Nothing of the three is seen on a GPU.
- **CM4: the captures' seam and R172 (2026-12-30).** One maker of the buffer `captures`; a sun's cookie shares its word with the
  contact channel. The bent reflection halves the error on `environment3d`'s own map for views 60° and 75° off the normal
  (42.0 % to 17.5 % at roughness 0.7), held against the brute-force integral.
- **A closure a feature a frame, in both renderers (2026-12-30):** `specNeeded` (`render/renderFeatures.ts`) made one each call,
  520 bytes a frame on the core's path. `pageFrame.test.ts` caught it in about every second run, on the pushed commit too:
  a test of allocation that fails now and then is to be read, not run again. Six runs of six pass since.
- **CM4 D13b merged (2026-12-31): reflection probes and probe volumes.** One cube array of 42 cubes at most; a live picture is
  six faces, one a frame, through the core's own passes, then D13a's filter in shares of 16.8 M reads, the old picture kept until
  the new is whole. Probes are looked up by a loop, smallest box first, each its share of what is left, the environment the
  rest; the ray is bent (R172), then projected. Volumes are read from one 3D texture, four at most, smallest first.
  - **The Environment's intensity multiplies the environment alone** (as Unreal; Babylon multiplies captures again: K88).
  - **Q41 closed by order:** no first face before every file is on the device or cannot be had (`frame/worldReady.ts`), and a
    face with a draw left out does not count.
  - Costs: a face is two passes and a copy; a cube 1.05, 4.2 and 16.8 MB on Medium, High and Ultra. Cameras have five own target
    sets instead of six in a frame that draws a face. `Diagnostics` 340 bytes, ABI `0x7ec48c17`, worker protocol 21.
  - Not built: volumes that bake on load (named by the scan), the editor's probe bake. Opened: K91 to K94.
  - The batch: cargo 2,179 passed, 0 failed, 3 ignored; Vitest 179 files, 1,863 passed; the rest clean.
- **CM4 D12a merged (2026-12-31): volumetric fog's grid.** A froxel grid a view in 3D textures (16, 12 and 8 pixels a froxel;
  64, 96 and 128 slices), three kernels: scatter, remember, walk. It is lit through the colour pass's own light functions: every
  sun, every local light with its shadow (Babylon: the 8 nearest, without), the ambient light. High at 1080p is 133 MB with
  its history. **No opaque surface shows it until D12b.** Fog graphs are not run and are named by the scan (CM5).
  - **At the merge:** a probe's face has no grid (`passes/froxels`, a test): one frame without history would keep its noise in
    every reflection. Its analytic fog begins at its eye.
  - `TEXTURE_SLOTS` 300 (captures 8, seven sets of four volumes), `MAX_RESOURCES` 512. Opened: K95, K96.
  - **For D12b:** `pass_name::VOLUMETRIC_FOG` 94 and a named field for the fog's tier (now `fog_wind[3]`) with its layout change;
    `froxels_before`, `froxel_end`; its line of `room.rs` asks on `HEIGHT`, `VOLUMETRIC` and fog volumes too. **For D9b:** the light
    table's `volumetric` column is not written yet: no authored light reaches the fog without it.
  - The batch: cargo 2,212 passed, 0 failed, 3 ignored; node 561 and Vitest 1,883 after two tests were put right (a pass name's
    count; `host_passes.test.mjs` counted frames as if none ever came late).
- **CM4 K49 and K12 merged (2026-12-31): clusters under local lights and with lightmaps.** Each drawn spot map and point face is a
  view of the shadow cluster cut (96 at most beside the cascades' 32; a map past that keeps its plain meshes), in the same three
  passes. The error is held to one texel over the tier's LOD bias, by the caster's own depth and angle: 156 cuts equal a
  brute-force cut. A kept map is drawn again for what alters its picture, never for the camera. A lightmapped mesh draws by its
  clusters: a bin an atlas, the rectangle an instance, `KIND_OWN_UV2` in `geometry.wgsl`. Opened: K97, K98.
  - The batch: every crate's tests passed, in two parts (the first run compiled for 24 minutes beside five agents and met its limit);
    Vitest 1,887, two of them alone after a timeout under that load. The two tests that validate all 9,504 shader variants now
    walk them once each, not twice and four times: a fifth of the time, the same checks.
- **CM4 D8b2 merged (2026-12-31): the virtual shadow maps' pages.** The sun's 14 levels, 96 local maps, each view's 16 slots, the
  pool's pressure and the page schedule in Rust, held by 124 frames of vectors the TypeScript wrote; three chains (marking a view,
  pages once a frame, bounds). Range 22, pass name 95. **No light reads a page and the host's record is not registered:** D8b3a
  draws them, D8b3b reads them.
  - A steady frame: two passes, 24 dispatches, 1,024 bytes sent, nothing allocated. Buffers 31.5 MB on High, the pools not counted.
  - Differs from Babylon: one pages run for all views; 524,288 tiles a view (Babylon's 65,536 leave the lower part of a 4K view
    unmarked, R107); the CPU clears no counter.
  - **At the merge:** a probe's face marks nothing and takes no camera's place (a test); the fog's columns are D12a's own grid.
  - The batch: cargo 2,258 passed, 0 failed, 3 ignored; node 561; Vitest 1,891, one pinned count of key ranges put right.
- **The laptop, second run, begun 2026-12-31 at `41041fc00`: a browser refused the colour pass's shader.** Two lines of
  `lighting/lights.wgsl` had `>>` beside `&` with no parentheses, from D9s's lights on. WGSL has no precedence between them, Tint
  refuses the module, naga takes it: every lit surface was undrawn, and every check here was green. Shadow maps, which do not
  need that module, are right: every local map of `localshadows3d` and `shadowplane3d` equals the scene.
  - Fixed, and `tests/wgsl_precedence.rs` reads every WGSL file for operators a browser wants parted (seen failing on both lines).
  - All 1,347 modules the core's tests compile were compiled by Chromium's own Tint (no picture drawn, 9 seconds): no error.
    **From here on every merge gets that pass:** naga is not the browser.
- **CM4 D13c merged (2026-12-31): planar mirrors.** A mirror is a view of its own with an oblique near plane and its own targets;
  its picture is filtered by roughness and read by the surfaces on its plane. The batch: cargo 2,281 passed, 0 failed, 3 ignored;
  Vitest 1,909. Known: the mirror's light should be added after the specular occlusion in `colour.wgsl`; its passes have no name of
  their own yet. Whoever makes `screen_light` next must not declare it after the contact shadows (the frame is refused).
- **K100 fixed (2026-12-31):** a load waits for the pipelines its World's frames ask for; the harness waits for them too, and prints
  the slowest ones.
- **CM4 D12b merged (2026-12-31): the sky, the clouds, the skybox, and the fog over surfaces and sky.** Key ranges 23 to 25 and pass
  names 96 to 98, after the virtual maps'. `ABI_VERSION` `0x6e6997df`.
  - **Put right at the merge (K103):** a mirror's picture was taken before the sky and the fog were drawn. For mirrors both now run
    under the colour module, before the picture is taken; the fog starts at the mirror, and the sun's disc and the stars are in it.
    A probe's face has the sky without them, as before. The rule to know: a pass that names no kind takes the kind of the pass
    declared before it, so an upload declared ahead of the colour pass must be of an early kind.
  - The batch: cargo 2,322 passed and two pinned layout texts put right; Vitest 1,920 and two likewise; 1,358 shader modules compiled by
    Chromium's Tint without an error, one warning (code after a return in `vsm.project`).
- **The laptop at `c1252908b` (2026-12-31): the older scenes, no regression.** All were run with `--warm 1500`: 1.0 to 1.2 levels off
  Babylon in most. That is more than on 2026-12-30 (0.8 to 1.4) for one reason, by ruling: an ambient light has no highlight of its
  own any more (R159), which takes 0.002 from every channel of the ground.
  - `lodfade3d` was the fixture's fault (K85). `terrain3d` reads 4.9 levels because Babylon lost a chunk of grass in one load (K89).
    `decals3d`: the core is right (K101). `straightalpha3d` has no unlit materials on the core until F5, `cameras3d` differs by
    Babylon's aspect, both known.
  - Faint steps of one level on wide plain ground are 8-bit rounding, on both renderers. Unreal hides them with a dither in its
    tone mapper; that belongs to CM5's film grain.
- **CM4 D9b merged (2026-12-31): area lights, cookies and photometric profiles.** Rectangles, discs and tubes over their whole
  shape, in both lobes; one atlas holds the cookies with their own borders and mips and, under them, the profiles; no texture
  binding was added. `lighting_luts` has three levels now: the clouds' shadow, the BRDF table, the area lights' tables.
  - **Put right at the merge:** the froxels' kernel did not compile, for it lights the fog with the lighting's own functions and the
    cookies' records were declared in a chunk it does not have. They are declared with the group now. A cookie's level is chosen
    by the footprint of what is lit, and each says its own: a surface a pixel along its plane, the fog its froxel (as Babylon's).
    `fog.rs` holds that a spot's cookie falls on the fog, where and at which level.
  - The batch: cargo 2,347 passed, 6 failed, all of `light_cookies.rs`: its stand-in table answered by the number of a level that the merge
    had moved. It goes by the level's name now, and the 12 pass. Vitest 1,936; 1,359 shader modules through Chromium's Tint
    without an error.
- **Global illumination on the laptop (2026-12-31, Babylon):** `gi3d` had shown none since its fixture sets the Environment's
  intensity to 0, by which Babylon multiplies it (K90, K88's fault). At 1 it is there. The owner saw dark patches at the ball's
  edge and speckle on the walls: K105 and K107, with K106 found beside them (the light does not come back after a setting
  changes). All three are gates of D8c: the core runs those kernels.
- **K78 is not the clusters' detail (the laptop at `c1252908b`, 2026-12-31, Babylon).** `clusters3d` on High with `clusterPixelError` 0.25 shows
  the same false shadow over the ridge as with 1, and as without soft shadows; without virtual shadows it is gone. The same ridge
  imported without clusters is right **with** virtual shadows. So the fault is in how a cluster mesh is drawn into the pages.
  **The likely cause, read in the code:** a still page is kept, and Babylon's maps draw one again when a cluster object comes, goes or moves,
  not when its finer clusters are loaded (`babylon/virtualShadowClusters.ts`): what was cast in the first frames, by the coarse
  clusters, stays. The core marks such a page (`COARSE`) and draws it again (D8b3a). **A gate of D8b3b:** on the laptop the
  ridge's shadow with virtual maps is the one it has with cascades, and the one the plain mesh has.
- **CM4 D8b3a merged (2026-12-31): the virtual shadow maps' casters and pages.** Every caster kind the cascades draw goes into the
  pages, but terrain details; two render passes a frame whatever the views, everything indirect; a still frame sends nothing. No
  light reads a page until D8b3b, so the picture must not change.
  - Clusters are cut to a texel of their page (K78's rule for these maps). A page that a caster did not fit in is not read, and is
    drawn again: in `vsm/cull.ts`, so Babylon's maps have it too. Depth pools: 24, 80 and 160 MiB on Medium, High and Ultra.
  - **At the merge:** what a crowd's material makes of its caster was written twice; it is one function (`kinds/crowds.rs` `dressed`).
  - Open: K108.
- **CM4 D8c1 merged (2026-12-31): the global distance field.** Four clipmaps round the main camera, merged again only where something
  changed, after Unreal's mesh distance fields; the meshes' own voxels go to the core through `mesh_field`, in a worker too
  (protocol 22). Key range 26, kind key 21, pass name 99, `ABI_VERSION` `0x33237417`. It is declared only in a frame whose tier asks
  for many lights or global illumination, and the host tells it nothing until D8c2 or D8c3 reads it.
- **The laptop at `69daaebaa` (2026-12-31): the new scenes and two games.** Edge 159 on an AMD RDNA 3 gives everything CM4 asks for
  (48 sampled textures, 16 samplers, 16 storage buffers; `docs/plans/2026-12-core-frame-cm3-exit-gpu-run.md`). No device error.
  - `lightrig3d`, `environment3d`, `lodfade3d`, `volumetric3d` match (0.5 to 1.1 levels). `planar3d`: the core's mirrors are right,
    Babylon's show the background. `fog3d`: the core draws every fog, Babylon misses some that a script switches on.
  - `sky3d`: the volumetric clouds stood kilometres from where today's Worlds have them (K109, put right).
  - **Night City** draws on the core, 85 pipelines, no error; what is missing is on the list of what is not built. One fault: a
    script's emission was multiplied by the material's intensity as well (K112, put right; D21′'s ruling reversed). By design: a fog
    volume stands in front of the sky too, and without volumetric fog it has its authored colour, day or night, as Babylon's.
  - **The Harbour** (`samples/techdemo`) draws but for its water, sprites, particles and
    interface. It is lit in real units, so without automatic exposure (CM5) both renderers' canvases are white: compare
    `scene_colour`. The sky's horizon goes into the fog as that direction is lit (Unreal's), where Babylon's has one colour all round.
  - **The first load is too slow (K111):** the fog's `scatter` 16.6 s, a colour pipeline 3 to 15 s; the Harbour 80 s for 121 pipelines
    where Babylon takes 9 s for 409. The cause was the light loop written four times into each shader; it is written once now
    (`scatter` 104,829 tokens to 20,672, `colour` 58,633 to 24,254). To be timed after the next update; the harness counts pipelines
    by label for it.
- **The batch on D8b3a, D8c1 and K109 to K113 (2026-12-31).** Four of `render-core`'s test files ran out of stack: the two merges together
  had made the table of kinds too large to move by value (K113, boxed). `Results.test.ts` used pass 99 as the one without a name,
  which is the distance field's now. After both every Rust test passes (1,446 in `render-core`); Vitest 1,951 and
  376; the shader modules through Chromium's Tint without an error. Two tests ran out of time beside the build and pass alone
  (`WorldPartition`'s allocation test, `workerWorld`'s refused kernel).
- **K105 and K106 merged (2026-12-31): the dark patches beside near edges, and GI that did not come back.** Both were in the kernels and
  rules the core shares. A pixel beside an edge has no screen probe on its surface on some frames, and fell back to world probes
  behind the wall. Not proven by a picture yet: on the laptop, `gi3d` with the camera still for 20 s, the wall beside the ball and
  the block's top back edge, on `GIGather` and Ultra; the room's corners; a moving camera; `tracedReflections` off and on again.
  - `giProbeIrradiance` reads up to 56 more storage words a lookup. To be timed with the rest.
  - Left as it is: ADR 0784 gives adaptive probes to `high` alone; `medium` would need them to have a real probe at every edge.
- **K107 merged (2026-12-31): the speckle on `gi3d`'s walls.** Two faults of the many lights' kernels, in the core as in Babylon: a light's
  weight misread from the talk (thirty times the variance), and a history clamp that a still picture did not stay inside. The
  still picture is a test now, in TypeScript and on the kernel's own WGSL. The price is lag in penumbrae (`NOISE_REACH` in
  `manyLights/denoise.ts` says what a shorter one costs). On the laptop: the walls with many lights on, off and on again; thin things
  before a bright wall; a light switched off and one that moves.
- **The laptop at `f6de8bb05` (2026-12-31).** What the last merges were to show, seen:
  - **Global illumination (`gi3d`, `GIGather`):** the dark patches round the ball are gone (K105), the walls are smooth (K107), GI and
    the reflections come back after a switch (K106). Flicker is some 30 times less over the whole picture. What is left is K114.
  - **A correction: only the level `medium` has been measured.** `Graphics.globalIllumination` and its like switch what the tier has on
    and off; `"high"` given to one means "on", so runs taken for `high` were `medium` once more, and "reflections off" had them on. `high`,
    with its adaptive probes, is still to be seen. `tools/render-core-frame/flicker.mjs` takes the measurement now: it writes the level into the
    served tier and stops when the tier in use says another.
  - **Compile times (K111):** the Harbour 80.4 s to 28.8 s for 115 pipelines, Night City 24.9 s to 8.7 s. Babylon: 9.2 s and 2.6 s. What is
    left is the colour modules, some 5.5 s each: the cascades' and the area shapes' two copies are next, or leaving out light kinds a World has not.
  - **Night City's signs (K112) and `sky3d`'s clouds (K109) match.** The domes in Night City are its steam volumes, by design.
  - The Harbour's arcade screen draws the fallback: a render texture used as a material's texture is not drawn by the core before task F27.
  - `shadows3d` and `localshadows3d`: every shadow map equals the scene worked out on the CPU, in all ten captures. `clusters3d` and
    `clustershadows3d` ran with their maps above the noise floor; to be read. The laptop went offline during `terrain3d`, `crowds3d`, `skinned3d`,
    `volumetric3d`, `lightrig3d` and `lodfade3d`: to be run again.
- **D8b3b merged (2026-12-31): the lights read the virtual shadow maps. Switched off until the laptop has seen it.** Screen masks for a
  sun and 16 lights a view; a lookup of the pages for what no mask holds. The switch is `virtualShadowRows` in `frame/parts.ts`.
  - Checks on the merge: 1,952 Vitest, 2,460 Rust tests in the workspace, the harness's 585, every shader module through Chromium's Tint, three typechecks.
  - Memory: `Medium` with one sun takes more than cascades did (24 MiB of pools for 8 saved), beside an 18.6 MB page table and the masks.
    `Ultra` saves 256 MiB a cascaded sun for 160 of pools. The page table is the same on every tier: a smaller one on `Medium` is worth a look.
  - Unlike Unreal: 16 slots a view; captures read whatever pages are there; grass casts none into the pages, and an error says so.
  - Laptop, first with it off: `clusters3d`, `shadows3d`, `localshadows3d`, `terrain3d`, `crowds3d`, `lights3d`, `volumetric3d`, `probes3d`,
    `planar3d` unchanged. Then on, `--tier High`: K78's ridge, no cascade draws once settled, no pair dropped, the pool's pressure steady.
- **Two tools for moving pictures (2026-12-31).** `tools/render-core-frame/flicker.mjs` counts what flickers in a picture that should
  stand still (K114's gate); `record.mjs` plays the by-eye views (`views.mjs`) and writes videos and pictures of them for the owner.
  Neither has run on a GPU yet; the views are played on a World without a picture in `views.test.mjs`.
- **K115, found by testing D8b3b switched on (2027-01-01).** The caster list was sized by objects, not by their parts, so most of a
  many-part object cast nothing into the pages, without a word. Fixed, and the core now says such a list is short. What is pushed still
  has the switch off; the switched-on state, with every kind of object tested in both ways to a shadow, waits for the laptop.
  - `coreDrawRoom.test.ts` waited a fixed 14 frames and failed whole on a loaded machine; it waits for the picture now.
- **K114 (2027-01-01): what was left of the flicker on `gi3d`'s ball and back wall.** Fixed in the shared kernels (`gi/`): the causes and
  the numbers are in the register, the difference from Lumen in 0821's row 41. Simulated on the CPU and read by naga and Tint only.
  - To look at on the laptop: `flicker.mjs` at `medium` and at `high`; the wall under the ball in the ten frames after the camera stops; the
    panel switched off, then dimmed to 70 % (slower than before: .39 of the change left after 32 frames in simulation, .12 before); small
    bright things moving in the ball; the GPU time of `reflectionResolve` and `gatherHistory`.
  - For D8c3: a new view texture kept one frame, `gi.state` (`rgba16float`, bindings 229 to 231); a probe's state is 10 words, so size
    `probeMaps` by `probeMapWords`; the alphas of the gather's and the resolve's textures mean other things now (`gi/gatherHistory.ts`).
  - Many lights' clamp (K107) and this one are the same form in two folders; to share once D8c2 has landed.
- **The virtual shadow maps switched on, first look on the laptop (2027-01-01).** One fault, K117: open ground all in shadow. Fixed, to be
  seen again.
  - With them off, twelve fixtures give the numbers they gave before D8b3b. With them on the core stands perfectly still in all four run.
  - `shadows3d` is right: 1.4 levels, 1.5 % over 8, every shadow whole. `clusters3d`'s ridge is lit as it should be where Babylon's own
    virtual maps put most of it in shadow (K78).
  - The views `lod-*`, `clusters-*`, `cluster-shadow`, `skinned-respawn` and `terrain-far` played at 60 frames a second, before the switch.
  - The flicker before K114, still camera, pixels over 5 and over 10 levels below and above their mean: `medium` the ball 1682/444 and
    2620/925 (worst 95), the wall's top 952/6 and 1560/28; `high` the ball 724/157 and 1445/540 (worst 54), the wall's top 1479/62 and 2735/503.
  - Night City and the Harbour on `High` with them on: no device error, no caster left out (K116). The Harbour's `scene_colour` has the long
    shadows of its houses, boats and headland. Its canvas is white on both renderers until automatic exposure (CM5).
  - First load (K111): the Harbour 59.7 s for 237 pipelines, 57 colour modules of some 7 s each. Not to be held against the 28.8 s before,
    which was the harness tier with 39 modules of some 5 s; what the pages' lookup adds to a module is to be measured.
  - `render-core-w12a`, whole, run by the owner: twelve passed, eleven with 0.0000 levels between worker and page. `instances3d` differed by
    14.8 levels, 52 % over 8, and passed: the first five cases recorded the picture and did not judge it. They do now (0.5 % at most). The
    cause is K117: in one arm the whole scene was in shadow.
  - Section 3's unit tests: 66 of 67 pass. `coreCascades.test.ts`' steady frame allocates in Babylon's host (T-g, left as it is).
  - **Playwright empties `test-results/` when it starts**, harness runs and exports with it. Give it another folder (`--output`) where those
    are to be kept: the captures of 2026-12-31 and 2027-01-01 are gone, their numbers are in this log.
- **The laptop at `0a092e47d` (2027-01-01), the owner watching.** K117 is gone and K114 is much less; the numbers are in the register.
  - `clusters3d` 5.4 to 5.7 levels, 17 to 18 % over 8: K78, Babylon's ridge in false shadow. The core's two captures are equal in all
    four scenes but for 0.0005 % of `instances3d`'s pixels.
  - `instances3d`'s stretched balls have their highlight elsewhere than Babylon's. Worked out by hand from the scene: on `orb-000` at 678, 455
    by the inverse transpose, where the core has it; Babylon's, at 697, 487, is that of the plain matrix. The core is right (R107).
  - The views `gi-still`, `gi-still-high`, `gi-turn` (Babylon's frame), `clusters-fly`, `cluster-shadow` and `terrain-far` played at 55 to 60
    frames a second. What the owner saw in them is to be written here.
- **D8c2, K83 and KT merged (2027-01-01).** Not yet seen on a GPU.
  - **D8c2, many lights:** point, spot and area lights are sampled by a pass after Unreal's MegaLights, in up to four views; a light of its
    table is lit by the pass or by the loop, never both, never neither. Key range 27 (first free 28), pass name 100, 10 storage buffers a
    stage and 11 with the field; a device with 8 lights everything in the loop and says so once. A spot with a profile stays in the loop.
  - **Joined with D8b3b:** a light of the pages has a map, so it is never marked as having none; the fog's volume of the many lights moved to
    the binding after the pages'. What is not joined is K120.
  - **K83:** decals by a shader graph or a shader asset. No layout change, no digest of its own.
  - **KT:** the four kernel modules' texts ship as files beside the wasm, fetched when a pass first asks; naming all four costs 5 KB (brotli)
    of wasm in the place of 61. A file that fails to load turns its module off until the page is loaded again. K121 was found on the merge.
  - For the laptop: `manylights3d` on `High` and on `EveryLight` (no black pixels, no speckle, the same mean brightness;
    `frame.sampledLights` 64), `graphdecals3d`, `decals3d` unchanged, a browser's load of the four files, the time of `colour` and `scatter`.
- **The joined steps on the laptop (2027-01-01).** First run at `17b5624e5`: every kernel file refused (K124). At `1adf4010d`:
  - `manylights3d`: 64 lights sampled, no light, chain or buffer left out, no black pixel, no block; 1.35 levels from Babylon, 4.7 % over 8,
    of which the glass and the coat's highlights are most (CM5, D4, both said by name). Between two frames the core differs by 0.68 levels,
    1.0 % over 8, Babylon with its TAA by 0.76 and 1.6 %. The brightness is that of `EveryLight`, by eye. With the pass the post has its
    shadow at the right, which the maps' budget leaves out.
  - `graphdecals3d`: K83's row. `decals3d`: 2.1 levels, 3.8 % over 8; the core's two frames are equal.
  - With the kernels fetched, `clustershadows3d` 1.13 and 1.22 levels (0.2 and 0.6 % over 8) and `shadows3d` 1.30 (1.1 %), as with them linked.
  - Not run yet: an orthographic camera with a graph's decal, the compile times of `colour` and `scatter`.
- **K125: false shadow squares on open ground while the camera moves (2027-01-01), seen by the owner.** The cause and the fix are in the
  register. What it teaches:
  - Every capture so far had a still camera, and the fault needs pages asked for after the first seconds. The pages' checks on the laptop
    move the camera from now on (`clusters-fly`, `terrain-far`), and their pictures are looked at. `arrive.mjs` counts it: a view played
    to its end against the same place without the way to it. Seen to fail on the build
    before the fix and to pass after it (laptop, `7457f174b`); the flights play at 60 frames a second. A view with wind in it is not for its
    limit: look at the `-apart` picture.
  - The ridge of `clusters-fly` looks faceted in both renderers: its model has no normals of its own. The second shadow beside the right
    ball of `cluster-shadow` is that of a third ball, `ball-unseen`, hung out of view. The owner asked about both; both are as they should be.
- **Tasks VP and N merged (2027-01-01).** Not yet seen on a GPU.
  - **VP:** a terrain's grass and scattered meshes cast into the virtual shadow maps (K119), many lights' rays read them (K120), and a
    terrain sculpted as the render origin moves gets its new shadow a frame later (K108). About 9, 18 and 37 MB more memory on Medium,
    High and Ultra for twice the composed pages and the pairs. Its part of the page table's kinds starts with the rest (K125).
  - **Open from VP:** a still picture with rays may go on asking for a few new pages; past 96 rows of local maps some lights have none, as
    before; a quality change with more than 16 lights passes through a few frames of ordinary maps; dense grass may put off the kept pages.
  - **N (R120):** a graph reads the main light's way and colour in every template, decals and shadow casters too: the host writes the two
    into the block of the material's own values, and writes the rows again when the light moves. No shader changed.
  - **Open from N:** a cloud's shadow is not in the colour; a caster whose shape hangs on the light does not draw kept shadow layers again;
    no fixture has such a graph.
  - The four colour digests are taken again: the lookup's list of composed pages is twice as long.
- **The laptop at `c1468cdec` (2027-01-01, the owner watching).** `terrain-grass` (new view): every clump of the right half casts a shadow and
  it sways, 60 frames a second, no line about details any more. `many-lights` (new view: 48 of 64 lights go out and come back, virtual shadows
  on): the room holds still and shadows come back, but K129, K130 and K131, in both frames, so in the shared kernels. `cluster-shadow` as it was. The
  owner: the grass and the sliding ball looked great.
  Before that, seven clips at `7457f174b`: light through the flat balls' shadows (K126), the mirror ball's smear (K128).
- **D8c3 merged: global illumination runs in the core (2027-01-01).** World probes, the screen's gather, traced reflections, the colour
  history, up to four views; with K128's mirror history. **Not seen on a GPU yet**: K105, K114 and K128 are its gates, and the owner's look.
  - A still frame still uploads a little (its settings, the probes' schedule, 448 bytes a view). Memory: about 39, 57 and 89 MB for the
    world on Medium, High and Ultra, and some 115 bytes a pixel a view.
  - Lacks: lights with an IES profile, a tube light's length, ambient `Light` components in the traced light, transparent surfaces in the
    colour history.
  - The modules that are loaded as their own files are not in the null device's dump, so the Tint check had not seen their texts: all 84
    kernels of `gi`, `lights`, `vsm` and `field` were compiled apart this time (four of `field` need `texture-formats-tier1`, which the
    container's adapter has not).
- **Global illumination seen in the core (the laptop, `1dd12fe72`, 2027-01-01).** `gi3d`'s picture against Babylon's: 1.6 levels in the
  mean, with Babylon's own frames 0.6 apart; most of the rest is its anti-aliasing, which the core has not got yet, and the ball, which is
  sharper in the core. `gi-still` and `gi-turn` at 57 frames a second. K105 and K128 hold; K114's numbers are in its row; K132 is new.
- **K126, K129, K130 and K131 built.** Two lessons. Two tests of the screen's march said that a ray behind a surface is clear: the fault was
  written down as the rule, so each passed. And K131 looked like noise (flecks) but was a missing shadow: the picture with the feature off
  said so at once. Look at that first.
- **K131 was not the missing shadow; K133 is, and it is open.** The laptop at `e0a8740e9`: no flecks from the sun on `lod-paused` (K126),
  no speckles and no blobs in the fog on `many-lights` (K129, K130), and still no shadow of a ceiling lamp. The pages were right and the
  lookup was right when run on the CPU, whole, with made-up inputs. The same text with the same inputs in an empty page on the laptop's GPU
  was wrong. A `return` inside a loop inside a loop was blamed and taken out (`323665352`); at `7cf8bc0af` the answer is as wrong as before.
  The kernel is right there with the older shader compiler and with the optimiser off, and the optimised output reads right, so the fault
  looks to be in the driver's compile of it. Lesson: a kernel that is right on paper is worth running alone on the GPU with inputs whose
  answer is known, and a cause is only a guess until the fix has been seen there; this one was written down as found before that.
- **K133 has a form the driver gets right, and K134 is built (2027-01-01).** The lamps' lookup without an early way out of its loop and
  without a found flag answers right on the laptop's GPU, alone in a page. The fog's part of the many lights is worked out in froxels as
  wide as the fog's (0821's gap 43): four times as many, 311,040 in place of 77,760 in a picture of 1,296 by 720 on Medium.
  The picture and the time are still to be seen on the laptop.
- **Seen there, and the fog's second fault (2027-01-01).** K133 is fixed: the ball's shadow is the reference's. The finer froxels gave the
  near lamps their beams; the glow right under the far ones was still missing. In numbers one lamp kept 59 % of its light. The fog's memory
  was held to the frame's own neighbours, which threw a beam away in every frame that missed it, and a beam is thinner than a froxel is
  deep. Both are changed (0821's gap 44). Lesson: the picture with every lamp in the loop was taken for right, and had a fifth of that
  light missing itself; a number from the closed form said so.
- **The gate of D8c3 that was the owner's eye is passed, on `medium` (2027-01-01).** The owner watched `gi-still`, `gi-turn` and `lod-paused`
  live on the laptop at `9e7891cea`: "They looked great. No issues". So K105, K114, K128, K132 and K126 hold as seen. Not watched yet: the
  `high` level, a lit corner up close for K126's faint line, and the settings switched off and on (K106).
  The full checks at `bdaed6ec7`: everything passes but two Vitest files. `lightCookies.test.ts` quoted a line of the volume's kernel that
  had changed (put right). `LightWriter.test.ts` "a frame's read allocates nothing" saw one allocation beside the other checks' load; it
  passes alone (five of five) and passed in the run before, its code untouched: give it a look if it comes back.
- **K134 was not done, and the picture it was compared with was not good either (2027-01-01).** The owner at `c8135e0b0`: the fog is "still VERY
  blotchy/blocky looking", with "a weird shimmer". The coordinator had said that the fog was the reference's in place and shape; the
  reference, the fog's own loop, has the same blocks. Measured on the laptop, over 48 frames with the camera still, 101,363 pixels move by more than one
  level with the fog and 54,046 without it (the loop: 4,542 and none). Built (0821's gap 45): beams no thinner than a froxel, one place a
  frame for every froxel, the picks for what is blocked alone, a smooth read across. In the model of one lamp the flicker falls to a seventh
  to a half of what it was, and the roughness of the glow to about a quarter. Lessons: look at a thing alone and brightened before saying
  that it is right, and over many frames, not two; and a reference is a claim of its own.
- **`pageFrame.test.ts` "a steady frame allocates nothing" fails now and then beside other work (2027-01-01).** It named `pageFrame.ts` (`syncRows`,
  `takeAnswers`) with a few hundred bytes in the full checks of K134's third part. In the code before that change it failed in two of three runs on
  the busy machine; with it, in one of four and in the full run. So it is not that change's. It and `LightWriter.test.ts` measure
  allocation by sampling, which wants a look of its own.
- **K134 is fixed, by the owner's eye (2027-01-02).** At `a3c4c7fa9`, `many-lights` with the new fog, from pictures and a clip: "The fog looks much
  better and I don't notice any obvious lighting artifacts". Over 48 frames 68,019 pixels move by more than one level with the fog and 53,708
  without it: what is left is nearly all the surfaces' own grain, which the core's TAA (D10′) is to take. The room ran at 56 frames a
  second while it was watched, where it had run at 60 before: the fog's price is one of the speed runs' questions. The full checks at
  that commit: 2,618 Rust tests, 1,412 modules and the 84 kernels through Chromium's compiler, and everything else but the allocation test above.
- **K135: bounced light did not come back after its setting was switched off and on (2027-01-02).** Seen on the laptop at `a3c4c7fa9` by a run that
  switches each setting in the ball room (the run before it set the text "off", which is true as a switch, and tested nothing). The new buffer that says
  where a view's gathered light is laid was never written: whether it was new was asked after the chain had used it. Two lessons. `is_new` is to be
  asked before the chain that owns the buffer runs. And the test of fault K106 watched the merges and the probes, not what the light is finally drawn
  with: a test that "it comes back" compares what every buffer holds with what it held before, which found this at once.
  The full checks at `b754e1367` passed: 2,619 Rust tests, 1,412 modules and 84 kernels through Tint with only the known messages, and all of the
  named Vitest folders but `pageFrame.test.ts`, whose cause is now known: it held V8's tiers still before it sampled the page's own code, so on a loaded
  machine code not yet optimised stayed so and boxed its numbers in each of its 40 tries. That sample is now taken with the tiers free: five of five under load.
- **Why `high` is darker than `medium` in the ball room (K136, open).** A glowing panel lights the World by the voxels it falls on, not by its size:
  1.4 m² count as 2.28 at `medium` and as 1.28 at `high`.
- **K135 is fixed on the laptop too (2027-01-02, `d569da7dd`).** The ball room, bounced light off for 6 s and on again, twice: 3 s after, the ball is at
  112 of 130 levels and the back wall at 184 of 188; 12 s after, both are within 2 levels. No page errors.
  The owner, watching it live: "Yes, it looked correct to me".
- **A glowing panel lights the World by its size, and a turned slab no longer blocks light beside itself (K136, K138; 2027-01-02).** Both are in the shared
  kernels; the findings table has the numbers. Lessons: a test that turns a thing found a fault the upright scenes never could, since a distance
  bounded by the world box is exact for what stands upright; and a hit's tolerance (half a field voxel) widens whatever it is used to measure, so what
  counts areas has to go closer.
- **Moving things are in the lighting voxels (K137; 2027-01-02).** Found while K136's kernel was read: they gave off and sent on nothing while they moved,
  and left their colour and glow where they set out. Every brick a mover touches now finds its faces each frame, which the GPU time is still to be
  measured for.
- **No more facets in what a rather rough surface mirrors (K139; 2027-01-02).** The gather's light is read between its directions, not by the nearest.
  The full checks of K136 to K139 at `5194fc68f` passed: 3,125 tests in the named Vitest folders, 2,624 Rust tests, 1,412 modules and 84 kernels through
  Tint with only the known messages.
- **K136 and K137 on the laptop (2027-01-02).** `gi3d` at `medium` and `high` and the new view `gi-panel`, at `50e02edd2`, without page errors. The sliding
  panel's light goes with it, and the ceiling keeps none of it; the back wall's columns are as even at 2.5 and 5 s as when
  nothing moves (0.16 of a level), but a small smudge comes and goes near its top as the panel passes the middle (K141). `medium` and
  `high` are nearer to each other, but not the same (K140).
- **A lamp lights a face of the lighting voxels by its mean over the face (K140; 2027-01-02).** By the face's middle alone, `medium` took 39 % too much of the
  lamps along `gi3d`'s side walls. Found by sums on paper, beside `high`, which was right only by where the lamps stand.
- **Fewer lucky rays are taken for a change of the light (K141; 2027-01-02).** Each such one starts a patch of wall again from the lucky frame. Gentler
  restarts, a wider band and quicker sums were tried in the simulation first and were no better, or worse.
- **K140 and K141 shipped (2027-01-02).** Full checks at `207b45607`: 3,125 of 3,126 Vitest tests, all 2,625 Rust tests, 1,412 modules and 84 kernels
  through Tint with the known messages only. The one failure was the test of `pageFrame.test.ts` that a steady frame allocates nothing, which failed
  3 times in 10 before these fixes too: V8's sampler charges its functions some 1,900 bytes a sample however many frames run, and the test's 200 frames
  allowed 1,600. It samples 1,000 frames now, at the same 8 bytes a frame: 10 of 10 pass, and one small object a frame still fails it.
- **The laptop's run of K140 and K141 (2027-01-02, `823b32a9d`).** `gi-still`, `gi-still-high` and `gi-panel`, no page errors. K140 holds: `medium` came down
  to near `high`, which did not change. (The levels' brightness written down for K136 to K139 came by another measure; row K140 has both by one.) K141
  does not: the worst spot on the back wall as the panel passes stands out by 5.2 of 255, by 5.6 before. In the simulation jumps fell from 41 to 11
  frames, so its wall leaves out what makes this one.
- **The owner watched those three clips (2027-01-02):** "I didn't see anything obvious". K141 stays open all the same: the mark is in the recording.
- **A light that slides is no change of the light, and a borrowed memory tells none (K141; 2027-01-02).** The smudge was at the edge of a wall, which the
  simulation left out; it has one now, and the panel its thickness. Keeping some frames of the history through a change was tried again and is not
  needed. Two tests of `stillGather.test.ts` judged one run each and now average six, at the same limits or stricter.
- **K141's second fix shipped (2027-01-02)**, after the checks it can affect (the owner: "Just run affected checks"): the `gi` folder and the generated
  kernels (174 Vitest tests), the GI tests of `render-core` and `render-shader` (50), one typecheck, `--check`, and the 21 GI kernels through Tint, no
  messages.
- **The laptop's run of K141 (2027-01-02, `92748fb45`): the smudge is gone.** `gi-panel` and `gi-still` at `medium`, no page errors. Cut out at full size
  and 15 pictures a second, the strip under the ceiling jumps by 2.1 of 255 at most, by 15.6 in the recording before the fixes.
- **The new views on the laptop (2027-01-02, `14ef8e3ad`, `medium`, no page errors).** The lit corner (K126), the slowly turning sheet (K138) and the
  polished floor and ball (K139) are right, and the fog's shafts are smooth with its smoothing on. `gi-dim` showed a new fault: a ragged dark patch
  when the panel goes out (K143).
- **A light that goes out goes out evenly (K143; 2027-01-02).** The picture's lag is measured at the probes and shortens the pixels' history. The checks it
  can affect passed: 175 Vitest tests, 50 Rust tests, one typecheck, `--check`, and the 21 GI kernels through Tint, no messages. Lesson: K141's
  tests counted a wall that follows its light as a smudge; what makes a smudge is a pixel that leaves those around it. To be seen on the laptop.
- **K143, second step (2027-01-02).** On the laptop the patch went in half the time but kept its hard edge: the spot where the change was found was dark at
  once. It now fades as well, over two frames of history at least. A lamp that goes out is gone in about a quarter of a second, not in two frames; the
  test that asked for the latter asks for the former now, and a new one holds the steepest step on the wall. Checks: 176 Vitest tests, 50 Rust tests, one
  typecheck, `--check`, 21 GI kernels through Tint, no messages.
- **The gather as Lumen does it, to be measured against K143's (2027-01-02).** The owner: take Unreal's way where there is one, and compare both at the same
  quality level. Epic's slides (Wright 2021 s. 43–64, 98–100; Wright, Narkowicz and Kelly 2022 p. 166) have no memory in the probes and no test for
  a light that changed: each direction that can light the surface gets a ray each frame, spare ones go four at a time to the brightest, three passes of the
  probe filter with the hit distance clamped, and a flat mean of ten frames. Built so; the places of probes and rays step evenly over the frames, which
  took a third of the noise. In the simulation: after anti-aliasing 0.86 of a level of unrest at 64 rays and 1.7 at 32 (0.7 to 0.8 before), a lamp out
  fades evenly. Checks: 174 Vitest tests, 51 Rust tests, one typecheck, `--check`, 23 GI kernels through Tint, no messages. The laptop decides.
- **The two gathers side by side on the laptop (2027-01-02, `d8603ff46` against K143's; `gi3d`, 1920 by 1080, two rounds each).** The pass takes 23.2 ms at
  `medium` and 27.4 at `high`, 22.1 and 26.9 before: 2 to 5 % more. Fading is right at last: no patch when the lamp goes out. But ten frames leave
  too much without anti-aliasing: pixels that stray over 5 levels in 300 frames are 16,900 of 921,600 at `medium` and 11,800 at `high`, 650 and 470
  before, round the lamp, under the ceiling and where things touch. So the mean is twenty frames until the core draws TAA (D10′). Simulated, raw: 0.95 of a level
  at 64 rays (0.8 before) and 1.7 at 32, and a fifth of a lamp's light is left after 32 frames. Checks as for the step before, all passed.
- **Lumen's gather stays, at twenty frames (K143; 2027-01-02, `8d05cd281` on the laptop).** Pixels over 5 levels: 2,283 at `medium` and 3,917 at `high`; the back wall
  is as calm as before the change (568 and 372), what is left is round the lamp. `gi-dim` fades with no patch. Lesson: read how Unreal does a thing
  before designing one; K114's memory in the probes, K141's and K143's tests for a change were three rounds of mending what Lumen does not have.
- **Temporal anti-aliasing, brought forward from CM6 (D10′ without its upscaler; the owner: "Build it"; 2027-01-02).** After Karis 2014 and the settings TSR
  documents: the planner moves a perspective camera's picture within its pixels, a compute pass before the tone map puts the frames together, 16 at most,
  4 where it moves by a pixel a frame. What looks up the frame before (ambient occlusion, fog, GI, many lights, the sky) does so as if neither
  frame were moved (`screen_pass.rs` `seen_before`). Crossfades, hashed cut-outs and impostors change their pattern each frame only under it. Gaps: 0821,
  row 48. A pass of the host's that draws after the tone map with a camera's matrix (CM5's overlays) must take the move out, or it shakes.
  The whole core batch, since it touches the planner, every pass with a history and the layout's number. Eleven tests changed for a picture that is moved, for
  one pipeline more and for the new number. Lesson: the affected checks of K143 left out `render-core`'s `kernels` test, whose count of GI kernels (21, now
  23) had been failing since; it is among them now.
- **Temporal anti-aliasing on the laptop (2027-01-02, `d9c66420c`; AMD RDNA 3 integrated, 1080p): right, 1.6 ms a frame.** Before and after of swaying grass, the
  dense ridges, the many lights and the ball room, no page errors: steps and broken blades of grass are gone, and the sliding views have no trails. The gather's
  mean went back to Lumen's ten frames. Pixels that stray over 5 levels at `medium`, down and up: 553 and 1,766 with twenty frames and no anti-aliasing,
  644 and 1,087 with ten and it, 22 and 75 with twenty and it; at `high` 1,010 and 1,429. Ten is Lumen's and fades a lamp twice as fast. A near-vertical
  edge goes through eight shades a pixel, as many as the picture has places.
- **Found by it (K145), fixed:** hills that had stood before the sky left their outline in it for good, one level of 255, and the sky was a level less blue
  than without anti-aliasing. A half float's step is wider than a sixteenth of what is left to go, so the mean stopped up to sixteen steps short. What is
  kept is now rounded up or down by chance (`halved`), and arrives. Seen only with the picture's contrast stretched: look at a flat sky that way after
  any change to a history.
- **Eighteen fixtures again on the laptop (2027-01-02, `3bb2591af`): no regression.** basic3d, shadows3d, lights3d, localshadows3d, cameras3d, skinned3d,
  clusters3d, terrain3d, decals3d, graphdecals3d, environment3d, occlusion3d, volumetric3d and sky3d are 0.5 to 4.4 levels from Babylon by what was ruled
  on (R131's curve; R159: no false highlight of the ambient light); fog3d, planar3d, probes3d and lightmap3d by Babylon's own faults. The core draws the
  same picture twice everywhere but for sky3d's and occlusion3d's noise (3 levels at most).
- **CM3's exit, the timed row of Night City (High, 1920 x 1080, two launches, one each way round; the core at full scale, Babylon at 0.667, 2.25 times fewer
  pixels):** renderer CPU 17 to 22 ms on Babylon, 12 to 17 on the core; **GPU 36 to 38 against 152 to 153**: global illumination 74, the volumetric fog 29,
  many lights 19, colour 14, virtual shadows 4.4, occlusion 2.2, anti-aliasing 1.7. A launch takes eight minutes: give `--order ab` and `--order ba` apart.
- **Where Night City's GPU time goes (2027-01-02, laptop, `3bb2591af`, view `city`, one setting turned off at a time with `times.mjs --set`).** Of 149 ms: bounced light 70,
  of which the reflections are 50; the fog 29, of which the 24 neon tubes are 18.5; many lights 20; colour 18; virtual shadows 3.5. Babylon's reflections take
  0.8 ms on the same view, but its wet road mirrors nothing (the puddles mirror the street in the core), so few of its pixels send a ray.
- **Two fixes of it.** *Reflections:* at quarter rate the trace ran for every pixel and three in four returned at once, so three in four of the GPU's lanes
  stood idle while the fourth walked its ray. The kernel now runs once for each two by two (Lumen compacts its tiles and rays for the same reason). Same rays,
  same picture. *Fog:* each of a froxel's area lights went through the surfaces' polygon and tube integral, with its tables. Air has no normal to
  integrate about: what it gets is the light's radiance times the solid angle it fills, which has a closed form for a rectangle (Van Oosterom and Strackee 1983)
  and nearly one for a tube. So the fog by a tube is a little brighter than it was, and right (checked against integrating over the shape by brute force).
  Godot integrates a cosine about the nearest point there; Epic's documents only say that rect lights light the fog.
  Checks: the GI ones, the whole of `render-shader` (its pins of the colour text taken again: `light_about` has one argument more), the passes of
  `render-core` and its fog, light and colour tests, one typecheck, `--check`, 52 modules through Tint, no messages.
- **The two fixes on the laptop (2027-01-02, `736f21174`): the frame 149.5 to 131.2 ms.** The reflections went from 50 to 33; the fog only from 28.7 to 27.3, so the
  integral was not what it cost. It is how often it is asked: the tubes had no end, and every froxel met all 24. With them off the frame is 94.9 ms (fog 4.9, colour
  8.9). Lesson: count how often a thing runs before making it cheaper.
- **Area lights end at their range (0821, row 49).** The owner: "what does unreal or Godot do?" Both give one a range and cull by
  it. The scene's tubes had `range: 10` written in them all along.
- **The reflections are timed apart** (`core / reflectionRays`, `core / reflectionFilter`): a chain's kernels may have names of their own to be timed under.
- **Night City at High, 1920x1080, on the laptop: 149.5 ms a frame to 79.7** (2027-01-02, `3bb2591af` to `704e388f0`; the picture is the same but for the neon's reach):

  | What | Before | After | Why |
  |---|---|---|---|
  | area lights end at their range | 131.2 | 95.5 | fog 27 to 5, colour 18 to 9 |
  | `reflectionResolve` reads a tile's rays once | 20.0 | 8.1 | arrays of nine in each pixel were spilled by the compiler |
  | the history reads the reflections around it the same way | 7.2 | 4.1 | |
  | the many lights' filter | 9.5 | 8.6 | the eight turning fans were worked out at every pixel (K129); tiles for strips and shared reads gave nothing |

  At 1280x720, which is what High's `upscaling: quality` draws of 1920x1080, the same frame is 38.8 ms. What is left against Babylon's path is the pixels: the core has
  no upscaler yet (0821, row 48 (a)).
- **Lessons.** Arrays a pixel fills and reads by index are the first thing to look for in a slow kernel. Two guesses about the many lights' filter were wrong, and its
  quality levels (which the cost did not follow) and one stopped script said so in a minute. Time the parts first.
- **The temporal upscaler, brought forward from CM6 (D10′; 2027-01-02, `1dc06cd97`): Night City at High, 1080p, 79.4 to 40.6 ms of GPU time.** Every pass before the
  anti-aliasing draws at the tier's `upscaling` scale, and the anti-aliasing puts its frames together at the size shown (TSR's order; the sample counts are its
  too). Babylon took 36 to 38 ms of the same row, at the same scale.
- **What its picture showed, fixed (`44640d48c`; 41.5 ms).** The far street's lamps were gone: thinner than a pixel drawn, most frames miss them, and the box of such a
  frame's nine pixels threw them out of the history. TSR looks for thin geometry for this, but Epic doesn't tell its kernels; FSR 2's locks are the same idea with
  the source open (MIT), and are what was built. On the CPU a lamp a pixel high came out at 0.03 of its light and now at 0.79. The full-size picture was losing its farthest
  lamps too, and has them now. The road was soft: materials now read finer levels by Unreal's automatic view mip bias. Looked at on the laptop against the full-size picture.
  Flicker at rest on High, 1280x720, 200 frames, pixels over 5 levels down and up, before the upscaler (`704e388f0`) and after (`44640d48c`): the road 27,839 and 32,895, now 14,647 and
  17,262; the far street's 13,000 pixels 41 and 71, now 64 and 107 (worst 17, now 39). The map says the far lamps hold stiller than they did, and that what is new there is a ring of a
  few pixels round two cars' lights mirrored in the wet road: open, minor. (The whole picture's numbers hold a person walking past a lit shop, a different way in each run.)
- **Sharpening on the core (`6d928d29c`; 2027-01-02).** `PostProcessing.sharpening` did nothing there. RCAS runs in the tone map, 0.07 ms at 1080p; at the default of 0.25 the night city's
  road and edges are a little crisper, with no halos seen. What is left of D10′: dynamic resolution.
- **The two timed rows again, with the upscaler and its fixes (2027-01-02, `6d928d29c`, laptop, High, 1920 x 1080, medians along each sample's camera path; no A/A launch, so no floor).**

  | | Babylon | Core |
  |---|---|---|
  | Night City, GPU (one launch, `ba`) | 36.5 ms at 0.667 | 43.5 ms at 0.667; paired +4.1 (-0.4 to +6.9) |
  | Night City, renderer CPU | 21.2 | 19.4; paired -2.9 |
  | Tech demo, GPU (`ba`, `ab`) | 23.0, 22.7 at 0.5 | 25.0, 25.3 at 0.667, 1.78 times the pixels |
  | Tech demo, renderer CPU | 20.0, 15.9 | 11.5, 9.7 |

  Babylon's scale is its dynamic resolution's. The core leaves out what its console lists: post effects, water, particles, glass, sprites, UI.
- **Found by it, fixed:** the core's `Graphics.frameStats` said the canvas was drawn whole whatever the scale. It says the planner's now, on the page and from the worker (protocol 23).
